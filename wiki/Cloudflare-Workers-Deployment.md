# Cloudflare Workers Deployment

`@jatkeshave/github-codemode-mcp` includes `src/worker.ts` and `wrangler.jsonc` for deploying a remote Streamable HTTP MCP endpoint (`/mcp`) on Cloudflare Workers using `@cloudflare/codemode`'s `DynamicWorkerExecutor`.

## Prerequisites

- A Cloudflare account with **Workers Paid** access (required for Dynamic Worker Loaders)
- `pnpm` v12 installed locally (`pnpm install` includes `wrangler`)

## How Edge Isolation Works

On Cloudflare Workers, `src/worker.ts` replaces `NodeSandboxExecutor` with `DynamicWorkerExecutor` bound to `env.LOADER`:

- **`globalOutbound: null`**: Blocks `fetch()` and `connect()` inside the dynamically loaded isolate.
- **Host RPC Boundary**: Sandbox code calls `codemode.request(options)`, which dispatches via Workers RPC to the host Worker's `createGitHubRequester(config)` proxy.
- **Zero Secret Leakage**: `GITHUB_TOKEN` (or `GH_TOKEN` / `GITHUB_PAT`) lives only in Worker secrets (`env`) and is never exposed to dynamic isolate bindings.
- **No Local Files Folder**: Cloudflare Workers has no local disk directory, so `--files-dir` / `GITHUB_FILES_DIR` (`$file`, `$fileBase64`, `saveTo`) is always disabled in the Worker runtime. Binary downloads return `{ contentType, bytes, note }` metadata instead.

## Local Development with `.dev.vars`

Create a gitignored `.dev.vars` file for Wrangler local development (never commit `.dev.vars`; `.gitignore` and `.husky/pre-commit` block it):

```env
GITHUB_TOKEN=github_pat_your_token
GITHUB_API_URL=https://api.github.com
GITHUB_SPEC=dotcom
GITHUB_READ_ONLY=false
```

Start the local Worker:

```bash
pnpm exec wrangler dev
```

Your local Streamable HTTP endpoint listens on `http://127.0.0.1:8787/mcp` (and health check on `/health`).

## Production Deployment

1. Store your GitHub PAT in Cloudflare Workers secrets:

   ```bash
   pnpm exec wrangler secret put GITHUB_TOKEN
   ```

   For GitHub Enterprise Server (GHES), also set `GITHUB_API_URL` and set `GITHUB_SPEC` to `"ghes"` in `wrangler.jsonc`:

   ```bash
   pnpm exec wrangler secret put GITHUB_API_URL
   ```

2. Optional non-secret variables (`GITHUB_SPEC`, `GITHUB_API_VERSION`, `GITHUB_READ_ONLY`, `GITHUB_TIMEOUT_MS`, `GITHUB_MAX_RETRIES`) can be configured in `wrangler.jsonc` under `vars` or as secrets.

3. Deploy to Cloudflare:

   ```bash
   pnpm exec wrangler deploy
   ```

## Connecting Remote Clients

Point MCP clients that support remote Streamable HTTP to your Worker URL (`https://<worker-name>.<subdomain>.workers.dev/mcp`). Protect public Worker endpoints with Cloudflare Access or an edge authorization gateway before exposing GitHub access over the internet.
