import fs from "fs/promises";
import path from "path";
import type { ObsidianManifest } from "./types";

export const MANIFEST_FILENAME = ".relwave-manifest.json";

/**
 * Atomically write a UTF-8 file by writing to a sibling temp file and renaming.
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fs.writeFile(tmpPath, content, "utf8");
    await fs.rename(tmpPath, filePath);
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

export async function writeManifest(exportDir: string, manifest: ObsidianManifest): Promise<string> {
  const manifestPath = path.join(exportDir, MANIFEST_FILENAME);
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  await atomicWriteFile(manifestPath, serialized);
  return manifestPath;
}
