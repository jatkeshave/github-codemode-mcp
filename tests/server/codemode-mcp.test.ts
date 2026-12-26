import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openApiMcpServer } from "@cloudflare/codemode/mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NodeSandboxExecutor } from "../../src/executors/node-sandbox-executor.js";
import type { GitHubConfig } from "../../src/github/config.js";
import { createGitHubMcpServer } from "../../src/server/create-server.js";
import { GITHUB_CODEMODE_INSTRUCTIONS } from "../../src/server/instructions.js";
import type { OpenApiDocument } from "../../src/spec/spec-compactor.js";

const FIXTURE_SPEC: OpenApiDocument = {
  openapi: "3.0.3",
  info: { title: "Fixture GitHub REST API", version: "1.1.4" },
  tags: [{ name: "users" }, { name: "repos" }, { name: "GraphQL" }],
  paths: {
    "/user": {
      get: {
        summary: "Get the authenticated user",
        tags: ["users"],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/TreeNode" },
              },
            },
          },
        },
      },
    },
    "/repos/{owner}/{repo}/issues": {
      get: {
        summary: "List repository issues",
        tags: ["issues"],
      },
      post: {
        summary: "Create an issue",
        tags: ["issues"],
      },
    },
    "/repos/{owner}/{repo}/contents/{path}": {
      put: {
        summary: "Create or update file contents",
        tags: ["repos"],
      },
    },
    "/repos/{owner}/{repo}/releases/{release_id}/assets": {
      post: {
        summary: "Upload a release asset",
        tags: ["releases"],
      },
    },
    "/markdown": {
      post: {
        summary: "Render a Markdown document",
        tags: ["markdown"],
      },
    },
    "/graphql": {
      post: {
        summary: "Run a GitHub GraphQL API query or mutation",
        tags: ["GraphQL"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["query"],
                properties: {
                  query: { type: "string" },
                  variables: { type: "object" },
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      TreeNode: {
        type: "object",
        properties: {
          login: { type: "string" },
          parent: { $ref: "#/components/schemas/TreeNode" },
        },
      },
    },
  },
};

function createTestConfig(overrides: Partial<GitHubConfig> = {}): GitHubConfig {
  return {
    token: "github_pat_host_secret_value",
    apiUrl: "https://api.github.com",
    spec: "dotcom",
    apiVersion: "2022-11-28",
    readOnly: false,
    timeoutMs: 10_000,
    maxRetries: 1,
    version: "0.1.0",
    ...overrides,
  };
}

function extractTextContent(result: unknown): string {
  const record = result as { content?: Array<{ type?: string; text?: string }> };
  return (record.content ?? [])
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("\n");
}

describe("openApiMcpServer + NodeSandboxExecutor request field passthrough", () => {
  const closeables: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closeables.length > 0) {
      const closeFn = closeables.pop();
      if (closeFn) {
        await closeFn();
      }
    }
  });

  it("forwards saveTo, accept, and { $file } body unchanged from sandbox codemode.request() to host request callback", async () => {
    const receivedRequests: unknown[] = [];
    const requestSpy = vi.fn(async (options: unknown) => {
      receivedRequests.push(options);
      return { ok: true, echoed: options };
    });

    const server = openApiMcpServer({
      spec: FIXTURE_SPEC,
      executor: new NodeSandboxExecutor({ timeoutMs: 10_000 }),
      name: "github-codemode-mcp-passthrough-check",
      version: "0.1.0",
      request: async (options) => requestSpy(options),
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "passthrough-test-client", version: "1.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);
    closeables.push(async () => {
      await client.close();
      await server.close();
    });

    const result = await client.callTool({
      name: "execute",
      arguments: {
        code: `async () => {
          return await codemode.request({
            method: "POST",
            path: "/repos/acme/demo/releases/1/assets",
            query: { name: "app.zip" },
            contentType: "application/zip",
            body: { $file: "x" },
            accept: "application/vnd.github.raw",
            saveTo: "out/uploaded-echo.json",
          });
        }`,
      },
    });

    expect(result.isError).not.toBe(true);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(receivedRequests[0]).toEqual({
      method: "POST",
      path: "/repos/acme/demo/releases/1/assets",
      query: { name: "app.zip" },
      contentType: "application/zip",
      body: { $file: "x" },
      accept: "application/vnd.github.raw",
      saveTo: "out/uploaded-echo.json",
    });
  });
});

describe("createGitHubMcpServer", () => {
  const closeables: Array<() => Promise<void>> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    while (closeables.length > 0) {
      const closeFn = closeables.pop();
      if (closeFn) {
        await closeFn();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function connectClient(
    config: GitHubConfig,
    fetchImpl?: typeof fetch,
    specOverride: OpenApiDocument | null = FIXTURE_SPEC,
  ): Promise<Client> {
    const server = createGitHubMcpServer(
      config,
      new NodeSandboxExecutor({ timeoutMs: 10_000 }),
      fetchImpl,
      specOverride ?? undefined,
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "github-test-client", version: "1.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    closeables.push(async () => {
      await client.close();
      await server.close();
    });

    return client;
  }

  it("exports concise GitHub Code Mode instructions covering pagination, projection, sunset replacements, files, uploads, and GraphQL", () => {
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("per_page");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("page");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("*_url");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("!item.pull_request");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("Markdown");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("/orgs/{org}/teams/{team_slug}");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("/orgs/{org}/projectsV2");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain(
      "POST /repos/{owner}/{repo}/releases/{release_id}/assets",
    );
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("$file");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("$fileBase64");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("saveTo");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("accept");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("POST /graphql");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("Projects v2");
    expect(GITHUB_CODEMODE_INSTRUCTIONS).toContain("Discussions");
    expect(GITHUB_CODEMODE_INSTRUCTIONS.length).toBeLessThan(2000);
  });

  it("listTools() exposes search and execute tools with <= 1500 estimated tokens and scoped server name", async () => {
    const client = await connectClient(createTestConfig());
    expect(client.getServerVersion()?.name).toBe("@jatkeshave/github-codemode-mcp");

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(["search", "execute"]);
    const estimatedTokens = Math.ceil(JSON.stringify(tools).length / 4);
    expect(estimatedTokens).toBeLessThanOrEqual(1500);

    const executeTool = tools.find((tool) => tool.name === "execute");
    expect(executeTool?.description).toContain("POST /graphql");
    expect(executeTool?.description).toContain("$fileBase64");
    expect(executeTool?.description).toContain("*_url");
  });

  it("search tool inspects fixture operations and preserves circular $refs safely", async () => {
    const client = await connectClient(createTestConfig());
    const result = await client.callTool({
      name: "search",
      arguments: {
        code: `async () => {
          const spec = await codemode.spec();
          const graphqlOp = spec.paths["/graphql"]?.post;
          const treeSchema = spec.components?.schemas?.TreeNode;
          return {
            paths: Object.keys(spec.paths),
            hasGraphqlPost: Boolean(graphqlOp),
            graphqlTags: graphqlOp?.tags ?? [],
            hasCircularMarker: JSON.stringify(treeSchema).includes('"$circular"'),
          };
        }`,
      },
    });

    expect(result.isError).not.toBe(true);
    expect(JSON.parse(extractTextContent(result))).toEqual({
      paths: [
        "/user",
        "/repos/{owner}/{repo}/issues",
        "/repos/{owner}/{repo}/contents/{path}",
        "/repos/{owner}/{repo}/releases/{release_id}/assets",
        "/markdown",
        "/graphql",
      ],
      hasGraphqlPost: true,
      graphqlTags: ["GraphQL"],
      hasCircularMarker: true,
    });
  });

  it("execute chains REST and GraphQL calls in read-only mode without leaking GITHUB_TOKEN", async () => {
    vi.stubEnv("GITHUB_TOKEN", "host-secret-must-stay-out");
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/user") {
        return new Response(JSON.stringify({ login: "octocat" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.pathname === "/markdown" && init?.method === "POST") {
        return new Response("<p>Hello</p>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (url.pathname === "/graphql" && init?.method === "POST") {
        return new Response(JSON.stringify({ data: { viewer: { login: "octocat" } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    });

    const client = await connectClient(createTestConfig({ readOnly: true }), fetchMock);
    const result = await client.callTool({
      name: "execute",
      arguments: {
        code: `async () => {
          const me = await codemode.request({ method: "GET", path: "/user" });
          const html = await codemode.request({
            method: "POST",
            path: "/markdown",
            body: { text: "**Hello**" },
          });
          const gql = await codemode.request({
            method: "POST",
            path: "/graphql",
            body: { query: "query { viewer { login } }" },
          });
          return {
            envType: typeof process,
            login: me.login,
            html,
            viewer: gql.data.viewer.login,
          };
        }`,
      },
    });

    expect(result.isError).not.toBe(true);
    expect(JSON.parse(extractTextContent(result))).toEqual({
      envType: "undefined",
      login: "octocat",
      html: "<p>Hello</p>",
      viewer: "octocat",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const blockedMutation = await client.callTool({
      name: "execute",
      arguments: {
        code: `async () => {
          return await codemode.request({
            method: "POST",
            path: "/graphql",
            body: { query: "# read comment\\nmutation { deleteIssue(input: {}) { clientMutationId } }" },
          });
        }`,
      },
    });
    expect(blockedMutation.isError).toBe(true);
    expect(extractTextContent(blockedMutation)).toMatch(/read-only/i);

    const blockedRestWrite = await client.callTool({
      name: "execute",
      arguments: {
        code: `async () => {
          return await codemode.request({
            method: "POST",
            path: "/repos/acme/demo/issues",
            body: { title: "Should be blocked" },
          });
        }`,
      },
    });
    expect(blockedRestWrite.isError).toBe(true);
    expect(extractTextContent(blockedRestWrite)).toMatch(/read-only/i);
  });

  it("execute supports $file upload, nested $fileBase64, and saveTo + accept through files-dir", async () => {
    const filesDir = mkdtempSync(join(tmpdir(), "gh-server-files-"));
    tempDirs.push(filesDir);
    writeFileSync(join(filesDir, "app.zip"), Buffer.from("PK\x03\x04demo"));
    writeFileSync(join(filesDir, "readme.txt"), "hello-base64", "utf8");

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (
        url.href === "https://uploads.github.com/repos/acme/demo/releases/9/assets?name=app.zip"
      ) {
        return new Response(JSON.stringify({ id: 77, name: "app.zip" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.pathname === "/repos/acme/demo/contents/README.txt") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { content?: string };
        return new Response(JSON.stringify({ receivedContent: body.content }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.pathname === "/repos/acme/demo/releases/assets/77") {
        const headers = new Headers(init?.headers);
        expect(headers.get("accept")).toBe("application/octet-stream");
        return new Response(Buffer.from("downloaded-binary-bytes"), {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const client = await connectClient(createTestConfig({ filesDir }), fetchMock);
    const result = await client.callTool({
      name: "execute",
      arguments: {
        code: `async () => {
          const uploaded = await codemode.request({
            method: "POST",
            path: "/repos/acme/demo/releases/9/assets",
            query: { name: "app.zip" },
            contentType: "application/zip",
            body: { $file: "app.zip" },
          });
          const updated = await codemode.request({
            method: "PUT",
            path: "/repos/acme/demo/contents/README.txt",
            body: { message: "update", content: { $fileBase64: "readme.txt" } },
          });
          const downloaded = await codemode.request({
            method: "GET",
            path: "/repos/acme/demo/releases/assets/77",
            accept: "application/octet-stream",
            saveTo: "out/asset.bin",
          });
          return { uploaded, updated, downloaded };
        }`,
      },
    });

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(extractTextContent(result)) as {
      uploaded: { id: number; name: string };
      updated: { receivedContent: string };
      downloaded: { savedTo: string; bytes: number; contentType: string };
    };
    expect(parsed.uploaded).toEqual({ id: 77, name: "app.zip" });
    expect(parsed.updated.receivedContent).toBe(Buffer.from("hello-base64").toString("base64"));
    expect(parsed.downloaded).toEqual({
      savedTo: "out/asset.bin",
      bytes: "downloaded-binary-bytes".length,
      contentType: "application/octet-stream",
    });
    expect(readFileSync(join(filesDir, "out/asset.bin"), "utf8")).toBe("downloaded-binary-bytes");
  });

  it("search finds synthetic POST /graphql and REST operations in the bundled dotcom spec", async () => {
    const client = await connectClient(createTestConfig({ spec: "dotcom" }), undefined, null);
    const result = await client.callTool({
      name: "search",
      arguments: {
        code: `async () => {
          const spec = await codemode.spec();
          const graphqlMatches = [];
          for (const [path, methods] of Object.entries(spec.paths)) {
            for (const [method, op] of Object.entries(methods)) {
              if (path === "/graphql" || op?.tags?.includes("GraphQL")) {
                graphqlMatches.push({
                  method: method.toUpperCase(),
                  path,
                  summary: op?.summary ?? null,
                  tags: op?.tags ?? [],
                  hasQueryProp: Boolean(
                    op?.requestBody?.content?.["application/json"]?.schema?.properties?.query,
                  ),
                });
              }
            }
          }
          return {
            totalPaths: Object.keys(spec.paths).length,
            hasUserGet: Boolean(spec.paths["/user"]?.get),
            hasReleaseAssetUpload: Boolean(
              spec.paths["/repos/{owner}/{repo}/releases/{release_id}/assets"]?.post,
            ),
            graphqlMatches,
          };
        }`,
      },
    });

    expect(result.isError).not.toBe(true);
    const parsed = JSON.parse(extractTextContent(result)) as {
      totalPaths: number;
      hasUserGet: boolean;
      hasReleaseAssetUpload: boolean;
      graphqlMatches: Array<{
        method: string;
        path: string;
        summary: string | null;
        tags: string[];
        hasQueryProp: boolean;
      }>;
    };

    expect(parsed.totalPaths).toBeGreaterThan(800);
    expect(parsed.hasUserGet).toBe(true);
    expect(parsed.hasReleaseAssetUpload).toBe(true);
    expect(parsed.graphqlMatches).toEqual([
      {
        method: "POST",
        path: "/graphql",
        summary: expect.any(String),
        tags: ["GraphQL"],
        hasQueryProp: true,
      },
    ]);
  });
});
