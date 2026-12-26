# Client Setup Guides

`github-codemode-mcp` requires **Node.js `>=22.0.0`** and runs over `stdio` (default) or local Streamable HTTP (`--transport http --port 3000`). Both `npx -y @jatkeshave/github-codemode-mcp` and `pnx @jatkeshave/github-codemode-mcp` (`pnpm` v12) work without interactive build-script prompts.

## CLI Flags in Client Configs

Pass optional CLI flags inside `"args"`:

- Enable local file upload/download helpers (`$file`, `$fileBase64`, `saveTo`): `["-y", "github-codemode-mcp", "--files-dir", "/path/to/github-files"]` (the folder must already exist)
- Select bundled spec (`dotcom`, `ghec`, `ghes`): `["-y", "github-codemode-mcp", "--spec", "ghec", "--files-dir", "/path/to/github-files"]`
- Enforce read-only mode: `["-y", "github-codemode-mcp", "--read-only", "--files-dir", "/path/to/github-files"]`

---

## Claude Desktop

Config file location:

- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Linux**: `~/.config/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

Using `npx`:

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

Using `pnx`:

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

---

## Claude Code

Register via the CLI (`npx` or `pnx`):

```bash
claude mcp add github \
  -e GITHUB_TOKEN="github_pat_your_token" \
  -- npx -y @jatkeshave/github-codemode-mcp --files-dir /path/to/github-files
```

```bash
claude mcp add github \
  -e GITHUB_TOKEN="github_pat_your_token" \
  -- pnx @jatkeshave/github-codemode-mcp --files-dir /path/to/github-files
```

Or commit a project `.mcp.json` (never place real tokens directly in committed files; reference environment variables or use local user scope):

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@jatkeshave/github-codemode-mcp", "--files-dir", "./scratch-files"],
      "env": {
        "GITHUB_TOKEN": "${GITHUB_TOKEN}"
      }
    }
  }
}
```

---

## Cursor

Config file: `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project).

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

With `pnx`, set `"command": "pnx"` and `"args": ["@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"]`.

---

## VS Code

Config file: `.vscode/mcp.json` (uses `"servers"` and `"type": "stdio"`):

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

With `pnx`:

```json
{
  "servers": {
    "github": {
      "type": "stdio",
      "command": "pnx",
      "args": ["@jatkeshave/github-codemode-mcp", "--files-dir", "/path/to/github-files"],
      "env": {
        "GITHUB_TOKEN": "github_pat_your_token"
      }
    }
  }
}
```

---

## Windsurf

Config file: `~/.codeium/windsurf/mcp_config.json`.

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

---

## Antigravity

Config file: `~/.gemini/antigravity/mcp_config.json`.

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

---

## GitHub Enterprise Server (GHES) Setup

For GitHub Enterprise Server, point `GITHUB_API_URL` at your instance's `/api/v3` base URL and pass `--spec ghes` (or set `GITHUB_SPEC=ghes`). The host requester automatically maps release asset uploads to `https://<host>/api/uploads` and `POST /graphql` to `https://<host>/api/graphql`:

```json
{
  "mcpServers": {
    "github-ghes": {
      "command": "npx",
      "args": [
        "-y",
        "github-codemode-mcp",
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

Verify GHES connectivity before adding to a client:

```bash
GITHUB_TOKEN="ghp_your_ghes_token" \
GITHUB_API_URL="https://github.example.com/api/v3" \
npx -y @jatkeshave/github-codemode-mcp --spec ghes --files-dir /path/to/github-files --doctor
```

---

## Local Streamable HTTP Mode

If a client prefers HTTP over `stdio`, launch `github-codemode-mcp` as a local HTTP server bound to `127.0.0.1`:

```bash
npx -y @jatkeshave/github-codemode-mcp --transport http --port 3000 --files-dir /path/to/github-files
```

The MCP endpoint is served at `http://127.0.0.1:3000/mcp` and health checks are exposed at `http://127.0.0.1:3000/health`.
