import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isPlainRecord, type OpenApiDocument } from "./spec-compactor.js";

export type GitHubSpecId = "dotcom" | "ghec" | "ghes";

export const GITHUB_SPEC_IDS: readonly GitHubSpecId[] = ["dotcom", "ghec", "ghes"];

export const DEFAULT_SPEC: GitHubSpecId = "dotcom";

export const SPEC_FILE_MAP: Readonly<Record<GitHubSpecId, string>> = {
  dotcom: "github-dotcom.min.json",
  ghec: "github-ghec.min.json",
  ghes: "github-ghes.min.json",
};

export const MANIFEST_FILE = "manifest.json";

export interface SpecManifestEntry {
  id: GitHubSpecId;
  file: string;
  sourceUrl: string;
  openapi: string;
  version: string;
  /** GitHub Enterprise Server release (for example "3.17"); only on the `ghes` entry. */
  ghesVersion?: string;
  paths: number;
  endpoints: number;
  schemas: number;
  bytes: number;
  sha256: string;
}

export interface SpecManifest {
  updatedAt: string;
  specs: Record<GitHubSpecId, SpecManifestEntry>;
}

const specCache = new Map<GitHubSpecId, OpenApiDocument>();

export function isGitHubSpecId(value: unknown): value is GitHubSpecId {
  return typeof value === "string" && Object.hasOwn(SPEC_FILE_MAP, value);
}

function assertGitHubSpecId(value: unknown): asserts value is GitHubSpecId {
  if (!isGitHubSpecId(value)) {
    throw new Error(
      `Unknown GitHub spec ID "${String(value)}". Valid IDs: ${GITHUB_SPEC_IDS.join(", ")}`,
    );
  }
}

function specDirCandidates(): string[] {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  return [
    resolve(moduleDir, "specs"),
    resolve(moduleDir, "../specs"),
    resolve(moduleDir, "../../specs"),
    resolve(process.cwd(), "specs"),
  ];
}

/**
 * Resolve the bundled GitHub specs directory across built dist/ and dev/test src/ layouts.
 */
export function resolveSpecsDir(): string {
  const candidates = specDirCandidates();
  const found = candidates.find(
    (dir) =>
      existsSync(resolve(dir, MANIFEST_FILE)) ||
      existsSync(resolve(dir, SPEC_FILE_MAP[DEFAULT_SPEC])),
  );
  if (found === undefined) {
    throw new Error(
      `Unable to locate GitHub OpenAPI specs directory. Searched: ${candidates.join(", ")}`,
    );
  }
  return found;
}

function readSpecFile(specId: GitHubSpecId): OpenApiDocument {
  const filePath = resolve(resolveSpecsDir(), SPEC_FILE_MAP[specId]);
  if (!existsSync(filePath)) {
    throw new Error(`Missing compacted spec file for "${specId}" at ${filePath}`);
  }
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.paths)) {
    throw new Error(`Compacted spec file for "${specId}" at ${filePath} has no paths`);
  }
  return parsed as OpenApiDocument;
}

/**
 * Load one bundled, compacted GitHub OpenAPI 3.x spec (`dotcom`, `ghec`, or `ghes`).
 * Parsed documents are cached per spec ID; treat the result as read-only.
 */
export function loadGitHubSpec(specId: GitHubSpecId = DEFAULT_SPEC): OpenApiDocument {
  assertGitHubSpecId(specId);
  const cached = specCache.get(specId);
  if (cached !== undefined) {
    return cached;
  }
  const doc = readSpecFile(specId);
  specCache.set(specId, doc);
  return doc;
}

/**
 * Read `specs/manifest.json` (source URLs, versions, counts, sizes, and hashes).
 */
export function readSpecManifest(): SpecManifest {
  const filePath = resolve(resolveSpecsDir(), MANIFEST_FILE);
  if (!existsSync(filePath)) {
    throw new Error(`Missing spec manifest at ${filePath}. Run "pnpm run sync:spec".`);
  }
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.specs)) {
    throw new Error(`Invalid spec manifest at ${filePath}`);
  }
  return parsed as unknown as SpecManifest;
}
