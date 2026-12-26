import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { z } from "zod";
import { DEFAULT_PACKAGE_VERSION } from "../identity.js";
import type { GitHubSpecId } from "../spec/load-spec.js";

export interface GitHubConfig {
  token: string;
  apiUrl: string;
  spec: GitHubSpecId;
  apiVersion: string;
  readOnly: boolean;
  timeoutMs: number;
  maxRetries: number;
  filesDir?: string;
  version: string;
}

export type GitHubConfigOverrides = Partial<{
  spec: GitHubSpecId;
  readOnly: boolean;
  filesDir: string;
  version: string;
}>;

const GITHUB_SPEC_IDS = ["dotcom", "ghec", "ghes"] as const satisfies readonly GitHubSpecId[];
const DEFAULT_SPEC_ID: GitHubSpecId = "dotcom";
const DEFAULT_API_URL = "https://api.github.com";
const DEFAULT_API_VERSION = "2022-11-28";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_VERSION = DEFAULT_PACKAGE_VERSION;
const TOKEN_ENV_NAMES = ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_PAT"] as const;

const specIdSchema = z.enum(GITHUB_SPEC_IDS);
const booleanEnvSchema = z.enum(["true", "false", "1", "0"]);

function addUrlIssue(ctx: z.RefinementCtx, message: string): void {
  ctx.addIssue({ code: "custom", message });
}

function tryParseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function isAllowedProtocol(parsed: URL): boolean {
  if (parsed.protocol === "https:") {
    return true;
  }
  return (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  );
}

function validateApiUrl(value: string, ctx: z.RefinementCtx): void {
  if (value.includes("?") || value.includes("#")) {
    addUrlIssue(ctx, "GITHUB_API_URL must not contain query parameters or hash fragments");
    return;
  }
  const parsed = tryParseUrl(value);
  if (parsed === undefined) {
    addUrlIssue(ctx, "GITHUB_API_URL must be a valid URL");
    return;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    addUrlIssue(ctx, "GITHUB_API_URL must not contain embedded credentials");
    return;
  }
  if (!isAllowedProtocol(parsed)) {
    addUrlIssue(
      ctx,
      "GITHUB_API_URL must use https:// (http:// is allowed only for localhost or 127.0.0.1)",
    );
  }
}

const apiUrlSchema = z
  .string()
  .trim()
  .min(1, "GITHUB_API_URL must not be empty")
  .superRefine(validateApiUrl)
  .transform((value) => {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  });

const tokenSchema = z
  .string()
  .refine((value) => !/[\r\n]/.test(value), "GITHUB_TOKEN must not contain newline characters")
  .trim()
  .min(1, "GITHUB_TOKEN must not be empty")
  .refine((value) => !/\s/.test(value), "GITHUB_TOKEN must not contain whitespace");

const apiVersionSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "GITHUB_API_VERSION must be a date such as 2022-11-28");

function nonEmptyEnv(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseToken(env: NodeJS.ProcessEnv): string {
  for (const name of TOKEN_ENV_NAMES) {
    const raw = env[name];
    if (raw !== undefined && raw.trim().length > 0) {
      return tokenSchema.parse(raw);
    }
  }
  throw new Error(
    "Missing GitHub token. Set GITHUB_TOKEN (or GH_TOKEN / GITHUB_PAT) to a fine-grained or classic Personal Access Token.",
  );
}

function parseSpec(raw: string | undefined, override: GitHubSpecId | undefined): GitHubSpecId {
  if (override !== undefined) {
    return specIdSchema.parse(override);
  }
  return raw === undefined ? DEFAULT_SPEC_ID : specIdSchema.parse(raw.toLowerCase());
}

function parseReadOnly(raw: string | undefined, override: boolean | undefined): boolean {
  if (override !== undefined) {
    return z.boolean().parse(override);
  }
  if (raw === undefined) {
    return false;
  }
  const normalized = booleanEnvSchema.parse(raw.toLowerCase());
  return normalized === "true" || normalized === "1";
}

function parseIntegerOption(
  rawValue: string | undefined,
  envName: string,
  minValue: number,
  defaultValue: number,
): number {
  if (rawValue === undefined) {
    return defaultValue;
  }
  if (!/^-?\d+$/.test(rawValue)) {
    throw new Error(`${envName} must be an integer, received "${rawValue}"`);
  }
  return z.number().int().min(minValue).parse(Number(rawValue));
}

function parseVersion(override: string | undefined): string {
  if (override === undefined) {
    return DEFAULT_VERSION;
  }
  return z.string().trim().min(1, "Version override must not be empty").parse(override);
}

/**
 * Resolves the files folder to an absolute real path. The folder must exist and be a directory.
 */
export function resolveFilesDir(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  if (raw.includes("\0")) {
    throw new Error("GITHUB_FILES_DIR must not contain NUL characters");
  }
  const absolute = resolve(process.cwd(), raw.trim());
  if (!existsSync(absolute)) {
    throw new Error(`GITHUB_FILES_DIR / --files-dir does not exist: ${absolute}`);
  }
  const real = realpathSync(absolute);
  if (!statSync(real).isDirectory()) {
    throw new Error(`GITHUB_FILES_DIR / --files-dir is not a directory: ${absolute}`);
  }
  return real;
}

function isDotcomApiUrl(apiUrl: string): boolean {
  return new URL(apiUrl).hostname === "api.github.com";
}

function warnOnSpecMismatch(config: GitHubConfig, warn: (message: string) => void): void {
  if (config.spec === "ghes" && isDotcomApiUrl(config.apiUrl)) {
    warn(
      "Warning: GITHUB_SPEC=ghes is used with https://api.github.com. Set GITHUB_API_URL to https://<host>/api/v3 for GitHub Enterprise Server.",
    );
  }
}

function writeStderr(message: string): void {
  process.stderr.write(`${message}\n`);
}

/**
 * Loads environment variables from a `.env` file when it exists without throwing `ENOENT`.
 */
export function loadEnvIfPresent(envFilePath?: string): boolean {
  const candidate = envFilePath && envFilePath.trim().length > 0 ? envFilePath : ".env";
  const targetPath = resolve(process.cwd(), candidate);
  if (!existsSync(targetPath)) {
    return false;
  }
  process.loadEnvFile(targetPath);
  return true;
}

/**
 * Parses and validates the GitHub token, API URL, spec, read-only guard, retries, and files folder.
 * Warnings (never secrets) go to `warn`, which writes to stderr by default.
 */
export function parseGitHubConfig(
  env: NodeJS.ProcessEnv,
  overrides?: GitHubConfigOverrides,
  warn: (message: string) => void = writeStderr,
): GitHubConfig {
  const filesDir = resolveFilesDir(overrides?.filesDir ?? nonEmptyEnv(env.GITHUB_FILES_DIR));
  const config: GitHubConfig = {
    token: parseToken(env),
    apiUrl: apiUrlSchema.parse(nonEmptyEnv(env.GITHUB_API_URL) ?? DEFAULT_API_URL),
    spec: parseSpec(nonEmptyEnv(env.GITHUB_SPEC), overrides?.spec),
    apiVersion: apiVersionSchema.parse(nonEmptyEnv(env.GITHUB_API_VERSION) ?? DEFAULT_API_VERSION),
    readOnly: parseReadOnly(nonEmptyEnv(env.GITHUB_READ_ONLY), overrides?.readOnly),
    timeoutMs: parseIntegerOption(
      nonEmptyEnv(env.GITHUB_TIMEOUT_MS),
      "GITHUB_TIMEOUT_MS",
      1,
      DEFAULT_TIMEOUT_MS,
    ),
    maxRetries: parseIntegerOption(
      nonEmptyEnv(env.GITHUB_MAX_RETRIES),
      "GITHUB_MAX_RETRIES",
      0,
      DEFAULT_MAX_RETRIES,
    ),
    ...(filesDir !== undefined ? { filesDir } : {}),
    version: parseVersion(overrides?.version),
  };
  warnOnSpecMismatch(config, warn);
  return config;
}

/**
 * Alias of {@link parseGitHubConfig}.
 */
export const loadGitHubConfig = parseGitHubConfig;
