import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ENV_EXAMPLE_RE = /(^|\/)\.env\.example$/;

const FORBIDDEN_SECRET_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env(\.[^/]+)?$/,
  /(^|\/)\.dev\.vars$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.secrets$/,
  /(^|\/)\.act-secrets$/,
  /(^|\/)\.local-qa(\/|$)/,
  /(^|\/)\.agents\/plugins\/github-local-qa(\/|$)/,
];

function isForbiddenSecretPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  if (ENV_EXAMPLE_RE.test(normalized)) {
    return false;
  }
  return FORBIDDEN_SECRET_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Return tracked file paths that match forbidden secret or local-environment patterns.
 */
export function findForbiddenSecretFiles(files: readonly string[]): string[] {
  return files.filter((filePath) => isForbiddenSecretPath(filePath));
}

function listTrackedFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return output.split("\0").filter((entry) => entry.length > 0);
}

function main(): void {
  const forbidden = findForbiddenSecretFiles(listTrackedFiles());
  if (forbidden.length > 0) {
    console.error("ERROR: Forbidden secret or local-environment file(s) tracked by git:");
    for (const filePath of forbidden) {
      console.error(`  - ${filePath}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log("Secret file check passed: no forbidden files tracked.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
