/**
 * Server-resolved GitHub origins. Sandbox code never chooses these hosts.
 */
export interface GitHubOrigins {
  /** REST API base, e.g. `https://api.github.com` or `https://<host>/api/v3`. */
  api: URL;
  /** Release asset upload base, e.g. `https://uploads.github.com` or `https://<host>/api/uploads`. */
  uploads: URL;
  /** Full GraphQL endpoint, e.g. `https://api.github.com/graphql` or `https://<host>/api/graphql`. */
  graphql: URL;
}

/**
 * Builds the HTTP `Authorization` header for a Personal Access Token.
 */
export function buildAuthHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function trimTrailingSlashes(pathname: string): string {
  return pathname.replace(/\/+$/, "");
}

function resolveGhesOrigins(api: URL, basePath: string): GitHubOrigins {
  const prefix = basePath.slice(0, -"/v3".length);
  return {
    api,
    uploads: new URL(`${api.origin}${prefix}/uploads`),
    graphql: new URL(`${api.origin}${prefix}/graphql`),
  };
}

function resolveApiSubdomainOrigins(api: URL): GitHubOrigins {
  const uploadsHost = `uploads.${api.host.slice("api.".length)}`;
  return {
    api,
    uploads: new URL(`${api.protocol}//${uploadsHost}`),
    graphql: new URL(`${api.origin}/graphql`),
  };
}

/**
 * Resolves the REST, uploads, and GraphQL origins from `GITHUB_API_URL`.
 * - `https://api.github.com` (and `https://api.<tenant>.ghe.com`) → `uploads.` subdomain, `/graphql`.
 * - GHES `https://<host>/api/v3` → `https://<host>/api/uploads`, `https://<host>/api/graphql`.
 * - Any other base (for example a local test server) → same base for uploads, `<base>/graphql`.
 */
export function resolveOrigins(apiUrl: string): GitHubOrigins {
  const parsed = new URL(apiUrl);
  const basePath = trimTrailingSlashes(parsed.pathname);
  const api = new URL(`${parsed.origin}${basePath}`);

  if (basePath.endsWith("/api/v3")) {
    return resolveGhesOrigins(api, basePath);
  }
  if (basePath === "" && parsed.hostname.startsWith("api.")) {
    return resolveApiSubdomainOrigins(api);
  }
  return {
    api,
    uploads: new URL(api.href),
    graphql: new URL(`${parsed.origin}${basePath}/graphql`),
  };
}
