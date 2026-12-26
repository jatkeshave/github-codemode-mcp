import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILES_DIR_DISABLED_MESSAGE } from "../../src/files/files-dir.js";
import {
  ALLOWED_ACCEPT_TYPES,
  createGitHubRequester,
  GitHubApiError,
} from "../../src/github/client.js";
import type { GitHubConfig } from "../../src/github/config.js";

function createTestConfig(overrides: Partial<GitHubConfig> = {}): GitHubConfig {
  return {
    token: "github_pat_test_secret",
    apiUrl: "https://api.github.com",
    spec: "dotcom",
    apiVersion: "2022-11-28",
    readOnly: false,
    timeoutMs: 5_000,
    maxRetries: 2,
    version: "0.1.0",
    ...overrides,
  };
}

describe("createGitHubRequester", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("blocks external URLs, path traversal, encoded traversal, control chars, and hashes before fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const request = createGitHubRequester(createTestConfig(), fetchMock);

    await expect(request({ method: "GET", path: "https://evil.com/steal" })).rejects.toThrow(
      /ssrf|origin|path/i,
    );
    await expect(
      request({ method: "GET", path: "http://169.254.169.254/latest/meta-data" }),
    ).rejects.toThrow(/ssrf|origin|path/i);
    await expect(request({ method: "GET", path: "//evil.com/x" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/\\evil.com/x" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/repos/../../secret" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/repos/%2e%2e/secret" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/repos/%2f..%2fsecret" })).rejects.toThrow(
      /ssrf/i,
    );
    await expect(request({ method: "GET", path: "/user\nsecret" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/user%00" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/user%0d%0a" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/user%7f" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "/user#frag" })).rejects.toThrow(/ssrf/i);
    await expect(request({ method: "GET", path: "" })).rejects.toThrow(/ssrf/i);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks sunset GitHub REST endpoints and access_token query params before fetch while allowing projectsV2", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const request = createGitHubRequester(createTestConfig(), fetchMock);

    await expect(request({ method: "GET", path: "/teams/42" })).rejects.toThrow(
      /\/orgs\/\{org\}\/teams\/\{team_slug\}/,
    );
    await expect(request({ method: "GET", path: "/projects/10" })).rejects.toThrow(
      /projectsV2.*\/orgs\/\{org\}\/projectsV2/i,
    );
    await expect(request({ method: "GET", path: "/repos/o/r/projects" })).rejects.toThrow(
      /projectsV2/i,
    );
    await expect(request({ method: "GET", path: "/orgs/o/projects" })).rejects.toThrow(
      /projectsV2/i,
    );
    await expect(request({ method: "GET", path: "/users/o/projects" })).rejects.toThrow(
      /projectsV2/i,
    );
    await expect(request({ method: "GET", path: "/user/projects" })).rejects.toThrow(/projectsV2/i);
    await expect(request({ method: "PUT", path: "/repos/o/r/import" })).rejects.toThrow(
      /git push|GitHub Enterprise Importer/i,
    );
    await expect(request({ method: "GET", path: "/authorizations" })).rejects.toThrow(
      /fine-grained PATs|GitHub App web flow/i,
    );
    await expect(request({ method: "GET", path: "/applications/grants" })).rejects.toThrow(
      /fine-grained PATs|GitHub App web flow/i,
    );
    await expect(
      request({ method: "DELETE", path: "/applications/cid/tokens/tok" }),
    ).rejects.toThrow(/\/applications\/\{client_id\}\/token/);
    await expect(request({ method: "GET", path: "/applications/cid/grants/gr" })).rejects.toThrow(
      /\/applications\/\{client_id\}\/token/,
    );
    await expect(request({ method: "GET", path: "/user?access_token=secret" })).rejects.toThrow(
      /access_token in URL query parameters/i,
    );
    await expect(
      request({ method: "GET", path: "/user", query: { access_token: "secret" } }),
    ).rejects.toThrow(/access_token in URL query parameters/i);

    expect(fetchMock).not.toHaveBeenCalled();

    await request({ method: "GET", path: "/orgs/o/projectsV2" });
    await request({ method: "GET", path: "/orgs/o/teams/core" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends Authorization, Accept, X-GitHub-Api-Version, and User-Agent headers", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const request = createGitHubRequester(createTestConfig({ version: "0.2.5" }), fetchMock);
    const result = await request({ method: "GET", path: "/user" });

    expect(result).toEqual({ login: "octocat" });
    const [calledUrl, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(calledUrl)).toBe("https://api.github.com/user");
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer github_pat_test_secret");
    expect(headers.get("Accept")).toBe("application/vnd.github+json");
    expect(headers.get("X-GitHub-Api-Version")).toBe("2022-11-28");
    expect(headers.get("User-Agent")).toBe("github-codemode-mcp/0.2.5");
  });

  it("allows only allowlisted accept media types and rejects anything else", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response("diff --git a/x b/x", {
        status: 200,
        headers: { "Content-Type": "application/vnd.github.diff" },
      });
    });

    const request = createGitHubRequester(createTestConfig(), fetchMock);

    for (const accept of ALLOWED_ACCEPT_TYPES) {
      await request({ method: "GET", path: "/repos/o/r/pulls/1", accept });
    }
    expect(fetchMock).toHaveBeenCalledTimes(ALLOWED_ACCEPT_TYPES.size);

    await expect(
      request({ method: "GET", path: "/repos/o/r/pulls/1", accept: "text/html" }),
    ).rejects.toThrow(/Unsupported accept media type/i);
    await expect(
      request({ method: "GET", path: "/repos/o/r/pulls/1", accept: "" }),
    ).rejects.toThrow(/Unsupported accept media type/i);
  });

  it("routes release asset uploads to uploads origin and never routes other paths there", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ id: 99 }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });

    const request = createGitHubRequester(createTestConfig(), fetchMock);

    await expect(
      request({
        method: "POST",
        path: "/repos/octo/repo/releases/42/assets",
        body: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toThrow(/query\.name/i);
    expect(fetchMock).not.toHaveBeenCalled();

    await request({
      method: "POST",
      path: "/repos/octo/repo/releases/42/assets",
      query: { name: "app.zip" },
      body: new Uint8Array([1, 2, 3]),
    });
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[0] ?? [];
    expect(String(uploadUrl)).toBe(
      "https://uploads.github.com/repos/octo/repo/releases/42/assets?name=app.zip",
    );
    expect(new Headers(uploadInit?.headers).get("Content-Type")).toBe("application/octet-stream");

    await request({ method: "GET", path: "/repos/octo/repo/releases/42/assets" });
    await request({
      method: "POST",
      path: "/repos/octo/repo/releases/not-a-number/assets",
      query: { name: "x" },
    });
    await request({ method: "POST", path: "/repos/octo/repo/issues", body: { title: "hi" } });

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://api.github.com/repos/octo/repo/releases/42/assets",
    );
    expect(String(fetchMock.mock.calls[2]?.[0])).toBe(
      "https://api.github.com/repos/octo/repo/releases/not-a-number/assets?name=x",
    );
    expect(String(fetchMock.mock.calls[3]?.[0])).toBe(
      "https://api.github.com/repos/octo/repo/issues",
    );

    const ghesRequest = createGitHubRequester(
      createTestConfig({ apiUrl: "https://git.corp.com/api/v3", spec: "ghes" }),
      fetchMock,
    );
    await ghesRequest({
      method: "POST",
      path: "/repos/octo/repo/releases/7/assets",
      query: { name: "bin.tar.gz" },
      contentType: "application/gzip",
      body: new Uint8Array([9]),
    });
    expect(String(fetchMock.mock.calls[4]?.[0])).toBe(
      "https://git.corp.com/api/uploads/repos/octo/repo/releases/7/assets?name=bin.tar.gz",
    );
    expect(new Headers(fetchMock.mock.calls[4]?.[1]?.headers).get("Content-Type")).toBe(
      "application/gzip",
    );
  });

  it("routes POST /graphql to graphql origin for dotcom and GHES and throws on HTTP 200 GraphQL errors", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { viewer: { login: "octocat" } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { viewer: { login: "ghes-user" } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: null,
            errors: [{ message: "Field 'nope' doesn't exist on type 'Query'" }],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );

    const dotcomRequest = createGitHubRequester(createTestConfig(), fetchMock);
    const okData = await dotcomRequest({
      method: "POST",
      path: "/graphql",
      body: { query: "query { viewer { login } }" },
    });
    expect(okData).toEqual({ data: { viewer: { login: "octocat" } } });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.github.com/graphql");

    const ghesRequest = createGitHubRequester(
      createTestConfig({ apiUrl: "https://git.corp.com/api/v3", spec: "ghes" }),
      fetchMock,
    );
    await ghesRequest({
      method: "POST",
      path: "/graphql",
      body: { query: "{ viewer { login } }" },
    });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://git.corp.com/api/graphql");

    await expect(
      dotcomRequest({
        method: "POST",
        path: "/graphql",
        body: { query: "{ nope }" },
      }),
    ).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 200,
      message: expect.stringContaining("Field 'nope' doesn't exist"),
    });
  });

  it("drops Authorization on cross-origin redirects, keeps it on same-origin, rejects http redirects and >3 hops", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // Test 1: cross-origin redirect drops Authorization
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://objects.githubusercontent.com/artifact.zip" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("downloaded-log", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
      )
      // Test 2: same-origin redirect keeps Authorization
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { Location: "https://api.github.com/repositories/123" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 123 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      // Test 3: http redirect rejected
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "http://storage.example.com/file.zip" },
        }),
      )
      // Test 4: 3 hops allowed
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: "https://cdn1.example.com/1" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 307, headers: { Location: "https://cdn2.example.com/2" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 308, headers: { Location: "https://cdn3.example.com/3" } }),
      )
      .mockResolvedValueOnce(
        new Response("ok-3-hops", { status: 200, headers: { "Content-Type": "text/plain" } }),
      )
      // Test 5: 4 hops (>3) rejected
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: "https://cdn1.example.com/a" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: "https://cdn2.example.com/b" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: "https://cdn3.example.com/c" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: "https://cdn4.example.com/d" } }),
      );

    const request = createGitHubRequester(createTestConfig(), fetchMock);

    const logText = await request({ method: "GET", path: "/repos/o/r/actions/runs/1/logs" });
    expect(logText).toBe("downloaded-log");
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe(
      "Bearer github_pat_test_secret",
    );
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("Authorization")).toBeNull();

    const repo = await request({ method: "GET", path: "/repos/old/name" });
    expect(repo).toEqual({ id: 123 });
    expect(new Headers(fetchMock.mock.calls[3]?.[1]?.headers).get("Authorization")).toBe(
      "Bearer github_pat_test_secret",
    );

    await expect(request({ method: "GET", path: "/repos/o/r/tarball" })).rejects.toThrow(
      /non-HTTPS redirect/i,
    );

    await expect(request({ method: "GET", path: "/repos/o/r/zipball" })).resolves.toBe("ok-3-hops");
    await expect(request({ method: "GET", path: "/repos/o/r/zipball" })).rejects.toThrow(
      /maximum redirect hops/i,
    );
  });

  it("retries 429, 503, and rate-limit 403, and fails fast when reset wait exceeds 30s", async () => {
    const soonEpochSec = Math.floor((Date.now() + 10) / 1000);
    const farEpochSec = Math.floor((Date.now() + 600_000) / 1000);

    const fetchMock = vi
      .fn<typeof fetch>()
      // 403 primary rate limit with short delay -> retries and succeeds
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(soonEpochSec),
          },
        }),
      )
      // 403 secondary rate limit with Retry-After: 0 -> retries and succeeds
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Secondary rate limit" }), {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "retry-after": "0",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      // 403 rate limit with far reset (>30s) -> fails fast without sleeping or retrying
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(farEpochSec),
          },
        }),
      )
      // Normal permission 403 without rate-limit headers -> does not retry
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: "Resource not accessible by personal access token" }),
          {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "X-Accepted-GitHub-Permissions": "contents=write",
            },
          },
        ),
      );

    const request = createGitHubRequester(createTestConfig({ maxRetries: 2 }), fetchMock);
    await expect(request({ method: "GET", path: "/user" })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const expectedResetIso = new Date(farEpochSec * 1000).toISOString();
    await expect(request({ method: "GET", path: "/user" })).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 403,
      message: expect.stringContaining(expectedResetIso),
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await expect(
      request({ method: "POST", path: "/repos/o/r/issues", body: { title: "x" } }),
    ).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 403,
      message: expect.stringContaining("Missing permission: contents=write"),
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("enforces read-only mode on REST and GraphQL including comment and string literal tricks", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const request = createGitHubRequester(createTestConfig({ readOnly: true }), fetchMock);

    await expect(
      request({ method: "POST", path: "/repos/o/r/issues", body: { title: "x" } }),
    ).rejects.toThrow(/read-only/i);
    await expect(
      request({ method: "PATCH", path: "/repos/o/r/issues/1", body: { state: "closed" } }),
    ).rejects.toThrow(/read-only/i);
    await expect(
      request({ method: "PUT", path: "/repos/o/r/contents/a.txt", body: {} }),
    ).rejects.toThrow(/read-only/i);
    await expect(request({ method: "DELETE", path: "/repos/o/r/issues/1" })).rejects.toThrow(
      /read-only/i,
    );

    // GraphQL mutations and subscriptions (including hidden behind comments or block strings)
    await expect(
      request({
        method: "POST",
        path: "/graphql",
        body: { query: "# query viewer\nmutation { deleteRepo(input: {}) { clientMutationId } }" },
      }),
    ).rejects.toThrow(/read-only/i);
    await expect(
      request({
        method: "POST",
        path: "/graphql",
        body: {
          query: "query A { viewer { login } }\nmutation B { createIssue(input: {}) { id } }",
        },
      }),
    ).rejects.toThrow(/read-only/i);
    await expect(
      request({
        method: "POST",
        path: "/graphql",
        body: { query: '"""\nquery fake\n"""\nsubscription { onEvent { id } }' },
      }),
    ).rejects.toThrow(/read-only/i);
    await expect(
      request({
        method: "POST",
        path: "/graphql",
        body: { query: "query Q { viewer { login } }\n# hide\rmutation M { deleteRepo { id } }" },
      }),
    ).rejects.toThrow(/read-only/i);
    await expect(
      request({
        method: "POST",
        path: "/graphql",
        body: { query: "# comment\r\nmutation { deleteRepo { id } }" },
      }),
    ).rejects.toThrow(/read-only/i);

    expect(fetchMock).not.toHaveBeenCalled();

    // Safe read-only endpoints and GraphQL queries
    await request({ method: "GET", path: "/user" });
    await request({ method: "HEAD", path: "/user" });
    await request({ method: "POST", path: "/markdown", body: { text: "# hi" } });
    await request({
      method: "POST",
      path: "/markdown/raw",
      body: "# hi",
      contentType: "text/plain",
    });
    await request({
      method: "POST",
      path: "/graphql",
      body: {
        query:
          '# mutation inside comment\nquery ($label: String = "mutation") { viewer { mutation: login } }',
      },
    });
    await request({
      method: "POST",
      path: "/graphql",
      body: { query: "{ viewer { login } }" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("includes documentation_url, errors, and X-Accepted-GitHub-Permissions / OAuth scopes in GitHubApiError", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          message: "Validation Failed",
          documentation_url: "https://docs.github.com/rest/issues",
          errors: [{ resource: "Issue", field: "title", code: "missing_field" }],
        }),
        {
          status: 422,
          headers: {
            "Content-Type": "application/json",
            "X-Accepted-GitHub-Permissions": "issues=write",
            "X-Accepted-OAuth-Scopes": "repo",
          },
        },
      );
    });

    const request = createGitHubRequester(createTestConfig(), fetchMock);

    let caught: unknown;
    try {
      await request({ method: "POST", path: "/repos/o/r/issues", body: {} });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GitHubApiError);
    const err = caught as GitHubApiError;
    expect(err.status).toBe(422);
    expect(err.documentation_url).toBe("https://docs.github.com/rest/issues");
    expect(err.errors).toEqual([{ resource: "Issue", field: "title", code: "missing_field" }]);
    expect(err.message).toContain("Validation Failed");
    expect(err.message).toContain("issues=write");
    expect(err.message).toContain('see README "Fine-grained token permissions"');
    expect(err.details.acceptedPermissions).toBe("issues=write");
    expect(err.details.acceptedOAuthScopes).toBe("repo");
  });

  it("handles text truncation, binary omission notes, and $file / $fileBase64 / saveTo integration", async () => {
    const dir = mkdtempSync(join(tmpdir(), "github-mcp-client-files-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "asset.bin"), new Uint8Array([0x01, 0x02, 0x03]));
    writeFileSync(join(dir, "logo.png"), Buffer.from("png-content"));

    const longText = "x".repeat(25_000);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(longText, { status: 200, headers: { "Content-Type": "text/plain" } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: { "Content-Type": "application/zip" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 101 }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: { sha: "abc" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([9, 8, 7, 6]), {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );

    const requestWithoutFiles = createGitHubRequester(createTestConfig(), fetchMock);
    const truncated = await requestWithoutFiles({ method: "GET", path: "/repos/o/r/pulls/1" });
    expect(typeof truncated).toBe("string");
    expect(String(truncated)).toContain("--- TRUNCATED ---");

    const binaryNote = await requestWithoutFiles({
      method: "GET",
      path: "/repos/o/r/releases/assets/1",
      accept: "application/octet-stream",
    });
    expect(binaryNote).toEqual({
      contentType: "application/zip",
      bytes: 4,
      note: "binary omitted; use saveTo with --files-dir",
    });

    await expect(
      requestWithoutFiles({
        method: "GET",
        path: "/repos/o/r/releases/assets/1",
        saveTo: "out/asset.bin",
      }),
    ).rejects.toThrow(FILES_DIR_DISABLED_MESSAGE);

    const requestWithFiles = createGitHubRequester(createTestConfig({ filesDir: dir }), fetchMock);
    await requestWithFiles({
      method: "POST",
      path: "/repos/o/r/releases/1/assets",
      query: { name: "asset.bin" },
      body: { $file: "asset.bin" },
    });
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBeInstanceOf(Uint8Array);
    expect(Array.from(fetchMock.mock.calls[2]?.[1]?.body as Uint8Array)).toEqual([1, 2, 3]);

    await requestWithFiles({
      method: "PUT",
      path: "/repos/o/r/contents/logo.png",
      body: { message: "add logo", content: { $fileBase64: "logo.png" } },
    });
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
      message: "add logo",
      content: Buffer.from("png-content").toString("base64"),
    });

    const saved = await requestWithFiles({
      method: "GET",
      path: "/repos/o/r/releases/assets/5",
      accept: "application/octet-stream",
      saveTo: "downloads/asset.bin",
    });
    expect(saved).toEqual({
      savedTo: "downloads/asset.bin",
      bytes: 4,
      contentType: "application/octet-stream",
    });
    expect(Array.from(readFileSync(join(dir, "downloads", "asset.bin")))).toEqual([9, 8, 7, 6]);
  });

  it("retries 429 and 503 with Retry-After, fails fast when Retry-After > 30s, and handles raw text vs binary", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Too many requests", { status: 429, headers: { "Retry-After": "0" } }),
      )
      .mockResolvedValueOnce(
        new Response("Unavailable", { status: 503, headers: { "Retry-After": "0" } }),
      )
      .mockResolvedValueOnce(
        new Response("console.log('raw');", {
          status: 200,
          headers: { "Content-Type": "application/vnd.github.raw" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("Too many requests", { status: 429, headers: { "Retry-After": "120" } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Still unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json", "Retry-After": "0" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Still unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json", "Retry-After": "0" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { viewer: { login: "ok" } }, errors: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const request = createGitHubRequester(createTestConfig({ maxRetries: 2 }), fetchMock);
    await expect(
      request({
        method: "GET",
        path: "/repos/o/r/contents/index.js",
        accept: "application/vnd.github.raw",
      }),
    ).resolves.toBe("console.log('raw');");

    await expect(request({ method: "GET", path: "/user" })).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 429,
      message: expect.stringMatching(/resets at/i),
    });

    const oneRetryRequest = createGitHubRequester(createTestConfig({ maxRetries: 1 }), fetchMock);
    await expect(oneRetryRequest({ method: "GET", path: "/user" })).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 503,
    });

    await expect(
      request({ method: "POST", path: "/graphql", body: { query: "{ viewer { login } }" } }),
    ).resolves.toEqual({ data: { viewer: { login: "ok" } }, errors: [] });
  });

  it("does not restore Authorization if a cross-origin redirect bounces back to the initial origin", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://objects.githubusercontent.com/step1" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://api.github.com/step2" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const request = createGitHubRequester(createTestConfig(), fetchMock);
    await request({ method: "GET", path: "/repos/o/r/tarball" });

    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe(
      "Bearer github_pat_test_secret",
    );
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("Authorization")).toBeNull();
    expect(new Headers(fetchMock.mock.calls[2]?.[1]?.headers).get("Authorization")).toBeNull();
  });
});
