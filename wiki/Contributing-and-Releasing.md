# Contributing and Releasing

## Local Development Setup

```bash
git clone https://github.com/jatkeshave/github-codemode-mcp.git
cd github-codemode-mcp
pnpm install
cp .env.example .env
```

Never use `npm` or `yarn` in this repository. All workspace settings and dependency pins live in `pnpm-workspace.yaml` (`catalog:`), and Vite 8 uses `build.rolldownOptions` in `vite.config.ts`.

## Quality Gate

Run the full quality gate locally before opening a PR:

```bash
pnpm run lint          # Biome lint + format check
pnpm run typecheck     # Strict TypeScript check (node + worker configs)
pnpm test              # Vitest unit + MCP integration suite
pnpm run build         # Vite 8 multi-entry build + .d.ts + specs copy
pnpm run test:pack     # Tarball check (no .env) + npx/pnx smoke test
pnpm run validate:mcp  # Official MCP Registry server.json validation
```

When editing `AGENTS.md` or other rule files, keep all prose compliant with Strict ASD-STE100 and check every file with `python3 scripts/ste-lint.py` (or `pnpm run lint:ste`; CI also runs `scripts/ste-lint.py --selftest` and checks `AGENTS.md`).

## Git Hooks & Conventional Commits

Husky v9 enforces:

- **`.husky/pre-commit`**: Blocks staged `.env` / `.env.*` (except `.env.example`) / `.dev.vars` / `.npmrc`, then runs `lint-staged` (Biome) and `pnpm run typecheck`.
- **`.husky/commit-msg`**: Enforces Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `refactor:`, `test:`) via `commitlint`.
- **`.husky/pre-push`**: Runs `pnpm test`.

## Automated CI/CD Workflows

Five GitHub Actions workflows keep releases, OpenAPI specs, wiki pages, and security automated:

| Workflow               | Trigger                                        | Purpose                                                                                                                                                |
| ---------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ci.yml`               | Push / PR to `main`                            | Runs `scripts/ste-lint.py` (`--selftest` + `AGENTS.md`), secret-tracking checks, full quality gate, and `test:pack` across Node 22/24 OS matrix        |
| `release.yml`          | Push to `main` / manual `workflow_dispatch`    | Runs Release Please (`package.json` + `server.json`), publishes `@jatkeshave/github-codemode-mcp` via OIDC `--provenance`, and publishes `server.json` |
| `sync-wiki.yml`        | Changes to `wiki/**` or `scripts/push-wiki.ts` | Mirrors `wiki/*.md` to `jatkeshave/github-codemode-mcp.wiki.git` via `pnpm run wiki:push`                                                              |
| `sync-github-spec.yml` | Weekly (Monday 06:00 UTC) & manual dispatch    | Runs `pnpm run sync:spec` (`dotcom`, `ghec`, newest `ghes`), validates lint/typecheck/test/build, and opens PR on `chore/sync-github-specs`            |
| `security.yml`         | Push / PR / Weekly                             | Runs CodeQL v4 (`github/codeql-action/*@v4`, `javascript-typescript`), `pnpm audit --audit-level=high`, and secret-tracking checks                     |

## Pushing the GitHub Wiki Manually

Before `sync-wiki.yml` or `pnpm run wiki:push` can push for the first time, initialize the Wiki once via the GitHub UI (**Wiki** tab -> **Create the first page**), then run:

```bash
pnpm run wiki:push
```
