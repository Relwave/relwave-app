import type { RedisKeyType } from "@/services/bridge/redis";

export interface RedisTypeMeta {
  type: string;
  shortLabel: string;
  label: string;
  badgeClassName: string;
}

const REDIS_TYPE_META_MAP: Record<string, RedisTypeMeta> = {
  string: {
    type: "string",
    shortLabel: "STR",
    label: "String",
    badgeClassName: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  },
  hash: {
    type: "hash",
    shortLabel: "HASH",
    label: "Hash",
    badgeClassName: "border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-400",
  },
  list: {
    type: "list",
    shortLabel: "LIST",
    label: "List",
    badgeClassName: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  set: {
    type: "set",
    shortLabel: "SET",
    label: "Set",
    badgeClassName:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  zset: {
    type: "zset",
    shortLabel: "ZSET",
    label: "Sorted Set",
    badgeClassName: "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400",
  },
  stream: {
    type: "stream",
    shortLabel: "STRM",
    label: "Stream",
    badgeClassName: "border-cyan-500/30 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400",
  },
};

export const REDIS_FILTER_TYPES = [
  "all",
  "string",
  "hash",
  "list",
  "set",
  "zset",
  "stream",
] as const;

export function getRedisTypeMeta(type: RedisKeyType): RedisTypeMeta {
  const normalized = String(type).toLowerCase();
  return (
    REDIS_TYPE_META_MAP[normalized] ?? {
      type: normalized,
      shortLabel: normalized.toUpperCase().slice(0, 4) || "KEY",
      label: normalized || "Unknown",
      badgeClassName: "border-border bg-muted text-muted-foreground",
    }
  );
}
