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
pnpm run lint                       # Biome lint + format check
pnpm run typecheck                  # Strict TypeScript check (node + worker configs)
pnpm test                           # Vitest unit + MCP integration suite
pnpm run build                      # Vite 8 multi-entry build + .d.ts + specs copy
pnpm run test:pack -- --skip-build  # Tarball check (no .env) + npx/pnx smoke test
pnpm run validate:mcp               # Official MCP Registry server.json validation
pnpm run check:worker               # Wrangler dry-run bundle check (.cache/worker-dist)
pnpm run check:secrets              # Zero-dep secret-file check (node scripts/check-secrets.ts)
```

When editing `AGENTS.md` or other rule files, keep all prose compliant with Strict ASD-STE100 and check every file with `python3 scripts/ste-lint.py` (or `pnpm run lint:ste`; CI also runs `scripts/ste-lint.py --selftest` and checks `AGENTS.md`).

## Git Hooks & Conventional Commits

Husky v9 enforces:

- **`.husky/pre-commit`**: Blocks staged `.env` / `.env.*` (except `.env.example`) / `.dev.vars` / `.npmrc` / `.secrets` / `.act-secrets`, then runs `lint-staged` (Biome) and `pnpm run typecheck`.
- **`.husky/commit-msg`**: Enforces Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `refactor:`, `test:`) via `commitlint`.
- **`.husky/pre-push`**: Runs `pnpm test`.

## Automated CI/CD Workflows

Five SHA-pinned GitHub Actions workflows (`permissions: {}` top-level, `persist-credentials: false`, explicit timeouts, zero `${{ }}` in `run:` blocks) manage validation, releases, specs, wiki mirroring, and security. See [docs/CI_CD.md](https://github.com/jatkeshave/github-codemode-mcp/blob/main/docs/CI_CD.md) for the architecture diagram, release recovery runbook, local `act` guide, and troubleshooting table.

| Workflow               | Trigger                                                   | Purpose                                                                                                                                                                                                           |
| ---------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`               | Push / PR to `main`, `workflow_dispatch`                  | `changes` classifier -> `quality` (`ste-lint.py`, `check:secrets`, gate, `check:worker`), `workflow-lint` (`actionlint v1.7.12`), `docker-smoke`, 4-leg PR / 6-leg `main` matrix -> **`CI Gate`**                 |
| `release.yml`          | Push to `main` / manual `workflow_dispatch` (`tag`)       | Release Please v5.0.4 (`package.json` + `server.json`) -> parallel `publish-npm-mcp` (Node 24 OIDC `--provenance` + MCP Registry) and `publish-docker` (multi-arch GHCR + attestations) in `environment: release` |
| `sync-wiki.yml`        | `wiki/**` or `scripts/push-wiki.ts`, `workflow_dispatch`  | Mirrors `wiki/*.md` via native Node 24 (`node scripts/push-wiki.ts`, no `pnpm install`) using `GIT_CONFIG_*` `extraheader` auth                                                                                   |
| `sync-github-spec.yml` | Weekly (Monday 06:00 UTC) & `workflow_dispatch`           | Runs `scripts/sync-spec.ts` (auth scoped to `api.github.com`), validates lint/typecheck/test/build/`test:pack -- --skip-build`/`validate:mcp`, opens PR on `chore/sync-github-specs`                              |
| `security.yml`         | Push / PR (ignores docs/wiki/md/`LICENSE`), Mon 04:00 UTC | Runs CodeQL v4.39.7 (`javascript-typescript`), `pnpm audit --audit-level=high`, and `node scripts/check-secrets.ts`                                                                                               |

## Dependabot Policy

`.github/dependabot.yml` applies a 7-day `cooldown` to `npm` and `github-actions`, groups minor/patch npm updates (`production-minor-patch`, `development-minor-patch`), combines action updates into one `github-actions` PR, ignores `@types/node` major bumps while `engines.node` supports Node 22 LTS, and caps open PRs at `npm: 5`, `github-actions: 2`, and `docker: 2`.

## Pushing the GitHub Wiki Manually

Before `sync-wiki.yml` or `pnpm run wiki:push` can push for the first time, initialize the Wiki once via the GitHub UI (**Wiki** tab -> **Create the first page**), then run:

```bash
pnpm run wiki:push
```
