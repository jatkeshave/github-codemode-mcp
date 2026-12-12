import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAuthHeaders, resolveOrigins } from "../../src/github/auth.js";
import { loadEnvIfPresent, loadGitHubConfig, parseGitHubConfig } from "../../src/github/config.js";

describe("loadEnvIfPresent", () => {
  const tempDirs: string[] = [];
  const originalEnvKeys = new Set(Object.keys(process.env));
  const trackedKeys = ["GITHUB_TEST_EXISTING", "GITHUB_TEST_FROM_FILE"];

  afterEach(() => {
    for (const key of trackedKeys) {
      if (!originalEnvKeys.has(key)) {
        delete process.env[key];
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("returns false without throwing when .env file is missing", () => {
    const missingDir = mkdtempSync(join(tmpdir(), "github-mcp-missing-env-"));
    tempDirs.push(missingDir);

    expect(loadEnvIfPresent(join(missingDir, ".env"))).toBe(false);
  });

  it("returns false when default .env is absent in cwd", () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "github-mcp-empty-cwd-"));
    tempDirs.push(emptyDir);
    const previousCwd = process.cwd();
    process.chdir(emptyDir);
    try {
      expect(loadEnvIfPresent()).toBe(false);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("populates unset vars from .env without overwriting existing process.env vars", () => {
    const dir = mkdtempSync(join(tmpdir(), "github-mcp-env-"));
    tempDirs.push(dir);
    const envPath = join(dir, ".env");
    writeFileSync(
      envPath,
      "GITHUB_TEST_EXISTING=from_file\nGITHUB_TEST_FROM_FILE=loaded_value\n",
      "utf8",
    );

    process.env.GITHUB_TEST_EXISTING = "already_set";
    delete process.env.GITHUB_TEST_FROM_FILE;

    expect(loadEnvIfPresent(envPath)).toBe(true);
    expect(process.env.GITHUB_TEST_EXISTING).toBe("already_set");
    expect(process.env.GITHUB_TEST_FROM_FILE).toBe("loaded_value");
  });
});

describe("parseGitHubConfig and auth helpers", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("parses default dotcom config with GITHUB_TOKEN and Bearer auth headers", () => {
    const warn = vi.fn();
    const config = parseGitHubConfig(
      {
        GITHUB_TOKEN: "github_pat_example123",
        GITHUB_API_URL: "",
        GITHUB_SPEC: "",
        GITHUB_API_VERSION: "",
        GITHUB_READ_ONLY: "",
        GITHUB_TIMEOUT_MS: "",
        GITHUB_MAX_RETRIES: "",
        GITHUB_FILES_DIR: "",
      },
      undefined,
      warn,
    );

    expect(config).toEqual({
      token: "github_pat_example123",
      apiUrl: "https://api.github.com",
      spec: "dotcom",
      apiVersion: "2022-11-28",
      readOnly: false,
      timeoutMs: 30_000,
      maxRetries: 2,
      version: "0.1.0",
    });
    expect(warn).not.toHaveBeenCalled();
    expect(buildAuthHeaders(config.token)).toEqual({
      Authorization: "Bearer github_pat_example123",
    });

    const origins = resolveOrigins(config.apiUrl);
    expect(origins.api.href).toBe("https://api.github.com/");
    expect(origins.uploads.href).toBe("https://uploads.github.com/");
    expect(origins.graphql.href).toBe("https://api.github.com/graphql");
  });

  it("supports GH_TOKEN and GITHUB_PAT fallbacks with GITHUB_TOKEN taking precedence", () => {
    expect(
      loadGitHubConfig({
        GITHUB_TOKEN: "primary-tok",
        GH_TOKEN: "gh-tok",
        GITHUB_PAT: "pat-tok",
      }).token,
    ).toBe("primary-tok");

    expect(
      loadGitHubConfig({
        GITHUB_TOKEN: "",
        GH_TOKEN: "gh-tok",
        GITHUB_PAT: "pat-tok",
      }).token,
    ).toBe("gh-tok");

    expect(
      loadGitHubConfig({
        GITHUB_PAT: "pat-tok",
      }).token,
    ).toBe("pat-tok");
  });

  it("resolves GHES, GHEC data residency, and localhost origins", () => {
    const ghesOrigins = resolveOrigins("https://git.corp.example.com/api/v3");
    expect(ghesOrigins.api.href).toBe("https://git.corp.example.com/api/v3");
    expect(ghesOrigins.uploads.href).toBe("https://git.corp.example.com/api/uploads");
    expect(ghesOrigins.graphql.href).toBe("https://git.corp.example.com/api/graphql");

    const ghecOrigins = resolveOrigins("https://api.acme.ghe.com");
    expect(ghecOrigins.api.href).toBe("https://api.acme.ghe.com/");
    expect(ghecOrigins.uploads.href).toBe("https://uploads.acme.ghe.com/");
    expect(ghecOrigins.graphql.href).toBe("https://api.acme.ghe.com/graphql");

    const localConfig = parseGitHubConfig({
      GITHUB_TOKEN: "tok",
      GITHUB_API_URL: "http://127.0.0.1:8080/",
    });
    expect(localConfig.apiUrl).toBe("http://127.0.0.1:8080");
    const localOrigins = resolveOrigins(localConfig.apiUrl);
    expect(localOrigins.uploads.href).toBe("http://127.0.0.1:8080/");
    expect(localOrigins.graphql.href).toBe("http://127.0.0.1:8080/graphql");
  });

  it("warns on stderr callback when ghes spec is used with api.github.com", () => {
    const warn = vi.fn();
    const config = parseGitHubConfig(
      {
        GITHUB_TOKEN: "tok",
        GITHUB_SPEC: "ghes",
      },
      undefined,
      warn,
    );

    expect(config.spec).toBe("ghes");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/ghes/i);

    const warnGhesHost = vi.fn();
    parseGitHubConfig(
      {
        GITHUB_TOKEN: "tok",
        GITHUB_API_URL: "https://github.acme.com/api/v3",
        GITHUB_SPEC: "ghes",
      },
      undefined,
      warnGhesHost,
    );
    expect(warnGhesHost).not.toHaveBeenCalled();
  });

  it("rejects missing, whitespace, or newline tokens", () => {
    expect(() => parseGitHubConfig({})).toThrow(/Missing GitHub token/i);
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "   " })).toThrow(/Missing GitHub token/i);
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "bad\ntoken" })).toThrow(/newline/i);
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "bad\rtoken" })).toThrow(/newline/i);
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "trailing-newline\n" })).toThrow(/newline/i);
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "bad token" })).toThrow(/whitespace/i);
  });

  it("rejects non-localhost http URLs and URLs with credentials, queries, or hashes", () => {
    expect(() =>
      parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_API_URL: "http://api.github.com" }),
    ).toThrow();
    expect(() =>
      parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_API_URL: "http://localhost.evil.com" }),
    ).toThrow();
    expect(() =>
      parseGitHubConfig({
        GITHUB_TOKEN: "tok",
        GITHUB_API_URL: "https://user:pass@api.github.com",
      }),
    ).toThrow();
    expect(() =>
      parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_API_URL: "https://api.github.com?x=1" }),
    ).toThrow();
    expect(() =>
      parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_API_URL: "https://api.github.com#frag" }),
    ).toThrow();
  });

  it("validates GITHUB_FILES_DIR exists and is a directory and supports overrides", () => {
    const dir = mkdtempSync(join(tmpdir(), "github-mcp-files-"));
    tempDirs.push(dir);
    const filePath = join(dir, "not-a-dir.txt");
    writeFileSync(filePath, "hello", "utf8");

    const config = parseGitHubConfig(
      {
        GITHUB_TOKEN: "tok",
        GITHUB_SPEC: "ghec",
        GITHUB_API_VERSION: "2022-11-28",
        GITHUB_READ_ONLY: "1",
        GITHUB_TIMEOUT_MS: "15000",
        GITHUB_MAX_RETRIES: "4",
        GITHUB_FILES_DIR: dir,
      },
      {
        spec: "dotcom",
        readOnly: false,
        version: "1.2.3",
      },
    );

    expect(config.spec).toBe("dotcom");
    expect(config.readOnly).toBe(false);
    expect(config.timeoutMs).toBe(15_000);
    expect(config.maxRetries).toBe(4);
    expect(config.filesDir).toBeTruthy();
    expect(config.version).toBe("1.2.3");

    expect(() =>
      parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_FILES_DIR: join(dir, "missing") }),
    ).toThrow(/does not exist/i);
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_FILES_DIR: filePath })).toThrow(
      /not a directory/i,
    );
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "tok" }, { filesDir: "bad\0dir" })).toThrow(
      /NUL/i,
    );
  });

  it("rejects invalid spec, apiVersion, readOnly, timeoutMs, and maxRetries values", () => {
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_SPEC: "unknown" })).toThrow();
    expect(() =>
      parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_API_VERSION: "invalid-date" }),
    ).toThrow();
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_READ_ONLY: "maybe" })).toThrow();
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_TIMEOUT_MS: "0" })).toThrow();
    expect(() => parseGitHubConfig({ GITHUB_TOKEN: "tok", GITHUB_MAX_RETRIES: "-1" })).toThrow();
  });
});
