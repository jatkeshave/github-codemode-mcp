# Contributing to `github-codemode-mcp`

Thank you for contributing to `github-codemode-mcp`! Please review [AGENTS.md](./AGENTS.md) and these guidelines before opening a pull request.

## Prerequisites

- **Node.js** `>=22.0.0` (required for the Node.js `--permission` sandbox model and native `.env` loading via `process.loadEnvFile`)
- **pnpm** `v12` (never use `npm` or `yarn` in this repository)

## Local Development Setup

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/jatkeshave/github-codemode-mcp.git
   cd github-codemode-mcp
   pnpm install
   ```

2. Create a local, untracked environment file from the committed template:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` with your GitHub Personal Access Token (`GITHUB_TOKEN`) and, for GitHub Enterprise Server, `GITHUB_API_URL` and `GITHUB_SPEC=ghes`. See the [fine-grained token permissions](./README.md#fine-grained-token-permissions) table.
   `.env`, `.env.*` (other than `.env.example`), and `.dev.vars` are gitignored and actively rejected by `.husky/pre-commit` so secrets are never staged or committed.

3. Verify your GitHub connection and inspect generated client configurations:

   ```bash
   pnpm run doctor
   ```

## Common Commands

| Command                 | Purpose                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm run dev`          | Run the CLI from TypeScript source via `tsx`                                               |
| `pnpm run doctor`       | Test live `GET /user` connectivity, rate limit, files-dir status, and print client configs |
| `pnpm run lint`         | Run Biome formatter and linter checks                                                      |
| `pnpm run lint:fix`     | Auto-format and fix lint issues with Biome                                                 |
| `pnpm run typecheck`    | Run strict TypeScript typechecking (`tsc --noEmit`)                                        |
| `pnpm test`             | Run the Vitest unit and MCP protocol integration suite                                     |
| `pnpm run build`        | Bundle `dist/` with Vite 8 (Rolldown + `vite-plugin-dts`)                                  |
| `pnpm run test:pack`    | Pack tarball, assert `.env` exclusion, and smoke-test `npx` & `pnx`                        |
| `pnpm run validate:mcp` | Validate `server.json` with the Official MCP Registry `mcp-publisher`                      |
| `pnpm run sync:spec`    | Refresh and compact the latest `dotcom`, `ghec`, and newest `ghes` GitHub REST OAS3 specs  |

## Project Standards

- **Strict TypeScript ESM**: Use `NodeNext` module resolution, `verbatimModuleSyntax`, and small, single-responsibility functions.
- **Vite 8 & pnpm v12**: Put all `pnpm` settings and `catalog:` pins in `pnpm-workspace.yaml` with camelCase keys (never in `package.json`), and configure Vite 8 with `build.rolldownOptions` (never `build.rollupOptions`).
- **Zero Native Runtime Build Scripts**: Keep runtime `dependencies` pure JS/TS so `npx -y @jatkeshave/github-codemode-mcp` and `pnx @jatkeshave/github-codemode-mcp` run with zero interactive prompts.
- **MCP `stdio` Purity**: Never write logs or banners to `stdout` when running MCP `stdio` transport; write all server diagnostics to `stderr`.
- **Host-Chosen Origins**: Sandbox code sends relative paths only. Upload, GraphQL, and redirect hosts are chosen by the host requester, and `Authorization` is never sent to a redirect host. Keep tests for every routing or redirect change.
- **Files Folder Lock**: Every `$file`, `$fileBase64`, and `saveTo` path must stay inside `--files-dir`. Keep the `..`, absolute-path, and symlink-escape tests green.
- **Rule Linting**: When creating or updating `AGENTS.md` or other rule files, keep them compliant with Strict ASD-STE100 and check them with `ste-lint.py`. CI also runs automated ASD-STE100 checks on `AGENTS.md`.

## Commit & Pull Request Guidelines

- Follow **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`, `ci:`). Husky (`commit-msg` via `commitlint`) enforces commit message formatting automatically.
- Before opening a PR, verify the full local quality gate passes:

  ```bash
  pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build && pnpm run test:pack && pnpm run validate:mcp
  ```

- If you modify pages in `wiki/`, the `sync-wiki` workflow automatically mirrors `wiki/*.md` to the GitHub Wiki upon merge to `main`.
- Weekly spec syncs run via `.github/workflows/sync-github-spec.yml` (GitHub REST OAS3 specs from `github/rest-api-description`), which opens a PR on branch `chore/sync-github-specs` when the specs change.
