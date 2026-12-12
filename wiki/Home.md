# `github-codemode-mcp` Wiki

Welcome to the documentation wiki for **`github-codemode-mcp`** — a complete GitHub REST OpenAPI 3.0 & GraphQL passthrough MCP server powered by Cloudflare Code Mode (`@cloudflare/codemode`), with opt-in local file upload and download helpers.

## Overview

Traditional GitHub MCP servers expose dozens of partial tools, miss capabilities such as release asset uploads, and consume massive prompt context. `github-codemode-mcp` uses `openApiMcpServer()` from `@cloudflare/codemode/mcp` to expose **1,296 GitHub.com operations across 851 paths** (or **1,596 / 1,035** for Enterprise Cloud, **1,135 / 733** for Enterprise Server 3.23) through two tools:

- **`search`**: Executes sandboxed JavaScript with `await codemode.spec()` to inspect paths, operations, parameters, and schemas on demand (including the synthetic `POST /graphql` endpoint).
- **`execute`**: Executes sandboxed JavaScript with `await codemode.spec()` and `await codemode.request(...)` to run multi-step REST calls, GraphQL queries, and local file uploads/downloads (`$file`, `$fileBase64`, `saveTo`, `accept`) via the host-side proxy.

Total MCP tool schema overhead stays at **~1,000 tokens**.

## Quick Links

- [Architecture and Code Mode](Architecture-and-Code-Mode) — Two-tool Code Mode loop, host origin routing, Vite 8 + `pnpm` v12 stack, and spec compaction
- [Authentication Guide](Authentication-Guide) — PAT setup, fine-grained permission table, classic scopes, GHES configuration, and `--doctor`
- [Client Setup Guides](Client-Setup-Guides) — `npx` and `pnx` configs (with `--files-dir` and GHES) for Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, and Antigravity
- [Cloudflare Workers Deployment](Cloudflare-Workers-Deployment) — `DynamicWorkerExecutor`, `wrangler.jsonc`, `.dev.vars`, and remote `/mcp` Streamable HTTP
- [Code Mode Recipes](Code-Mode-Recipes) — Practical `search` and `execute` snippets for PR summaries, release asset uploads (`$file`), file updates (`$fileBase64`), asset/log downloads (`saveTo`), and Projects v2 via `POST /graphql`
- [Security and Sandboxing](Security-and-Sandboxing) — Node 22+ `--permission` isolation, redirect `Authorization` stripping, `--files-dir` lock, and GraphQL `--read-only` guards
- [Contributing and Releasing](Contributing-and-Releasing) — Local dev workflow, quality gate, Release Please, weekly spec sync, and keyless OIDC CI/CD
