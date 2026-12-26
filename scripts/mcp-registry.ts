import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const PINNED_VERSION = process.env.MCP_PUBLISHER_VERSION ?? "v1.8.26";
const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_DIR = resolve(REPO_ROOT, ".cache", "bin");

const CHECKSUMS_V1_8_26: Readonly<Record<string, string>> = {
  "mcp-publisher_linux_amd64.tar.gz":
    "0236fbded8db89b856ac1497158895350e29343e57d6106647ee30cd570af2e6",
  "mcp-publisher_linux_arm64.tar.gz":
    "7cbffa380b17607e9f1e29c5f4622b61cb012b201d51ae03714f20995165a730",
  "mcp-publisher_darwin_amd64.tar.gz":
    "81342d22f6d543c2a09c9d5c3f14483b5d063b90091582c2a46b82c86ba02977",
  "mcp-publisher_darwin_arm64.tar.gz":
    "4fb911a3cfc13601ef8b4472f8da5908f5755b9605ac2efd79724d56e212438e",
  "mcp-publisher_windows_amd64.tar.gz":
    "78ce28c93b3f44df8fbb3046be65aa608ca76b919c0b13490b582e8449dd2ab7",
  "mcp-publisher_windows_arm64.tar.gz":
    "921d1f3f677fafab66a68f906457f86274e99938da4832ceaf91701d975379e6",
};

const CHECKSUMS_BY_VERSION: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "v1.8.26": CHECKSUMS_V1_8_26,
};

function normalizeVersionTag(version: string): string {
  if (version === "latest") {
    return "latest";
  }
  return version.startsWith("v") ? version : `v${version}`;
}

/**
 * Resolve the pinned SHA-256 digest for a `mcp-publisher` archive.
 * Throws when no checksum is pinned unless `allowUnverified` is true.
 */
export function resolveExpectedArchiveSha256(
  version: string,
  archiveName: string,
  allowUnverified = false,
): string | null {
  const tag = normalizeVersionTag(version);
  const versionChecksums = Object.hasOwn(CHECKSUMS_BY_VERSION, tag)
    ? CHECKSUMS_BY_VERSION[tag]
    : undefined;
  const pinnedSha =
    versionChecksums && Object.hasOwn(versionChecksums, archiveName)
      ? versionChecksums[archiveName]
      : undefined;

  if (pinnedSha) {
    return pinnedSha;
  }
  if (allowUnverified) {
    return null;
  }
  throw new Error(
    `No pinned SHA-256 checksum for mcp-publisher ${tag} (${archiveName}). Refusing unverified download; set MCP_PUBLISHER_ALLOW_UNVERIFIED=1 to override.`,
  );
}

interface TargetPlatform {
  os: "linux" | "darwin" | "windows";
  arch: "amd64" | "arm64";
  binaryName: string;
}

function resolveTargetPlatform(): TargetPlatform {
  const platformMap: Partial<Record<NodeJS.Platform, TargetPlatform["os"]>> = {
    linux: "linux",
    darwin: "darwin",
    win32: "windows",
  };
  const archMap: Partial<Record<string, TargetPlatform["arch"]>> = {
    x64: "amd64",
    arm64: "arm64",
  };

  const os = platformMap[process.platform];
  const arch = archMap[process.arch];
  if (!os || !arch) {
    throw new Error(`Unsupported platform for mcp-publisher: ${process.platform}/${process.arch}`);
  }

  return {
    os,
    arch,
    binaryName: os === "windows" ? "mcp-publisher.exe" : "mcp-publisher",
  };
}

function resolveDownloadUrl(archiveName: string): string {
  const tag = normalizeVersionTag(PINNED_VERSION);
  if (tag === "latest") {
    return `https://github.com/modelcontextprotocol/registry/releases/latest/download/${archiveName}`;
  }
  return `https://github.com/modelcontextprotocol/registry/releases/download/${tag}/${archiveName}`;
}

async function computeFileSha256(filePath: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  const contents = await readFile(filePath);
  return createHash("sha256").update(contents).digest("hex");
}

function buildSidecarContent(binarySha256: string, sourceRef: string): string {
  return `${binarySha256}  ${sourceRef}\n`;
}

async function verifyCachedBinary(
  binaryPath: string,
  sidecarPath: string,
  expectedRef: string,
): Promise<boolean> {
  if (!existsSync(binaryPath) || !existsSync(sidecarPath)) {
    return false;
  }
  const sidecarRaw = readFileSync(sidecarPath, "utf8").trim();
  const [recordedSha, recordedRef] = sidecarRaw.split(/\s+/);
  if (!recordedSha || !recordedRef) {
    return false;
  }
  if (recordedRef !== expectedRef) {
    console.error(
      `Cached mcp-publisher version mismatch (${recordedRef} != ${expectedRef}); refreshing.`,
    );
    return false;
  }
  const actualSha = await computeFileSha256(binaryPath);
  if (actualSha !== recordedSha) {
    throw new Error(
      `Cached binary SHA-256 mismatch at ${binaryPath}: expected ${recordedSha}, got ${actualSha}`,
    );
  }
  return true;
}

async function ensureMcpPublisherBinary(): Promise<string> {
  const target = resolveTargetPlatform();
  const binaryPath = resolve(BIN_DIR, target.binaryName);
  const sidecarPath = `${binaryPath}.sha256`;
  const archiveName = `mcp-publisher_${target.os}_${target.arch}.tar.gz`;
  const tag = normalizeVersionTag(PINNED_VERSION);
  const allowUnverified = process.env.MCP_PUBLISHER_ALLOW_UNVERIFIED === "1";
  const expectedArchiveSha = resolveExpectedArchiveSha256(
    PINNED_VERSION,
    archiveName,
    allowUnverified,
  );
  const sourceRef = `${tag}:${expectedArchiveSha ?? "unverified"}`;

  if (await verifyCachedBinary(binaryPath, sidecarPath, sourceRef)) {
    return binaryPath;
  }

  mkdirSync(BIN_DIR, { recursive: true });
  const archivePath = resolve(BIN_DIR, archiveName);
  const url = resolveDownloadUrl(archiveName);

  console.error(`Downloading ${archiveName} (${tag}) from ${url}...`);
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download mcp-publisher (${response.status} ${response.statusText})`);
  }

  await pipeline(
    Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
    createWriteStream(archivePath),
  );

  try {
    if (expectedArchiveSha !== null) {
      const actualSha = await computeFileSha256(archivePath);
      if (actualSha !== expectedArchiveSha) {
        throw new Error(
          `SHA-256 mismatch for ${archiveName}: expected ${expectedArchiveSha}, got ${actualSha}`,
        );
      }
    } else {
      console.error(
        `WARNING: Skipping SHA-256 verification for ${tag}/${archiveName} (MCP_PUBLISHER_ALLOW_UNVERIFIED=1).`,
      );
    }

    const extract = spawnSync("tar", ["-xzf", archivePath, "-C", dirname(binaryPath)], {
      stdio: "inherit",
    });
    if (extract.status !== 0) {
      throw new Error(`Failed to extract ${archiveName} (exit ${extract.status ?? "unknown"})`);
    }
  } finally {
    rmSync(archivePath, { force: true });
  }

  if (!existsSync(binaryPath)) {
    throw new Error(`Expected extracted binary at ${binaryPath}, but it was not found.`);
  }

  if (target.os !== "windows") {
    chmodSync(binaryPath, 0o755);
  }

  const binarySha = await computeFileSha256(binaryPath);
  writeFileSync(sidecarPath, buildSidecarContent(binarySha, sourceRef), "utf8");

  return binaryPath;
}

function buildCommandArgs(argv: readonly string[]): string[] {
  const [subcommand, ...rest] = argv;
  if (!subcommand) {
    return ["validate"];
  }
  if (subcommand === "validate" || subcommand === "publish" || subcommand === "login") {
    return [subcommand, ...rest];
  }
  throw new Error(
    `Unsupported command "${subcommand}". Usage: tsx scripts/mcp-registry.ts [validate|publish|login] [args...]`,
  );
}

async function main(): Promise<void> {
  const args = buildCommandArgs(process.argv.slice(2));
  const binaryPath = await ensureMcpPublisherBinary();
  const result = spawnSync(binaryPath, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`mcp-registry error: ${message}`);
    process.exit(1);
  });
}
