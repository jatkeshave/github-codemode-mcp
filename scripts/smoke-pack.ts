import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLI_BIN_NAME, PACKAGE_NAME } from "../src/identity.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIN_PATH_COUNT = 500;

const FORBIDDEN_TARBALL_PATTERNS = [
  /(^|\/)\.env($|\.)/,
  /(^|\/)\.dev\.vars$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.secrets$/,
  /(^|\/)\.act-secrets$/,
  /(^|\/)\.local-qa(\/|$)/,
  /(^|\/)github-local-qa(\/|$)/,
];

const REQUIRED_TARBALL_FILES = [
  "package/dist/cli.js",
  "package/dist/sandbox-runner.js",
  "package/dist/specs/github-dotcom.min.json",
  "package/dist/specs/github-ghec.min.json",
  "package/dist/specs/github-ghes.min.json",
  "package/dist/specs/manifest.json",
  "package/server.json",
];

/** Env keys stripped from the smoke environment so no real GitHub token leaks in. */
const GITHUB_ENV_PREFIXES = ["GITHUB_", "GH_"];

interface RunnerCommand {
  label: string;
  command: string;
  baseArgs: string[];
}

interface SearchProbe {
  hasReleaseAssetUpload?: boolean;
  hasContentsPut?: boolean;
  hasPullsList?: boolean;
  hasGraphql?: boolean;
  hasLegacyTeams?: boolean;
  pathCount?: number;
}

interface PackedPackageJson {
  name?: string;
  version?: string;
  mcpName?: string;
  bin?: Record<string, string>;
  publishConfig?: {
    access?: string;
  };
}

interface PackedServerJson {
  name?: string;
  version?: string;
  packages?: Array<{
    identifier?: string;
    version?: string;
  }>;
}

interface ExpectedServerIdentity {
  name: string;
  version: string;
}

function commandExists(command: string): boolean {
  const probe = spawnSync(command, ["--version"], {
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  return probe.status === 0;
}

function getPnpmCommand(): string {
  return process.platform === "win32" ? "pnpm.cmd" : "pnpm";
}

function getNpxCommand(): string {
  return process.platform === "win32" ? "npx.cmd" : "npx";
}

function resolvePnxRunner(tarballPath: string): RunnerCommand {
  const pnxCommand = process.platform === "win32" ? "pnx.cmd" : "pnx";
  if (commandExists(pnxCommand)) {
    return {
      label: "pnx",
      command: pnxCommand,
      baseArgs: [`--package=${tarballPath}`, CLI_BIN_NAME],
    };
  }
  return {
    label: "pnpm dlx",
    command: getPnpmCommand(),
    baseArgs: ["dlx", `--package=${tarballPath}`, CLI_BIN_NAME],
  };
}

function resolveRunners(tarballPath: string): RunnerCommand[] {
  return [
    {
      label: "npx",
      command: getNpxCommand(),
      baseArgs: ["--yes", `--package=${tarballPath}`, CLI_BIN_NAME],
    },
    resolvePnxRunner(tarballPath),
  ];
}

function buildAndPackTarball(packDir: string, skipBuild = false): string {
  const pnpmCmd = getPnpmCommand();
  if (skipBuild) {
    console.error("Skipping build (--skip-build); using existing dist/ output...");
  } else {
    console.error("Building package before packing...");
    execFileSync(pnpmCmd, ["run", "build"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  }

  console.error(`Packing tarball into ${packDir}...`);
  const packOutput = execFileSync(pnpmCmd, ["pack", "--pack-destination", packDir], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });

  const tgzLine = packOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.endsWith(".tgz"));
  if (!tgzLine) {
    throw new Error(
      `Unable to determine packed tarball path from pnpm pack output:\n${packOutput}`,
    );
  }
  return resolve(REPO_ROOT, tgzLine);
}

function listTarballEntries(tarballPath: string): string[] {
  const listRaw = execFileSync("tar", ["-ztf", tarballPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return listRaw
    .split(/\r?\n/)
    .map((entry) => entry.trim().replace(/^\.\//, ""))
    .filter((entry) => entry.length > 0);
}

function assertNoSecretFiles(entries: readonly string[]): void {
  for (const entry of entries) {
    if (FORBIDDEN_TARBALL_PATTERNS.some((pattern) => pattern.test(entry))) {
      throw new Error(`Security violation: forbidden file "${entry}" found inside tarball`);
    }
  }
}

function assertRequiredFiles(entries: readonly string[]): void {
  const entrySet = new Set(entries);
  for (const required of REQUIRED_TARBALL_FILES) {
    if (!entrySet.has(required)) {
      throw new Error(`Missing required tarball file "${required}"`);
    }
  }
}

function readTarballFile(tarballPath: string, entryPath: string): string {
  return execFileSync("tar", ["-xOzf", tarballPath, entryPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function assertPackedManifestParity(
  packedPkg: PackedPackageJson,
  packedServer: PackedServerJson,
): void {
  if (packedPkg.name !== PACKAGE_NAME) {
    throw new Error(
      `Packed package.json name mismatch: expected "${PACKAGE_NAME}", got "${packedPkg.name ?? ""}"`,
    );
  }
  if (packedPkg.publishConfig?.access !== "public") {
    throw new Error(
      `Packed package.json publishConfig.access must be "public", got "${packedPkg.publishConfig?.access ?? ""}"`,
    );
  }
  if (packedPkg.bin?.[CLI_BIN_NAME] !== "./dist/cli.js") {
    throw new Error(
      `Packed package.json bin["${CLI_BIN_NAME}"] must be "./dist/cli.js", got "${packedPkg.bin?.[CLI_BIN_NAME] ?? ""}"`,
    );
  }
  if (!packedPkg.mcpName || packedPkg.mcpName !== packedServer.name) {
    throw new Error(
      `Manifest mcpName mismatch: package.json="${packedPkg.mcpName ?? ""}", server.json="${packedServer.name ?? ""}"`,
    );
  }
  const npmPackage = packedServer.packages?.[0];
  if (!npmPackage || packedPkg.name !== npmPackage.identifier) {
    throw new Error(
      `Manifest package identifier mismatch: package.json="${packedPkg.name}", server.json="${npmPackage?.identifier ?? ""}"`,
    );
  }
  if (
    !packedPkg.version ||
    packedPkg.version !== packedServer.version ||
    packedPkg.version !== npmPackage.version
  ) {
    throw new Error(
      `Manifest version mismatch: package.json="${packedPkg.version ?? ""}", server.json="${packedServer.version ?? ""}", packages[0]="${npmPackage.version ?? ""}"`,
    );
  }
}

function assertPackedManifests(tarballPath: string): void {
  const packedPkgRaw = readTarballFile(tarballPath, "package/package.json");
  if (packedPkgRaw.includes("catalog:")) {
    throw new Error("Packed package.json still contains unexpanded catalog: references");
  }
  const packedServerRaw = readTarballFile(tarballPath, "package/server.json");
  const packedPkg = JSON.parse(packedPkgRaw) as PackedPackageJson;
  const packedServer = JSON.parse(packedServerRaw) as PackedServerJson;
  assertPackedManifestParity(packedPkg, packedServer);
}

function verifyTarballContents(tarballPath: string): void {
  const entries = listTarballEntries(tarballPath);
  assertNoSecretFiles(entries);
  assertRequiredFiles(entries);
  assertPackedManifests(tarballPath);
  console.error(
    `Tarball verified (${entries.length} entries, zero forbidden files, manifest parity OK).`,
  );
}

function isGitHubEnvKey(key: string): boolean {
  return GITHUB_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function createZeroGitHubEnv(npmCacheDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !isGitHubEnvKey(key)) {
      env[key] = value;
    }
  }
  env.npm_config_cache = npmCacheDir;
  return env;
}

function assertVersionCommand(
  runner: RunnerCommand,
  cleanCwd: string,
  expectedVersion: string,
  env: Record<string, string>,
): void {
  const result = spawnSync(runner.command, [...runner.baseArgs, "--version"], {
    cwd: cleanCwd,
    env,
    encoding: "utf8",
    shell: process.platform === "win32",
  });

  if (result.status !== 0) {
    throw new Error(
      `${runner.label} --version failed (exit ${result.status ?? "null"}): ${result.stderr || result.error?.message || ""}`,
    );
  }

  const actualVersion = result.stdout.trim();
  if (actualVersion !== expectedVersion) {
    throw new Error(
      `${runner.label} --version stdout mismatch: expected "${expectedVersion}", got "${actualVersion}"`,
    );
  }
  console.error(`${runner.label} --version passed (${actualVersion}).`);
}

function assertHelpCommand(
  runner: RunnerCommand,
  cleanCwd: string,
  env: Record<string, string>,
): void {
  const result = spawnSync(runner.command, [...runner.baseArgs, "--help"], {
    cwd: cleanCwd,
    env,
    encoding: "utf8",
    shell: process.platform === "win32",
  });

  if (result.status !== 0) {
    throw new Error(
      `${runner.label} --help failed (exit ${result.status ?? "null"}): ${result.stderr || result.error?.message || ""}`,
    );
  }

  for (const flag of ["--transport", "--files-dir", "--doctor"]) {
    if (!result.stdout.includes(flag)) {
      throw new Error(`${runner.label} --help stdout missing expected flag "${flag}"`);
    }
  }
  console.error(`${runner.label} --help passed.`);
}

const SEARCH_PROBE_CODE = `async () => {
  const spec = await codemode.spec();
  return {
    hasReleaseAssetUpload: Boolean(spec.paths["/repos/{owner}/{repo}/releases/{release_id}/assets"]?.post),
    hasContentsPut: Boolean(spec.paths["/repos/{owner}/{repo}/contents/{path}"]?.put),
    hasPullsList: Boolean(spec.paths["/repos/{owner}/{repo}/pulls"]?.get),
    hasGraphql: Boolean(spec.paths["/graphql"]?.post),
    hasLegacyTeams: Boolean(spec.paths["/teams/{team_id}"]),
    pathCount: Object.keys(spec.paths).length,
  };
}`;

function parseSearchProbe(label: string, result: Awaited<ReturnType<Client["callTool"]>>) {
  if (result.isError) {
    throw new Error(`${label} search tool returned error: ${JSON.stringify(result)}`);
  }
  const textBlock = (result.content as Array<{ type?: string; text?: string }> | undefined)?.find(
    (item) => item.type === "text" && typeof item.text === "string",
  );
  if (!textBlock?.text) {
    throw new Error(`${label} search tool returned no text output`);
  }
  return JSON.parse(textBlock.text) as SearchProbe;
}

function assertSearchProbe(label: string, probe: SearchProbe): void {
  const ok =
    probe.hasReleaseAssetUpload &&
    probe.hasContentsPut &&
    probe.hasPullsList &&
    probe.hasGraphql &&
    probe.hasLegacyTeams === false &&
    (probe.pathCount ?? 0) > MIN_PATH_COUNT;
  if (!ok) {
    throw new Error(`${label} search output failed assertions: ${JSON.stringify(probe)}`);
  }
}

async function assertMcpStdioRoundTrip(
  runner: RunnerCommand,
  cleanCwd: string,
  baseEnv: Record<string, string>,
  expected: ExpectedServerIdentity,
): Promise<void> {
  const transportErrors: string[] = [];
  const stderrChunks: string[] = [];

  const transport = new StdioClientTransport({
    command: runner.command,
    args: runner.baseArgs,
    cwd: cleanCwd,
    stderr: "pipe",
    env: {
      ...baseEnv,
      GITHUB_TOKEN: "smoke-test-token",
    },
  });

  transport.onerror = (error) => {
    transportErrors.push(error.message);
  };
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderrChunks.push(chunk.toString("utf8"));
  });

  const client = new Client({ name: "smoke-pack-client", version: "1.0.0" });

  try {
    await client.connect(transport);

    const serverVersion = client.getServerVersion();
    if (serverVersion?.name !== expected.name || serverVersion?.version !== expected.version) {
      throw new Error(
        `${runner.label} serverInfo mismatch: expected ${JSON.stringify(expected)}, got ${JSON.stringify(serverVersion)}`,
      );
    }

    const { tools } = await client.listTools();
    const toolNames = tools.map((tool) => tool.name);
    if (toolNames.length !== 2 || toolNames[0] !== "search" || toolNames[1] !== "execute") {
      throw new Error(`${runner.label} tools/list mismatch: ${JSON.stringify(toolNames)}`);
    }

    const searchResult = await client.callTool({
      name: "search",
      arguments: { code: SEARCH_PROBE_CODE },
    });
    const probe = parseSearchProbe(runner.label, searchResult);
    assertSearchProbe(runner.label, probe);

    if (transportErrors.length > 0) {
      throw new Error(
        `${runner.label} stdout/JSON-RPC transport errors: ${transportErrors.join("; ")}`,
      );
    }

    console.error(
      `${runner.label} stdio MCP E2E passed (paths=${probe.pathCount}, stderr=${stderrChunks.length} chunks).`,
    );
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

function readPackageVersion(): string {
  const pkgJson = JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  return pkgJson.version;
}

async function main(): Promise<void> {
  const version = readPackageVersion();
  const tmpRoot = mkdtempSync(join(tmpdir(), "github-mcp-smoke-pack-"));
  const packDir = join(tmpRoot, "pack");
  const cleanCwd = join(tmpRoot, "clean-cwd");
  const npmCacheDir = join(tmpRoot, "npm-cache");

  mkdirSync(packDir, { recursive: true });
  mkdirSync(cleanCwd, { recursive: true });
  mkdirSync(npmCacheDir, { recursive: true });

  try {
    const skipBuild = process.argv.includes("--skip-build");
    const tarballPath = buildAndPackTarball(packDir, skipBuild);
    verifyTarballContents(tarballPath);

    const zeroEnv = createZeroGitHubEnv(npmCacheDir);
    for (const runner of resolveRunners(tarballPath)) {
      assertVersionCommand(runner, cleanCwd, version, zeroEnv);
      assertHelpCommand(runner, cleanCwd, zeroEnv);
      await assertMcpStdioRoundTrip(runner, cleanCwd, zeroEnv, {
        name: PACKAGE_NAME,
        version,
      });
    }

    console.error("Packed tarball smoke verification passed for all runners.");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(
    `smoke-pack failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exitCode = 1;
});
