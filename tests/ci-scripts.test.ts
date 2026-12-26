import { afterEach, describe, expect, it } from "vitest";
import { findForbiddenSecretFiles } from "../scripts/check-secrets.js";
import { resolveExpectedArchiveSha256 } from "../scripts/mcp-registry.js";
import { buildGitAuthEnv } from "../scripts/push-wiki.js";
import { buildGitHubHeaders } from "../scripts/sync-spec.js";

const ORIGINAL_GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const ORIGINAL_GH_TOKEN = process.env.GH_TOKEN;

afterEach(() => {
  if (ORIGINAL_GITHUB_TOKEN === undefined) {
    delete process.env.GITHUB_TOKEN;
  } else {
    process.env.GITHUB_TOKEN = ORIGINAL_GITHUB_TOKEN;
  }
  if (ORIGINAL_GH_TOKEN === undefined) {
    delete process.env.GH_TOKEN;
  } else {
    process.env.GH_TOKEN = ORIGINAL_GH_TOKEN;
  }
});

describe("findForbiddenSecretFiles", () => {
  it("allows .env.example and ordinary repository files", () => {
    const files = [
      ".env.example",
      "docs/.env.example",
      "packages/app/.env.example",
      "src/index.ts",
      "README.md",
      ".github/workflows/ci.yml",
    ];
    expect(findForbiddenSecretFiles(files)).toEqual([]);
  });

  it("flags secret env, credential, and local QA paths", () => {
    const files = [
      ".env",
      ".env.local",
      "sub/.env.production",
      ".dev.vars",
      ".npmrc",
      "sub/.npmrc",
      ".secrets",
      ".act-secrets",
      ".local-qa",
      ".local-qa/output.json",
      ".agents/plugins/github-local-qa",
      ".agents/plugins/github-local-qa/plugin.json",
      ".env.example",
      "src/cli.ts",
    ];
    expect(findForbiddenSecretFiles(files)).toEqual([
      ".env",
      ".env.local",
      "sub/.env.production",
      ".dev.vars",
      ".npmrc",
      "sub/.npmrc",
      ".secrets",
      ".act-secrets",
      ".local-qa",
      ".local-qa/output.json",
      ".agents/plugins/github-local-qa",
      ".agents/plugins/github-local-qa/plugin.json",
    ]);
  });
});

describe("buildGitAuthEnv", () => {
  it("builds scoped GIT_CONFIG extraheader env for https://github.com URLs", () => {
    const url = "https://github.com/jatkeshave/github-codemode-mcp.wiki.git";
    const env = buildGitAuthEnv(url, "ghs_example_token");
    const expectedBasic = Buffer.from("x-access-token:ghs_example_token", "utf8").toString(
      "base64",
    );

    expect(env).toEqual({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${expectedBasic}`,
    });
    expect(url).not.toContain("ghs_example_token");
    expect(env.GIT_CONFIG_VALUE_0).not.toContain("ghs_example_token");
  });

  it("returns empty env when token is missing or whitespace", () => {
    const url = "https://github.com/jatkeshave/github-codemode-mcp.wiki.git";
    expect(buildGitAuthEnv(url, undefined)).toEqual({});
    expect(buildGitAuthEnv(url, "")).toEqual({});
    expect(buildGitAuthEnv(url, "   ")).toEqual({});
  });

  it("returns empty env for non-github origins or invalid URLs", () => {
    expect(buildGitAuthEnv("https://gitlab.com/org/repo.git", "ghs_token")).toEqual({});
    expect(buildGitAuthEnv("https://github.com.evil.example/org/repo.git", "ghs_token")).toEqual(
      {},
    );
    expect(buildGitAuthEnv("http://github.com/org/repo.git", "ghs_token")).toEqual({});
    expect(buildGitAuthEnv("not-a-valid-url", "ghs_token")).toEqual({});
  });
});

describe("buildGitHubHeaders", () => {
  it("omits authorization by default even when tokens are set", () => {
    process.env.GITHUB_TOKEN = "ghs_primary";
    process.env.GH_TOKEN = "ghs_fallback";

    const headers = buildGitHubHeaders("application/json");
    expect(headers.accept).toBe("application/json");
    expect(headers["user-agent"]).toBe("github-codemode-mcp-spec-sync");
    expect(headers.authorization).toBeUndefined();
  });

  it("includes bearer authorization only when includeAuth is true", () => {
    process.env.GITHUB_TOKEN = "  ghs_primary  ";
    process.env.GH_TOKEN = "ghs_fallback";

    const headers = buildGitHubHeaders("application/vnd.github+json", true);
    expect(headers.authorization).toBe("Bearer ghs_primary");

    const withoutAuth = buildGitHubHeaders("application/vnd.github+json", false);
    expect(withoutAuth.authorization).toBeUndefined();
  });

  it("falls back to GH_TOKEN and omits header when tokens are blank", () => {
    delete process.env.GITHUB_TOKEN;
    process.env.GH_TOKEN = "ghs_fallback";

    expect(buildGitHubHeaders("application/vnd.github+json", true).authorization).toBe(
      "Bearer ghs_fallback",
    );

    process.env.GH_TOKEN = "   ";
    expect(buildGitHubHeaders("application/vnd.github+json", true).authorization).toBeUndefined();
  });
});

describe("resolveExpectedArchiveSha256", () => {
  it("returns the pinned SHA-256 digest for known v1.8.26 archives", () => {
    expect(resolveExpectedArchiveSha256("v1.8.26", "mcp-publisher_linux_amd64.tar.gz")).toBe(
      "0236fbded8db89b856ac1497158895350e29343e57d6106647ee30cd570af2e6",
    );
    expect(resolveExpectedArchiveSha256("1.8.26", "mcp-publisher_linux_arm64.tar.gz")).toBe(
      "7cbffa380b17607e9f1e29c5f4622b61cb012b201d51ae03714f20995165a730",
    );
  });

  it("throws for unknown versions, archives, or prototype keys when allowUnverified is false", () => {
    expect(() =>
      resolveExpectedArchiveSha256("v9.9.9", "mcp-publisher_linux_amd64.tar.gz"),
    ).toThrow(/No pinned SHA-256 checksum/i);
    expect(() => resolveExpectedArchiveSha256("v1.8.26", "mcp-publisher_unknown.tar.gz")).toThrow(
      /No pinned SHA-256 checksum/i,
    );
    expect(() =>
      resolveExpectedArchiveSha256("toString", "mcp-publisher_linux_amd64.tar.gz"),
    ).toThrow(/No pinned SHA-256 checksum/i);
    expect(() => resolveExpectedArchiveSha256("v1.8.26", "constructor")).toThrow(
      /No pinned SHA-256 checksum/i,
    );
  });

  it("returns null when allowUnverified is explicitly true", () => {
    expect(
      resolveExpectedArchiveSha256("v9.9.9", "mcp-publisher_linux_amd64.tar.gz", true),
    ).toBeNull();
    expect(resolveExpectedArchiveSha256("latest", "mcp-publisher_linux_amd64.tar.gz", true)).toBe(
      null,
    );
  });
});
