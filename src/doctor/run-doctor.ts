import { resolveOrigins } from "../github/auth.js";
import { createGitHubRequester } from "../github/client.js";
import type { GitHubConfig } from "../github/config.js";
import { PACKAGE_NAME } from "../identity.js";
import { type GitHubSpecId, loadGitHubSpec, readSpecManifest } from "../spec/load-spec.js";
import {
  countSpecOperations,
  countSpecSchemas,
  type OpenApiDocument,
} from "../spec/spec-compactor.js";

export const PERMISSION_TABLE_URL =
  "https://github.com/jatkeshave/github-codemode-mcp#fine-grained-token-permissions";

export interface DoctorSpecSummary {
  id: GitHubSpecId;
  paths: number;
  endpoints: number;
  schemas: number;
  ghesVersion?: string;
}

export interface DoctorRateLimit {
  limit: number;
  remaining: number;
  resetAt?: string;
}

export interface DoctorClientConfigSet {
  claudeDesktop: string;
  cursor: string;
  vscode: string;
  antigravity: string;
}

export interface DoctorClientSnippets {
  npx: DoctorClientConfigSet;
  pnx: DoctorClientConfigSet;
}

export interface DoctorReport {
  ok: boolean;
  origins: {
    api: string;
    uploads: string;
    graphql: string;
  };
  spec: DoctorSpecSummary;
  readOnly: boolean;
  filesDir?: string;
  tokenType: "classic" | "fine-grained";
  oauthScopes: string[];
  tokenExpiration?: string;
  rateLimit?: DoctorRateLimit;
  user: {
    id?: number;
    login: string;
    name?: string;
    email?: string;
  };
  permissionTableUrl: string;
  snippets: DoctorClientSnippets;
}

interface GitHubUserPayload {
  id?: unknown;
  login?: unknown;
  name?: unknown;
  email?: unknown;
}

function trimTrailingSlash(url: URL): string {
  return url.href.replace(/\/+$/, "");
}

function buildSnippetEnv(
  config: Pick<GitHubConfig, "apiUrl" | "spec" | "readOnly">,
): Record<string, string> {
  const env: Record<string, string> = {
    GITHUB_TOKEN: "<your-github-pat>",
  };
  if (config.apiUrl !== "https://api.github.com") {
    env.GITHUB_API_URL = config.apiUrl;
  }
  env.GITHUB_SPEC = config.spec;
  env.GITHUB_READ_ONLY = String(config.readOnly);
  return env;
}

function buildRunnerArgs(
  runner: "npx" | "pnx",
  config: Pick<GitHubConfig, "spec" | "readOnly" | "filesDir">,
): string[] {
  const args = runner === "npx" ? ["-y", PACKAGE_NAME] : [PACKAGE_NAME];
  if (config.spec !== "dotcom") {
    args.push("--spec", config.spec);
  }
  if (config.readOnly) {
    args.push("--read-only");
  }
  if (config.filesDir !== undefined) {
    args.push("--files-dir", config.filesDir);
  }
  return args;
}

function buildClientSet(
  runner: "npx" | "pnx",
  config: Pick<GitHubConfig, "apiUrl" | "spec" | "readOnly" | "filesDir">,
): DoctorClientConfigSet {
  const command = runner;
  const args = buildRunnerArgs(runner, config);
  const env = buildSnippetEnv(config);

  const mcpServersJson = JSON.stringify(
    {
      mcpServers: {
        github: {
          command,
          args,
          env,
        },
      },
    },
    null,
    2,
  );

  const vscodeJson = JSON.stringify(
    {
      servers: {
        github: {
          type: "stdio",
          command,
          args,
          env,
        },
      },
    },
    null,
    2,
  );

  return {
    claudeDesktop: mcpServersJson,
    cursor: mcpServersJson,
    vscode: vscodeJson,
    antigravity: mcpServersJson,
  };
}

/**
 * Build ready-to-copy JSON snippets for `npx` and `pnx` MCP clients without leaking secrets.
 */
export function buildClientConfigSnippets(
  config: Pick<GitHubConfig, "apiUrl" | "spec" | "readOnly" | "filesDir">,
): DoctorClientSnippets {
  return {
    npx: buildClientSet("npx", config),
    pnx: buildClientSet("pnx", config),
  };
}

function readGhesVersionFromManifest(specId: GitHubSpecId): string | undefined {
  if (specId !== "ghes") {
    return undefined;
  }
  try {
    return readSpecManifest().specs.ghes.ghesVersion;
  } catch {
    return undefined;
  }
}

function collectSpecSummary(
  specId: GitHubSpecId,
  specOverride?: OpenApiDocument,
): DoctorSpecSummary {
  const doc = specOverride ?? loadGitHubSpec(specId);
  const ghesVersion = readGhesVersionFromManifest(specId);
  return {
    id: specId,
    paths: Object.keys(doc.paths).length,
    endpoints: countSpecOperations(doc),
    schemas: countSpecSchemas(doc),
    ...(ghesVersion !== undefined ? { ghesVersion } : {}),
  };
}

function parseUserPayload(payload: unknown): DoctorReport["user"] {
  if (!payload || typeof payload !== "object") {
    throw new Error("Unexpected response from GET /user");
  }
  const record = payload as GitHubUserPayload;
  const login =
    typeof record.login === "string" && record.login.length > 0 ? record.login : "unknown";

  return {
    id: typeof record.id === "number" ? record.id : undefined,
    login,
    name: typeof record.name === "string" && record.name.length > 0 ? record.name : undefined,
    email: typeof record.email === "string" && record.email.length > 0 ? record.email : undefined,
  };
}

function parseNonNegativeInt(raw: string | null): number | undefined {
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  return Number(trimmed);
}

function parseRateLimit(headers: Headers | undefined): DoctorRateLimit | undefined {
  if (!headers) {
    return undefined;
  }
  const limit = parseNonNegativeInt(headers.get("x-ratelimit-limit"));
  const remaining = parseNonNegativeInt(headers.get("x-ratelimit-remaining"));
  if (limit === undefined || remaining === undefined) {
    return undefined;
  }
  const resetSec = parseNonNegativeInt(headers.get("x-ratelimit-reset"));
  const resetAt =
    resetSec !== undefined && resetSec > 0 ? new Date(resetSec * 1000).toISOString() : undefined;

  return {
    limit,
    remaining,
    ...(resetAt !== undefined ? { resetAt } : {}),
  };
}

function parseTokenMetadata(headers: Headers | undefined): {
  tokenType: "classic" | "fine-grained";
  oauthScopes: string[];
  tokenExpiration?: string;
  rateLimit?: DoctorRateLimit;
} {
  const hasOAuthScopes = headers?.has("x-oauth-scopes") ?? false;
  const rawScopes = headers?.get("x-oauth-scopes") ?? "";
  const oauthScopes = rawScopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);

  const rawExpiry = headers?.get("github-authentication-token-expiration")?.trim();
  const tokenExpiration = rawExpiry && rawExpiry.length > 0 ? rawExpiry : undefined;
  const rateLimit = parseRateLimit(headers);

  return {
    tokenType: hasOAuthScopes ? "classic" : "fine-grained",
    oauthScopes,
    ...(tokenExpiration !== undefined ? { tokenExpiration } : {}),
    ...(rateLimit !== undefined ? { rateLimit } : {}),
  };
}

/**
 * Validate GitHub connectivity, inspect token metadata and rate limit, report spec stats,
 * and generate redacted MCP client snippets.
 */
export async function runDoctor(
  config: GitHubConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
  specOverride?: OpenApiDocument,
): Promise<DoctorReport> {
  let userHeaders: Headers | undefined;
  const capturingFetch: typeof fetch = async (input, init) => {
    const response = await fetchImpl(input, init);
    userHeaders = response.headers;
    return response;
  };

  const request = createGitHubRequester(config, capturingFetch);
  const userPayload = await request({ method: "GET", path: "/user" });
  const user = parseUserPayload(userPayload);
  const meta = parseTokenMetadata(userHeaders);
  const resolvedOrigins = resolveOrigins(config.apiUrl);

  return {
    ok: true,
    origins: {
      api: trimTrailingSlash(resolvedOrigins.api),
      uploads: trimTrailingSlash(resolvedOrigins.uploads),
      graphql: trimTrailingSlash(resolvedOrigins.graphql),
    },
    spec: collectSpecSummary(config.spec, specOverride),
    readOnly: config.readOnly,
    ...(config.filesDir !== undefined ? { filesDir: config.filesDir } : {}),
    tokenType: meta.tokenType,
    oauthScopes: meta.oauthScopes,
    ...(meta.tokenExpiration !== undefined ? { tokenExpiration: meta.tokenExpiration } : {}),
    ...(meta.rateLimit !== undefined ? { rateLimit: meta.rateLimit } : {}),
    user,
    permissionTableUrl: PERMISSION_TABLE_URL,
    snippets: buildClientConfigSnippets(config),
  };
}

function formatTokenTypeLine(report: DoctorReport): string {
  if (report.tokenType === "classic") {
    const scopeText = report.oauthScopes.length > 0 ? report.oauthScopes.join(", ") : "none";
    return `classic (X-OAuth-Scopes: ${scopeText})`;
  }
  return "fine-grained (X-OAuth-Scopes header absent)";
}

function formatRateLimitLine(rateLimit: DoctorRateLimit | undefined): string {
  if (!rateLimit) {
    return "not reported";
  }
  const resetSuffix = rateLimit.resetAt ? ` (resets ${rateLimit.resetAt})` : "";
  return `${rateLimit.remaining}/${rateLimit.limit} remaining${resetSuffix}`;
}

/**
 * Render a human-readable diagnostic report and ready-to-copy MCP client configs.
 */
export function formatDoctorReport(report: DoctorReport): string {
  const ghesSuffix = report.spec.ghesVersion ? ` v${report.spec.ghesVersion}` : "";
  const userSuffix = report.user.name ? ` (${report.user.name})` : "";
  const filesStatus = report.filesDir
    ? `enabled (${report.filesDir})`
    : "disabled (pass --files-dir <dir> or set GITHUB_FILES_DIR)";

  const lines = [
    "GitHub Code Mode MCP Doctor",
    "==========================",
    "Status:       OK",
    `API Origin:   ${report.origins.api}`,
    `Uploads:      ${report.origins.uploads}`,
    `GraphQL:      ${report.origins.graphql}`,
    `Mode:         ${report.readOnly ? "read-only (writes blocked; /markdown and GraphQL queries allowed)" : "read-write"}`,
    `User:         @${report.user.login}${userSuffix}`,
    `Token Type:   ${formatTokenTypeLine(report)}`,
    `Token Expiry: ${report.tokenExpiration ?? "not reported"}`,
    `Rate Limit:   ${formatRateLimitLine(report.rateLimit)}`,
    `Files Dir:    ${filesStatus}`,
    `Spec:         ${report.spec.id}${ghesSuffix} (${report.spec.endpoints} endpoints across ${report.spec.paths} paths, ${report.spec.schemas} schemas)`,
    `Permissions:  ${report.permissionTableUrl}`,
    "",
    "--- Claude Desktop / Cursor / Antigravity (npx) ---",
    report.snippets.npx.claudeDesktop,
    "",
    "--- VS Code .vscode/mcp.json (npx) ---",
    report.snippets.npx.vscode,
    "",
    "--- Claude Desktop / Cursor / Antigravity (pnx) ---",
    report.snippets.pnx.claudeDesktop,
    "",
    "--- VS Code .vscode/mcp.json (pnx) ---",
    report.snippets.pnx.vscode,
  ];

  return lines.join("\n");
}
