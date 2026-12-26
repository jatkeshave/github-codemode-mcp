import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatDoctorReport,
  PERMISSION_TABLE_URL,
  runDoctor,
} from "../../src/doctor/run-doctor.js";
import type { GitHubConfig } from "../../src/github/config.js";
import type { OpenApiDocument } from "../../src/spec/spec-compactor.js";

const FIXTURE_SPEC: OpenApiDocument = {
  openapi: "3.0.3",
  info: { title: "GitHub Fixture", version: "1.0.0" },
  paths: {
    "/user": {
      get: { summary: "Get authenticated user", tags: ["users"] },
    },
    "/graphql": {
      post: { summary: "Run GraphQL query", tags: ["GraphQL"] },
    },
  },
  components: {
    schemas: {
      PrivateUser: { type: "object" },
    },
  },
};

function createDoctorConfig(overrides: Partial<GitHubConfig> = {}): GitHubConfig {
  return {
    token: "github_pat_super_secret_token_value",
    apiUrl: "https://api.github.com",
    spec: "dotcom",
    apiVersion: "2022-11-28",
    readOnly: true,
    timeoutMs: 5_000,
    maxRetries: 0,
    version: "0.1.0",
    ...overrides,
  };
}

describe("runDoctor", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("verifies GET /user, detects fine-grained token metadata, rate limit, files-dir, and redacts secret in snippets", async () => {
    const filesDir = mkdtempSync(join(tmpdir(), "gh-doctor-files-"));
    tempDirs.push(filesDir);

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/user") {
        return new Response(
          JSON.stringify({
            id: 42,
            login: "octocat",
            name: "The Octocat",
            email: "octocat@github.com",
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "GitHub-Authentication-Token-Expiration": "2027-01-15 00:00:00 UTC",
              "X-RateLimit-Limit": "5000",
              "X-RateLimit-Remaining": "4998",
              "X-RateLimit-Reset": "1767225600",
            },
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const report = await runDoctor(createDoctorConfig({ filesDir }), fetchMock, FIXTURE_SPEC);

    expect(report.ok).toBe(true);
    expect(report.origins).toEqual({
      api: "https://api.github.com",
      uploads: "https://uploads.github.com",
      graphql: "https://api.github.com/graphql",
    });
    expect(report.tokenType).toBe("fine-grained");
    expect(report.oauthScopes).toEqual([]);
    expect(report.tokenExpiration).toBe("2027-01-15 00:00:00 UTC");
    expect(report.rateLimit).toEqual({
      limit: 5000,
      remaining: 4998,
      resetAt: new Date(1767225600 * 1000).toISOString(),
    });
    expect(report.filesDir).toBe(filesDir);
    expect(report.user).toEqual({
      id: 42,
      login: "octocat",
      name: "The Octocat",
      email: "octocat@github.com",
    });
    expect(report.spec).toEqual({
      id: "dotcom",
      paths: 2,
      endpoints: 2,
      schemas: 1,
    });
    expect(report.permissionTableUrl).toBe(PERMISSION_TABLE_URL);

    const formatted = formatDoctorReport(report);
    expect(formatted).toContain("@octocat (The Octocat)");
    expect(formatted).toContain("fine-grained");
    expect(formatted).toContain("2027-01-15 00:00:00 UTC");
    expect(formatted).toContain("4998/5000 remaining");
    expect(formatted).toContain(filesDir);
    expect(formatted).toContain(PERMISSION_TABLE_URL);
    expect(formatted).not.toContain("github_pat_super_secret_token_value");

    const claudeNpx = JSON.parse(report.snippets.npx.claudeDesktop) as {
      mcpServers: { github: { command: string; args: string[]; env: Record<string, string> } };
    };
    expect(claudeNpx.mcpServers.github.command).toBe("npx");
    expect(claudeNpx.mcpServers.github.args).toEqual([
      "-y",
      "@jatkeshave/github-codemode-mcp",
      "--read-only",
      "--files-dir",
      filesDir,
    ]);
    expect(claudeNpx.mcpServers.github.env.GITHUB_TOKEN).toBe("<your-github-pat>");

    const vscodePnx = JSON.parse(report.snippets.pnx.vscode) as {
      servers: {
        github: { type: string; command: string; args: string[]; env: Record<string, string> };
      };
    };
    expect(vscodePnx.servers.github.type).toBe("stdio");
    expect(vscodePnx.servers.github.command).toBe("pnx");
    expect(vscodePnx.servers.github.args[0]).toBe("@jatkeshave/github-codemode-mcp");
    expect(vscodePnx.servers.github.args).toContain("--files-dir");

    expect(() => JSON.parse(report.snippets.npx.cursor)).not.toThrow();
    expect(() => JSON.parse(report.snippets.npx.antigravity)).not.toThrow();
    expect(() => JSON.parse(report.snippets.pnx.claudeDesktop)).not.toThrow();
    expect(() => JSON.parse(report.snippets.pnx.cursor)).not.toThrow();
    expect(() => JSON.parse(report.snippets.pnx.antigravity)).not.toThrow();
  });

  it("detects classic PAT via X-OAuth-Scopes and formats GHES origins and snippets", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ login: "enterprise-admin" }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-OAuth-Scopes": "repo, read:org",
        },
      });
    });

    const report = await runDoctor(
      createDoctorConfig({
        token: "ghp_classic_secret_value",
        apiUrl: "https://github.acme.com/api/v3",
        spec: "ghes",
        readOnly: false,
      }),
      fetchMock,
      FIXTURE_SPEC,
    );

    expect(report.tokenType).toBe("classic");
    expect(report.oauthScopes).toEqual(["repo", "read:org"]);
    expect(report.origins).toEqual({
      api: "https://github.acme.com/api/v3",
      uploads: "https://github.acme.com/api/uploads",
      graphql: "https://github.acme.com/api/graphql",
    });

    const formatted = formatDoctorReport(report);
    expect(formatted).toContain("classic (X-OAuth-Scopes: repo, read:org)");
    expect(formatted).toContain("disabled");
    expect(formatted).not.toContain("ghp_classic_secret_value");

    const claudePnx = JSON.parse(report.snippets.pnx.claudeDesktop) as {
      mcpServers: { github: { args: string[]; env: Record<string, string> } };
    };
    expect(claudePnx.mcpServers.github.args).toEqual([
      "@jatkeshave/github-codemode-mcp",
      "--spec",
      "ghes",
    ]);
    expect(claudePnx.mcpServers.github.env.GITHUB_API_URL).toBe("https://github.acme.com/api/v3");
    expect(claudePnx.mcpServers.github.env.GITHUB_SPEC).toBe("ghes");
  });

  it("throws when GET /user fails with 401 Unauthorized", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    });

    await expect(runDoctor(createDoctorConfig(), fetchMock, FIXTURE_SPEC)).rejects.toThrow(
      /401|Bad credentials/i,
    );
  });

  it("reads real bundled spec stats and ghesVersion from manifest when specOverride is omitted", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const dotcomReport = await runDoctor(createDoctorConfig({ spec: "dotcom" }), fetchMock);
    expect(dotcomReport.spec.id).toBe("dotcom");
    expect(dotcomReport.spec.endpoints).toBeGreaterThan(1000);
    expect(dotcomReport.spec.paths).toBeGreaterThan(800);

    const ghesReport = await runDoctor(
      createDoctorConfig({ spec: "ghes", apiUrl: "https://github.acme.com/api/v3" }),
      fetchMock,
    );
    expect(ghesReport.spec.id).toBe("ghes");
    expect(ghesReport.spec.ghesVersion).toBeTruthy();
    expect(formatDoctorReport(ghesReport)).toContain(`ghes v${ghesReport.spec.ghesVersion}`);
  });
});
