import { describe, expect, it } from "vitest";
import {
  compactGitHubSpec,
  countSpecOperations,
  countSpecSchemas,
  GRAPHQL_PATH,
  GRAPHQL_TAG,
  type OpenApiDocument,
} from "../../src/spec/spec-compactor.js";

function createMockGitHubSpec(): OpenApiDocument {
  return {
    openapi: "3.0.3",
    info: {
      title: "GitHub v3 REST API",
      version: "1.1.4",
    },
    servers: [{ url: "https://api.github.com" }],
    tags: [{ name: "repos", description: "Repositories" }],
    "x-webhooks": {
      push: {
        post: {
          requestBody: {
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/WebhookOnlyPayload" },
              },
            },
          },
        },
      },
    },
    webhooks: {
      legacy: { post: { summary: "Legacy webhook" } },
    },
    paths: {
      "/repos/{owner}/{repo}/releases/{release_id}/assets": {
        post: {
          tags: ["repos"],
          summary: "Upload a release asset",
          servers: [{ url: "https://uploads.github.com" }],
          "x-github": { category: "releases", enabledForGitHubApps: true },
          "x-github-breaking-changes": [{ message: "strip me" }],
          "x-octokit": { foo: "bar" },
          "x-octokit-internal": true,
          parameters: [{ $ref: "#/components/parameters/OwnerParam" }],
          requestBody: {
            content: {
              "application/octet-stream": {
                schema: { type: "string", format: "binary" },
                examples: {
                  binary: { $ref: "#/components/examples/AssetExample" },
                },
              },
            },
          },
          responses: {
            "201": {
              $ref: "#/components/responses/ReleaseAssetResponse",
            },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
      },
      parameters: {
        OwnerParam: {
          name: "owner",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
        UnusedParam: {
          name: "unused",
          in: "query",
          schema: { type: "string" },
        },
      },
      examples: {
        AssetExample: {
          value: "binary-bytes",
        },
      },
      responses: {
        ReleaseAssetResponse: {
          description: "Created",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ReleaseAsset" },
            },
          },
        },
      },
      schemas: {
        ReleaseAsset: {
          type: "object",
          properties: {
            id: { type: "integer" },
            uploader: { $ref: "#/components/schemas/SimpleUser" },
            nestedName: { $ref: "#/components/schemas/ReleaseAsset/properties/id" },
            webhooks: { type: "array", items: { type: "string" } },
            examples: { type: "string" },
            servers: { type: "array", items: { type: "string" } },
          },
        },
        SimpleUser: {
          type: "object",
          properties: {
            login: { type: "string" },
            parent: { $ref: "#/components/schemas/SimpleUser" },
          },
        },
        WebhookOnlyPayload: {
          type: "object",
          properties: {
            zen: { type: "string" },
          },
        },
      },
    },
  };
}

describe("compactGitHubSpec", () => {
  it("strips x-github*, x-octokit*, webhooks, examples, and servers while preserving literal schema property names", () => {
    const raw = createMockGitHubSpec();
    const compacted = compactGitHubSpec(raw, "dotcom");

    expect(compacted).not.toHaveProperty("x-webhooks");
    expect(compacted).not.toHaveProperty("webhooks");
    expect(compacted).not.toHaveProperty("servers");

    const uploadOp = (
      compacted.paths["/repos/{owner}/{repo}/releases/{release_id}/assets"] as Record<
        string,
        unknown
      >
    ).post as Record<string, unknown>;
    expect(uploadOp).not.toHaveProperty("servers");
    expect(uploadOp).not.toHaveProperty("x-github");
    expect(uploadOp).not.toHaveProperty("x-github-breaking-changes");
    expect(uploadOp).not.toHaveProperty("x-octokit");
    expect(uploadOp).not.toHaveProperty("x-octokit-internal");

    const assetSchema = compacted.components?.schemas?.ReleaseAsset as {
      properties: Record<string, unknown>;
    };
    expect(assetSchema.properties).toHaveProperty("webhooks");
    expect(assetSchema.properties).toHaveProperty("examples");
    expect(assetSchema.properties).toHaveProperty("servers");
  });

  it("prunes unreachable webhook schemas and unused parameters while keeping transitive refs and securitySchemes", () => {
    const compacted = compactGitHubSpec(createMockGitHubSpec(), "dotcom");
    const schemas = compacted.components?.schemas ?? {};
    const parameters = (compacted.components?.parameters ?? {}) as Record<string, unknown>;

    expect(Object.keys(schemas)).toEqual(["ReleaseAsset", "SimpleUser"]);
    expect(Object.keys(parameters)).toEqual(["OwnerParam"]);
    expect(compacted.components).not.toHaveProperty("examples");
    expect(compacted.components).toHaveProperty("securitySchemes.bearerAuth");

    const userSchema = schemas.SimpleUser as {
      properties: { parent: { $ref: string } };
    };
    expect(userSchema.properties.parent.$ref).toBe("#/components/schemas/SimpleUser");
  });

  it("truncates long descriptions cleanly at a word boundary without exceeding 400 chars", () => {
    const longDescription = Array.from({ length: 70 }, (_, idx) => `word${idx}`).join(" ");
    const raw: OpenApiDocument = {
      openapi: "3.0.3",
      info: { title: "Long description", version: "1.0.0" },
      paths: {
        "/user": {
          get: {
            description: longDescription,
            responses: { "200": { description: "OK" } },
          },
        },
      },
    };

    const compacted = compactGitHubSpec(raw, "dotcom");
    const getOp = (compacted.paths["/user"] as Record<string, unknown>).get as {
      description: string;
    };

    expect(getOp.description.length).toBeLessThanOrEqual(400);
    expect(getOp.description.endsWith("...")).toBe(true);
    const prefix = getOp.description.slice(0, -3);
    expect(longDescription.startsWith(prefix)).toBe(true);
    expect(longDescription[prefix.length]).toBe(" ");
  });

  it("injects synthetic POST /graphql operation tagged GraphQL without duplicating existing tag", () => {
    const raw = createMockGitHubSpec();
    const compacted = compactGitHubSpec(raw, "dotcom");

    const graphqlPath = compacted.paths[GRAPHQL_PATH] as {
      post?: {
        tags?: string[];
        description?: string;
        requestBody?: { content?: Record<string, { schema?: { required?: string[] } }> };
      };
    };

    expect(graphqlPath?.post?.tags).toEqual([GRAPHQL_TAG]);
    expect(graphqlPath?.post?.description).toContain("Projects v2");
    expect(graphqlPath?.post?.requestBody?.content?.["application/json"]?.schema?.required).toEqual(
      ["query"],
    );

    const tags = compacted.tags as Array<{ name: string }>;
    expect(tags.filter((t) => t.name === GRAPHQL_TAG)).toHaveLength(1);

    const recompacted = compactGitHubSpec(compacted, "dotcom");
    const recompactedTags = recompacted.tags as Array<{ name: string }>;
    expect(recompactedTags.filter((t) => t.name === GRAPHQL_TAG)).toHaveLength(1);
    expect(countSpecOperations(compacted)).toBe(2);
    expect(countSpecSchemas(compacted)).toBe(2);
  });

  it("strips sunset paths before pruning orphaned schemas while keeping projectsV2", () => {
    const raw: OpenApiDocument = {
      openapi: "3.0.3",
      info: { title: "Sunset test", version: "1.0.0" },
      paths: {
        "/teams/{team_id}": {
          get: {
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/LegacyTeamOnly" },
                  },
                },
              },
            },
          },
        },
        "/projects/{project_id}": { get: { summary: "Classic project" } },
        "/repos/{owner}/{repo}/projects": { get: { summary: "Classic repo projects" } },
        "/repos/{owner}/{repo}/import": { put: { summary: "Source importer" } },
        "/authorizations": { get: { summary: "Legacy OAuth authorizations" } },
        "/applications/{client_id}/tokens/{access_token}": {
          delete: { summary: "Path-embedded token" },
        },
        "/orgs/{org}/projectsV2": {
          get: {
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/ProjectV2" },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          LegacyTeamOnly: { type: "object", properties: { id: { type: "integer" } } },
          ProjectV2: { type: "object", properties: { title: { type: "string" } } },
        },
      },
    };

    const compacted = compactGitHubSpec(raw, "dotcom");
    expect(Object.keys(compacted.paths)).toEqual(["/orgs/{org}/projectsV2", GRAPHQL_PATH]);
    expect(Object.keys(compacted.components?.schemas ?? {})).toEqual(["ProjectV2"]);
  });

  it("does not mutate the input OpenAPI document", () => {
    const raw = createMockGitHubSpec();
    const snapshot = JSON.stringify(raw);

    compactGitHubSpec(raw, "dotcom");

    expect(JSON.stringify(raw)).toBe(snapshot);
  });
});
