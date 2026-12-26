import type { RequestOptions } from "@cloudflare/codemode/mcp";
import {
  expandFileMarkers,
  FILES_DIR_DISABLED_MESSAGE,
  resolveInFilesDir,
  type SavedFileResult,
  saveResponse,
} from "../files/files-dir.js";
import { buildAuthHeaders, type GitHubOrigins, resolveOrigins } from "./auth.js";
import type { GitHubConfig } from "./config.js";
import { extractGraphQLQuery, isGraphQLReadOnlyQuery } from "./read-only.js";
import { assertNotSunsetEndpoint } from "./sunset-endpoints.js";

export const SAFE_READ_ONLY_POST_PATHS: ReadonlySet<string> = new Set([
  "/markdown",
  "/markdown/raw",
]);

export const ALLOWED_ACCEPT_TYPES: ReadonlySet<string> = new Set([
  "application/vnd.github+json",
  "application/vnd.github.raw",
  "application/vnd.github.raw+json",
  "application/vnd.github.html+json",
  "application/vnd.github.diff",
  "application/vnd.github.patch",
  "application/vnd.github.sha",
  "application/octet-stream",
]);

export const DEFAULT_TEXT_RESPONSE_MAX_CHARS = 24_000;

const ALLOWED_HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const RETRYABLE_STATUS_CODES = new Set([429, 503]);
const MAX_REDIRECT_HOPS = 3;
const MAX_RETRY_DELAY_MS = 30_000;
const BASE_BACKOFF_MS = 250;
const RELEASE_ASSET_UPLOAD_RE = /^\/repos\/[^/]+\/[^/]+\/releases\/\d+\/assets$/;
const GRAPHQL_PATH = "/graphql";
const PERMISSION_DOCS_REF = 'see README "Fine-grained token permissions"';

export interface GitHubRequestOptions extends Omit<RequestOptions, "method"> {
  method: RequestOptions["method"] | string;
  accept?: string;
  saveTo?: string;
}

export type GitHubRequester = (options: GitHubRequestOptions) => Promise<unknown>;

export interface BinaryResponseNote {
  contentType: string;
  bytes: number;
  note: string;
}

export interface GitHubErrorDetails {
  message?: string;
  documentation_url?: string;
  errors: unknown[];
  acceptedPermissions?: string;
  acceptedOAuthScopes?: string;
  rateLimitReset?: string;
  hint?: string;
  data?: unknown;
}

/**
 * Structured error thrown when the GitHub API returns a non-2xx HTTP status or GraphQL errors.
 */
export class GitHubApiError extends Error {
  readonly status: number;
  readonly details: GitHubErrorDetails;
  readonly documentation_url?: string;
  readonly errors: unknown[];

  constructor(message: string, status: number, details: GitHubErrorDetails) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.details = details;
    this.documentation_url = details.documentation_url;
    this.errors = details.errors;
  }
}

interface ValidatedPath {
  pathname: string;
  normalizedEndpointPath: string;
  inlineSearch: string | undefined;
}

interface RouteResolution {
  url: URL;
  isReleaseUpload: boolean;
  isGraphql: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeMethod(rawMethod: string): string {
  const method = rawMethod.trim().toUpperCase();
  if (!ALLOWED_HTTP_METHODS.has(method)) {
    throw new Error(`Unsupported HTTP method "${rawMethod}"`);
  }
  return method;
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function assertSafePathSegments(pathname: string): void {
  for (const segment of pathname.split("/")) {
    if (segment === "") {
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error(`SSRF guard rejected malformed percent-encoding in path "${pathname}"`);
    }
    if (hasControlChars(decoded)) {
      throw new Error(`SSRF guard rejected control characters in path "${pathname}"`);
    }
    if (
      segment === "." ||
      segment === ".." ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\")
    ) {
      throw new Error(`SSRF guard blocked path traversal in "${pathname}"`);
    }
  }
}

function extractValidatedPath(rawPath: string): ValidatedPath {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new Error("SSRF guard rejected empty GitHub request path");
  }
  if (hasControlChars(rawPath)) {
    throw new Error("SSRF guard rejected control characters in GitHub request path");
  }
  if (rawPath.includes("\\") || /%5c/i.test(rawPath) || rawPath.includes("#")) {
    throw new Error(`SSRF guard rejected unsafe path characters in "${rawPath}"`);
  }
  if (
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath) ||
    rawPath.startsWith("//") ||
    !rawPath.startsWith("/")
  ) {
    throw new Error(`SSRF guard requires a relative GitHub path starting with "/": "${rawPath}"`);
  }

  const queryIndex = rawPath.indexOf("?");
  const pathname = queryIndex === -1 ? rawPath : rawPath.slice(0, queryIndex);
  const inlineSearch = queryIndex === -1 ? undefined : rawPath.slice(queryIndex + 1);

  assertSafePathSegments(pathname);

  const collapsed = pathname.replace(/\/+/g, "/");
  const normalizedEndpointPath =
    collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;

  return { pathname, normalizedEndpointPath, inlineSearch };
}

function appendQueryParams(
  target: URL,
  inlineSearch: string | undefined,
  query: GitHubRequestOptions["query"],
): void {
  if (inlineSearch) {
    const inlineParams = new URLSearchParams(inlineSearch);
    for (const [key, value] of inlineParams.entries()) {
      target.searchParams.append(key, value);
    }
  }
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        target.searchParams.set(key, String(value));
      }
    }
  }
}

function assertTargetInsideOrigin(target: URL, baseUrl: URL): void {
  if (target.origin !== baseUrl.origin || target.username !== "" || target.password !== "") {
    throw new Error(`SSRF guard blocked request escaping configured origin "${baseUrl.origin}"`);
  }
  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  if (
    basePath !== "" &&
    target.pathname !== basePath &&
    !target.pathname.startsWith(`${basePath}/`)
  ) {
    throw new Error(`SSRF guard blocked request escaping base path "${basePath}"`);
  }
}

function resolveRoute(
  origins: GitHubOrigins,
  method: string,
  validated: ValidatedPath,
  query: GitHubRequestOptions["query"],
): RouteResolution {
  const isGraphql = method === "POST" && validated.normalizedEndpointPath === GRAPHQL_PATH;
  const isReleaseUpload =
    method === "POST" && RELEASE_ASSET_UPLOAD_RE.test(validated.normalizedEndpointPath);

  if (isGraphql) {
    const target = new URL(origins.graphql.href);
    appendQueryParams(target, validated.inlineSearch, query);
    assertTargetInsideOrigin(target, origins.graphql);
    return { url: target, isReleaseUpload: false, isGraphql: true };
  }

  const baseOrigin = isReleaseUpload ? origins.uploads : origins.api;
  const basePath = baseOrigin.pathname.replace(/\/+$/, "");
  const target = new URL(`${baseOrigin.origin}${basePath}${validated.pathname}`);
  appendQueryParams(target, validated.inlineSearch, query);
  assertTargetInsideOrigin(target, baseOrigin);

  if (isReleaseUpload) {
    const assetName = target.searchParams.get("name")?.trim();
    if (!assetName) {
      throw new Error(
        "Release asset upload requires query.name (the filename for the uploaded asset)",
      );
    }
  }

  return { url: target, isReleaseUpload, isGraphql: false };
}

function assertReadOnlyAllowed(
  readOnly: boolean,
  method: string,
  normalizedEndpointPath: string,
  body: unknown,
): void {
  if (!readOnly || method === "GET" || method === "HEAD") {
    return;
  }
  if (method === "POST" && SAFE_READ_ONLY_POST_PATHS.has(normalizedEndpointPath)) {
    return;
  }
  if (method === "POST" && normalizedEndpointPath === GRAPHQL_PATH) {
    const query = extractGraphQLQuery(body);
    if (query === undefined || !isGraphQLReadOnlyQuery(query)) {
      throw new Error("Read-only mode blocked GraphQL mutation, subscription, or invalid query");
    }
    return;
  }
  throw new Error(`Read-only mode blocked ${method} ${normalizedEndpointPath}`);
}

function resolveAcceptHeader(rawAccept: string | undefined): string {
  if (rawAccept === undefined) {
    return "application/vnd.github+json";
  }
  const normalized = rawAccept.trim().toLowerCase();
  if (!ALLOWED_ACCEPT_TYPES.has(normalized)) {
    throw new Error(
      `Unsupported accept media type "${rawAccept}". Allowed types: ${[...ALLOWED_ACCEPT_TYPES].join(", ")}`,
    );
  }
  return normalized;
}

type RequestBody = NonNullable<RequestInit["body"]>;

function isRequestBody(value: unknown): value is RequestBody {
  return (
    typeof value === "string" ||
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer ||
    value instanceof Blob ||
    value instanceof FormData ||
    value instanceof URLSearchParams
  );
}

function serializeRequestBody(
  body: unknown,
  options: GitHubRequestOptions,
  headers: Headers,
  isReleaseUpload: boolean,
): RequestBody {
  if (options.rawBody) {
    if (options.contentType) {
      headers.set("Content-Type", options.contentType);
    } else if (isReleaseUpload || body instanceof Uint8Array || body instanceof ArrayBuffer) {
      headers.set("Content-Type", "application/octet-stream");
    }
    return isRequestBody(body) ? body : JSON.stringify(body);
  }

  if (
    body instanceof FormData ||
    body instanceof URLSearchParams ||
    body instanceof Uint8Array ||
    body instanceof ArrayBuffer ||
    body instanceof Blob
  ) {
    if (options.contentType) {
      headers.set("Content-Type", options.contentType);
    } else if (isReleaseUpload || body instanceof Uint8Array || body instanceof ArrayBuffer) {
      headers.set("Content-Type", "application/octet-stream");
    }
    return body;
  }

  if (
    typeof body === "string" &&
    options.contentType !== undefined &&
    !options.contentType.includes("json")
  ) {
    headers.set("Content-Type", options.contentType);
    return body;
  }

  headers.set("Content-Type", options.contentType ?? "application/json");
  return JSON.stringify(body);
}

function buildRequestHeaders(config: GitHubConfig, accept: string, includeAuth: boolean): Headers {
  const headers = new Headers({
    Accept: accept,
    "User-Agent": `github-codemode-mcp/${config.version}`,
    "X-GitHub-Api-Version": config.apiVersion,
  });
  if (includeAuth) {
    for (const [key, value] of Object.entries(buildAuthHeaders(config.token))) {
      headers.set(key, value);
    }
  }
  return headers;
}

function prepareInitialPayload(
  config: GitHubConfig,
  options: GitHubRequestOptions,
  method: string,
  isReleaseUpload: boolean,
  accept: string,
): { headers: Headers; body: RequestBody | undefined } {
  const headers = buildRequestHeaders(config, accept, true);
  const expandedBody =
    options.body !== undefined ? expandFileMarkers(options.body, config.filesDir) : undefined;

  let body: RequestBody | undefined;
  if (expandedBody !== undefined && method !== "GET" && method !== "HEAD") {
    body = serializeRequestBody(expandedBody, options, headers, isReleaseUpload);
  } else if (options.contentType) {
    headers.set("Content-Type", options.contentType);
  } else if (isReleaseUpload) {
    headers.set("Content-Type", "application/octet-stream");
  }

  return { headers, body };
}

function buildHopHeaders(source: Headers, keepAuth: boolean): Headers {
  const next = new Headers(source);
  if (!keepAuth) {
    next.delete("Authorization");
    next.delete("X-GitHub-Api-Version");
  }
  return next;
}

async function sendWithRedirects(
  fetchImpl: typeof fetch,
  initialUrl: URL,
  initialMethod: string,
  initialHeaders: Headers,
  initialBody: RequestBody | undefined,
  timeoutMs: number,
): Promise<Response> {
  const initialOrigin = initialUrl.origin;
  let currentUrl = initialUrl;
  let currentMethod = initialMethod;
  let currentHeaders = initialHeaders;
  let currentBody = initialBody;
  let canSendAuth = true;

  for (let hops = 0; ; hops += 1) {
    const response = await fetchImpl(currentUrl, {
      method: currentMethod,
      headers: currentHeaders,
      body: currentBody,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!REDIRECT_STATUS_CODES.has(response.status)) {
      return response;
    }

    await response.body?.cancel().catch(() => undefined);
    if (hops >= MAX_REDIRECT_HOPS) {
      throw new Error(`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS})`);
    }

    const location = response.headers.get("location")?.trim();
    if (!location) {
      throw new Error(`Redirect response (${response.status}) missing Location header`);
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new Error(`Redirect response (${response.status}) had invalid Location "${location}"`);
    }

    if (nextUrl.username !== "" || nextUrl.password !== "") {
      throw new Error("SSRF guard blocked redirect with embedded credentials");
    }

    const sameOriginAsInitial = nextUrl.origin === initialOrigin && canSendAuth;
    if (!sameOriginAsInitial) {
      if (nextUrl.protocol !== "https:") {
        throw new Error(`SSRF guard blocked non-HTTPS redirect to "${nextUrl.origin}"`);
      }
      canSendAuth = false;
    }

    const preserveMethod = response.status === 307 || response.status === 308;
    if (!preserveMethod && currentMethod !== "GET" && currentMethod !== "HEAD") {
      currentMethod = "GET";
      currentBody = undefined;
      currentHeaders = buildHopHeaders(currentHeaders, canSendAuth);
      currentHeaders.delete("Content-Type");
    } else {
      currentHeaders = buildHopHeaders(currentHeaders, canSendAuth);
    }
    currentUrl = nextUrl;
  }
}

interface RetryDecision {
  retryable: boolean;
  delayMs: number;
  tooLongToWait: boolean;
  resetIso?: string;
}

function parseRateLimitDelay(response: Response): { delayMs?: number; resetIso?: string } {
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (retryAfter !== undefined && retryAfter.length > 0) {
    if (/^\d+(\.\d+)?$/.test(retryAfter)) {
      const delayMs = Math.max(0, Number(retryAfter) * 1000);
      return { delayMs, resetIso: new Date(Date.now() + delayMs).toISOString() };
    }
    const targetEpochMs = Date.parse(retryAfter);
    if (!Number.isNaN(targetEpochMs)) {
      return {
        delayMs: Math.max(0, targetEpochMs - Date.now()),
        resetIso: new Date(targetEpochMs).toISOString(),
      };
    }
  }

  const resetRaw = response.headers.get("x-ratelimit-reset")?.trim();
  if (resetRaw !== undefined && /^\d+$/.test(resetRaw)) {
    const resetEpochMs = Number(resetRaw) * 1000;
    return {
      delayMs: Math.max(0, resetEpochMs - Date.now()),
      resetIso: new Date(resetEpochMs).toISOString(),
    };
  }

  return {};
}

function isRateLimitForbidden(response: Response): boolean {
  if (response.status !== 403) {
    return false;
  }
  const remaining = response.headers.get("x-ratelimit-remaining")?.trim();
  return remaining === "0" || response.headers.has("retry-after");
}

function evaluateRetry(response: Response, attempt: number): RetryDecision {
  const rateLimited403 = isRateLimitForbidden(response);
  if (!RETRYABLE_STATUS_CODES.has(response.status) && !rateLimited403) {
    return { retryable: false, delayMs: 0, tooLongToWait: false };
  }

  const { delayMs, resetIso } = parseRateLimitDelay(response);
  if (delayMs !== undefined) {
    if (delayMs > MAX_RETRY_DELAY_MS) {
      return { retryable: true, delayMs, tooLongToWait: true, resetIso };
    }
    return { retryable: true, delayMs, tooLongToWait: false, resetIso };
  }

  return {
    retryable: true,
    delayMs: Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_RETRY_DELAY_MS),
    tooLongToWait: false,
  };
}

async function waitDelay(delayMs: number): Promise<void> {
  if (delayMs <= 0) {
    return;
  }
  await new Promise((resolveWait) => {
    setTimeout(resolveWait, delayMs);
  });
}

function isBinaryContentType(contentType: string, rawContentType: string): boolean {
  if (contentType === "" || contentType.includes("json")) {
    return false;
  }
  if (
    contentType.startsWith("text/") ||
    contentType === "application/vnd.github.diff" ||
    contentType === "application/vnd.github.patch" ||
    contentType === "application/vnd.github.sha" ||
    contentType === "application/xml" ||
    contentType.endsWith("+xml") ||
    contentType === "application/javascript" ||
    contentType === "application/yaml" ||
    contentType === "application/x-yaml"
  ) {
    return false;
  }
  if (contentType === "application/vnd.github.raw") {
    return false;
  }
  if (
    rawContentType.toLowerCase().includes("charset=") &&
    contentType !== "application/octet-stream"
  ) {
    return false;
  }
  return true;
}

function truncateTextToBudget(
  text: string,
  maxChars: number = DEFAULT_TEXT_RESPONSE_MAX_CHARS,
): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}\n\n--- TRUNCATED ---\nResponse was ${text.length} chars (limit: ${maxChars}). Use saveTo with --files-dir for the full response.`;
}

async function countStreamBytes(response: Response): Promise<number> {
  if (response.body === null) {
    return 0;
  }
  const reader = response.body.getReader();
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return total;
}

async function parseErrorPayload(response: Response): Promise<unknown> {
  if (
    response.status === 204 ||
    response.status === 205 ||
    response.headers.get("content-length") === "0"
  ) {
    return undefined;
  }
  const text = await response.text();
  if (text.length === 0) {
    return undefined;
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType === "" || contentType.includes("json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function formatErrorItem(item: unknown): string {
  if (typeof item === "string") {
    return item;
  }
  if (isPlainRecord(item)) {
    if (typeof item.message === "string" && item.message.length > 0) {
      return item.message;
    }
    const fields = [item.resource, item.field, item.code]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(".");
    if (fields.length > 0) {
      return fields;
    }
  }
  return JSON.stringify(item);
}

function buildPermissionHint(
  status: number,
  acceptedPermissions: string | undefined,
  acceptedOAuthScopes: string | undefined,
): string | undefined {
  if (acceptedPermissions && acceptedOAuthScopes) {
    return `Missing permission: ${acceptedPermissions} (classic scopes: ${acceptedOAuthScopes}) — ${PERMISSION_DOCS_REF}`;
  }
  if (acceptedPermissions) {
    return `Missing permission: ${acceptedPermissions} — ${PERMISSION_DOCS_REF}`;
  }
  if (acceptedOAuthScopes) {
    return `Required classic token scope(s): ${acceptedOAuthScopes} — ${PERMISSION_DOCS_REF}`;
  }
  if (status === 401 || status === 403 || status === 404) {
    return `Check token permissions — ${PERMISSION_DOCS_REF}`;
  }
  return undefined;
}

function buildGitHubApiError(
  response: Response,
  payload: unknown,
  overrideResetIso?: string,
): GitHubApiError {
  const status = response.status;
  let payloadMessage: string | undefined;
  let documentationUrl: string | undefined;
  let errors: unknown[] = [];

  if (isPlainRecord(payload)) {
    if (typeof payload.message === "string" && payload.message.length > 0) {
      payloadMessage = payload.message;
    }
    if (typeof payload.documentation_url === "string" && payload.documentation_url.length > 0) {
      documentationUrl = payload.documentation_url;
    }
    if (Array.isArray(payload.errors)) {
      errors = payload.errors;
    }
  } else if (typeof payload === "string" && payload.trim().length > 0) {
    payloadMessage = payload.trim();
  }

  const acceptedPermissions =
    response.headers.get("x-accepted-github-permissions")?.trim() || undefined;
  const acceptedOAuthScopes = response.headers.get("x-accepted-oauth-scopes")?.trim() || undefined;
  const { resetIso: parsedResetIso } = parseRateLimitDelay(response);
  const isRateLimited =
    status === 429 || isRateLimitForbidden(response) || overrideResetIso !== undefined;
  const rateLimitReset = isRateLimited ? (overrideResetIso ?? parsedResetIso) : undefined;

  const hints: string[] = [];
  const permissionHint = buildPermissionHint(status, acceptedPermissions, acceptedOAuthScopes);
  if (permissionHint) {
    hints.push(permissionHint);
  }
  if (rateLimitReset) {
    hints.push(`Rate limit resets at ${rateLimitReset}`);
  }
  const hint = hints.length > 0 ? hints.join("; ") : undefined;

  const errorItemsSummary = errors.map(formatErrorItem).filter((item) => item.length > 0);
  const summaryParts = [
    ...(payloadMessage ? [payloadMessage] : []),
    ...(errorItemsSummary.length > 0 ? [errorItemsSummary.join("; ")] : []),
  ];
  const baseSummary =
    summaryParts.length > 0 ? summaryParts.join(" — ") : response.statusText || `HTTP ${status}`;
  const fullMessage = hint
    ? `GitHub API error (${status}): ${baseSummary} (${hint})`
    : `GitHub API error (${status}): ${baseSummary}`;

  return new GitHubApiError(fullMessage, status, {
    ...(payloadMessage !== undefined ? { message: payloadMessage } : {}),
    ...(documentationUrl !== undefined ? { documentation_url: documentationUrl } : {}),
    errors,
    ...(acceptedPermissions !== undefined ? { acceptedPermissions } : {}),
    ...(acceptedOAuthScopes !== undefined ? { acceptedOAuthScopes } : {}),
    ...(rateLimitReset !== undefined ? { rateLimitReset } : {}),
    ...(hint !== undefined ? { hint } : {}),
  });
}

function buildGraphQLError(status: number, payload: Record<string, unknown>): GitHubApiError {
  const rawErrors = Array.isArray(payload.errors) ? payload.errors : [];
  const messages = rawErrors
    .map(formatErrorItem)
    .filter((item) => item.length > 0)
    .join("; ");
  const summary = messages.length > 0 ? messages : "GraphQL query returned errors";

  return new GitHubApiError(`GitHub GraphQL error: ${summary}`, status, {
    message: summary,
    errors: rawErrors,
    ...(payload.data !== undefined ? { data: payload.data } : {}),
  });
}

async function parseSuccessResponse(
  response: Response,
  method: string,
  isGraphql: boolean,
  filesDir: string | undefined,
  saveTo: string | undefined,
): Promise<unknown> {
  if (saveTo !== undefined) {
    return saveResponse(response, filesDir, saveTo);
  }

  if (
    method === "HEAD" ||
    response.status === 204 ||
    response.status === 205 ||
    response.headers.get("content-length") === "0"
  ) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }

  const rawContentType = response.headers.get("content-type")?.trim() ?? "";
  const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (isBinaryContentType(mediaType, rawContentType)) {
    const bytes = await countStreamBytes(response);
    const note: BinaryResponseNote = {
      contentType: mediaType || "application/octet-stream",
      bytes,
      note: "binary omitted; use saveTo with --files-dir",
    };
    return note;
  }

  if (mediaType === "application/vnd.github.raw") {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.includes(0)) {
      const note: BinaryResponseNote = {
        contentType: mediaType,
        bytes: bytes.byteLength,
        note: "binary omitted; use saveTo with --files-dir",
      };
      return note;
    }
    return truncateTextToBudget(new TextDecoder().decode(bytes));
  }

  const text = await response.text();
  if (text.length === 0) {
    return undefined;
  }

  if (mediaType === "" || mediaType.includes("json")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (
        isGraphql &&
        isPlainRecord(parsed) &&
        Array.isArray(parsed.errors) &&
        parsed.errors.length > 0
      ) {
        throw buildGraphQLError(response.status, parsed);
      }
      return parsed;
    } catch (error: unknown) {
      if (error instanceof GitHubApiError) {
        throw error;
      }
      return truncateTextToBudget(text);
    }
  }

  return truncateTextToBudget(text);
}

function validateSaveToTarget(filesDir: string | undefined, saveTo: string | undefined): void {
  if (saveTo === undefined) {
    return;
  }
  if (filesDir === undefined) {
    throw new Error(FILES_DIR_DISABLED_MESSAGE);
  }
  resolveInFilesDir(filesDir, saveTo, { createParents: false });
}

/**
 * Creates an SSRF-locked, read-only-guarded GitHub HTTP requester supporting uploads,
 * GraphQL passthrough, safe cross-origin redirects, rate-limit retries, and local file helpers.
 */
export function createGitHubRequester(
  config: GitHubConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
): GitHubRequester {
  const origins = resolveOrigins(config.apiUrl);

  return async (options: GitHubRequestOptions): Promise<unknown> => {
    const method = normalizeMethod(options.method);
    const validatedPath = extractValidatedPath(options.path);
    assertNotSunsetEndpoint(validatedPath.normalizedEndpointPath);
    const accept = resolveAcceptHeader(options.accept);
    validateSaveToTarget(config.filesDir, options.saveTo);

    assertReadOnlyAllowed(
      config.readOnly,
      method,
      validatedPath.normalizedEndpointPath,
      options.body,
    );

    const route = resolveRoute(origins, method, validatedPath, options.query);
    assertNotSunsetEndpoint(validatedPath.normalizedEndpointPath, route.url.searchParams);
    const prepared = prepareInitialPayload(config, options, method, route.isReleaseUpload, accept);

    for (let attempt = 0; attempt <= config.maxRetries; attempt += 1) {
      const response = await sendWithRedirects(
        fetchImpl,
        route.url,
        method,
        prepared.headers,
        prepared.body,
        config.timeoutMs,
      );

      const retry = evaluateRetry(response, attempt);
      if (retry.retryable && attempt < config.maxRetries) {
        if (retry.tooLongToWait) {
          const payload = await parseErrorPayload(response);
          throw buildGitHubApiError(response, payload, retry.resetIso);
        }
        await response.body?.cancel().catch(() => undefined);
        await waitDelay(retry.delayMs);
        continue;
      }

      if (!response.ok) {
        const payload = await parseErrorPayload(response);
        throw buildGitHubApiError(response, payload, retry.resetIso);
      }

      return parseSuccessResponse(
        response,
        method,
        route.isGraphql,
        config.filesDir,
        options.saveTo,
      );
    }

    throw new GitHubApiError("GitHub request exhausted retries", 503, {
      message: "Retry attempts exhausted",
      errors: [],
    });
  };
}

export type { SavedFileResult };
