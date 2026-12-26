# `@jatkeshave/github-codemode-mcp`

[![CI](https://github.com/jatkeshave/github-codemode-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jatkeshave/github-codemode-mcp/actions/workflows/ci.yml)
[![Security](https://github.com/jatkeshave/github-codemode-mcp/actions/workflows/security.yml/badge.svg)](https://github.com/jatkeshave/github-codemode-mcp/actions/workflows/security.yml)
[![npm version](https://img.shields.io/npm/v/%40jatkeshave%2Fgithub-codemode-mcp)](https://www.npmjs.com/package/@jatkeshave/github-codemode-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Complete GitHub REST OpenAPI 3.0 + GraphQL passthrough MCP server powered by Cloudflare Code Mode (`@cloudflare/codemode`), with local file upload and download helpers.**

Instead of exposing a partial subset of tools or flooding your LLM context window with over a thousand individual MCP tool schemas, `@jatkeshave/github-codemode-mcp` exposes **1,272 GitHub.com operations across 838 paths** (plus GraphQL passthrough for Projects v2 and Discussions) behind just **two progressive-discovery tools** (`search` and `execute`, **1,416 estimated tokens** total). Through an opt-in `--files-dir` folder, AI agents can upload release assets, update repository files from local files, and save downloaded assets or workflow logs to disk.

---

## Why Code Mode?

| Metric                  | Traditional GitHub MCP Servers      | `@jatkeshave/github-codemode-mcp` (Code Mode)                                     |
| ----------------------- | ----------------------------------- | --------------------------------------------------------------------------------- |
| Exposed MCP tools       | Partial subset or 1,000+ schemas    | **2 tools** (`search`, `execute`)                                                 |
| Context window overhead | ~18k to ~70k+ tokens (toolsets)     | **1,416 tokens** upfront (`tools/list`, 5,663 chars)                              |
| File uploads/downloads  | Often missing (e.g. release assets) | **`$file`, `$fileBase64`, `saveTo`, `accept`** locked inside `--files-dir`        |
| Multi-step workflows    | Multiple LLM round-trips per call   | **Single `execute` script** (paginate PRs -> summarize, create release -> upload) |
| GraphQL support         | Separate toolset or missing         | **Synthetic `POST /graphql`** passthrough (Projects v2, Discussions)              |
| Token & host safety     | Often coupled to server runtime     | **Zero-secret sandbox** (`env: {}`, host-chosen origins, no auth on redirects)    |

---

## Complete GitHub REST OAS3 + GraphQL Coverage

Bundled and compacted from [`github/rest-api-description`](https://github.com/github/rest-api-description) (`specs/manifest.json`), with a synthetic `POST /graphql` operation (tag `GraphQL`) injected into each spec:

| Spec ID  | Target                            | Paths | Endpoints | Schemas | Compacted Size | File                     |
| -------- | --------------------------------- | ----- | --------- | ------- | -------------- | ------------------------ |
| `dotcom` | GitHub.com (default)              | 838   | 1,272     | 664     | 2.96 MiB       | `github-dotcom.min.json` |
| `ghec`   | GitHub Enterprise Cloud           | 1,021 | 1,570     | 765     | 3.50 MiB       | `github-ghec.min.json`   |
| `ghes`   | GitHub Enterprise Server (`3.23`) | 720   | 1,110     | 627     | 2.01 MiB       | `github-ghes.min.json`   |

Only **one** spec is loaded at startup (`--spec dotcom|ghec|ghes` or `GITHUB_SPEC`, defaulting to `dotcom`) because they represent alternatives of the same GitHub API. Sunset endpoints, `x-octokit*` vendor extensions, unused webhook schemas (`x-webhooks`), examples, and `servers` overrides are stripped while local `$ref` pointers stay intact for `@cloudflare/codemode`.

---

## Quick Start (`npx` & `pnx`)

Requires **Node.js `>=22.0.0`** (for Node.js `--permission` sandbox isolation and native `.env` loading). Zero native C++ build scripts are required at runtime, so `npx` and `pnx` run without build prompts.

```bash
# Run with npx
npx -y @jatkeshave/github-codemode-mcp --help

# Run with pnpm v12 pnx (or pnpm dlx)
pnx @jatkeshave/github-codemode-mcp --help
```

### Verify GitHub Connectivity (`--doctor`)

Run `--doctor` with your Personal Access Token to test `GET /user`, check token type/expiry and rate limit, verify `--files-dir`, inspect spec counts, and print client configuration snippets:

```bash
mkdir -p ./github-files
GITHUB_TOKEN="github_pat_your_token" \
npx -y @jatkeshave/github-codemode-mcp --doctor --files-dir ./github-files
```

With `pnx`:

```bash
GITHUB_TOKEN="github_pat_your_token" \
pnx @jatkeshave/github-codemode-mcp --doctor --files-dir ./github-files
```

---

## Authentication & Permissions

`github-codemode-mcp` uses a **Personal Access Token (PAT)** supplied by the user in `GITHUB_TOKEN` (`GH_TOKEN` and `GITHUB_PAT` are accepted as fallbacks), sent as `Authorization: Bearer <PAT>`. A **fine-grained PAT** is recommended; **classic PATs** are also supported. Creating the PAT and choosing its permissions is the user's responsibility—the server does not mint or refresh GitHub App tokens.

Create a fine-grained PAT at <https://github.com/settings/personal-access-tokens>. On `401`, `403`, or `404` responses, errors inspect `X-Accepted-GitHub-Permissions` and `X-Accepted-OAuth-Scopes` headers to name the missing permission and point here.

### Fine-grained token permissions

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

- **Classic PAT scopes:** `repo`, `workflow`, `read:org`, `project`

---

## Local Files Folder (`--files-dir`)

Pass `--files-dir <dir>` (or set `GITHUB_FILES_DIR=<dir>`) to enable file-system helpers inside sandbox `execute` scripts. The directory must already exist, and every path is locked inside it (absolute paths, `..`, NUL bytes, and escaping symlinks are rejected; 100 MB cap per upload):

| Helper                                 | Use                                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `body: { $file: "dist/app.zip" }`      | Whole body = raw file bytes (release asset upload)                                                        |
| `{ $fileBase64: "src/a.png" }`         | Anywhere inside a JSON body; replaced with base64 (`PUT /repos/{o}/{r}/contents/{path}`, Git blobs API)   |
| `saveTo: "out/run-123.zip"`            | Writes response bytes to disk (follows HTTPS redirects safely); returns `{ savedTo, bytes, contentType }` |
| `accept: "application/vnd.github.raw"` | Response media type from an allowlist (needed for raw file and release asset downloads)                   |

Without `--files-dir`, text files still work through the contents API with model-written base64, and binary responses return `{ contentType, bytes, note: "binary omitted; use saveTo with --files-dir" }`.

---

## GitHub Enterprise Server (GHES) Setup

Point `GITHUB_API_URL` at your Enterprise Server `/api/v3` endpoint and pass `--spec ghes` (or `GITHUB_SPEC=ghes`). The host requester automatically maps uploads to `https://<host>/api/uploads` and GraphQL to `https://<host>/api/graphql`:

```bash
GITHUB_TOKEN="ghp_your_ghes_token" \
GITHUB_API_URL="https://github.example.com/api/v3" \
npx -y @jatkeshave/github-codemode-mcp --spec ghes --files-dir /path/to/github-files --doctor
```

> **Note:** Using `--spec ghes` while `GITHUB_API_URL` is still `https://api.github.com` emits a warning to `stderr`. For GitHub Enterprise Cloud (GHEC), pass `--spec ghec` (data-residency tenants on `https://api.<tenant>.ghe.com` resolve uploads to `https://uploads.<tenant>.ghe.com` and GraphQL to `/graphql`).

---

## CLI Flags & Environment Variables

### CLI Flags

| Flag                 | Default  | Description                                                                                          |
| -------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `--transport <mode>` | `stdio`  | Transport mode: `stdio` or `http` (`StreamableHTTPServerTransport` on `127.0.0.1:<port>/mcp`)        |
| `--port <number>`    | `3000`   | HTTP server port when `--transport http` is active                                                   |
| `--spec <id>`        | `dotcom` | Bundled GitHub OpenAPI spec to load (`dotcom`, `ghec`, or `ghes`)                                    |
| `--files-dir <dir>`  | unset    | Opt-in local folder for `$file`, `$fileBase64`, and `saveTo` helpers (must exist and be a directory) |
| `--read-only`        | `false`  | Block mutating methods while allowing `GET`, `HEAD`, `POST /markdown*`, and GraphQL queries          |
| `--env-file <path>`  | `.env`   | Load environment variables from a file if present (never throws if absent)                           |
| `--doctor`           | `false`  | Validate auth via `GET /user`, check token/rate limit/files-dir, report spec stats, and exit         |
| `--version`, `-v`    | —        | Print package version and exit                                                                       |
| `--help`, `-h`       | —        | Print CLI usage help and exit                                                                        |

### Environment Variables

| Variable             | Required | Default                  | Description                                                                                                       |
| -------------------- | -------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`       | Yes      | —                        | Personal Access Token (`GH_TOKEN` and `GITHUB_PAT` accepted as fallbacks)                                         |
| `GITHUB_API_URL`     | No       | `https://api.github.com` | Base API URL (`https://<host>/api/v3` for GHES; `http://` allowed only for `localhost` / `127.0.0.1`)             |
| `GITHUB_SPEC`        | No       | `dotcom`                 | Bundled spec to load: `dotcom`, `ghec`, or `ghes`                                                                 |
| `GITHUB_API_VERSION` | No       | `2022-11-28`             | Value sent in the `X-GitHub-Api-Version` header                                                                   |
| `GITHUB_READ_ONLY`   | No       | `false`                  | Set `true` or `1` to block writes while allowing safe read-only `POST` endpoints and GraphQL queries              |
| `GITHUB_FILES_DIR`   | No       | unset                    | Local directory path enabling `$file`, `$fileBase64`, and `saveTo` (disabled when unset)                          |
| `GITHUB_TIMEOUT_MS`  | No       | `30000`                  | Outbound GitHub HTTP timeout in milliseconds                                                                      |
| `GITHUB_MAX_RETRIES` | No       | `2`                      | Max retry attempts on `429`, `503`, and rate-limited `403` (`x-ratelimit-remaining: 0` / `retry-after`), cap 30 s |

---

## MCP Client Configuration

All clients can launch `github-codemode-mcp` via `npx` or `pnx`. Every snippet below includes `--files-dir` so agents can upload/download files cleanly (ensure the directory exists before launching, or drop `--files-dir` if you do not need local file helpers). Pass `--read-only` or `--spec ghes` in `args` as needed.

<details>
<summary><strong>Claude Desktop</strong> (<code>claude_desktop_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token",
        "GITHUB_SPEC": "dotcom",
        "GITHUB_READ_ONLY": "false"
      }
    }
  }
}
```

Or using `pnx` (`pnpm` v12):

```json
{
  "mcpServers": {
    "github": {
      "command": "pnx",
      "args": ["@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token"
      }
    }
  }
}
```

</details>

<details>
<summary><strong>Claude Code</strong> (<code>claude mcp add</code> or <code>.mcp.json</code>)</summary>

```bash
claude mcp add github \
  -e GITHUB_TOKEN="github_pat_your_token" \
  -- npx -y @jatkeshave/github-codemode-mcp --files-dir /path/to/github-files
```

With `pnx`:

```bash
claude mcp add github \
  -e GITHUB_TOKEN="github_pat_your_token" \
  -- pnx @jatkeshave/github-codemode-mcp --files-dir /path/to/github-files
```

</details>

<details>
<summary><strong>Cursor</strong> (<code>~/.cursor/mcp.json</code> or <code>.cursor/mcp.json</code>)</summary>

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token"
      }
    }
  }
}
```

</details>

<details>
<summary><strong>VS Code</strong> (<code>.vscode/mcp.json</code>)</summary>

```json
{
  "servers": {
    "github": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token"
      }
    }
  }
}
```

</details>

<details>
<summary><strong>Windsurf</strong> (<code>~/.codeium/windsurf/mcp_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token"
      }
    }
  }
}
```

</details>

<details>
<summary><strong>Antigravity</strong> (<code>~/.gemini/antigravity/mcp_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token",
        "GITHUB_SPEC": "dotcom",
        "GITHUB_READ_ONLY": "false"
      }
    }
  }
}
```

</details>

<details>
<summary><strong>GitHub Enterprise Server (GHES)</strong></summary>

```json
{
  "mcpServers": {
    "github-ghes": {
      "command": "npx",
      "args": [
        "-y",
        "@jatkeshave/github-codemode-mcp",
        "--spec",
        "ghes",
        "--files-dir",
        "/path/to/github-files"
      ],
      "env": {
        "GITHUB_TOKEN": "ghp_your_ghes_token",
        "GITHUB_API_URL": "https://github.example.com/api/v3"
      }
    }
  }
}
```

</details>

---

## Local Development Workflow

This repository uses **Vite 8 (Rolldown + `vite-plugin-dts`)** and **`pnpm` v12** with centralized `catalog:` pins in [`pnpm-workspace.yaml`](./pnpm-workspace.yaml).

```bash
# 1. Install dependencies with pnpm v12 (never use npm or yarn)
pnpm install

# 2. Copy the committed template into an untracked local .env file
cp .env.example .env

# 3. Fill in GITHUB_TOKEN (and optionally GITHUB_FILES_DIR) in .env, then verify
pnpm run doctor
```

> **Secret Hygiene:** `.env`, `.env.*` (except `.env.example`), `.dev.vars`, `.npmrc`, `.secrets`, and `.act-secrets` are ignored by `.gitignore`, rejected by `.husky/pre-commit` and `pnpm run check:secrets`, and excluded from published npm packages via `package.json#files`. Never commit `.env`.

### Scripts

```bash
pnpm run lint                       # Biome check
pnpm run typecheck                  # Strict TypeScript (node + worker configs)
pnpm test                           # Vitest unit + MCP InMemoryTransport integration suite
pnpm run build                      # Vite 8 Rolldown multi-entry build + dts + specs copy
pnpm run sync:spec                  # Sync latest dotcom, ghec, and newest ghes OAS3 specs into specs/
pnpm run test:pack -- --skip-build  # Pack .tgz, assert no .env inside, smoke-test npx & pnx
pnpm run validate:mcp               # Validate server.json against Official MCP Registry
pnpm run check:worker               # Wrangler dry-run bundle check (.cache/worker-dist)
pnpm run check:secrets              # Check tracked files for forbidden secrets (zero deps)
```

### Docker (GHCR)

Automated releases push multi-arch (`linux/amd64`, `linux/arm64`) images to `ghcr.io/jatkeshave/github-codemode-mcp` with build provenance attestations (`X.Y.Z`, `X.Y`, and `latest`). The `Dockerfile` pins `node:22-slim` and `ghcr.io/pnpm/pnpm:12` by digest (no Corepack), keeps `/app` read-only (`root:root`), and runs as non-root `USER node`:

```bash
docker run -i --rm \
  -e GITHUB_TOKEN="github_pat_your_token" \
  ghcr.io/jatkeshave/github-codemode-mcp:latest
```

### Releasing & Publishing

Releases are automated via `.github/workflows/release.yml` (**Release Please v5.0.4** + keyless OIDC inside `environment: release`). Merging Conventional Commits to `main` opens a release PR updating `package.json`, `CHANGELOG.md`, and `server.json`. Merging that PR tags `vX.Y.Z` and runs two parallel publishing jobs:

- **`publish-npm-mcp`**: Publishes `@jatkeshave/github-codemode-mcp` to npm via Trusted Publishing (`--provenance`, Node 24) and publishes `server.json` to the Official MCP Registry via `github-oidc` (with 6×15 s retries).
- **`publish-docker`**: Pushes the multi-arch image to `ghcr.io/jatkeshave/github-codemode-mcp` and attaches signed provenance via `actions/attest-build-provenance`.

See [docs/CI_CD.md](./docs/CI_CD.md) for the workflow diagram, `workflow_dispatch` tag recovery, local `act` testing, and troubleshooting.

**Manual emergency commands** (use only if automated publishing is unavailable):

```bash
pnpm run publish:npm         # Build with Vite 8 and publish package to npm (--access public)
pnpm run login:mcp github    # Authenticate with Official MCP Registry via GitHub device login
pnpm run publish:mcp         # Publish server.json to Official MCP Registry
pnpm run release             # Run full quality gate, test:pack, validate:mcp, npm publish, and publish:mcp
pnpm run wiki:push           # Mirror wiki/*.md to the GitHub Wiki repository
```

> **Note:** Manual publishing requires npm WebAuthn/2FA login and `pnpm run login:mcp github`. Before running `pnpm run wiki:push` or `sync-wiki.yml` for the first time, initialize the Wiki once at `https://github.com/jatkeshave/github-codemode-mcp/wiki` (**Create the first page** -> save).

---

## Cloudflare Workers Deployment

Deploy `github-codemode-mcp` remotely over Streamable HTTP (`/mcp`) using `src/worker.ts`, `wrangler.jsonc`, and `DynamicWorkerExecutor` (Workers Dynamic Loader binding). Note that `--files-dir` / `GITHUB_FILES_DIR` is not available in Cloudflare Workers.

```bash
# Local dev secrets (gitignored, never committed)
cat <<'EOF' > .dev.vars
GITHUB_TOKEN=github_pat_your_token
GITHUB_API_URL=https://api.github.com
EOF

pnpm exec wrangler dev

# Production deploy + Worker secrets
pnpm exec wrangler secret put GITHUB_TOKEN
pnpm exec wrangler deploy
```

See the [Cloudflare Workers Deployment wiki page](https://github.com/jatkeshave/github-codemode-mcp/wiki/Cloudflare-Workers-Deployment) for GHES configuration and Workers Paid plan requirements.

---

## Security & Architecture Highlights

- **Node 22+ `--permission` Sandbox (`NodeSandboxExecutor`)**: Untrusted Code Mode scripts execute in a child process with `env: {}`, restricted read-only FS scope, zero write/child-process/worker permissions, heap cap, `fetch`/`WebSocket` removed, and a fresh `vm.createContext` compartment killed via `SIGKILL` on timeout.
- **Host-Chosen Origins & SSRF Locking**: `createGitHubRequester` accepts relative paths only, rejects absolute URLs, `//`, backslashes, control characters, and `..` traversal, and routes REST, `uploads.github.com` (GHES `/api/uploads`), and `/graphql` (GHES `/api/graphql`) exclusively from `GITHUB_API_URL`.
- **Safe Redirects**: Download redirects (`301`/`302`/`303`/`307`/`308`) are followed manually by the host (HTTPS only, max 3 hops), and the `Authorization` header is **never** sent to cross-origin redirect hosts.
- **Files Folder Lock (`--files-dir`)**: `$file`, `$fileBase64`, and `saveTo` paths are verified inside the configured folder via `realpath` checks, rejecting absolute paths, `..`, NUL bytes, and escaping symlinks.
- **Safe Read-Only Mode (`--read-only` / `GITHUB_READ_ONLY=true`)**: Blocks all mutating methods while allowing `GET`, `HEAD`, `POST /markdown`, `POST /markdown/raw`, and `POST /graphql` queries (stripping comments and string literals before rejecting `mutation` or `subscription`).
- **Sunset Endpoint Guard (`src/github/sunset-endpoints.ts`)**: Blocks removed GitHub REST endpoints (`/teams/{id}`, Classic Projects `/projects`, `/repos/{o}/{r}/import`, `/authorizations`, `/applications/grants`, path-embedded token/grant URLs, and `?access_token=`) before outbound requests run and guides agents to supported replacements.
- **MCP `stdio` Purity**: All server logs and warnings write strictly to `stderr` so JSON-RPC frames on `stdout` stay uncorrupted.

---

## Live Benchmarks vs Official GitHub MCP Server

Measured live against a private fixture repository comparing **`@jatkeshave/github-codemode-mcp`** (`dotcom`, 2 tools) against **`ghcr.io/github/github-mcp-server:latest`** (`--toolsets=default,actions,labels`, 54 tools — see [docs/BENCHMARKS.md](./docs/BENCHMARKS.md) for full `P01`–`P18`, `W01`–`W14`, and methodology):

| Metric                             |              `@jatkeshave/github-codemode-mcp` |             Official (`default,actions,labels`) |         Official (`--toolsets=all`) |
| ---------------------------------- | ---------------------------------------------: | ----------------------------------------------: | ----------------------------------: |
| Upfront `tools/list`               |            **2 tools / 1,416 tok** (`5,663 B`) |             54 tools / 37,258 tok (`149,029 B`) | 97 tools / 70,841 tok (`283,361 B`) |
| Part 1 (`P01`–`P18`) pure I/O      |                     **2,462 tok** (593 ms med) |                      6,448 tok (**488 ms** med) |                                   — |
| Part 2 (`W01`–`W14`, 11 supported) | **11 calls / 595 ms med / 17,883 modeled tok** | 29 calls / 1,392 ms med / 1,091,100 modeled tok |                                   — |

> **Single-call latency trade-off:** On isolated single reads (`P01`–`P18`), the Node.js `--permission` sandbox spawn adds **+105 ms** median latency (`593 ms` vs `488 ms`) while cutting pure tool I/O tokens by **61.8%**.

![Upfront MCP Schema Context Comparison](./docs/assets/benchmark-upfront-context.svg)

---

## Documentation Wiki

Full guides live in [`wiki/`](./wiki) and mirror automatically to the [GitHub Wiki](https://github.com/jatkeshave/github-codemode-mcp/wiki):

- [Architecture and Code Mode](https://github.com/jatkeshave/github-codemode-mcp/wiki/Architecture-and-Code-Mode)
- [Authentication Guide](https://github.com/jatkeshave/github-codemode-mcp/wiki/Authentication-Guide)
- [Client Setup Guides](https://github.com/jatkeshave/github-codemode-mcp/wiki/Client-Setup-Guides)
- [Cloudflare Workers Deployment](https://github.com/jatkeshave/github-codemode-mcp/wiki/Cloudflare-Workers-Deployment)
- [Code Mode Recipes](https://github.com/jatkeshave/github-codemode-mcp/wiki/Code-Mode-Recipes)
- [Security and Sandboxing](https://github.com/jatkeshave/github-codemode-mcp/wiki/Security-and-Sandboxing)
- [Contributing and Releasing](https://github.com/jatkeshave/github-codemode-mcp/wiki/Contributing-and-Releasing)

## License

[MIT](./LICENSE) © 2026 `jatkeshave`
