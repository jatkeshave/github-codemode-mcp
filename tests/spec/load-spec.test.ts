import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Executor } from "@cloudflare/codemode";
import { openApiMcpServer } from "@cloudflare/codemode/mcp";
import { describe, expect, it } from "vitest";
import { compareVersions, selectLatestGhesVersion } from "../../scripts/sync-spec.js";
import { matchSunsetRestPath } from "../../src/github/sunset-endpoints.js";
import {
  DEFAULT_SPEC,
  type GitHubSpecId,
  loadGitHubSpec,
  readSpecManifest,
  resolveSpecsDir,
  SPEC_FILE_MAP,
} from "../../src/spec/load-spec.js";
import {
  countSpecOperations,
  countSpecSchemas,
  GRAPHQL_PATH,
  GRAPHQL_TAG,
} from "../../src/spec/spec-compactor.js";

describe("loadGitHubSpec and readSpecManifest", () => {
  it("defaults to dotcom with >1,000 endpoints and synthetic POST /graphql", () => {
    expect(DEFAULT_SPEC).toBe("dotcom");

    const dotcom = loadGitHubSpec();
    expect(dotcom.paths).toHaveProperty("/repos/{owner}/{repo}");
    expect(dotcom.paths).toHaveProperty("/repos/{owner}/{repo}/releases/{release_id}/assets");
    expect(dotcom.paths).toHaveProperty(GRAPHQL_PATH);

    const graphqlPost = (dotcom.paths[GRAPHQL_PATH] as Record<string, unknown>).post as {
      tags?: string[];
    };
    expect(graphqlPost.tags).toEqual([GRAPHQL_TAG]);
    expect(countSpecOperations(dotcom)).toBeGreaterThan(1000);
  });

  it("loads ghec and ghes specs matching specs/manifest.json counts and hashes", () => {
    const manifest = readSpecManifest();
    const specsDir = resolveSpecsDir();

    expect(manifest.specs.dotcom.ghesVersion).toBeUndefined();
    expect(manifest.specs.ghec.ghesVersion).toBeUndefined();
    expect(manifest.specs.ghes.ghesVersion).toMatch(/^\d+\.\d+$/);

    for (const specId of ["dotcom", "ghec", "ghes"] as const) {
      const entry = manifest.specs[specId];
      const doc = loadGitHubSpec(specId);
      const rawBuffer = readFileSync(resolve(specsDir, SPEC_FILE_MAP[specId]));
      const sha256 = createHash("sha256").update(rawBuffer).digest("hex");

      expect(entry.id).toBe(specId);
      expect(entry.file).toBe(SPEC_FILE_MAP[specId]);
      expect(entry.paths).toBe(Object.keys(doc.paths).length);
      expect(entry.endpoints).toBe(countSpecOperations(doc));
      expect(entry.schemas).toBe(countSpecSchemas(doc));
      expect(entry.bytes).toBe(rawBuffer.byteLength);
      expect(entry.sha256).toBe(sha256);
      expect(doc.paths).toHaveProperty(GRAPHQL_PATH);
    }
  });

  it("omits sunset paths and retains projectsV2 and dependency-graph/sbom across all bundled specs", () => {
    for (const specId of ["dotcom", "ghec", "ghes"] as const) {
      const doc = loadGitHubSpec(specId);
      const paths = Object.keys(doc.paths);
      const sunsetMatches = paths.filter((path) => matchSunsetRestPath(path) !== undefined);
      expect(sunsetMatches).toEqual([]);
      expect(doc.paths).not.toHaveProperty("/teams/{team_id}");
      expect(doc.paths).not.toHaveProperty("/projects/{project_id}");
      expect(doc.paths).not.toHaveProperty("/repos/{owner}/{repo}/import");
      expect(doc.paths).not.toHaveProperty("/authorizations");
      expect(doc.paths).not.toHaveProperty("/applications/grants");
      expect(doc.paths).toHaveProperty("/orgs/{org}/projectsV2");
      expect(doc.paths).toHaveProperty("/repos/{owner}/{repo}/dependency-graph/sbom");
    }
  });

  it("throws for unknown or prototype spec IDs", () => {
    expect(() => loadGitHubSpec("unknown" as GitHubSpecId)).toThrow(/Unknown GitHub spec ID/i);
    expect(() => loadGitHubSpec("toString" as GitHubSpecId)).toThrow(/Unknown GitHub spec ID/i);
  });

  it("loads every compacted spec into openApiMcpServer without error", () => {
    const dummyExecutor: Executor = {
      execute: async () => ({ result: null }),
    };

    for (const specId of ["dotcom", "ghec", "ghes"] as const) {
      const server = openApiMcpServer({
        spec: loadGitHubSpec(specId),
        executor: dummyExecutor,
        name: "github-codemode-mcp",
        version: "0.1.0",
        request: async () => ({}),
      });
      expect(server).toBeDefined();
    }
  });
});

describe("sync-spec GHES version discovery", () => {
  it("compares dotted versions numerically instead of lexicographically", () => {
    expect(compareVersions("3.9", "3.10")).toBeLessThan(0);
    expect(compareVersions("3.23", "3.9")).toBeGreaterThan(0);
    expect(compareVersions("3.23", "3.23")).toBe(0);
  });

  it("selects the newest ghes-* directory from GitHub contents entries", () => {
    const latest = selectLatestGhesVersion([
      { name: "api.github.com", type: "dir" },
      { name: "ghec", type: "dir" },
      { name: "ghes-3.9", type: "dir" },
      { name: "ghes-3.10", type: "dir" },
      { name: "ghes-3.23", type: "dir" },
      { name: "ghes-99.9", type: "file" },
      { name: "ghes-draft", type: "dir" },
    ]);
    expect(latest).toBe("3.23");
  });

  it("throws when no ghes-* directories are present", () => {
    expect(() => selectLatestGhesVersion([{ name: "ghec", type: "dir" }])).toThrow(
      /No ghes-\* directories/i,
    );
  });
});
