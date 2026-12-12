import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  expandFileMarkers,
  FILES_DIR_DISABLED_MESSAGE,
  resolveInFilesDir,
  saveResponse,
} from "../../src/files/files-dir.js";

describe("files-dir helpers", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeFilesRoot(): { root: string; outside: string } {
    const parent = mkdtempSync(join(tmpdir(), "github-mcp-files-test-"));
    tempDirs.push(parent);
    const root = join(parent, "files");
    const outside = join(parent, "outside");
    mkdirSync(root, { recursive: true });
    mkdirSync(outside, { recursive: true });
    return { root, outside };
  }

  it("rejects .., absolute paths, backslashes, NUL bytes, empty paths, and root '.'", () => {
    const { root } = makeFilesRoot();

    expect(() => resolveInFilesDir(root, "../secret.txt")).toThrow(/traversal|\.\./i);
    expect(() => resolveInFilesDir(root, "sub/../../secret.txt")).toThrow(/traversal|\.\./i);
    expect(() => resolveInFilesDir(root, "/etc/passwd")).toThrow(/relative/i);
    expect(() => resolveInFilesDir(root, "C:\\secret.txt")).toThrow(/backslash|relative/i);
    expect(() => resolveInFilesDir(root, "bad\0name.txt")).toThrow(/NUL/i);
    expect(() => resolveInFilesDir(root, "")).toThrow(/empty/i);
    expect(() => resolveInFilesDir(root, ".")).toThrow(/file inside files-dir/i);
    expect(() => resolveInFilesDir(root, "dir/")).toThrow(/must not end with/i);
  });

  it("rejects file, directory, and dangling symlinks that escape files-dir", () => {
    const { root, outside } = makeFilesRoot();
    const outsideFile = join(outside, "secret.txt");
    writeFileSync(outsideFile, "top-secret", "utf8");

    symlinkSync(outsideFile, join(root, "escape-file.txt"));
    symlinkSync(outside, join(root, "escape-dir"));
    symlinkSync(join(outside, "missing.txt"), join(root, "dangling-link.txt"));

    expect(() => resolveInFilesDir(root, "escape-file.txt", { mustExist: true })).toThrow(
      /symlink|escapes/i,
    );
    expect(() => resolveInFilesDir(root, "escape-dir/secret.txt", { mustExist: true })).toThrow(
      /symlink|escapes/i,
    );
    expect(() => resolveInFilesDir(root, "escape-dir/new.txt", { createParents: true })).toThrow(
      /symlink|escapes/i,
    );
    expect(() => resolveInFilesDir(root, "dangling-link.txt")).toThrow(/symlink/i);

    mkdirSync(join(root, "real-sub"), { recursive: true });
    writeFileSync(join(root, "real-sub", "ok.txt"), "ok", "utf8");
    symlinkSync(join(root, "real-sub", "ok.txt"), join(root, "internal-link.txt"));
    expect(resolveInFilesDir(root, "internal-link.txt", { mustExist: true })).toBe(
      join(root, "real-sub", "ok.txt"),
    );
  });

  it("expands top-level { $file } to Uint8Array and nested { $fileBase64 } to base64 strings", () => {
    const { root } = makeFilesRoot();
    mkdirSync(join(root, "dist"), { recursive: true });
    const rawBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
    writeFileSync(join(root, "dist", "app.zip"), rawBytes);
    writeFileSync(join(root, "icon.png"), Buffer.from("png-bytes"));

    const expandedUpload = expandFileMarkers({ $file: "dist/app.zip" }, root);
    expect(expandedUpload).toBeInstanceOf(Uint8Array);
    expect(Array.from(expandedUpload as Uint8Array)).toEqual(Array.from(rawBytes));

    const expandedNested = expandFileMarkers(
      {
        message: "update assets",
        content: { $fileBase64: "icon.png" },
        items: [{ blob: { $fileBase64: "dist/app.zip" } }],
      },
      root,
    );
    expect(expandedNested).toEqual({
      message: "update assets",
      content: Buffer.from("png-bytes").toString("base64"),
      items: [{ blob: Buffer.from(rawBytes).toString("base64") }],
    });

    expect(() => expandFileMarkers({ $file: "dist/app.zip", extra: true }, root)).toThrow(
      /entire request body/i,
    );
    expect(() => expandFileMarkers({ nested: { $file: "dist/app.zip" } }, root)).toThrow(
      /top-level body/i,
    );
    expect(() =>
      expandFileMarkers({ content: { $fileBase64: "icon.png", extra: 1 } }, root),
    ).toThrow(/other properties/i);
  });

  it("enforces file size cap in expandFileMarkers and saveResponse", async () => {
    const { root } = makeFilesRoot();
    writeFileSync(join(root, "big.bin"), Buffer.alloc(64, 1));

    expect(() => expandFileMarkers({ $file: "big.bin" }, root, 32)).toThrow(/exceeding.*32-byte/i);
    expect(() => expandFileMarkers({ data: { $fileBase64: "big.bin" } }, root, 32)).toThrow(
      /exceeding.*32-byte/i,
    );

    const tooBigDeclared = new Response(new Uint8Array(10), {
      status: 200,
      headers: { "Content-Length": "100", "Content-Type": "application/zip" },
    });
    await expect(saveResponse(tooBigDeclared, root, "out/a.zip", 32)).rejects.toThrow(/32-byte/i);

    const tooBigStream = new Response(new Uint8Array(64), {
      status: 200,
      headers: { "Content-Type": "application/octet-stream" },
    });
    await expect(saveResponse(tooBigStream, root, "out/b.bin", 32)).rejects.toThrow(/32-byte/i);
  });

  it("streams response to disk inside files-dir and creates parent folders", async () => {
    const { root } = makeFilesRoot();
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const response = new Response(payload, {
      status: 200,
      headers: { "Content-Type": "application/zip" },
    });

    const result = await saveResponse(response, root, "out/run-123.zip");
    expect(result).toEqual({
      savedTo: "out/run-123.zip",
      bytes: 6,
      contentType: "application/zip",
    });
    expect(Array.from(readFileSync(join(root, "out", "run-123.zip")))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("throws a clear error when --files-dir is unset and markers or saveResponse are used", async () => {
    expect(expandFileMarkers({ title: "hello", items: [1, 2] }, undefined)).toEqual({
      title: "hello",
      items: [1, 2],
    });

    expect(() => expandFileMarkers({ $file: "app.zip" }, undefined)).toThrow(
      FILES_DIR_DISABLED_MESSAGE,
    );
    expect(() => expandFileMarkers({ content: { $fileBase64: "a.png" } }, undefined)).toThrow(
      FILES_DIR_DISABLED_MESSAGE,
    );

    await expect(saveResponse(new Response("hi"), undefined, "out/hi.txt")).rejects.toThrow(
      FILES_DIR_DISABLED_MESSAGE,
    );
  });
});
