import fs from "fs";
import path from "path";

const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

/**
 * Sanitize a single filename or folder segment so it is safe across Windows, macOS, and Linux.
 */
export function sanitizeFileSegment(name: string, fallback = "unnamed"): string {
  const withoutControl = Array.from(String(name ?? "").trim(), (ch) =>
    ch.charCodeAt(0) < 0x20 ? "-" : ch,
  ).join("");
  const cleaned = withoutControl
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\s-]+|[.\s-]+$/g, "");

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }

  const base = cleaned.split(".")[0].toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(base)) {
    return `_${cleaned}`;
  }

  return cleaned;
}

export function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`)) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function resolveDeepestExistingRealpath(targetPath: string): string {
  let current = targetPath;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return current;
    }
    current = parent;
  }
  return fs.realpathSync(current);
}

/**
 * Resolve one or more relative segments inside `vaultPath`, rejecting:
 * - empty vault paths or null bytes
 * - absolute segments, Windows drive letters, or `..` traversal
 * - resolved paths outside `vaultPath`
 * - symlink escapes via `realpathSync` on existing ancestors (and `lstatSync` on dangling targets)
 */
export function resolveVaultSubpath(vaultPath: string, ...segments: string[]): string {
  if (!vaultPath || typeof vaultPath !== "string" || !vaultPath.trim()) {
    throw new Error("Vault path must be a non-empty string");
  }
  if (vaultPath.includes("\0")) {
    throw new Error("Vault path contains invalid null byte");
  }

  const vaultRoot = path.resolve(vaultPath);
  const normalizedSegments: string[] = [];

  for (const rawSeg of segments) {
    if (typeof rawSeg !== "string") {
      throw new Error("Path segment must be a string");
    }
    if (rawSeg.includes("\0")) {
      throw new Error("Path segment contains invalid null byte");
    }
    if (path.isAbsolute(rawSeg) || /^[A-Za-z]:/.test(rawSeg)) {
      throw new Error(`Absolute path segment is not allowed: ${rawSeg}`);
    }

    const parts = rawSeg.split(/[\\/]+/).filter((part) => part.length > 0);
    for (const part of parts) {
      if (part === "." || part === "..") {
        throw new Error(`Path traversal segment is not allowed: ${rawSeg}`);
      }
      normalizedSegments.push(part);
    }
  }

  const target = path.resolve(vaultRoot, ...normalizedSegments);
  if (!isInsideRoot(vaultRoot, target)) {
    throw new Error(`Resolved path escapes vault root: ${target}`);
  }

  const realVaultRoot = resolveDeepestExistingRealpath(vaultRoot);
  const realAncestor = resolveDeepestExistingRealpath(target);
  if (!isInsideRoot(realVaultRoot, realAncestor)) {
    throw new Error(`Resolved path escapes vault root via symlink: ${target}`);
  }

  // Guard against dangling symlinks at the exact target path
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(target);
      const resolvedLink = path.resolve(path.dirname(target), linkTarget);
      if (!isInsideRoot(realVaultRoot, resolvedLink)) {
        throw new Error(`Target symlink escapes vault root: ${target}`);
      }
    }
  } catch (err: any) {
    if (err?.code !== "ENOENT") {
      throw err;
    }
  }

  return target;
}
