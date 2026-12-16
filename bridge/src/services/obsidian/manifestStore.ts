import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import { isInsideRoot } from "./pathGuard";
import type { ObsidianManifest } from "./types";

export const MANIFEST_FILENAME = ".relwave-manifest.json";

function assertNotSymlink(filePath: string): void {
  try {
    const stat = fsSync.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to write to symlink target: ${filePath}`);
    }
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

function assertDirInsideVault(dir: string, vaultRoot: string): void {
  const realVaultRoot = fsSync.realpathSync(path.resolve(vaultRoot));
  const realDir = fsSync.realpathSync(dir);
  if (!isInsideRoot(realVaultRoot, realDir)) {
    throw new Error(`Target directory escapes vault root: ${dir}`);
  }
}

/**
 * Atomically write a UTF-8 file by writing to a sibling temp file and renaming.
 * When `vaultRoot` is provided, verifies target is not a symlink and its parent
 * directory resolves inside `realpathSync(vaultRoot)` before writing and renaming.
 */
export async function atomicWriteFile(
  filePath: string,
  content: string,
  vaultRoot?: string,
): Promise<void> {
  const resolvedTarget = path.resolve(filePath);
  const dir = path.dirname(resolvedTarget);

  if (vaultRoot) {
    const resolvedVault = path.resolve(vaultRoot);
    if (!isInsideRoot(resolvedVault, resolvedTarget)) {
      throw new Error(`Target path escapes vault root: ${resolvedTarget}`);
    }
  }

  assertNotSymlink(resolvedTarget);
  await fs.mkdir(dir, { recursive: true });

  if (vaultRoot) {
    assertDirInsideVault(dir, vaultRoot);
  }

  const tmpPath = `${resolvedTarget}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fs.writeFile(tmpPath, content, "utf8");
    assertNotSymlink(resolvedTarget);
    if (vaultRoot) {
      assertDirInsideVault(dir, vaultRoot);
    }
    await fs.rename(tmpPath, resolvedTarget);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore cleanup errors if temp file was never created
    }
    throw err;
  }
}

export async function readManifest(exportDir: string): Promise<ObsidianManifest | null> {
  const manifestPath = path.join(exportDir, MANIFEST_FILENAME);
  try {
    const raw = await fs.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as ObsidianManifest;
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !parsed.entries) {
      throw new Error(`Invalid RelWave Obsidian manifest format at ${manifestPath}`);
    }
    return parsed;
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeManifest(
  exportDir: string,
  manifest: ObsidianManifest,
  vaultRoot?: string,
): Promise<string> {
  const manifestPath = path.join(exportDir, MANIFEST_FILENAME);
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  await atomicWriteFile(manifestPath, serialized, vaultRoot);
  return manifestPath;
}
