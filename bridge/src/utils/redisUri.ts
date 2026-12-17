import type { RedisConfig, RedisUriParts } from "../types/redis";

const REDIS_URI_RE = /^rediss?:\/\//i;
const REDIS_CREDENTIAL_RE = /(rediss?:\/\/)([^@\s/]+)@/gi;

/** True when the string is a Redis connection URI (`redis://` or `rediss://`). */
export function isRedisUri(raw?: string): boolean {
  return typeof raw === "string" && REDIS_URI_RE.test(raw.trim());
}

/** Redact any embedded credentials/userinfo from `redis://` or `rediss://` URIs in a string. */
export function redactRedisUri(input: string): string {
  if (!input) return input;
  return input.replace(REDIS_CREDENTIAL_RE, "$1<credentials>@");
}

/** Convert an error or unknown value into a credential-safe error message string. */
export function safeRedisError(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err);
  return redactRedisUri(base);
}

function decodeUriPart(value: string): string {
  if (!value) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Parse a `redis://` or `rediss://` URL into structured connection components. */
export function parseRedisUrl(rawUrl: string): RedisUriParts {
  const trimmed = rawUrl.trim();
  if (!isRedisUri(trimmed)) {
    throw new Error(`Invalid Redis URI scheme: ${redactRedisUri(trimmed)}`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Redis URI: ${redactRedisUri(trimmed)}`);
  }

  const tls = parsed.protocol.toLowerCase() === "rediss:";
  const rawHost = parsed.hostname;
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost || "localhost";
  const port = parsed.port ? Number(parsed.port) : 6379;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid Redis port in URI: ${redactRedisUri(trimmed)}`);
  }

  const username = parsed.username ? decodeUriPart(parsed.username) : undefined;
  const password = parsed.password ? decodeUriPart(parsed.password) : undefined;

  let db = 0;
  const path = parsed.pathname.replace(/^\/+/, "");
  if (path) {
    const firstSegment = path.split("/")[0];
    const parsedDb = Number(firstSegment);
    if (Number.isInteger(parsedDb) && parsedDb >= 0) {
      db = parsedDb;
    }
  }

  return {
    host,
    port,
    username,
    password,
    db,
    tls,
  };
}

/** Build a `redis://` or `rediss://` connection URI from a config (and optional runtime password). */
export function buildRedisConnectionUri(cfg: Partial<RedisConfig>, pwd?: string | null): string {
  let host = cfg.host;
  let port = cfg.port;
  let username = cfg.username;
  let password = pwd !== undefined ? (pwd ?? undefined) : cfg.password;
  let db = cfg.db;
  let tls = cfg.tls;

  if (cfg.url && isRedisUri(cfg.url)) {
    const parsed = parseRedisUrl(cfg.url);
    host = host || parsed.host;
    port = port || parsed.port;
    if (username === undefined) username = parsed.username;
    if (password === undefined) password = parsed.password;
    if (db === undefined) db = parsed.db;
    if (tls === undefined) tls = parsed.tls;
  }

  if (!host) {
    throw new Error("Redis connection requires a url (redis://...) or host");
  }

  const finalPort = port || 6379;
  const finalDb = db ?? 0;
  const scheme = tls ? "rediss" : "redis";
  const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;

  let auth = "";
  if (username && password) {
    auth = `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`;
  } else if (password) {
    auth = `:${encodeURIComponent(password)}@`;
  } else if (username) {
    auth = `${encodeURIComponent(username)}@`;
  }

  const dbPath = finalDb > 0 ? `/${finalDb}` : "";
  return `${scheme}://${auth}${formattedHost}:${finalPort}${dbPath}`;
}

/** Extract username and password from a Redis URI (for AES credential storage). */
export function extractRedisCredentials(uri: string): { username?: string; password?: string } {
  const parts = parseRedisUrl(uri);
  return {
    username: parts.username,
    password: parts.password,
  };
}

/** Return a copy of the Redis URI with any embedded password removed. */
export function sanitizeRedisUri(uri: string): string {
  const parts = parseRedisUrl(uri);
  return buildRedisConnectionUri(
    {
      host: parts.host,
      port: parts.port,
      username: parts.username,
      db: parts.db,
      tls: parts.tls,
    },
    null,
  );
}
