import { DynamicWorkerExecutor } from "@cloudflare/codemode";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import githubDotcomSpec from "../specs/github-dotcom.min.json" with { type: "json" };
import githubGhecSpec from "../specs/github-ghec.min.json" with { type: "json" };
import githubGhesSpec from "../specs/github-ghes.min.json" with { type: "json" };
import { type GitHubConfig, loadGitHubConfig } from "./github/config.js";
import { createGitHubMcpServer } from "./server/create-server.js";
import type { GitHubSpecId } from "./spec/load-spec.js";
import type { OpenApiDocument } from "./spec/spec-compactor.js";

export interface WorkerEnv {
  LOADER: WorkerLoader;
  GITHUB_TOKEN?: string;
  GH_TOKEN?: string;
  GITHUB_PAT?: string;
  GITHUB_API_URL?: string;
  GITHUB_SPEC?: string;
  GITHUB_API_VERSION?: string;
  GITHUB_READ_ONLY?: string;
  GITHUB_TIMEOUT_MS?: string;
  GITHUB_MAX_RETRIES?: string;
}

const WORKER_SPEC_MAP: Record<GitHubSpecId, OpenApiDocument> = {
  dotcom: githubDotcomSpec as OpenApiDocument,
  ghec: githubGhecSpec as OpenApiDocument,
  ghes: githubGhesSpec as OpenApiDocument,
};

function toProcessEnv(env: WorkerEnv): NodeJS.ProcessEnv {
  return {
    GITHUB_TOKEN: env.GITHUB_TOKEN,
    GH_TOKEN: env.GH_TOKEN,
    GITHUB_PAT: env.GITHUB_PAT,
    GITHUB_API_URL: env.GITHUB_API_URL,
    GITHUB_SPEC: env.GITHUB_SPEC,
    GITHUB_API_VERSION: env.GITHUB_API_VERSION,
    GITHUB_READ_ONLY: env.GITHUB_READ_ONLY,
    GITHUB_TIMEOUT_MS: env.GITHUB_TIMEOUT_MS,
    GITHUB_MAX_RETRIES: env.GITHUB_MAX_RETRIES,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return jsonResponse(200, {
        ok: true,
        name: "github-codemode-mcp",
        runtime: "cloudflare-workers",
      });
    }

    if (url.pathname !== "/mcp") {
      return jsonResponse(404, { error: "Not Found" });
    }

    let config: GitHubConfig;
    try {
      config = loadGitHubConfig(toProcessEnv(env));
    } catch (error: unknown) {
      return jsonResponse(500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const executor = new DynamicWorkerExecutor({
      loader: env.LOADER,
      timeout: config.timeoutMs,
      globalOutbound: null,
    });
    const spec = WORKER_SPEC_MAP[config.spec];
    const server = createGitHubMcpServer(config, executor, undefined, spec);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    const response = await transport.handleRequest(request as unknown as globalThis.Request);
    ctx.waitUntil(Promise.allSettled([transport.close(), server.close()]).then(() => undefined));
    return response as unknown as Response;
  },
};
