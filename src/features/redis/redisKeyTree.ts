import type { RedisKeySummary } from "@/services/bridge/redis";

export const MAX_TREE_DEPTH = 16;

export interface RedisKeyFolderNode {
  kind: "folder";
  id: string;
  name: string;
  prefix: string;
  keyCount: number;
  children: RedisKeyTreeNode[];
}

export interface RedisKeyLeafNode {
  kind: "key";
  id: string;
  name: string;
  key: RedisKeySummary;
}

export type RedisKeyTreeNode = RedisKeyFolderNode | RedisKeyLeafNode;

interface MutableFolder {
  id: string;
  name: string;
  prefix: string;
  folders: Map<string, MutableFolder>;
  leaves: RedisKeyLeafNode[];
}

function createMutableFolder(name: string, prefix: string): MutableFolder {
  return {
    id: `folder:${prefix}`,
    name,
    prefix,
    folders: new Map(),
    leaves: [],
  };
}

function finalizeFolder(folder: MutableFolder): RedisKeyFolderNode {
  const childFolders = Array.from(folder.folders.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(finalizeFolder);

  const childLeaves = [...folder.leaves].sort((a, b) => a.name.localeCompare(b.name));

  const children: RedisKeyTreeNode[] = [...childFolders, ...childLeaves];
  const keyCount =
    childLeaves.length + childFolders.reduce((sum, child) => sum + child.keyCount, 0);

  return {
    kind: "folder",
    id: folder.id,
    name: folder.name,
    prefix: folder.prefix,
    keyCount,
    children,
  };
}

/**
 * Group scanned Redis keys into a collapsible namespace tree using `delimiter`,
 * or return a flat sorted list when `delimiter` is empty.
 */
export function buildRedisKeyTree(keys: RedisKeySummary[], delimiter = ":"): RedisKeyTreeNode[] {
  if (keys.length === 0) return [];

  if (!delimiter) {
    return [...keys]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((item) => ({
        kind: "key" as const,
        id: `key:${item.key}`,
        name: item.key,
        key: item,
      }));
  }

  const root = createMutableFolder("", "");

  for (const item of keys) {
    const segments = item.key.split(delimiter);
    if (segments.length <= 1) {
      root.leaves.push({
        kind: "key",
        id: `key:${item.key}`,
        name: item.key,
        key: item,
      });
      continue;
    }

    let current = root;
    const folderDepth = Math.min(segments.length - 1, MAX_TREE_DEPTH);
    for (let i = 0; i < folderDepth; i++) {
      const seg = segments[i] || "(empty)";
      const prefix = segments.slice(0, i + 1).join(delimiter);
      let next = current.folders.get(prefix);
      if (!next) {
        next = createMutableFolder(seg, prefix);
        current.folders.set(prefix, next);
      }
      current = next;
    }

    const remaining = segments.slice(folderDepth);
    const leafName = remaining.length === 1 ? remaining[0] || "(empty)" : remaining.join(delimiter);
    current.leaves.push({
      kind: "key",
      id: `key:${item.key}`,
      name: leafName,
      key: item,
    });
  }

  return finalizeFolder(root).children;
}

/**
 * Format a Redis TTL (in seconds) into a human-readable string.
 * Redis conventions: -1 = persistent (no expiry), -2 = expired/missing.
 */
export function formatTtl(ttlSeconds: number): string {
  if (!Number.isFinite(ttlSeconds)) return "—";
  if (ttlSeconds === -1) return "No expiry";
  if (ttlSeconds === -2) return "Expired";
  if (ttlSeconds < 0) return "—";

  const rounded = Math.floor(ttlSeconds);
  if (rounded < 60) return `${rounded}s`;

  if (rounded < 3600) {
    const mins = Math.floor(rounded / 60);
    const secs = rounded % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }

  if (rounded < 86400) {
    const hours = Math.floor(rounded / 3600);
    const mins = Math.floor((rounded % 3600) / 60);
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }

  const days = Math.floor(rounded / 86400);
  const hours = Math.floor((rounded % 86400) / 3600);
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

/**
 * Format a byte count into a human-readable memory size string.
 */
export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes === 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
