import { matchSunsetRestPath } from "../github/sunset-endpoints.js";

export type OpenApiDocument = Record<string, unknown> & {
  openapi: string;
  paths: Record<string, unknown>;
  components?: {
    schemas?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

export const HTTP_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);

export const GRAPHQL_PATH = "/graphql";
export const GRAPHQL_TAG = "GraphQL";

const MAX_DESCRIPTION_LENGTH = 400;
const LOCAL_COMPONENT_REF_RE = /^#\/components\/([^/]+)\/([^/]+)(\/.*)?$/;

/** Keys removed anywhere in the document (unless they are literal names, see below). */
const STRIPPED_KEYS = new Set(["example", "examples", "servers", "webhooks", "x-webhooks"]);

/**
 * Parents whose child keys are literal names (schema properties, header names, component
 * names, paths, media types, status codes) and must never be treated as OpenAPI keywords.
 */
const LITERAL_NAME_PARENTS = new Set([
  "properties",
  "patternProperties",
  "headers",
  "schemas",
  "parameters",
  "responses",
  "requestBodies",
  "securitySchemes",
  "links",
  "callbacks",
  "content",
  "paths",
]);

/** Component sections referenced by name instead of `$ref`; never pruned. */
const UNPRUNABLE_SECTIONS = new Set(["securitySchemes"]);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findWordBoundary(text: string, limit: number): number {
  const minBoundary = Math.floor(limit * 0.25);
  for (let i = Math.min(limit, text.length - 1); i >= minBoundary; i -= 1) {
    const ch = text[i];
    if (ch !== undefined && /\s/.test(ch)) {
      return i;
    }
  }
  return -1;
}

/**
 * Truncate prose descriptions cleanly at a word boundary without exceeding maxLength.
 */
export function truncateDescription(text: string, maxLength = MAX_DESCRIPTION_LENGTH): string {
  if (text.length <= maxLength) {
    return text;
  }
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }

  const suffix = "...";
  const limit = Math.max(1, maxLength - suffix.length);
  const breakIndex = findWordBoundary(trimmed, limit);
  const cutoff = breakIndex > 0 ? breakIndex : limit;
  const head = trimmed.slice(0, cutoff).trimEnd();
  const safeHead = head.length > 0 ? head : trimmed.slice(0, limit);
  return `${safeHead}${suffix}`;
}

function shouldStripKey(key: string, parentKey?: string): boolean {
  if (parentKey !== undefined && LITERAL_NAME_PARENTS.has(parentKey)) {
    return false;
  }
  return STRIPPED_KEYS.has(key) || key.startsWith("x-github") || key.startsWith("x-octokit");
}

function transformNode(value: unknown, parentKey?: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => transformNode(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (shouldStripKey(key, parentKey)) {
      continue;
    }
    const isProse = key === "description" && typeof child === "string";
    out[key] = isProse ? truncateDescription(child) : transformNode(child, key);
  }
  return out;
}

function decodePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function componentKeyFromRef(ref: string): string | undefined {
  const match = LOCAL_COMPONENT_REF_RE.exec(ref);
  if (!match?.[1] || !match[2]) {
    return undefined;
  }
  return `${match[1]}/${decodePointerToken(match[2])}`;
}

function collectComponentRefs(node: unknown, into: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectComponentRefs(item, into);
    }
    return;
  }
  if (!isPlainRecord(node)) {
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    const componentKey =
      key === "$ref" && typeof child === "string" ? componentKeyFromRef(child) : undefined;
    if (componentKey !== undefined) {
      into.add(componentKey);
    }
    collectComponentRefs(child, into);
  }
}

function lookupComponent(components: Record<string, unknown>, componentKey: string): unknown {
  const slash = componentKey.indexOf("/");
  const section = components[componentKey.slice(0, slash)];
  const name = componentKey.slice(slash + 1);
  return isPlainRecord(section) && Object.hasOwn(section, name) ? section[name] : undefined;
}

function findReachableComponents(
  roots: Set<string>,
  components: Record<string, unknown>,
): Set<string> {
  const reachable = new Set(roots);
  const queue = [...roots];
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    const found = new Set<string>();
    collectComponentRefs(lookupComponent(components, key), found);
    for (const next of found) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }
  return reachable;
}

function filterSection(
  section: string,
  entries: Record<string, unknown>,
  reachable: Set<string>,
): Record<string, unknown> {
  if (UNPRUNABLE_SECTIONS.has(section)) {
    return entries;
  }
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(entries)) {
    if (reachable.has(`${section}/${name}`)) {
      kept[name] = value;
    }
  }
  return kept;
}

/**
 * Remove components that no path, tag, or other reachable component references.
 * GitHub ships hundreds of webhook payload schemas that only `x-webhooks` uses.
 */
export function pruneUnusedComponents(doc: OpenApiDocument): OpenApiDocument {
  const { components, ...rest } = doc;
  if (!isPlainRecord(components)) {
    return doc;
  }

  const roots = new Set<string>();
  collectComponentRefs(rest, roots);
  const reachable = findReachableComponents(roots, components);

  const pruned: Record<string, unknown> = {};
  for (const [section, entries] of Object.entries(components)) {
    pruned[section] = isPlainRecord(entries) ? filterSection(section, entries, reachable) : entries;
  }
  return { ...rest, components: pruned } as OpenApiDocument;
}

function buildGraphqlRequestSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["query"],
    properties: {
      query: {
        type: "string",
        description:
          "GraphQL document, e.g. `query { viewer { login } }`. Read-only mode blocks mutations and subscriptions.",
      },
      variables: {
        type: "object",
        additionalProperties: true,
        description: "Values for the variables declared in `query`.",
      },
      operationName: {
        type: "string",
        description: "Operation to run when `query` contains several operations.",
      },
    },
  };
}

function buildGraphqlResponseSchema(): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      data: { type: "object", nullable: true, additionalProperties: true },
      errors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            message: { type: "string" },
            type: { type: "string" },
            path: { type: "array", items: {} },
          },
        },
      },
    },
  };
}

/**
 * Build the synthetic `POST /graphql` passthrough operation (Projects v2, Discussions).
 */
export function buildGraphqlOperation(): Record<string, unknown> {
  return {
    tags: [GRAPHQL_TAG],
    operationId: "graphql/query",
    summary: "Run a GitHub GraphQL API query or mutation",
    description:
      "GraphQL passthrough. Use it for Projects v2 and Discussions, which have no REST API, or to fetch nested data in one call. Send `{ query, variables }`. The server routes the call to the GraphQL endpoint (github.com or GHES). No GraphQL schema is bundled: see https://docs.github.com/en/graphql/reference. A response with a non-empty `errors` array is raised as an error.",
    externalDocs: {
      description: "GitHub GraphQL API documentation",
      url: "https://docs.github.com/en/graphql",
    },
    requestBody: {
      required: true,
      content: { "application/json": { schema: buildGraphqlRequestSchema() } },
    },
    responses: {
      "200": {
        description: "GraphQL response with `data` (and `errors` when the query partly failed).",
        content: { "application/json": { schema: buildGraphqlResponseSchema() } },
      },
    },
  };
}

function withGraphqlTag(tags: unknown): unknown[] {
  const list = Array.isArray(tags) ? tags : [];
  const present = list.some((tag) => isPlainRecord(tag) && tag.name === GRAPHQL_TAG);
  if (present) {
    return list;
  }
  return [
    ...list,
    {
      name: GRAPHQL_TAG,
      description: "GraphQL passthrough for data that REST does not expose (Projects v2, etc.).",
    },
  ];
}

/**
 * Add the synthetic `POST /graphql` operation and its `GraphQL` tag to a spec.
 */
export function injectGraphqlOperation(doc: OpenApiDocument): OpenApiDocument {
  const existing = doc.paths[GRAPHQL_PATH];
  const pathItem = isPlainRecord(existing) ? existing : {};
  return {
    ...doc,
    tags: withGraphqlTag(doc.tags),
    paths: { ...doc.paths, [GRAPHQL_PATH]: { ...pathItem, post: buildGraphqlOperation() } },
  };
}

function filterSunsetPaths(paths: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [path, item] of Object.entries(paths)) {
    if (matchSunsetRestPath(path) !== undefined) {
      continue;
    }
    kept[path] = item;
  }
  return kept;
}

/**
 * Compact a GitHub REST OpenAPI 3.x description: strip examples, `x-github*` and `x-octokit*`
 * metadata, sunset endpoints, webhooks and `servers` overrides (routing is the host requester's
 * job), truncate long descriptions, prune unused components, and inject the `POST /graphql`
 * operation. Local `$ref`s are kept unexpanded so lazy resolvers handle circular schemas safely.
 */
export function compactGitHubSpec(raw: OpenApiDocument, specId = "github"): OpenApiDocument {
  const transformed = transformNode(raw);
  if (!isPlainRecord(transformed)) {
    throw new TypeError(`Invalid OpenAPI document for spec "${specId}"`);
  }
  const rawPaths = isPlainRecord(transformed.paths) ? transformed.paths : {};
  const normalized = {
    ...transformed,
    openapi: typeof transformed.openapi === "string" ? transformed.openapi : "3.0.3",
    paths: filterSunsetPaths(rawPaths),
  } as OpenApiDocument;
  return injectGraphqlOperation(pruneUnusedComponents(normalized));
}

/**
 * Count total HTTP operations defined across all paths in an OpenAPI document.
 */
export function countSpecOperations(doc: OpenApiDocument): number {
  let count = 0;
  for (const pathItem of Object.values(doc.paths)) {
    if (!isPlainRecord(pathItem)) {
      continue;
    }
    for (const method of Object.keys(pathItem)) {
      if (HTTP_METHODS.has(method.toLowerCase())) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Count component schemas in an OpenAPI document.
 */
export function countSpecSchemas(doc: OpenApiDocument): number {
  const schemas = doc.components?.schemas;
  return isPlainRecord(schemas) ? Object.keys(schemas).length : 0;
}
