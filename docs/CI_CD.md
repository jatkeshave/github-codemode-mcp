# CI/CD Architecture and Operations Guide

This guide documents the GitHub Actions pipelines, security controls, release flow, local `act` testing, and troubleshooting steps for `github-codemode-mcp`.

All five workflows share these baseline invariants:

- Every action is pinned to a full 40-character commit SHA with a `# vX.Y.Z` trailing comment.
- Every `actions/checkout` step sets `persist-credentials: false`.
- Top-level `permissions: {}` denies all permissions by default; each job grants only what it needs.
- Every job defines an explicit `timeout-minutes`.
- No `${{ ... }}` expression appears inside any `run:` block; workflows pass values through `env:`.
- `package.json` pins `"packageManager": "pnpm@12.31.0"`. Workflows and Docker never invoke `npm` or `yarn`.

---

## 1. Architecture Overview

Pull requests and pushes to `main` pass through a change-classified CI graph that ends in a single required status check named `CI Gate`. Security scanning runs alongside CI, wiki and OpenAPI spec sync jobs stay isolated on dedicated schedules or path filters, and Release Please drives keyless OIDC publishing to npm, the Official MCP Registry, and GHCR.

```mermaid
flowchart LR
    PR["PR or push to main"] --> Changes["ci.yml: changes (5m)"]
    Changes --> Quality["Quality Gate (15m)"]
    Changes --> WfLint["Workflow Lint (5m)"]
    Changes --> DockerSmoke["Docker Smoke (15m)"]
    Changes --> Matrix["Packed CLI Smoke (4 PR / 6 main)"]
    Quality --> Gate["CI Gate (5m, required)"]
    WfLint --> Gate
    DockerSmoke --> Gate
    Matrix --> Gate

    PR --> Sec["security.yml: CodeQL + Supply Chain"]

    PushMain["Push to main"] --> RP["release.yml: release-please v5 (10m)"]
    RP -->|"Tag vX.Y.Z"| PubNpm["publish-npm-mcp (15m, env: release)"]
    RP -->|"Tag vX.Y.Z"| PubDocker["publish-docker (20m, env: release)"]
    PubNpm --> NpmReg["npm (--provenance) + MCP Registry"]
    PubDocker --> GHCR["GHCR multi-arch + attestations"]

    WikiPush["Push wiki/** or push-wiki.ts"] --> SyncWiki["sync-wiki.yml (Node 24, no install)"]
    CronSpec["Weekly Mon 06:00 UTC"] --> SyncSpec["sync-github-spec.yml -> PR"]
```

---

## 2. Workflow Reference Matrix

| Workflow               | Triggers                                                                                                                   | Concurrency                 | Jobs (Timeout)                                                                                                            | Permissions                                                                                                                                                                                                          | Purpose                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `ci.yml`               | `push` / `pull_request` (`main`), `workflow_dispatch`                                                                      | `cancel-in-progress: true`  | `changes` (5m), `quality` (15m), `workflow-lint` (5m), `docker-smoke` (15m), `cross-platform-smoke` (15m), `ci-gate` (5m) | `contents: read` per job; `ci-gate`: `{}`                                                                                                                                                                            | Classifies changed files, runs checks, and aggregates into `CI Gate`                                         |
| `release.yml`          | `push` (`main`), `workflow_dispatch` (`tag` input)                                                                         | `cancel-in-progress: false` | `release-please` (10m), `publish-npm-mcp` (15m), `publish-docker` (20m)                                                   | `release-please`: `contents: write`, `pull-requests: write`; `publish-npm-mcp`: `contents: read`, `id-token: write`; `publish-docker`: `contents: read`, `packages: write`, `attestations: write`, `id-token: write` | Opens release PRs, tags `vX.Y.Z`, publishes npm + MCP Registry + GHCR                                        |
| `security.yml`         | `push` / `pull_request` (`main`, ignores `wiki/**`, `docs/**`, `*.md`, `LICENSE`), Mon 04:00 UTC cron, `workflow_dispatch` | `cancel-in-progress: true`  | `codeql` (20m), `supply-chain` (10m)                                                                                      | `codeql`: `actions: read`, `contents: read`, `security-events: write`; `supply-chain`: `contents: read`                                                                                                              | Runs CodeQL v4.39.7 (`javascript-typescript`), `pnpm audit --audit-level=high`, and secret checks            |
| `sync-github-spec.yml` | Mon 06:00 UTC cron, `workflow_dispatch`                                                                                    | `cancel-in-progress: true`  | `sync-spec` (15m)                                                                                                         | `contents: write`, `pull-requests: write`                                                                                                                                                                            | Runs `scripts/sync-spec.ts`, validates build/pack/MCP, opens PR via `peter-evans/create-pull-request` v8.1.4 |
| `sync-wiki.yml`        | `push` (`main`: `wiki/**`, `scripts/push-wiki.ts`), `workflow_dispatch`                                                    | `cancel-in-progress: true`  | `sync-wiki` (5m)                                                                                                          | `contents: write`                                                                                                                                                                                                    | Runs `node scripts/push-wiki.ts` on Node 24 without `pnpm install`                                           |

### `ci.yml` Job Details

- **`changes`**: Computes `code`, `docker`, `workflows`, and `rules` outputs plus a single-line `smoke_matrix` JSON array.
  - On `pull_request`, docs-only paths (`docs/**`, `wiki/**`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`, `CODE_OF_CONDUCT.md`) leave all flags false; `AGENTS.md` sets `rules`; `.github/**` or `.actrc` sets `workflows`; `Dockerfile` or `.dockerignore` sets `docker`; all other files (including `CHANGELOG.md`) set `code`.
  - On `push` to `main`, `workflow_dispatch`, or diff errors, all flags default to `true`.
- **`quality` (`Quality Gate`)**: Always runs `node scripts/check-secrets.ts` and `python3 scripts/ste-lint.py --selftest && python3 scripts/ste-lint.py AGENTS.md`. When `code == 'true'`, it also runs `lint`, `typecheck`, `test`, `build`, `test:pack -- --skip-build`, `validate:mcp`, and `check:worker` (`wrangler deploy --dry-run --outdir=.cache/worker-dist`).
- **`workflow-lint` (`Workflow Lint`)**: Downloads `actionlint v1.7.12`, verifies its SHA-256 digest, and lints `.github/workflows/*.yml`.
- **`docker-smoke` (`Docker Smoke`)**: Builds the multi-stage image with BuildKit and `type=gha` cache, then verifies `--version`, `--help`, non-root `id -u`, and a read-only `/app` probe.
- **`cross-platform-smoke` (`Packed CLI Smoke`)**: Uses `fail-fast: false` and enables `cache: "pnpm"` on Linux only. Runs `pnpm run test:pack` once per leg without a duplicate `pnpm run build`.
  - **PR matrix (4 legs)**: `ubuntu-latest` (Node 22, 24), `macos-latest` (Node 24), `windows-latest` (Node 24).
  - **`main` / `workflow_dispatch` matrix (6 legs)**: `ubuntu-latest`, `macos-latest`, and `windows-latest` across Node 22 and Node 24.
- **`ci-gate` (`CI Gate`)**: Runs with `if: always()` and `permissions: {}`. Passes only when every upstream job finishes as `success` or `skipped`. Configure `CI Gate` as the single required check in the `main` branch ruleset so path-skipped jobs never block merges.

### Public-Repository Runner Limits

Standard GitHub-hosted `ubuntu-latest`, `windows-latest`, and `macos-latest` runners are free and unlimited on public repositories (\$0 compute cost; the 10× macOS billing multiplier applies only to private repositories). GitHub still enforces a **5 concurrent macOS job cap** (out of 20 total concurrent jobs on Free, and still 5 on Pro and Team plans). That concurrency cap — not billing — motivates the 4-leg PR matrix and Dependabot grouping.

---

## 3. Security and Supply-Chain Model

### Action Pinning and Runtime Standards

All third-party and first-party actions pin to full 40-character commit SHAs with `# vX.Y.Z` comments so Dependabot updates them cleanly. Notable versions include `googleapis/release-please-action` v5.0.4 (Node 24 runtime, replacing deprecated Node 20 v4), `github/codeql-action` v4.39.7, and `peter-evans/create-pull-request` v8.1.4.

### Least-Privilege Permissions

| Job                                                                                      | `contents` | `pull-requests` | `packages` | `attestations` | `security-events` | `actions` | `id-token` |
| ---------------------------------------------------------------------------------------- | :--------: | :-------------: | :--------: | :------------: | :---------------: | :-------: | :--------: |
| `ci.yml` (`changes`, `quality`, `workflow-lint`, `docker-smoke`, `cross-platform-smoke`) |   `read`   |        —        |     —      |       —        |         —         |     —     |     —      |
| `ci.yml` (`ci-gate`)                                                                     |     —      |        —        |     —      |       —        |         —         |     —     |     —      |
| `release.yml` (`release-please`)                                                         |  `write`   |     `write`     |     —      |       —        |         —         |     —     |     —      |
| `release.yml` (`publish-npm-mcp`)                                                        |   `read`   |        —        |     —      |       —        |         —         |     —     |  `write`   |
| `release.yml` (`publish-docker`)                                                         |   `read`   |        —        |  `write`   |    `write`     |         —         |     —     |  `write`   |
| `security.yml` (`codeql`)                                                                |   `read`   |        —        |     —      |       —        |      `write`      |  `read`   |     —      |
| `security.yml` (`supply-chain`)                                                          |   `read`   |        —        |     —      |       —        |         —         |     —     |     —      |
| `sync-github-spec.yml` (`sync-spec`)                                                     |  `write`   |     `write`     |     —      |       —        |         —         |     —     |     —      |
| `sync-wiki.yml` (`sync-wiki`)                                                            |  `write`   |        —        |     —      |       —        |         —         |     —     |     —      |

### Keyless OIDC Publishing and `environment: release`

- `release-please` runs alone and never receives `id-token: write`. Tag values pass whole-string Bash regex validation (`[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]`) to block multiline `$GITHUB_OUTPUT` injection.
- Both `publish-npm-mcp` and `publish-docker` target the GitHub `release` environment, isolating publishing behind environment rules.
- `publish-npm-mcp` uses Node 24 without `cache: "pnpm"`, verifies the full release gate, checks idempotency with `pnpm view`, runs `pnpm publish --access public --provenance --no-git-checks` via npm Trusted Publishing, and logs into the Official MCP Registry with `github-oidc`.
- `publish-docker` builds `linux/amd64` and `linux/arm64` images, pushes tags `X.Y.Z`, `X.Y`, and `latest` to `ghcr.io/jatkeshave/github-codemode-mcp`, and attaches signed provenance via `actions/attest-build-provenance`.

### Script, Container, and Dependency Controls

- **Wiki sync (`scripts/push-wiki.ts`)**: Runs natively under Node 24 (`node scripts/push-wiki.ts`) with zero `pnpm install`. Passes `GITHUB_TOKEN` through `GIT_CONFIG_COUNT`/`KEY_0`/`VALUE_0` `extraheader` only when the remote origin is `https://github.com`, keeping the token out of URLs, `argv`, `.git/config`, and logs.
- **Spec sync (`scripts/sync-spec.ts`)**: Sends `Authorization` only to `api.github.com` when fetching the latest GHES version, never to `raw.githubusercontent.com`.
- **MCP publisher (`scripts/mcp-registry.ts`)**: Fails closed when no SHA-256 checksum is pinned for the requested version unless `MCP_PUBLISHER_ALLOW_UNVERIFIED=1` is set explicitly. Writes a `.sha256` sidecar after extraction and verifies the cached binary hash on every run.
- **Docker image (`Dockerfile` + `.dockerignore`)**: Pins `node:22-slim` and `ghcr.io/pnpm/pnpm:12` by `@sha256:` digest (no Corepack), mounts a BuildKit pnpm store cache, keeps `/app` owned by `root:root` (read-only) under `USER node`, and sets OCI labels including `io.modelcontextprotocol.server.name`.
- **Secret hygiene (`scripts/check-secrets.ts` + `.husky/pre-commit`)**: Zero-dependency native Node 24 script and matching pre-commit hook block `.env`, `.env.*` (except `.env.example`), `.dev.vars`, `.npmrc`, `.secrets`, `.act-secrets`, `.local-qa`, and `.agents/plugins/github-local-qa`.
- **Dependabot (`.github/dependabot.yml`)**: Sets a 7-day `cooldown` on `npm` and `github-actions`, groups minor/patch npm bumps into `production-minor-patch` and `development-minor-patch`, groups all action updates into one `github-actions` PR, ignores `@types/node` major updates while `engines.node` supports Node 22 LTS, and caps open PRs at `npm: 5`, `github-actions: 2`, and `docker: 2`.

---

## 4. Release and Recovery Runbook

### Standard Automated Release

1. Merge Conventional Commits (`feat:`, `fix:`, `perf:`, etc.) into `main`.
2. `release.yml` runs `release-please` (v5.0.4) to open or update a release PR bumping `package.json`, `.release-please-manifest.json`, `CHANGELOG.md`, and both version fields in `server.json` (`$.version` and `$.packages[0].version`).
3. Merge the release PR. Release Please creates Git tag `vX.Y.Z` and a GitHub Release.
4. `publish-npm-mcp` and `publish-docker` run in parallel inside `environment: release`:
   - `publish-npm-mcp` checks out `refs/tags/vX.Y.Z`, runs the full release gate, publishes to npm with `--provenance`, logs into the Official MCP Registry via `github-oidc`, retries `server.json` publishing up to 6 times (15 s apart) for npm propagation, and writes results to `$GITHUB_STEP_SUMMARY`.
   - `publish-docker` pushes `linux/amd64` and `linux/arm64` images to `ghcr.io/jatkeshave/github-codemode-mcp` and attaches registry build provenance attestations.

### Recovering or Retrying an Existing Tag

If publishing fails after the tag already exists (for example, due to a transient registry error or environment misconfiguration):

1. Open **Actions** -> **Release** -> **Run workflow** on `main`.
2. Enter the existing tag in `tag` (exact format `vX.Y.Z`, such as `v0.1.0`).
3. `release-please` skips tag creation and passes the validated tag to both publish jobs.
4. `publish-npm-mcp` checks `pnpm view "@jatkeshave/github-codemode-mcp@X.Y.Z" version` and skips npm upload if that version is already live, then runs the MCP Registry retry loop.
5. `publish-docker` rebuilds, pushes, and attests the multi-arch image for that tag.

### Repository Setup Checklist

Before the first automated release, configure these settings outside the repository:

1. Create a GitHub Environment named `release` under **Settings -> Environments** (optionally restrict deployments to `main` and `v*` tags).
2. Configure **Trusted Publishing** on `npmjs.com` for `@jatkeshave/github-codemode-mcp`, binding it to repository `jatkeshave/github-codemode-mcp`, workflow file `release.yml`, and environment `release`.
3. Add a `main` branch ruleset requiring the `CI Gate` status check.
4. Initialize the GitHub Wiki once (**Wiki** tab -> **Create the first page** -> **Save Page**) so `sync-wiki.yml` can push to `.wiki.git`.

### Resolving `action_required` Pull Requests

GitHub pauses workflows with status `action_required` when repository policy requires approval before running actions on PRs opened by automated tokens or first-time contributors. Click **Approve and run** on the workflow run page in GitHub Actions to unblock it.

PRs opened by `peter-evans/create-pull-request` using the default `GITHUB_TOKEN` (such as `chore/sync-github-specs` from `sync-github-spec.yml`) do not automatically trigger `pull_request` workflows. `sync-spec` runs `lint`, `typecheck`, `test`, `build`, `test:pack -- --skip-build`, and `validate:mcp` before opening the PR; close and reopen the PR (or push an empty commit) if you also want `ci.yml` to run against it.

---

## 5. Local CI Testing with `act`

The repository ships [`.actrc`](../.actrc) and sample event payloads under `.github/act/events/`:

- `.actrc` maps `ubuntu-latest=catthehacker/ubuntu:act-latest` and sets `--container-architecture linux/amd64`.
- `.github/act/events/pull_request.json` simulates a `pull_request` event against `main`.
- `.github/act/events/release-dispatch.json` simulates a `workflow_dispatch` release recovery run with a `tag` input.

Store any local tokens in `.secrets` or `.act-secrets` (both gitignored and blocked by `.husky/pre-commit` and `scripts/check-secrets.ts`). Never pass real production tokens into untrusted test runs.

```bash
# List parsed workflows and jobs
act --list

# Validate workflow graph and expressions without running containers
# (scope with -W so act skips cloning github/codeql-action in security.yml)
act pull_request -W .github/workflows/ci.yml -e .github/act/events/pull_request.json --dryrun
act workflow_dispatch -W .github/workflows/release.yml -e .github/act/events/release-dispatch.json --dryrun

# Run Linux-compatible jobs locally (requires Docker)
act pull_request -W .github/workflows/ci.yml -e .github/act/events/pull_request.json -j quality
act pull_request -W .github/workflows/ci.yml -e .github/act/events/pull_request.json -j workflow-lint
act pull_request -W .github/workflows/security.yml -e .github/act/events/pull_request.json -j supply-chain
```

### `act` Limitations

`act` cannot faithfully emulate these features:

- `macos-latest` and `windows-latest` legs in `cross-platform-smoke`.
- Full `github/codeql-action` analysis (large container footprint and GitHub Code Scanning upload).
- Live OIDC `id-token: write` exchange for npm Trusted Publishing, Official MCP Registry `github-oidc` login, or `actions/attest-build-provenance`.
- Live Release Please PR/tag mutations against GitHub.

Use `actionlint` (or `workflow-lint`), `act --dryrun`, and local `pnpm` scripts to catch YAML and build issues before pushing.

---

## 6. Troubleshooting Guide

| Symptom                                                                                        | Cause                                                                                                                                                                 | Fix                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cross-platform-smoke` macOS leg cancels after 20–28 minutes                                   | Burst of concurrent PRs exhausted GitHub's 5-slot macOS concurrency cap                                                                                               | Wait for active macOS runs to drain, then click **Re-run failed jobs**. Dependabot grouping and the 4-leg PR matrix reduce queue pressure                          |
| `ERR_PNPM_AUTH_TOKEN_EXCHANGE` (HTTP 404) in `publish-npm-mcp`                                 | npmjs.com Trusted Publisher config does not match repository, workflow filename (`release.yml`), or environment (`release`), or job lacks Node 24 / `id-token: write` | Verify the exact Trusted Publisher binding on `npmjs.com`, confirm the `release` GitHub Environment exists, then re-run via `workflow_dispatch` with `tag: vX.Y.Z` |
| `sync-wiki.yml` or `pnpm run wiki:push` fails cloning `.wiki.git`                              | GitHub Wiki repository has not been initialized yet                                                                                                                   | Open the repository **Wiki** tab on GitHub, click **Create the first page**, save once, and re-run `sync-wiki.yml`                                                 |
| Dependabot does not open a `@types/node` v26 PR (or TS2722 errors after bumping `@types/node`) | `@types/node` major version targets newer Node APIs than `engines.node` (`>=22.0.0`)                                                                                  | Keep `@types/node` on major `22` (ignored in `.github/dependabot.yml`) until Node 22 LTS drops from `engines.node`                                                 |
| `release.yml` rejects `tag` input                                                              | Tag does not match whole-string `^v[0-9]+\.[0-9]+\.[0-9]+$` (or includes whitespace/newlines)                                                                         | Re-run `workflow_dispatch` with an exact `vX.Y.Z` tag string                                                                                                       |
| `scripts/mcp-registry.ts` fails with unpinned checksum error                                   | `MCP_PUBLISHER_VERSION` changed without a matching pinned SHA-256 hash                                                                                                | Update the pinned checksum in `scripts/mcp-registry.ts`, or pass `MCP_PUBLISHER_ALLOW_UNVERIFIED=1` only for temporary local testing                               |
