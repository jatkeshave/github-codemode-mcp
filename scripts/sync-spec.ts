import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_SPEC,
  GITHUB_SPEC_IDS,
  type GitHubSpecId,
  MANIFEST_FILE,
  readSpecManifest,
  SPEC_FILE_MAP,
  type SpecManifest,
  type SpecManifestEntry,
} from "../src/spec/load-spec.js";
import {
  compactGitHubSpec,
  countSpecOperations,
  countSpecSchemas,
  isPlainRecord,
  type OpenApiDocument,
} from "../src/spec/spec-compactor.js";

const GITHUB_SPEC_REPO = "github/rest-api-description";
const GITHUB_SPEC_BRANCH = "main";
const CONTENTS_API_URL = `https://api.github.com/repos/${GITHUB_SPEC_REPO}/contents/descriptions?ref=${GITHUB_SPEC_BRANCH}`;
const RAW_BASE_URL = `https://raw.githubusercontent.com/${GITHUB_SPEC_REPO}/${GITHUB_SPEC_BRANCH}/descriptions`;
const SYNC_USER_AGENT = "github-codemode-mcp-spec-sync";
const GHES_DIR_RE = /^ghes-(\d+(?:\.\d+)+)$/;

interface SpecTarget {
  specId: GitHubSpecId;
  url: string;
  outFile: string;
  ghesVersion?: string;
}

interface RepoContentEntry {
  name?: unknown;
  type?: unknown;
}

export function buildGitHubHeaders(accept: string, includeAuth = false): Record<string, string> {
  const headers: Record<string, string> = {
    accept,
    "user-agent": SYNC_USER_AGENT,
  };
  if (!includeAuth) {
    return headers;
  }
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (token && token.trim().length > 0) {
    headers.authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

function parseVersionParts(version: string): number[] {
  return version.split(".").map((part) => Number.parseInt(part, 10));
}

/**
 * Compare two numeric dotted version strings (`a` vs `b`) in ascending order.
 */
export function compareVersions(a: string, b: string): number {
  const partsA = parseVersionParts(a);
  const partsB = parseVersionParts(b);
  const len = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < len; i += 1) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA !== numB) {
      return numA - numB;
    }
  }
  return 0;
}

/**
 * Pick the highest `ghes-<version>` release directory from GitHub contents API entries.
 */
export function selectLatestGhesVersion(entries: readonly RepoContentEntry[]): string {
  const versions: string[] = [];
  for (const entry of entries) {
    if (entry.type !== "dir" || typeof entry.name !== "string") {
      continue;
    }
    const match = GHES_DIR_RE.exec(entry.name);
    if (match?.[1]) {
      versions.push(match[1]);
    }
  }

  if (versions.length === 0) {
    throw new Error(`No ghes-* directories found in ${CONTENTS_API_URL}`);
  }

  versions.sort((a, b) => compareVersions(b, a));
  const latest = versions[0];
  if (!latest) {
    throw new Error(`No ghes-* directories found in ${CONTENTS_API_URL}`);
  }
  return latest;
}

async function fetchLatestGhesVersion(fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(CONTENTS_API_URL, {
    headers: buildGitHubHeaders("application/vnd.github+json", true),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to list GitHub OpenAPI descriptions (${CONTENTS_API_URL}): HTTP ${response.status} ${response.statusText}`,
    );
  }
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error(`Unexpected response from ${CONTENTS_API_URL}: expected directory array`);
  }
  return selectLatestGhesVersion(payload as RepoContentEntry[]);
}

function validateOpenApiSpec(raw: unknown, target: SpecTarget): asserts raw is OpenApiDocument {
  if (!isPlainRecord(raw)) {
    throw new Error(`Spec "${target.specId}" from ${target.url} is not a JSON object`);
  }
  if (typeof raw.openapi !== "string" || !raw.openapi.startsWith("3.")) {
    throw new Error(
      `Spec "${target.specId}" must be OpenAPI 3.x (got ${String(raw.openapi ?? "missing")})`,
    );
  }
  if (!isPlainRecord(raw.paths) || Object.keys(raw.paths).length === 0) {
    throw new Error(`Spec "${target.specId}" has no paths`);
  }
}

async function fetchSpec(
  target: SpecTarget,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenApiDocument> {
  const response = await fetchImpl(target.url, {
    headers: buildGitHubHeaders("application/json", false),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${target.specId} spec (${target.url}): HTTP ${response.status} ${response.statusText}`,
    );
  }
  const json: unknown = await response.json();
  validateOpenApiSpec(json, target);
  return json;
}

function buildSpecTargets(ghesVersion: string): readonly SpecTarget[] {
  return [
    {
      specId: DEFAULT_SPEC,
      url: `${RAW_BASE_URL}/api.github.com/api.github.com.json`,
      outFile: SPEC_FILE_MAP.dotcom,
    },
    {
      specId: "ghec",
      url: `${RAW_BASE_URL}/ghec/ghec.json`,
      outFile: SPEC_FILE_MAP.ghec,
    },
    {
      specId: "ghes",
      url: `${RAW_BASE_URL}/ghes-${ghesVersion}/ghes-${ghesVersion}.json`,
      outFile: SPEC_FILE_MAP.ghes,
      ghesVersion,
    },
  ];
}

function writeCompactedSpec(
  specsDir: string,
  target: SpecTarget,
  raw: OpenApiDocument,
): SpecManifestEntry {
  const compacted = compactGitHubSpec(raw, target.specId);
  const buffer = Buffer.from(JSON.stringify(compacted), "utf8");
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  writeFileSync(resolve(specsDir, target.outFile), buffer);

  const infoVersion =
    isPlainRecord(compacted.info) && typeof compacted.info.version === "string"
      ? compacted.info.version
      : "unknown";

  return {
    id: target.specId,
    file: target.outFile,
    sourceUrl: target.url,
    openapi: compacted.openapi,
    version: infoVersion,
    ...(target.ghesVersion !== undefined ? { ghesVersion: target.ghesVersion } : {}),
    paths: Object.keys(compacted.paths).length,
    endpoints: countSpecOperations(compacted),
    schemas: countSpecSchemas(compacted),
    bytes: buffer.byteLength,
    sha256,
  };
}

export async function syncAllSpecs(fetchImpl: typeof fetch = fetch): Promise<SpecManifest> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const specsDir = resolve(rootDir, "specs");
  mkdirSync(specsDir, { recursive: true });

  console.error(`Discovering latest GHES version from ${CONTENTS_API_URL}...`);
  const latestGhesVersion = await fetchLatestGhesVersion(fetchImpl);
  console.error(`Latest GHES version: ${latestGhesVersion}`);

  const targets = buildSpecTargets(latestGhesVersion);
  const entries = {} as Record<GitHubSpecId, SpecManifestEntry>;

  for (const target of targets) {
    console.error(`Fetching ${target.specId} OAS3 spec from ${target.url}...`);
    const raw = await fetchSpec(target, fetchImpl);
    const entry = writeCompactedSpec(specsDir, target, raw);
    entries[target.specId] = entry;
    console.error(
      `Wrote ${target.outFile}: ${entry.endpoints} endpoints across ${entry.paths} paths (${entry.schemas} schemas, ${(entry.bytes / (1024 * 1024)).toFixed(2)} MiB)`,
    );
  }

  const manifest: SpecManifest = {
    updatedAt: new Date().toISOString(),
    specs: entries,
  };

  writeFileSync(resolve(specsDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  console.error(`Wrote specs/${MANIFEST_FILE}`);
  return manifest;
}

/**
 * Recompact existing local `specs/*.min.json` files in place and regenerate `specs/manifest.json`
 * counts, sizes, and SHA-256 hashes while preserving existing `sourceUrl` and `ghesVersion`.
 */
export async function recompactLocalSpecs(): Promise<SpecManifest> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const specsDir = resolve(rootDir, "specs");
  const existingManifest = readSpecManifest();
  const entries = {} as Record<GitHubSpecId, SpecManifestEntry>;

  for (const specId of GITHUB_SPEC_IDS) {
    const existing = existingManifest.specs[specId];
    const target: SpecTarget = {
      specId,
      url: existing.sourceUrl,
      outFile: SPEC_FILE_MAP[specId],
      ...(existing.ghesVersion !== undefined ? { ghesVersion: existing.ghesVersion } : {}),
    };
    const filePath = resolve(specsDir, target.outFile);
    const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    validateOpenApiSpec(raw, target);
    const entry = writeCompactedSpec(specsDir, target, raw);
    entries[specId] = entry;
    console.error(
      `Recompacted ${target.outFile}: ${entry.endpoints} endpoints across ${entry.paths} paths (${entry.schemas} schemas, ${(entry.bytes / (1024 * 1024)).toFixed(2)} MiB)`,
    );
  }

  const manifest: SpecManifest = {
    updatedAt: new Date().toISOString(),
    specs: entries,
  };

  writeFileSync(resolve(specsDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  console.error(`Wrote specs/${MANIFEST_FILE}`);
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const run = process.argv.includes("--local") ? recompactLocalSpecs : syncAllSpecs;
  run().catch((error: unknown) => {
    console.error("Failed to sync GitHub specs:", error);
    process.exitCode = 1;
  });
}
