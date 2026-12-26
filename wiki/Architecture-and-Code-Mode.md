# Architecture and Code Mode

`@jatkeshave/github-codemode-mcp` bridges Model Context Protocol clients with the entire GitHub REST API and GraphQL passthrough while keeping context window consumption at **1,416 estimated tokens** (`tools/list`).

## Request & Sandbox Flow

```mermaid
flowchart LR
    LLM["MCP Client / LLM"] -->|search, execute| S["openApiMcpServer"]
    S -->|spec queries| SPEC["Bundled compacted spec (dotcom | ghec | ghes) + synthetic /graphql"]
    S -->|"generated JS"| SB["Node --permission sandbox or DynamicWorkerExecutor"]
    SB -->|"codemode.request({method, path, ...})"| REQ["Host GitHub requester"]
    REQ -->|"PAT + X-GitHub-Api-Version"| API["api.github.com / GHES /api/v3"]
    REQ -->|"POST /graphql"| GQL["api.github.com/graphql / GHES /api/graphql"]
    REQ -->|"release asset upload"| UP["uploads.github.com / GHES /api/uploads"]
    REQ -->|"follow 302, no auth header"| BLOB["Storage hosts (logs, artifacts, assets)"]
    REQ <-->|"$file / $fileBase64 / saveTo"| FS["--files-dir folder"]
```

## Progressive Discovery (`search` + `execute`)

Instead of serializing over a thousand JSON tool schemas into the system prompt, `openApiMcpServer()` registers two tools:

1. **`search({ code })`**
   Runs an async JavaScript arrow function where `await codemode.spec()` returns the compacted OpenAPI 3.0.3 document (`dotcom`, `ghec`, or `ghes`) with local `#/components/...` `$ref` pointers resolved lazily at runtime (circular references are handled cleanly).
2. **`execute({ code })`**
   Runs an async JavaScript arrow function with both `await codemode.spec()` and `await codemode.request({ method, path, query, body, contentType, rawBody, accept, saveTo })`. The sandbox holds no credentials; `codemode.request()` crosses IPC or Workers RPC to the trusted host requester.

`@cloudflare/codemode/mcp` caps serialized tool responses at 24,000 characters (~6,000 tokens) using structural truncation, encouraging scripts to filter and project fields inside the sandbox.

## Bundled OAS3 Specs + Synthetic GraphQL Passthrough

`scripts/sync-spec.ts` downloads the latest official specifications from [`github/rest-api-description`](https://github.com/github/rest-api-description), compacts them via `compactGitHubSpec`, and writes them to `specs/` (bundled into `dist/specs/` during `vite build`):

| Spec ID  | Target                        | Paths | Endpoints | Schemas | Compacted Size | File                     |
| -------- | ----------------------------- | ----- | --------- | ------- | -------------- | ------------------------ |
| `dotcom` | GitHub.com (default)          | 838   | 1,272     | 664     | 2.96 MiB       | `github-dotcom.min.json` |
| `ghec`   | GitHub Enterprise Cloud       | 1,021 | 1,570     | 765     | 3.50 MiB       | `github-ghec.min.json`   |
| `ghes`   | GitHub Enterprise Server 3.23 | 720   | 1,110     | 627     | 2.01 MiB       | `github-ghes.min.json`   |

Only one spec is loaded at a time (selected via `--spec` or `GITHUB_SPEC`, defaulting to `dotcom`), because `dotcom`, `ghec`, and `ghes` are alternatives of the same API.

### What `compactGitHubSpec` Does

- **Strips unused bloat**: Removes sunset REST endpoints, `example`, `examples`, `x-github*`, `x-octokit*`, `webhooks`, `x-webhooks`, and per-operation `servers` overrides (host origin routing is handled by `src/github/auth.ts`).
- **Truncates long prose**: Shortens `description` strings over 400 characters at word boundaries while preserving `$ref` pointers.
- **Prunes unreachable components**: Drops hundreds of webhook-only component schemas that no REST path references.
- **Injects `POST /graphql`**: Adds a synthetic `POST /graphql` operation (tag `GraphQL`, body `{ query, variables, operationName }`) so `search` discovers GraphQL for endpoints without REST equivalents (Projects v2, Discussions). No GraphQL schema is bundled.

## Host Origin Routing & Local File Helpers

- **Origin routing**: Sandbox code passes relative paths only. The host requester (`src/github/client.ts`) routes `POST /repos/{owner}/{repo}/releases/{release_id}/assets` (with `query.name`) to `uploads.github.com` (or `<origin>/api/uploads`), `POST /graphql` to `api.github.com/graphql` (or `<origin>/api/graphql`), and all other calls to the configured REST API base.
- **Local files folder (`--files-dir`)**: When enabled, the host resolves `{ $file }`, `{ $fileBase64 }`, and `saveTo` safely inside the configured folder so binary release assets, repository uploads, and Actions logs never pass large payloads through LLM context.

## Build & Workspace Stack

- **Bundler**: **Vite 8** (`build.lib` + `build.rolldownOptions` + `vite-plugin-dts`) emitting `dist/index.js`, `dist/cli.js`, `dist/sandbox-runner.js`, `.d.ts` declarations, and `dist/specs/*.json`.
- **Package Manager**: **`pnpm` v12** configured in `pnpm-workspace.yaml` using camelCase keys and `catalog:` version pinning.
- **Runtime Dependencies**: Only `@cfworker/json-schema`, `@cloudflare/codemode`, `@modelcontextprotocol/sdk`, and `zod` — zero native C++ addons or postinstall build scripts, so `npx` and `pnx` execute cleanly without prompts.
