# Security Policy

## Supported Versions

Security updates are provided for the latest minor release line of `github-codemode-mcp`.

| Version   | Supported |
| --------- | --------- |
| `0.1.x`   | Yes       |
| `< 0.1.0` | No        |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report security issues privately using GitHub Security Advisories:

- <https://github.com/jatkeshave/github-codemode-mcp/security/advisories/new>

Include as much of the following as possible:

- Affected version and transport (`stdio`, `http`, or Cloudflare Workers)
- Reproduction steps or proof of concept
- Potential impact (for example, sandbox escape, SSRF bypass, token leak to a redirect host, files-dir escape, secret exposure, or read-only bypass)

We aim to acknowledge reports within 48 hours and provide a fix or mitigation timeline once the issue is reproduced.

## Security Architecture

`github-codemode-mcp` enforces defense-in-depth between untrusted LLM-generated Code Mode scripts and your GitHub token:

1. **Zero-Secret Sandbox Isolation**:
   - Local CLI execution runs untrusted scripts in a child process under Node.js 22+ `--permission` (`env: {}`, restricted read-only FS scope, zero FS write/child-process/worker permissions, heap cap, and `SIGKILL` timeout) inside a fresh `vm.createContext` compartment with `fetch` and `WebSocket` deleted.
   - Cloudflare Workers execution uses `DynamicWorkerExecutor` with `globalOutbound: null`, blocking direct outbound network calls from isolate code.
2. **Host-Side Token Custody & Origin Locking**:
   - The GitHub token (`GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_PAT`) stays on the host requester and never crosses into sandbox memory or IPC payloads.
   - Every `codemode.request({ path })` call must be a relative path. Absolute URLs (`http://`, `https://`, `//`), backslashes, control characters, and `..` traversal are rejected.
   - The host, not sandbox code, chooses non-API origins: release asset uploads go to `https://uploads.github.com` (GHES: `<origin>/api/uploads`) and `POST /graphql` goes to `https://api.github.com/graphql` (GHES: `<origin>/api/graphql`).
3. **Safe Redirect Handling**:
   - Download redirects (logs, artifacts, release assets, zipball/tarball) are followed by the host with `redirect: "manual"`: HTTPS only, at most 3 hops.
   - The `Authorization` header is **never** sent to a redirect host on another origin.
4. **Files Folder Lock (`--files-dir` / `GITHUB_FILES_DIR`)**:
   - Disabled unless configured, and always disabled on Cloudflare Workers.
   - `$file`, `$fileBase64`, and `saveTo` paths are resolved inside the folder. Absolute paths, `..`, NUL bytes, and symlinks that escape the folder (`realpath` check) are rejected.
5. **Read-Only Guard (`--read-only` / `GITHUB_READ_ONLY=true`)**:
   - Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) are blocked, except `POST /markdown`, `POST /markdown/raw`, and `POST /graphql` documents that contain only queries. GraphQL `mutation` and `subscription` operations are blocked, including ones hidden after comments or inside string tricks.
6. **Secret File & Package Hygiene**:
   - `.env`, `.env.*` (except `.env.example`), and `.dev.vars` are ignored by `.gitignore`, rejected by `.husky/pre-commit`, and excluded from npm via the `package.json#files` allowlist.
