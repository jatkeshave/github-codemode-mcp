/**
 * Concise Code Mode instructions embedded in the MCP `execute` tool description.
 */
export const GITHUB_CODEMODE_INSTRUCTIONS = [
  "GitHub REST & GraphQL API Guidelines:",
  "- Paths & Pagination: Pass relative paths only (`/repos/{owner}/{repo}/...`, `/user`, `/graphql`). Paginate list endpoints with `query: { per_page: 100, page }`.",
  "- Response Size & Markdown: Project/filter fields in sandbox code before returning to stay within response budgets. Issue, PR, and release bodies accept GitHub-Flavored Markdown.",
  '- Release Asset Uploads: `POST /repos/{owner}/{repo}/releases/{release_id}/assets` routes to the uploads host automatically; pass `query: { name: "file.zip" }`, `contentType`, and `body: { $file: "path" }` or raw bytes.',
  '- Local Files (`--files-dir`): When configured, `body: { $file: "path" }` sends raw file bytes, `{ $fileBase64: "path" }` anywhere inside a JSON body expands to base64 (e.g., `PUT /repos/{owner}/{repo}/contents/{path}`), `saveTo: "path"` writes response bytes to disk, and `accept` selects an allowed media type (e.g., `application/vnd.github.raw` or `application/octet-stream`).',
  "- GraphQL Passthrough: Use `POST /graphql` with `{ query, variables }` for Projects v2, Discussions, or nested queries. Read-only mode allows GraphQL queries and blocks mutations and subscriptions.",
].join("\n");
