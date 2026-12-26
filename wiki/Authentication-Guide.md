# Authentication Guide

`@jatkeshave/github-codemode-mcp` authenticates with a user-supplied **GitHub Personal Access Token (PAT)** and keeps the token strictly on the host side of the sandbox boundary.

## Token Precedence & Format

`loadGitHubConfig()` in `src/github/config.ts` resolves the token in this order:

1. `GITHUB_TOKEN` (recommended; matches `gh` and GitHub Actions)
2. `GH_TOKEN`
3. `GITHUB_PAT`

The resolved token is sent as `Authorization: Bearer <PAT>`. **Fine-grained PATs** are recommended; **classic PATs** are also supported.

> **Note:** Creating the PAT and choosing its permissions is the user's responsibility. `github-codemode-mcp` does not mint or refresh GitHub App installation tokens.

Create a fine-grained PAT at <https://github.com/settings/personal-access-tokens>.

## Fine-grained token permissions

Grant only the permissions needed for your workflow:

| Area                                                   | Permission                             |
| ------------------------------------------------------ | -------------------------------------- |
| Read any repo data                                     | Metadata: read (always required)       |
| Files, commits, branches, releases, **release assets** | Contents: read / write                 |
| Issues, labels, milestones                             | Issues: read / write                   |
| Pull requests, reviews                                 | Pull requests: read / write            |
| Actions runs, logs, artifacts                          | Actions: read / write                  |
| Edit `.github/workflows/*`                             | Workflows: write                       |
| Repo settings, webhooks, deploy keys                   | Administration / Webhooks: write       |
| Discussions                                            | Discussions: read / write              |
| Projects v2 (GraphQL)                                  | Projects: read / write (org or user)   |
| Org members, teams                                     | Members: read / write (org permission) |

### Classic PAT Scopes

If you use a classic PAT instead of a fine-grained token, select the required scopes from:

- `repo`, `workflow`, `read:org`, `project`

## Missing-Permission Error Hints

When GitHub responds with `401`, `403`, or `404`, `GitHubApiError` inspects GitHub's `X-Accepted-GitHub-Permissions` and `X-Accepted-OAuth-Scopes` response headers and includes the missing permission name and a link back to the permission table.

## GitHub.com, Enterprise Cloud, and Enterprise Server (GHES)

`github-codemode-mcp` bundles three OpenAPI specifications selected with `--spec` or `GITHUB_SPEC`:

| Target                         | `--spec` | `GITHUB_API_URL`               | Host-Resolved Upload / GraphQL Origins                                     |
| ------------------------------ | -------- | ------------------------------ | -------------------------------------------------------------------------- |
| GitHub.com (default)           | `dotcom` | `https://api.github.com`       | `https://uploads.github.com`, `https://api.github.com/graphql`             |
| GitHub Enterprise Cloud (GHEC) | `ghec`   | `https://api.github.com`       | `https://uploads.github.com`, `https://api.github.com/graphql`             |
| GHEC with data residency       | `ghec`   | `https://api.<tenant>.ghe.com` | `https://uploads.<tenant>.ghe.com`, `https://api.<tenant>.ghe.com/graphql` |
| GitHub Enterprise Server       | `ghes`   | `https://<host>/api/v3`        | `https://<host>/api/uploads`, `https://<host>/api/graphql`                 |

If `--spec ghes` (or `GITHUB_SPEC=ghes`) is configured while `GITHUB_API_URL` is still `https://api.github.com`, the server prints a warning to `stderr`.

### Enterprise Server Example

```env
GITHUB_TOKEN=ghp_your_ghes_token
GITHUB_API_URL=https://github.example.com/api/v3
GITHUB_SPEC=ghes
GITHUB_FILES_DIR=/path/to/github-files
```

## API Version & Validation Rules

- **`GITHUB_API_VERSION`**: Defaults to `2022-11-28` (`YYYY-MM-DD`) and is sent as `X-GitHub-Api-Version`.
- **`GITHUB_API_URL`**: Validated with Zod — must use `https://` (`http://` is permitted **only** for `localhost` or `127.0.0.1` local test mocks) and must not include query parameters (`?`), hash fragments (`#`), or embedded `username:password@` credentials.
- **Token Hygiene**: Token values must not be empty or contain whitespace or newline characters (`\r` or `\n`).

## Local `.env` Development & Safe Fallback

For local development inside this repository:

```bash
cp .env.example .env
```

- `loadEnvIfPresent()` checks `existsSync(targetPath)` before calling Node's native `process.loadEnvFile(targetPath)`.
- When invoked via `npx` or `pnx` from any directory without a `.env` file, `loadEnvIfPresent()` returns `false` cleanly without throwing `ENOENT`.
- Existing `process.env` variables (such as MCP client `env` blocks) always take precedence over `.env`.
- `.env`, `.env.*` (except `.env.example`), and `.dev.vars` are gitignored, blocked by `.husky/pre-commit`, and omitted from npm tarballs.

## Verifying Credentials with `--doctor`

Run `--doctor` to test authentication against `GET /user` and inspect your environment:

```bash
pnpm run doctor
# or without cloning:
GITHUB_TOKEN="github_pat_..." \
npx -y @jatkeshave/github-codemode-mcp --doctor --files-dir /path/to/github-files
```

For GitHub Enterprise Server:

```bash
GITHUB_TOKEN="ghp_..." \
GITHUB_API_URL="https://github.example.com/api/v3" \
npx -y @jatkeshave/github-codemode-mcp --doctor --spec ghes --files-dir /path/to/github-files
```

`--doctor` reports:

- Resolved `API Origin`, `Uploads`, and `GraphQL` URLs
- Authenticated `@login`, token type (`fine-grained` vs `classic` via `X-OAuth-Scopes`), and token expiry (`github-authentication-token-expiration` header when present)
- Current core rate limit (`remaining/limit` and reset timestamp)
- `--files-dir` status (`enabled` or `disabled`)
- Active spec path, endpoint, and schema counts (including GHES version when `--spec ghes`)
- A direct link to the permission table and ready-to-paste client JSON snippets
