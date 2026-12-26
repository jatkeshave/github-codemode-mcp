# Security and Sandboxing

Running arbitrary LLM-generated JavaScript against a GitHub API token introduces four primary risks: token exfiltration, arbitrary outbound network calls (SSRF), unauthorized local filesystem access, and unintended write mutations. `@jatkeshave/github-codemode-mcp` isolates all four layers and blocks sunset GitHub endpoints.

## 1. Zero-Secret Code Execution Sandbox

### Local CLI (`NodeSandboxExecutor`)

`src/executors/node-sandbox-executor.ts` and `src/executors/sandbox-runner.ts` execute untrusted scripts in a dedicated Node.js subprocess:

- **Node.js 22+ Permission Model**: Spawned with `--permission`, minimal `--allow-fs-read` limited only to loading the runner itself, and **zero** filesystem write, child-process, or worker-thread permissions.
- **Empty Environment (`env: {}`)**: Host variables (`GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_PAT`, `HOME`, etc.) are stripped before child creation.
- **Network APIs Removed**: `globalThis.fetch` and `globalThis.WebSocket` are deleted inside the runner.
- **Isolated `vm.createContext` Compartment**: Guest code sees only standard JavaScript built-ins, captured `console` (`log`/`warn`/`error`), and IPC-proxied provider callables (`codemode.*`). `process`, `require`, `import()`, `fs`, `net`, and `http` are absent.
- **Resource & Timeout Bounds**: Enforces `--max-old-space-size` and terminates runaway loops (such as `while (true) {}`) via `SIGKILL` after `timeoutMs` (default `30_000` ms).

### Cloudflare Workers (`DynamicWorkerExecutor`)

When deployed via `src/worker.ts`, `@cloudflare/codemode`'s `DynamicWorkerExecutor` runs untrusted code in an ephemeral V8 isolate with `globalOutbound: null`, preventing direct network connections from isolate code.

## 2. Host-Chosen Origins & SSRF Path Locking

Sandbox code can only pass relative paths to `codemode.request({ path })`. The host requester (`src/github/client.ts`) chooses every target origin from `GITHUB_API_URL` (`resolveOrigins` in `src/github/auth.ts`):

- **Path Validation**: Rejects empty strings, ASCII control characters, `#`, backslashes (`\`), `%5c`, scheme-qualified URLs (`http://`, `https://`, `file://`), protocol-relative URLs (`//`), and `.` or `..` traversal segments (even when percent-encoded).
- **Upload Origin Routing**: Only `POST /repos/{owner}/{repo}/releases/{release_id}/assets` (with `query.name`) routes to `https://uploads.github.com` (or `https://<host>/api/uploads` on GHES; `https://uploads.<tenant>.ghe.com` on GHEC data residency). No other path can reach the uploads host.
- **GraphQL Origin Routing**: Only `POST /graphql` routes to `https://api.github.com/graphql` (or `https://<host>/api/graphql` on GHES).
- **`accept` Header Allowlist**: Only documented GitHub media types (`application/vnd.github+json`, `application/vnd.github.raw`, `application/vnd.github.raw+json`, `application/vnd.github.html+json`, `application/vnd.github.diff`, `application/vnd.github.patch`, `application/vnd.github.sha`, `application/octet-stream`) are accepted.

## 3. Safe Redirect Rules

GitHub endpoints for Actions logs, Actions artifacts, release asset downloads, and repository zipballs/tarballs respond with `302` redirects to external blob/CDN hosts.

- The host requester calls `fetch(..., { redirect: "manual" })` and follows `301`, `302`, `303`, `307`, and `308` responses itself.
- Redirects are limited to **at most 3 hops**.
- Cross-origin redirects must use **`https:`** (`http:` redirects to another origin are rejected).
- **The `Authorization` header is never sent to a cross-origin redirect host**, preventing your GitHub PAT from leaking to storage providers.

## 4. Files Folder Lock (`--files-dir` / `GITHUB_FILES_DIR`)

File helpers (`$file`, `$fileBase64`, `saveTo`) are opt-in and disabled unless `--files-dir` / `GITHUB_FILES_DIR` is configured (and are always disabled on Cloudflare Workers):

- The configured root must exist and be a directory, resolved via `realpathSync`.
- `resolveInFilesDir()` in `src/files/files-dir.ts` rejects empty paths, NUL bytes (`\0`), absolute paths, `..` parent traversal segments, and **symlinks whose resolved `realpath` escapes the configured folder**.
- Parent directories are created only inside the verified root when writing `saveTo` responses.
- `$file` and `$fileBase64` enforce a **100 MB** file size cap by default.

## 5. Read-Only Guard (`--read-only` / `GITHUB_READ_ONLY=true`)

When read-only mode is enabled:

- `GET` and `HEAD` requests are allowed.
- `PUT`, `PATCH`, `DELETE`, and mutating `POST` requests are rejected before network I/O.
- Safe non-mutating `POST` endpoints are allowlisted:
  - `/markdown`
  - `/markdown/raw`
  - `/graphql`, **only when the GraphQL document contains no `mutation` or `subscription` operations**
- `isGraphQLReadOnlyQuery()` strips GraphQL `#` comments and single-line (`"..."`) / block (`"""..."""`) string literals before parsing top-level operation keywords, so a `mutation` or `subscription` hidden after comments or tricked inside strings cannot bypass read-only mode.

## 6. Sunset Endpoint Guard

`src/github/sunset-endpoints.ts` rejects removed or sunset GitHub REST endpoints before any outbound HTTP request runs and points agents at supported replacements:

- **Legacy Teams (`/teams/{id}`)**: use `/orgs/{org}/teams/{team_slug}...`
- **Classic Projects v1** (`/projects`, `/orgs/{org}/projects`, `/repos/{owner}/{repo}/projects`, `/users/{user}/projects`, `/user/projects`): use `POST /graphql` (`projectsV2`) or `/orgs/{org}/projectsV2`
- **Source Importer (`/repos/{owner}/{repo}/import`)**: use `git push` or GitHub Enterprise Importer
- **OAuth Authorizations & Grants** (`/authorizations`, `/applications/grants`, path-embedded token/grant URLs): use fine-grained PATs, GitHub App web flow, or body-based `/applications/{client_id}/token`
- **Query-string `?access_token=`**: blocked because authentication uses the `Authorization` header

## 7. `stdio` Transport Purity & Package Hygiene

- **Stdout Guard**: MCP `stdio` frames travel over `stdout`; all server logs, deprecation/spec mismatch warnings, and errors write exclusively to `stderr`.
- **Tarball Allowlist**: `package.json#files` (`["dist", "server.json", "README.md", "LICENSE"]`) guarantees local `.env` or `.dev.vars` files are never packed into npm releases (`scripts/smoke-pack.ts` asserts `.env` absence on every CI run).
- **Pre-Commit Hook**: `.husky/pre-commit` aborts any commit with staged `.env`, `.env.*` (other than `.env.example`), `.dev.vars`, or `.npmrc` files.
