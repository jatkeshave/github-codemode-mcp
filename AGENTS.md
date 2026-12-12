# Project Rules

## Package Manager and Workspace

1. Use `pnpm` v12 (`Node.js` `>=22.0.0`).
2. Never use `npm` or `yarn` in this repository.
3. Put all `pnpm` settings and `catalog:` pins in `pnpm-workspace.yaml` with camelCase keys.
4. Never put `pnpm` settings in `package.json`.
5. Put only authentication tokens in `.npmrc`. Never commit `.npmrc`.

## Build and Code Standards

1. Write strict TypeScript ESM (`NodeNext` module resolution).
2. Configure Vite 8 with `build.rolldownOptions`. Never use `build.rollupOptions`.
3. Never edit files inside `dist/`, `coverage/`, or `.wrangler/`.
4. Keep runtime `dependencies` free of native build scripts so `npx` and `pnx` run without prompts.
5. Keep each function small with one responsibility.

## Environment Files and Secrets

1. Commit `.env.example` as the configuration template.
2. Never stage or commit `.env`, `.env.*`, or `.dev.vars`.
3. Reject staged secret files in `.husky/pre-commit`.

## MCP Transport and Security

1. Never write logs or banners to `stdout` during MCP `stdio` transport.
2. Write all server logs and errors to `stderr`.
3. Lock outbound GitHub HTTP requests to server-resolved origins. Never send `Authorization` to redirect hosts.
4. Keep `GITHUB_READ_ONLY=true` protective against writes while allowing safe read-only `POST` endpoints and GraphQL queries.
5. Lock `--files-dir` paths inside the configured folder.
6. Run untrusted generated code inside an isolated sandbox with zero environment secrets.

## Checks and Rule Linting

1. Run `pnpm run lint`, `pnpm run typecheck`, and `pnpm test` before each commit.
2. Write commit messages in Conventional Commits format.
3. Check every new or updated rule file with `ste-lint.py` before you commit.
