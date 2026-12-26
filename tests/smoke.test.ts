import { describe, expect, it } from "vitest";
import {
  assertNotSunsetEndpoint,
  CLI_BIN_NAME,
  DEFAULT_PACKAGE_VERSION,
  MCP_REGISTRY_NAME,
  matchSunsetRestPath,
  PACKAGE_NAME,
  SUNSET_GITHUB_ENDPOINTS,
} from "../src/index.js";

describe("package root", () => {
  it("exports the scoped package identity constants", () => {
    expect(PACKAGE_NAME).toBe("@jatkeshave/github-codemode-mcp");
    expect(CLI_BIN_NAME).toBe("github-codemode-mcp");
    expect(MCP_REGISTRY_NAME).toBe("io.github.jatkeshave/github-codemode-mcp");
    expect(DEFAULT_PACKAGE_VERSION).toBe("0.1.0");
  });

  it("exports sunset endpoint helpers", () => {
    expect(SUNSET_GITHUB_ENDPOINTS.length).toBeGreaterThan(0);
    expect(matchSunsetRestPath("/teams/42")?.id).toBe("legacy-teams");
    expect(() => assertNotSunsetEndpoint("/teams/42")).toThrow(/\/orgs\/\{org\}\/teams/);
  });
});
