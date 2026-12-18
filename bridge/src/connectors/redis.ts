import { createHash } from "crypto";
import Redis, { type RedisOptions } from "ioredis";
import type { RedisConfig, RedisDbStats } from "../types/redis";
import type { DBStats, SchemaInfo, TableInfo } from "../types/common";
import type { CacheEntry } from "../types/cache";
import { isRedisUri, parseRedisUrl, redactRedisUri, safeRedisError } from "../utils/redisUri";
import logger from "../services/logger";

export { redactRedisUri, safeRedisError };

const CACHE_TTL = 30_000;
const STATS_CACHE_TTL = 10_000;
const DEFAULT_LOGICAL_DB_COUNT = 16;

class RedisCacheManager {
  private tableListCache = new Map<string, CacheEntry<TableInfo[]>>();
  private dbStatsCache = new Map<string, CacheEntry<DBStats & RedisDbStats>>();

  private getConfigKey(cfg: RedisConfig): string {
    return getRedisClientKey(cfg);
  }

  private isValid<T>(entry: CacheEntry<T> | undefined): boolean {
    return !!entry && Date.now() - entry.timestamp < entry.ttl;
  }

  getTableList(cfg: RedisConfig): TableInfo[] | null {
    const entry = this.tableListCache.get(this.getConfigKey(cfg));
    return this.isValid(entry) ? entry!.data : null;
  }

  setTableList(cfg: RedisConfig, data: TableInfo[]): void {
    this.tableListCache.set(this.getConfigKey(cfg), {
      data,
      timestamp: Date.now(),
      ttl: CACHE_TTL,
    });
  }

  getDBStats(cfg: RedisConfig): (DBStats & RedisDbStats) | null {
    const entry = this.dbStatsCache.get(this.getConfigKey(cfg));
    return this.isValid(entry) ? entry!.data : null;
  }

  setDBStats(cfg: RedisConfig, data: DBStats & RedisDbStats): void {
    this.dbStatsCache.set(this.getConfigKey(cfg), {
      data,
      timestamp: Date.now(),
      ttl: STATS_CACHE_TTL,
    });
  }

  clearForConnection(cfg: RedisConfig): void {
    const key = this.getConfigKey(cfg);
    this.tableListCache.delete(key);
    this.dbStatsCache.delete(key);
  }

  clearAll(): void {
    this.tableListCache.clear();
    this.dbStatsCache.clear();
  }
}

export const redisCache = new RedisCacheManager();

const clientRegistry = new Map<string, Redis>();
let isRedisShuttingDown = false;

export function setRedisShuttingDown(val: boolean): void {
  isRedisShuttingDown = val;
}

function getRedisProfileParts(cfg: Partial<RedisConfig>): {
  prefix: string;
  suffix: string;
  db: number;
} {
  let host = cfg.host;
  let port = cfg.port;
  let username = cfg.username;
  let password = cfg.password;
  let db = cfg.db;
  let tls = cfg.tls;
  let parsedOk = false;

  if (cfg.url && isRedisUri(cfg.url)) {
    try {
      const parsed = parseRedisUrl(cfg.url);
      parsedOk = true;
      host = host || parsed.host;
      port = port || parsed.port;
      if (username === undefined) username = parsed.username;
      if (password === undefined) password = parsed.password;
      if (db === undefined) db = parsed.db;
      if (tls === undefined) tls = parsed.tls;
    } catch {
      // Fallback to raw fields if URL is malformed
    }
  }

  const scheme = tls ? "rediss" : "redis";
  const normalizedHost = (host || "127.0.0.1").trim().toLowerCase();
  const normalizedPort = port || 6379;
  const normalizedDb = db ?? 0;
  const userPart = username ? `${encodeURIComponent(username)}@` : "";
  const sniPart = cfg.tlsServerName ? `#sni=${encodeURIComponent(cfg.tlsServerName)}` : "";
  const authMaterial = parsedOk
    ? `${username ?? ""}\0${password ?? ""}`
    : `${username ?? ""}\0${password ?? ""}\0${cfg.url ?? ""}`;
  const authDigest = createHash("sha256").update(authMaterial).digest("hex").slice(0, 12);

  return {
    prefix: `${scheme}://${userPart}${normalizedHost}:${normalizedPort}/`,
    suffix: `${sniPart}#auth=${authDigest}`,
    db: normalizedDb,
  };
}

/** Build a credential-free canonical registry key for a Redis config. */
export function getRedisClientKey(
  cfg: Partial<RedisConfig>,
  role: "default" | "cli" = "default",
  profileId?: string,
): string {
  const { prefix, suffix, db } = getRedisProfileParts(cfg);
  if (role === "cli") {
    const profilePart = profileId ? `:${encodeURIComponent(profileId)}` : "";
    return `${prefix}${db}${suffix}::cli${profilePart}`;
  }
  return `${prefix}${db}${suffix}`;
}

/** Create a new `ioredis` client configured with RelWave's connection defaults. */
export function createRedisClient(cfg: RedisConfig): Redis {
  const baseOptions: RedisOptions = {
    lazyConnect: true,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    connectTimeout: 5000,
    retryStrategy: (times: number) => (times > 2 ? null : Math.min(times * 200, 1000)),
  };

  if (cfg.tls) {
    baseOptions.tls = cfg.tlsServerName ? { servername: cfg.tlsServerName } : {};
  }

  const client = cfg.url
    ? new Redis(cfg.url, {
        ...baseOptions,
        ...(cfg.db !== undefined ? { db: cfg.db } : {}),
      })
    : new Redis({
        ...baseOptions,
        host: cfg.host || "127.0.0.1",
        port: cfg.port || 6379,
        username: cfg.username || undefined,
        password: cfg.password || undefined,
        db: cfg.db ?? 0,
      });

  // Prevent unhandled 'error' EventEmitter crashes; connection errors surface on await.
  client.on("error", (err) => {
    logger.debug({ err: safeRedisError(err) }, "Redis client error");
  });

  return client;
}

/** Get an existing pooled `Redis` client or create and register a new one. */
export function getOrCreateRedisClient(
  cfg: RedisConfig,
  role: "default" | "cli" = "default",
  profileId?: string,
): Redis {
  if (isRedisShuttingDown) {
    throw new Error("Bridge is shutting down: Redis client acquisition rejected");
  }
  const key = getRedisClientKey(cfg, role, profileId);
  let client = clientRegistry.get(key);
  if (!client || client.status === "end") {
    client = createRedisClient(cfg);
    clientRegistry.set(key, client);
  }
  return client;
}

async function disconnectClient(client: Redis): Promise<void> {
  try {
    if (client.status === "wait" || client.status === "end") {
      client.disconnect();
      return;
    }
    await Promise.race([client.quit(), new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
  } catch {
    // Fallback to immediate socket close if QUIT fails
  } finally {
    try {
      if (client.status !== "end") {
        client.disconnect();
      }
    } catch {
      // ignore
    }
  }
}

/** Close a Redis client instance or pooled client matching the given config. */
export async function closeRedisClient(clientOrCfg: Redis | RedisConfig): Promise<void> {
  if (clientOrCfg instanceof Redis) {
    for (const [key, registered] of Array.from(clientRegistry.entries())) {
      if (registered === clientOrCfg) {
        clientRegistry.delete(key);
      }
    }
    await disconnectClient(clientOrCfg);
    return;
  }

  const { prefix, suffix } = getRedisProfileParts(clientOrCfg);
  const matchingKeys = Array.from(clientRegistry.keys()).filter((key) => {
    if (!key.startsWith(prefix)) return false;
    const rest = key.slice(prefix.length);
    const dbMatch = rest.match(/^\d+(.*)$/);
    if (!dbMatch) return false;
    const tail = dbMatch[1];
    return tail === suffix || tail === `${suffix}::cli` || tail.startsWith(`${suffix}::cli:`);
  });

  if (matchingKeys.length === 0) {
    await Promise.all([
      closeRedisClientByKey(getRedisClientKey(clientOrCfg, "default")),
      closeRedisClientByKey(getRedisClientKey(clientOrCfg, "cli")),
    ]);
    return;
  }

  await Promise.all(matchingKeys.map((key) => closeRedisClientByKey(key)));
}

/** Close and remove a pooled Redis client by its canonical key. */
export async function closeRedisClientByKey(clientKey: string): Promise<void> {
  const client = clientRegistry.get(clientKey);
  if (!client) return;
  clientRegistry.delete(clientKey);
  await disconnectClient(client);
}

/** Close all pooled Redis clients (used during bridge shutdown). */
export async function closeAllRedisClients(): Promise<void> {
  const entries = Array.from(clientRegistry.entries());
  clientRegistry.clear();
  await Promise.allSettled(entries.map(([, client]) => disconnectClient(client)));
}

export async function ensureConnected(client: Redis): Promise<void> {
  if (client.status === "ready") return;
  if (client.status === "wait") {
    await client.connect();
  }
}

export function parseRedisInfo(infoText: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of infoText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    result[key] = val;
  }
  return result;
}

function parseKeyspaceCounts(infoText: string): Map<string, number> {
  const counts = new Map<string, number>();
  const info = parseRedisInfo(infoText);
  for (const [key, val] of Object.entries(info)) {
    if (!/^db\d+$/i.test(key)) continue;
    const match = val.match(/keys=(\d+)/i);
    if (match) {
      counts.set(key.toLowerCase(), Number(match[1]));
    }
  }
  return counts;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

/** Test connectivity by opening a temporary client and issuing `PING`. */
export async function testConnection(
  cfg: RedisConfig,
): Promise<{ ok: boolean; status: "connected" | "disconnected"; message?: string }> {
  if (!cfg.url && !cfg.host) {
    return { ok: false, status: "disconnected", message: "Missing host or connection URI" };
  }

  const tempClient = createRedisClient(cfg);
  try {
    await tempClient.connect();
    await tempClient.ping();
    return { ok: true, status: "connected", message: "Connection successful" };
  } catch (err) {
    return { ok: false, status: "disconnected", message: safeRedisError(err) };
  } finally {
    await disconnectClient(tempClient);
  }
}

/** Verify connection readiness for an active pooled client. */
export async function connectToDatabase(cfg: RedisConfig): Promise<{ ok: boolean }> {
  const client = getOrCreateRedisClient(cfg);
  await ensureConnected(client);
  await client.ping();
  return { ok: true };
}

/**
 * List logical Redis databases (`db0`..`db15` or configured `databases` count)
 * enriched with keyspace counts from `INFO keyspace`.
 */
export async function listTables(cfg: RedisConfig, _schema?: string): Promise<TableInfo[]> {
  const cached = redisCache.getTableList(cfg);
  if (cached) return cached;

  const client = getOrCreateRedisClient(cfg);
  await ensureConnected(client);

  const keyspaceInfo = await client.info("keyspace");
  const keyspaceCounts = parseKeyspaceCounts(keyspaceInfo);

  let dbCount = DEFAULT_LOGICAL_DB_COUNT;
  try {
    const configRes = (await client.config("GET", "databases")) as string[];
    if (Array.isArray(configRes) && configRes.length >= 2) {
      const parsedCount = Number(configRes[1]);
      if (Number.isInteger(parsedCount) && parsedCount > 0) {
        dbCount = Math.min(parsedCount, 64);
      }
    }
  } catch {
    // CONFIG may be disabled on managed Redis providers (ACL / rename-command)
  }

  for (const dbName of keyspaceCounts.keys()) {
    const idx = Number(dbName.slice(2));
    if (Number.isInteger(idx) && idx + 1 > dbCount) {
      dbCount = Math.min(idx + 1, 64);
    }
  }

  const tables: TableInfo[] = [];
  for (let i = 0; i < dbCount; i++) {
    const name = `db${i}`;
    const keys = keyspaceCounts.get(name);
    tables.push({
      schema: "keyspace",
      name,
      type: keys !== undefined ? `KEYSPACE (${keys} keys)` : "KEYSPACE",
    });
  }

  redisCache.setTableList(cfg, tables);
  return tables;
}

/** Return Redis server, memory, client, and keyspace statistics. */
export async function getDBStats(cfg: RedisConfig): Promise<DBStats & RedisDbStats> {
  const cached = redisCache.getDBStats(cfg);
  if (cached) return cached;

  const client = getOrCreateRedisClient(cfg);
  await ensureConnected(client);

  const [infoText, currentDbSize] = await Promise.all([
    client.info(),
    client.dbsize().catch(() => 0),
  ]);
  const info = parseRedisInfo(infoText);
  const keyspaceCounts = parseKeyspaceCounts(infoText);

  let totalKeyCount = 0;
  for (const count of keyspaceCounts.values()) {
    totalKeyCount += count;
  }
  if (totalKeyCount === 0 && currentDbSize > 0) {
    totalKeyCount = currentDbSize;
  }

  const usedMemoryBytes = Number(info.used_memory || 0) || 0;
  const opsPerSec = Number(info.instantaneous_ops_per_sec || 0) || 0;
  const connectedClients = Number(info.connected_clients || 0) || 0;
  const version = info.redis_version || "unknown";
  const tableCount = keyspaceCounts.size || DEFAULT_LOGICAL_DB_COUNT;
  const totalSizeBytes = usedMemoryBytes;

  const stats: DBStats & RedisDbStats = {
    total_tables: tableCount,
    total_db_size_mb: Number((totalSizeBytes / (1024 * 1024)).toFixed(2)),
    total_rows: totalKeyCount,
    tableCount,
    totalSizeBytes,
    dbSizeFormatted: formatBytes(totalSizeBytes),
    version,
    opsPerSec,
    connectedClients,
    usedMemoryBytes,
    keyCount: totalKeyCount,
  };

  redisCache.setDBStats(cfg, stats);
  return stats;
}

export async function listSchemaNames(_cfg: RedisConfig): Promise<string[]> {
  return ["keyspace"];
}

export async function listSchemas(_cfg: RedisConfig): Promise<SchemaInfo[]> {
  return [{ name: "keyspace" }];
}
