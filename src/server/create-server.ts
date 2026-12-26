import type { Executor } from "@cloudflare/codemode";
import { openApiMcpServer } from "@cloudflare/codemode/mcp";
import { createGitHubRequester, type GitHubRequestOptions } from "../github/client.js";
import type { GitHubConfig } from "../github/config.js";
import { PACKAGE_NAME } from "../identity.js";
import { loadGitHubSpec } from "../spec/load-spec.js";
import type { OpenApiDocument } from "../spec/spec-compactor.js";
import { GITHUB_CODEMODE_INSTRUCTIONS } from "./instructions.js";

/**
 * Create the GitHub Code Mode MCP server exposing `search` and `execute` tools.
 */
export function createGitHubMcpServer(
  config: GitHubConfig,
  executor: Executor,
  fetchImpl?: typeof fetch,
  specOverride?: OpenApiDocument,
): ReturnType<typeof openApiMcpServer> {
  const spec = specOverride ?? loadGitHubSpec(config.spec);
  const request = createGitHubRequester(config, fetchImpl);

  return openApiMcpServer({
    spec,
    executor,
    name: PACKAGE_NAME,
    version: config.version,
    description: GITHUB_CODEMODE_INSTRUCTIONS,
    request: async (options) => request(options as GitHubRequestOptions),
  });
}
