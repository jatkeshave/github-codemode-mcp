/**
 * Concise Code Mode instructions embedded in the MCP `execute` tool description.
 */
export const GITHUB_CODEMODE_INSTRUCTIONS = [
  "GitHub API:",
  "- Paths: relative only; paginate lists with `query: { per_page: 100, page }`.",
  "- Projection: strip 25+ `*_url` fields and nested `user`/`repo` bloat inside `execute`. Filter `!item.pull_request` on `/issues`.",
  "- Markdown: native GFM Markdown strings in issue, PR, and release bodies.",
  "- Sunset: use `/orgs/{org}/teams/{team_slug}`, `POST /graphql` (`projectsV2`), or `/orgs/{org}/projectsV2` (not `/teams/{id}`, Classic `/projects`, `/import`, `/authorizations`, `?access_token=`).",
  "- Uploads: `POST /repos/{owner}/{repo}/releases/{release_id}/assets` needs `query: { name }`, `contentType`, and `body: { $file }` or bytes.",
  "- Files (`--files-dir`): `$file` (raw), `$fileBase64` (JSON), `saveTo` (disk), allowlisted `accept`.",
  "- GraphQL: `POST /graphql` `{ query, variables }` for Projects v2 and Discussions. Read-only blocks `mutation`/`subscription`.",
].join("\n");
