import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { resolveVaultSubpath, sanitizeFileSegment } from "../../src/services/obsidian/pathGuard";

describe("pathGuard", () => {
  let tempRoot: string;
  let vaultDir: string;
  let outsideDir: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "relwave-pathguard-"));
    vaultDir = path.join(tempRoot, "vault");
    outsideDir = path.join(tempRoot, "outside");
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test("resolveVaultSubpath resolves valid nested POSIX and Windows-style segments inside vault", () => {
    const resolved = resolveVaultSubpath(vaultDir, "RelWave", "my-db", "Tables/users.md");
    expect(resolved).toBe(path.join(vaultDir, "RelWave", "my-db", "Tables", "users.md"));

    const winStyle = resolveVaultSubpath(vaultDir, "RelWave\\my-db", "Tables\\orders.md");
    expect(winStyle).toBe(path.join(vaultDir, "RelWave", "my-db", "Tables", "orders.md"));
  });

  test("resolveVaultSubpath rejects empty vaultPath, null bytes, absolute paths, and .. traversal", () => {
    expect(() => resolveVaultSubpath("", "RelWave")).toThrow();
    expect(() => resolveVaultSubpath("   ", "RelWave")).toThrow();
    expect(() => resolveVaultSubpath(`${vaultDir}\0`, "RelWave")).toThrow();
    expect(() => resolveVaultSubpath(vaultDir, "RelWave\0bad")).toThrow();
    expect(() => resolveVaultSubpath(vaultDir, "../outside.md")).toThrow();
    expect(() => resolveVaultSubpath(vaultDir, "RelWave", "..\\..\\secret.md")).toThrow();
    expect(() => resolveVaultSubpath(vaultDir, "RelWave", ".")).toThrow();
    expect(() => resolveVaultSubpath(vaultDir, "/etc/passwd")).toThrow();
    expect(() => resolveVaultSubpath(vaultDir, "C:\\Windows\\System32")).toThrow();
  });

  test("resolveVaultSubpath blocks symlink/junction escapes outside vault", () => {
    const linkPath = path.join(vaultDir, "escape-link");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    try {
      fs.symlinkSync(outsideDir, linkPath, linkType);
    } catch (err: any) {
      if (err?.code === "EPERM") {
        return;
      }
      throw err;
    }

    expect(() => resolveVaultSubpath(vaultDir, "escape-link", "secret.md")).toThrow(
      /escapes vault root/i,
    );
  });

  test("sanitizeFileSegment cleans unsafe characters and Windows reserved names", () => {
    expect(sanitizeFileSegment('orders: "2026"/v1?')).toBe("orders-2026-v1");
    expect(sanitizeFileSegment("  ..  ")).toBe("unnamed");
    expect(sanitizeFileSegment("")).toBe("unnamed");
    expect(sanitizeFileSegment("CON")).toBe("_CON");
    expect(sanitizeFileSegment("nul.md")).toBe("_nul.md");
    expect(sanitizeFileSegment("public.user_events")).toBe("public.user_events");
  });
});
