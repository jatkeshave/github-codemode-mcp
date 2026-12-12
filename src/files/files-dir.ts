import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const FILES_DIR_DISABLED_MESSAGE =
  "Local file access ($file, $fileBase64, saveTo) is disabled. Start the server with --files-dir <dir> or set GITHUB_FILES_DIR (unavailable in Cloudflare Workers).";

export interface ResolveInFilesDirOptions {
  createParents?: boolean;
  mustExist?: boolean;
}

export interface SavedFileResult {
  savedTo: string;
  bytes: number;
  contentType: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInsideRoot(realRoot: string, candidate: string): boolean {
  const rel = relative(realRoot, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function isInsideOrEqualRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || isInsideRoot(realRoot, candidate);
}

function assertValidRelativeSyntax(relPath: string): string[] {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.trim().length === 0) {
    throw new Error("File path inside files-dir must not be empty");
  }
  if (relPath.includes("\0")) {
    throw new Error("File path inside files-dir must not contain NUL bytes");
  }
  if (relPath.includes("\\")) {
    throw new Error(`File path inside files-dir must not contain backslashes: "${relPath}"`);
  }
  if (isAbsolute(relPath) || relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) {
    throw new Error(`File path must be relative to files-dir: "${relPath}"`);
  }
  if (relPath.endsWith("/")) {
    throw new Error(`File path must not end with "/": "${relPath}"`);
  }

  const segments = relPath.split("/").filter((seg) => seg.length > 0);
  if (segments.length === 0) {
    throw new Error(`File path must name a file inside files-dir: "${relPath}"`);
  }
  for (const seg of segments) {
    if (seg === "..") {
      throw new Error(`Path traversal ".." is not allowed inside files-dir: "${relPath}"`);
    }
  }
  if (segments.every((seg) => seg === ".")) {
    throw new Error(`File path must name a file inside files-dir: "${relPath}"`);
  }
  return segments;
}

function resolveVerifiedRoot(root: string): string {
  if (typeof root !== "string" || root.trim().length === 0) {
    throw new Error(FILES_DIR_DISABLED_MESSAGE);
  }
  if (!existsSync(root)) {
    throw new Error(`Configured files-dir does not exist: ${root}`);
  }
  const realRoot = realpathSync(root);
  if (!statSync(realRoot).isDirectory()) {
    throw new Error(`Configured files-dir is not a directory: ${root}`);
  }
  return realRoot;
}

function verifyExistingPrefixChain(realRoot: string, segments: readonly string[]): void {
  let cursor = realRoot;
  for (let idx = 0; idx < segments.length; idx += 1) {
    const segment = segments[idx];
    if (segment === undefined) {
      continue;
    }
    cursor = resolve(cursor, segment);
    let linkStat: ReturnType<typeof lstatSync>;
    try {
      linkStat = lstatSync(cursor);
    } catch {
      // Remaining components do not exist on disk yet.
      break;
    }

    if (linkStat.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = realpathSync(cursor);
      } catch {
        throw new Error(
          `Dangling symlink inside files-dir is not allowed: "${segments.join("/")}"`,
        );
      }
      const isLast = idx === segments.length - 1;
      const allowed = isLast
        ? isInsideRoot(realRoot, realTarget)
        : isInsideOrEqualRoot(realRoot, realTarget);
      if (!allowed) {
        throw new Error(`Symlink escapes files-dir: "${segments.join("/")}"`);
      }
    }
  }
}

/**
 * Resolves `relPath` strictly inside `root`, rejecting absolute paths, `..`, NUL bytes,
 * and symlinks that escape `root` (verified with `realpathSync`).
 */
export function resolveInFilesDir(
  root: string,
  relPath: string,
  options: ResolveInFilesDirOptions = {},
): string {
  const realRoot = resolveVerifiedRoot(root);
  const segments = assertValidRelativeSyntax(relPath);
  const candidate = resolve(realRoot, relPath);

  if (!isInsideRoot(realRoot, candidate)) {
    throw new Error(`File path escapes files-dir: "${relPath}"`);
  }

  verifyExistingPrefixChain(realRoot, segments);

  if (options.createParents) {
    mkdirSync(dirname(candidate), { recursive: true });
    const realParent = realpathSync(dirname(candidate));
    if (!isInsideOrEqualRoot(realRoot, realParent)) {
      throw new Error(`Parent directory escapes files-dir: "${relPath}"`);
    }
  }

  if (existsSync(candidate)) {
    const realTarget = realpathSync(candidate);
    if (!isInsideRoot(realRoot, realTarget)) {
      throw new Error(`Resolved path escapes files-dir: "${relPath}"`);
    }
    if (statSync(realTarget).isDirectory()) {
      throw new Error(`Path inside files-dir is a directory, expected a file: "${relPath}"`);
    }
    return realTarget;
  }

  if (options.mustExist) {
    throw new Error(`File not found in files-dir: "${relPath}"`);
  }

  return candidate;
}

function readCheckedFileBytes(
  root: string | undefined,
  relPath: unknown,
  maxBytes: number,
): Buffer {
  if (root === undefined) {
    throw new Error(FILES_DIR_DISABLED_MESSAGE);
  }
  if (typeof relPath !== "string") {
    throw new Error("File marker path must be a string");
  }
  const resolved = resolveInFilesDir(root, relPath, { mustExist: true });
  const size = statSync(resolved).size;
  if (size > maxBytes) {
    throw new Error(`File "${relPath}" is ${size} bytes, exceeding the ${maxBytes}-byte limit`);
  }
  return readFileSync(resolved);
}

function isOpaqueBodyValue(value: unknown): boolean {
  return (
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer ||
    value instanceof Blob ||
    value instanceof FormData ||
    value instanceof URLSearchParams
  );
}

function expandNestedValue(
  value: unknown,
  root: string | undefined,
  maxBytes: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (isOpaqueBodyValue(value)) {
    return value;
  }
  if (seen.has(value)) {
    throw new Error("Circular object reference in request body");
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => expandNestedValue(item, root, maxBytes, seen));
    }
    if (!isPlainRecord(value)) {
      return value;
    }

    if (Object.hasOwn(value, "$file")) {
      throw new Error(
        "$file is only supported as the entire top-level body; use { $fileBase64 } inside JSON bodies",
      );
    }

    if (Object.hasOwn(value, "$fileBase64")) {
      if (Object.keys(value).length !== 1) {
        throw new Error("{ $fileBase64 } object must not contain other properties");
      }
      return readCheckedFileBytes(root, value.$fileBase64, maxBytes).toString("base64");
    }

    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = expandNestedValue(child, root, maxBytes, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Expands `{ $file }` (whole-body `Uint8Array`) and nested `{ $fileBase64 }` (base64 strings)
 * inside `body` using files strictly inside `root`.
 */
export function expandFileMarkers(
  body: unknown,
  root: string | undefined,
  maxBytes: number = DEFAULT_MAX_FILE_BYTES,
): unknown {
  if (body === null || body === undefined || typeof body !== "object") {
    return body;
  }
  if (isOpaqueBodyValue(body)) {
    return body;
  }
  if (isPlainRecord(body) && Object.hasOwn(body, "$file")) {
    if (Object.keys(body).length !== 1) {
      throw new Error("{ $file } must be the entire request body with no other properties");
    }
    const bytes = readCheckedFileBytes(root, body.$file, maxBytes);
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  return expandNestedValue(body, root, maxBytes, new WeakSet());
}

function normalizeContentType(response: Response): string {
  const raw = response.headers.get("content-type")?.trim();
  return raw && raw.length > 0 ? raw : "application/octet-stream";
}

/**
 * Streams an HTTP response body to `relPath` inside `root` and returns `{ savedTo, bytes, contentType }`.
 */
export async function saveResponse(
  response: Response,
  root: string | undefined,
  relPath: string,
  maxBytes: number = DEFAULT_MAX_FILE_BYTES,
): Promise<SavedFileResult> {
  if (root === undefined) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(FILES_DIR_DISABLED_MESSAGE);
  }

  const realRoot = resolveVerifiedRoot(root);
  const targetPath = resolveInFilesDir(realRoot, relPath, { createParents: true });
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
    const declaredBytes = Number(contentLengthHeader.trim());
    if (declaredBytes > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Response size (${declaredBytes} bytes) exceeds the ${maxBytes}-byte limit`);
    }
  }

  const contentType = normalizeContentType(response);
  let totalBytes = 0;

  if (response.body === null) {
    const handle = await open(targetPath, "w");
    await handle.close();
  } else {
    const reader = response.body.getReader();
    const handle = await open(targetPath, "w");
    let failed = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`Response exceeded the ${maxBytes}-byte limit`);
        }
        await handle.write(value);
      }
    } catch (error: unknown) {
      failed = true;
      throw error;
    } finally {
      reader.releaseLock();
      await handle.close();
      if (failed) {
        await unlink(targetPath).catch(() => undefined);
      }
    }
  }

  const savedRealPath = realpathSync(targetPath);
  if (!isInsideRoot(realRoot, savedRealPath)) {
    await unlink(targetPath).catch(() => undefined);
    throw new Error(`Saved path escaped files-dir: "${relPath}"`);
  }

  return {
    savedTo: relative(realRoot, savedRealPath).split(sep).join("/"),
    bytes: totalBytes,
    contentType,
  };
}
