import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { DBType } from "../types";
import type { RedisConfig } from "../types/redis";
import {
  ensureConnected,
  getOrCreateRedisClient,
  getRedisClientKey,
  parseRedisInfo,
} from "../connectors/redis";
import { connectionPool } from "./connectionPool";
import { databaseServiceInstance, type DatabaseService } from "./databaseService";
import {
  assertRedisCommandAllowed,
  tokenizeRedisCommand,
  type RedisCommandClassification,
} from "./redisCommandGuard";

export type RedisKeyType = "string" | "hash" | "list" | "set" | "zset" | "stream" | "none" | string;

export interface RedisKeySummary {
  key: string;
  type: RedisKeyType;
  ttl: number;
  memoryBytes?: number;
}

export interface RedisScanKeysParams {
  db?: number;
  cursor?: string;
  pattern?: string;
  count?: number;
  type?: RedisKeyType;
}

export interface RedisScanKeysResult {
  cursor: string;
  keys: RedisKeySummary[];
  hasMore: boolean;
}

export interface RedisGetKeyResult {
  key: string;
  type: RedisKeyType;
  ttl: number;
  memoryBytes?: number;
  value: unknown;
}

export interface RedisSetKeyParams {
  key: string;
  type: RedisKeyType;
  value: unknown;
  ttlSeconds?: number;
  db?: number;
  createOnly?: boolean;
  preserveTtl?: boolean;
}

export interface RedisSetKeyResult {
  ok: boolean;
  key: string;
}

export interface RedisDeleteKeysResult {
  deletedCount: number;
}

export interface RedisSetTtlResult {
  ok: boolean;
  ttl: number;
}

export interface RedisMutateCollectionParams {
  key: string;
  type: "hash" | "list" | "set" | "zset";
  action:
    | "add"
    | "update"
    | "remove"
    | "hset"
    | "hdel"
    | "lpush"
    | "rpush"
    | "lset"
    | "lrem"
    | "sadd"
    | "srem"
    | "zadd"
    | "zrem";
  field?: string;
  value?: unknown;
  score?: number;
  index?: number;
  db?: number;
}

export interface RedisMutateCollectionResult {
  ok: boolean;
  key: string;
}

export interface RedisExecuteCommandParams {
  command: string;
  db?: number;
  confirmDestructive?: boolean;
}

export interface RedisExecuteCommandResult {
  command: string;
  result: unknown;
  durationMs: number;
  classification: RedisCommandClassification;
}

export interface RedisServerInfo {
  version: string;
  mode?: string;
  uptimeSeconds?: number;
  connectedClients: number;
  usedMemoryBytes: number;
  usedMemoryHuman?: string;
  peakMemoryBytes?: number;
  opsPerSec: number;
  hitRate?: number;
  evictedKeys?: number;
  totalKeys: number;
  keyspace?: Array<{
    db: string;
    keys: number;
    expires: number;
    avgTtl?: number;
  }>;
}

export interface RedisSlowlogEntry {
  id: number;
  timestamp: number;
  durationUs: number;
  args: string[];
  clientAddr?: string;
  clientName?: string;
}

export interface RedisSlowlogResult {
  entries: RedisSlowlogEntry[];
  totalLen: number;
}

interface CodedError extends Error {
  code?: string;
}

function createCodedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

function assertRedisDbType(dbType: DBType): void {
  if (dbType !== DBType.REDIS) {
    throw createCodedError("VALIDATION_ERROR", `Database is not a Redis connection (${dbType})`);
  }
}

function assertWritable(
  cfg: RedisConfig,
  dbRecord?: { readOnly?: boolean; readonly?: boolean },
): void {
  if (cfg.readOnly || dbRecord?.readOnly || dbRecord?.readonly) {
    throw createCodedError(
      "READ_ONLY_VIOLATION",
      "Operation blocked: connection is in read-only mode",
    );
  }
}

function assertValidDbIndex(db?: number): void {
  if (db !== undefined && (!Number.isInteger(db) || db < 0)) {
    throw createCodedError("VALIDATION_ERROR", "Invalid Redis logical database index");
  }
}

function unwrapPipelineResult<T>(
  entry: [Error | null, unknown] | undefined,
  commandName: string,
): T {
  if (!entry) {
    throw createCodedError("REDIS_ERROR", `Missing pipeline result for ${commandName}`);
  }
  const [err, value] = entry;
  if (err) {
    throw err;
  }
  return value as T;
}

const WRITE_COLLECTION_LUA = `
local key = KEYS[1]
local tmpKey = KEYS[2]
local cmd = ARGV[1]
local createOnly = ARGV[2] == '1'
local preserveTtl = ARGV[3] == '1'
local ttlSeconds = tonumber(ARGV[4])

if createOnly then
  if redis.call('EXISTS', key) == 1 then
    return 'KEY_EXISTS'
  end
  if #ARGV < 5 then
    return { err = 'EMPTY_COLLECTION' }
  end
  for i = 5, #ARGV, 1000 do
    local last = math.min(i + 999, #ARGV)
    redis.call(cmd, key, unpack(ARGV, i, last))
  end
  if ttlSeconds and ttlSeconds > 0 then
    redis.call('EXPIRE', key, ttlSeconds)
  end
  return 'OK'
end

if #ARGV < 5 then
  redis.call('DEL', key)
  return 'OK'
end

local preservedPttl = -1
if preserveTtl and not ttlSeconds then
  preservedPttl = redis.call('PTTL', key)
end

redis.call('DEL', tmpKey)
for i = 5, #ARGV, 1000 do
  local last = math.min(i + 999, #ARGV)
  local writeRes = redis.pcall(cmd, tmpKey, unpack(ARGV, i, last))
  if type(writeRes) == 'table' and writeRes.err then
    redis.pcall('DEL', tmpKey)
    return writeRes
  end
end

if ttlSeconds and ttlSeconds > 0 then
  local expRes = redis.pcall('PEXPIRE', tmpKey, ttlSeconds * 1000)
  if type(expRes) == 'table' and expRes.err then
    redis.pcall('DEL', tmpKey)
    return expRes
  end
elseif preservedPttl and preservedPttl > 0 then
  local pexpRes = redis.pcall('PEXPIRE', tmpKey, preservedPttl)
  if type(pexpRes) == 'table' and pexpRes.err then
    redis.pcall('DEL', tmpKey)
    return pexpRes
  end
end

local renameRes = redis.pcall('RENAME', tmpKey, key)
if type(renameRes) == 'table' and renameRes.err then
  redis.pcall('DEL', tmpKey)
  return renameRes
end

return 'OK'
`;

const PERSIST_KEY_LUA = `
local key = KEYS[1]
if redis.call('EXISTS', key) == 0 then
  return -2
end
redis.call('PERSIST', key)
return -1
`;

const LIST_REMOVE_AT_INDEX_LUA = `
local key = KEYS[1]
local tmpKey = KEYS[2]
local idx = tonumber(ARGV[1])
local expectedValue = ARGV[2]

if not idx or idx < 0 then
  return { err = 'INVALID_INDEX' }
end

if idx == 0 then
  local head = redis.call('LINDEX', key, 0)
  if head == false or head ~= expectedValue then
    return { err = 'CONFLICT: List element at index changed; refresh and retry' }
  end
  redis.call('LPOP', key)
  return 1
end

local len = redis.call('LLEN', key)
if idx >= len then
  return { err = 'CONFLICT: List element at index changed; refresh and retry' }
end
if len > 5000 then
  return { err = 'LIST_TOO_LARGE: List exceeds 5000 elements' }
end

local items = redis.call('LRANGE', key, 0, -1)
local luaIdx = idx + 1
if luaIdx > #items or items[luaIdx] ~= expectedValue then
  return { err = 'CONFLICT: List element at index changed; refresh and retry' }
end

local pttl = redis.call('PTTL', key)
table.remove(items, luaIdx)

if #items == 0 then
  redis.call('DEL', key)
  return 1
end

redis.call('DEL', tmpKey)
for i = 1, #items, 1000 do
  local last = math.min(i + 999, #items)
  local rpushRes = redis.pcall('RPUSH', tmpKey, unpack(items, i, last))
  if type(rpushRes) == 'table' and rpushRes.err then
    redis.pcall('DEL', tmpKey)
    return rpushRes
  end
end

if pttl and pttl > 0 then
  local pexpireRes = redis.pcall('PEXPIRE', tmpKey, pttl)
  if type(pexpireRes) == 'table' and pexpireRes.err then
    redis.pcall('DEL', tmpKey)
    return pexpireRes
  end
end

local renameRes = redis.pcall('RENAME', tmpKey, key)
if type(renameRes) == 'table' and renameRes.err then
  redis.pcall('DEL', tmpKey)
  return renameRes
end

return 1
`;

async function writeCollectionKey(
  client: Redis,
  key: string,
  writeCmd: "HSET" | "RPUSH" | "SADD" | "ZADD",
  args: Array<string | number>,
  opts: {
    createOnly?: boolean;
    preserveTtl?: boolean;
    ttlInt?: number;
  },
): Promise<void> {
  const { createOnly, preserveTtl, ttlInt } = opts;

  if (createOnly && args.length === 0) {
    throw createCodedError("VALIDATION_ERROR", "Cannot create an empty collection key");
  }

  const tmpKey = `__relwave:tmp:set:${randomUUID()}`;
  const res = await client.eval(
    WRITE_COLLECTION_LUA,
    2,
    key,
    tmpKey,
    writeCmd,
    createOnly ? "1" : "0",
    preserveTtl ? "1" : "0",
    ttlInt !== undefined ? String(ttlInt) : "",
    ...args.map(String),
  );

  if (res === "KEY_EXISTS") {
    throw createCodedError("KEY_EXISTS", "Key already exists");
  }
}

function isScanTypeUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes("syntax error") || msg.includes("unknown") || msg.includes("type");
}

function normalizeZsetEntries(value: unknown): Array<string | number> {
  const args: Array<string | number> = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (Array.isArray(item) && item.length >= 2) {
        const score = Number(item[0]);
        if (!Number.isFinite(score)) {
          throw createCodedError("VALIDATION_ERROR", "Invalid zset score");
        }
        args.push(score, String(item[1]));
      } else if (item && typeof item === "object") {
        const obj = item as { member?: unknown; value?: unknown; score?: unknown };
        const score = Number(obj.score);
        if (!Number.isFinite(score)) {
          throw createCodedError("VALIDATION_ERROR", "Invalid zset score");
        }
        const member = obj.member !== undefined ? String(obj.member) : String(obj.value ?? "");
        args.push(score, member);
      }
    }
    return args;
  }

  if (value && typeof value === "object") {
    for (const [member, rawScore] of Object.entries(value as Record<string, unknown>)) {
      const score = Number(rawScore);
      if (!Number.isFinite(score)) {
        throw createCodedError("VALIDATION_ERROR", `Invalid zset score for member '${member}'`);
      }
      args.push(score, member);
    }
    return args;
  }

  throw createCodedError(
    "VALIDATION_ERROR",
    "ZSet value must be an array of { member, score } or a score map",
  );
}

export class RedisService {
  constructor(private dbService: DatabaseService = databaseServiceInstance) {}

  private async getClient(
    cfg: RedisConfig,
    db?: number,
    dbId?: string,
    registerClientKey?: (clientKey: string) => void,
  ): Promise<Redis> {
    assertValidDbIndex(db);
    const effectiveCfg: RedisConfig = db !== undefined ? { ...cfg, db } : cfg;
    const clientKey = getRedisClientKey(effectiveCfg);
    if (registerClientKey) {
      registerClientKey(clientKey);
    } else if (dbId) {
      connectionPool.registerRedisClientKey(dbId, clientKey);
    }
    const client = getOrCreateRedisClient(effectiveCfg);
    await ensureConnected(client);
    return client;
  }

  private async getCliClient(
    cfg: RedisConfig,
    db?: number,
    dbId?: string,
    registerClientKey?: (clientKey: string) => void,
  ): Promise<Redis> {
    assertValidDbIndex(db);
    const effectiveCfg: RedisConfig = db !== undefined ? { ...cfg, db } : cfg;
    const clientKey = getRedisClientKey(effectiveCfg, "cli", dbId);
    if (registerClientKey) {
      registerClientKey(clientKey);
    } else if (dbId) {
      connectionPool.registerRedisClientKey(dbId, clientKey);
    }
    const client = getOrCreateRedisClient(effectiveCfg, "cli", dbId);
    await ensureConnected(client);
    return client;
  }

  /** Non-blocking key scan using `SCAN` + pipelined `TYPE` and `TTL`. */
  async scanKeys(dbId: string, params: RedisScanKeysParams = {}): Promise<RedisScanKeysResult> {
    return this.dbService.withConnection(
      dbId,
      async (conn, _dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const client = await this.getClient(
          conn as RedisConfig,
          params.db,
          dbId,
          registerClientKey,
        );

        const cursor = params.cursor ?? "0";
        const count = Math.min(Math.max(Number(params.count) || 100, 1), 1000);
        const pattern = params.pattern?.trim();
        const typeFilter = params.type && params.type !== "all" ? String(params.type) : undefined;

        const baseArgs: Array<string | number> = [];
        if (pattern && pattern !== "*") {
          baseArgs.push("MATCH", pattern);
        }
        baseArgs.push("COUNT", count);

        let nextCursor = "0";
        let rawKeys: string[] = [];
        let usedServerTypeFilter = false;

        if (typeFilter) {
          try {
            const res = (await (client as any).scan(cursor, ...baseArgs, "TYPE", typeFilter)) as [
              string,
              string[],
            ];
            nextCursor = String(res[0] ?? "0");
            rawKeys = Array.isArray(res[1]) ? res[1] : [];
            usedServerTypeFilter = true;
          } catch (err) {
            if (!isScanTypeUnsupportedError(err)) {
              throw err;
            }
            const res = (await (client as any).scan(cursor, ...baseArgs)) as [string, string[]];
            nextCursor = String(res[0] ?? "0");
            rawKeys = Array.isArray(res[1]) ? res[1] : [];
          }
        } else {
          const res = (await (client as any).scan(cursor, ...baseArgs)) as [string, string[]];
          nextCursor = String(res[0] ?? "0");
          rawKeys = Array.isArray(res[1]) ? res[1] : [];
        }

        if (rawKeys.length === 0) {
          return {
            cursor: nextCursor,
            keys: [],
            hasMore: nextCursor !== "0",
          };
        }

        const pipeline = client.pipeline();
        for (const k of rawKeys) {
          pipeline.type(k);
          pipeline.ttl(k);
        }
        const results = await pipeline.exec();

        const keys: RedisKeySummary[] = [];
        for (let i = 0; i < rawKeys.length; i++) {
          const rawType = unwrapPipelineResult<unknown>(results?.[i * 2], "TYPE");
          const rawTtl = unwrapPipelineResult<unknown>(results?.[i * 2 + 1], "TTL");
          const keyType = (typeof rawType === "string" ? rawType : "none") as RedisKeyType;
          const ttl = typeof rawTtl === "number" ? rawTtl : -1;

          if (typeFilter && !usedServerTypeFilter && keyType !== typeFilter) {
            continue;
          }

          keys.push({
            key: rawKeys[i],
            type: keyType,
            ttl,
          });
        }

        return {
          cursor: nextCursor,
          keys,
          hasMore: nextCursor !== "0",
        };
      },
    );
  }

  /** Fetch key metadata (`TYPE`, `TTL`, optional `MEMORY USAGE`) and type-specific value. */
  async getKey(dbId: string, key: string, db?: number): Promise<RedisGetKeyResult> {
    if (!key) {
      throw createCodedError("VALIDATION_ERROR", "Missing key");
    }

    return this.dbService.withConnection(
      dbId,
      async (conn, _dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const client = await this.getClient(conn as RedisConfig, db, dbId, registerClientKey);

        const metaPipeline = client.pipeline();
        metaPipeline.type(key);
        metaPipeline.ttl(key);
        metaPipeline.call("MEMORY", "USAGE", key);
        const metaResults = await metaPipeline.exec();

        const rawType = unwrapPipelineResult<unknown>(metaResults?.[0], "TYPE");
        const rawTtl = unwrapPipelineResult<unknown>(metaResults?.[1], "TTL");
        const keyType = (typeof rawType === "string" ? rawType : "none") as RedisKeyType;
        const ttl = typeof rawTtl === "number" ? rawTtl : -1;
        const memoryBytes =
          !metaResults?.[2]?.[0] && typeof metaResults?.[2]?.[1] === "number"
            ? metaResults[2][1]
            : undefined;

        let value: unknown = null;

        switch (keyType) {
          case "none":
            value = null;
            break;
          case "string":
            value = await client.get(key);
            break;
          case "hash":
            value = await client.hgetall(key);
            break;
          case "list": {
            const listPipe = client.pipeline();
            listPipe.lrange(key, 0, 499);
            listPipe.llen(key);
            const listRes = await listPipe.exec();
            const rawItems = unwrapPipelineResult<unknown>(listRes?.[0], "LRANGE");
            const rawLen = unwrapPipelineResult<unknown>(listRes?.[1], "LLEN");
            const items = (Array.isArray(rawItems) ? rawItems : []) as string[];
            const totalLength = typeof rawLen === "number" ? rawLen : items.length;
            value = { items, totalLength };
            break;
          }
          case "set":
            value = await client.smembers(key);
            break;
          case "zset": {
            const zsetPipe = client.pipeline();
            zsetPipe.zrange(key, 0, 499, "WITHSCORES");
            zsetPipe.zcard(key);
            const zsetRes = await zsetPipe.exec();
            const rawZVal = unwrapPipelineResult<unknown>(zsetRes?.[0], "ZRANGE");
            const rawZCard = unwrapPipelineResult<unknown>(zsetRes?.[1], "ZCARD");
            const rawZ = (Array.isArray(rawZVal) ? rawZVal : []) as string[];
            const members: Array<{ member: string; score: number }> = [];
            for (let i = 0; i < rawZ.length; i += 2) {
              members.push({ member: rawZ[i], score: Number(rawZ[i + 1]) });
            }
            const totalLength = typeof rawZCard === "number" ? rawZCard : members.length;
            value = { members, totalLength };
            break;
          }
          case "stream": {
            const streamPipe = client.pipeline();
            streamPipe.xrange(key, "-", "+", "COUNT", 100);
            streamPipe.xlen(key);
            const streamRes = await streamPipe.exec();
            const rawStreamVal = unwrapPipelineResult<unknown>(streamRes?.[0], "XRANGE");
            const rawStreamLen = unwrapPipelineResult<unknown>(streamRes?.[1], "XLEN");
            const rawEntries = (Array.isArray(rawStreamVal) ? rawStreamVal : []) as Array<
              [string, string[]]
            >;
            const entries = rawEntries.map(([entryId, fieldsArr]) => {
              const fields: Record<string, string> = {};
              if (Array.isArray(fieldsArr)) {
                for (let i = 0; i < fieldsArr.length; i += 2) {
                  fields[fieldsArr[i]] = fieldsArr[i + 1] ?? "";
                }
              }
              return { id: entryId, fields };
            });
            const totalLength = typeof rawStreamLen === "number" ? rawStreamLen : entries.length;
            value = { entries, totalLength };
            break;
          }
          default:
            value = null;
        }

        return {
          key,
          type: keyType,
          ttl,
          ...(memoryBytes !== undefined ? { memoryBytes } : {}),
          value,
        };
      },
    );
  }

  /** Create or replace a Redis key (`string`, `hash`, `list`, `set`, `zset`) with optional TTL. */
  async setKey(dbId: string, params: RedisSetKeyParams): Promise<RedisSetKeyResult> {
    const { key, type, value, ttlSeconds, db, createOnly, preserveTtl } = params;
    if (!key) {
      throw createCodedError("VALIDATION_ERROR", "Missing key");
    }
    if (ttlSeconds !== undefined && ttlSeconds !== null) {
      if (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds)) {
        throw createCodedError("VALIDATION_ERROR", "Invalid TTL value");
      }
      if (ttlSeconds > 0 && ttlSeconds < 1) {
        throw createCodedError("VALIDATION_ERROR", "TTL must be at least 1 second");
      }
    }

    return this.dbService.withConnection(
      dbId,
      async (conn, dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const cfg = conn as RedisConfig;
        assertWritable(cfg, dbRecord);
        const client = await this.getClient(cfg, db, dbId, registerClientKey);

        const hasTtl =
          typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) && ttlSeconds > 0;
        const ttlInt = hasTtl ? Math.floor(ttlSeconds) : undefined;
        const writeOpts = { createOnly, preserveTtl, ttlInt };

        switch (type) {
          case "string": {
            const strVal = typeof value === "string" ? value : JSON.stringify(value ?? "");
            if (createOnly) {
              const setRes =
                ttlInt !== undefined
                  ? await client.set(key, strVal, "EX", ttlInt, "NX")
                  : await client.set(key, strVal, "NX");
              if (setRes === null) {
                throw createCodedError("KEY_EXISTS", "Key already exists");
              }
            } else if (ttlInt !== undefined) {
              await client.set(key, strVal, "EX", ttlInt);
            } else if (preserveTtl) {
              await client.set(key, strVal, "KEEPTTL");
            } else {
              await client.set(key, strVal);
            }
            break;
          }
          case "hash": {
            if (!value || typeof value !== "object" || Array.isArray(value)) {
              throw createCodedError("VALIDATION_ERROR", "Hash value must be an object");
            }
            const entries = Object.entries(value as Record<string, unknown>);
            const flatArgs: string[] = [];
            for (const [k, v] of entries) {
              flatArgs.push(k, v === undefined || v === null ? "" : String(v));
            }
            await writeCollectionKey(client, key, "HSET", flatArgs, writeOpts);
            break;
          }
          case "list": {
            if (!Array.isArray(value)) {
              throw createCodedError("VALIDATION_ERROR", "List value must be an array");
            }
            const items = value.map((item) =>
              item === undefined || item === null ? "" : String(item),
            );
            await writeCollectionKey(client, key, "RPUSH", items, writeOpts);
            break;
          }
          case "set": {
            if (!Array.isArray(value)) {
              throw createCodedError("VALIDATION_ERROR", "Set value must be an array");
            }
            const members = value.map((item) =>
              item === undefined || item === null ? "" : String(item),
            );
            await writeCollectionKey(client, key, "SADD", members, writeOpts);
            break;
          }
          case "zset": {
            const zsetArgs = normalizeZsetEntries(value);
            await writeCollectionKey(client, key, "ZADD", zsetArgs, writeOpts);
            break;
          }
          default:
            throw createCodedError(
              "VALIDATION_ERROR",
              `Unsupported Redis key type: ${String(type)}`,
            );
        }

        return { ok: true, key };
      },
    );
  }

  /** Delete one or more Redis keys via `DEL`. */
  async deleteKeys(dbId: string, keys: string[], db?: number): Promise<RedisDeleteKeysResult> {
    if (!Array.isArray(keys)) {
      throw createCodedError("VALIDATION_ERROR", "keys must be an array of strings");
    }

    return this.dbService.withConnection(
      dbId,
      async (conn, dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const cfg = conn as RedisConfig;
        assertWritable(cfg, dbRecord);

        if (keys.length === 0) {
          return { deletedCount: 0 };
        }

        const client = await this.getClient(cfg, db, dbId, registerClientKey);
        const deletedCount = await client.del(...keys);
        return { deletedCount };
      },
    );
  }

  /** Update key expiration (`EXPIRE`) or remove expiration (`PERSIST` when null or < 0). */
  async setTtl(
    dbId: string,
    key: string,
    ttlSeconds: number | null,
    db?: number,
  ): Promise<RedisSetTtlResult> {
    if (!key) {
      throw createCodedError("VALIDATION_ERROR", "Missing key");
    }
    if (ttlSeconds !== null) {
      if (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds)) {
        throw createCodedError("VALIDATION_ERROR", "Invalid TTL value");
      }
      if (ttlSeconds > 0 && ttlSeconds < 1) {
        throw createCodedError("VALIDATION_ERROR", "TTL must be at least 1 second");
      }
    }

    return this.dbService.withConnection(
      dbId,
      async (conn, dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const cfg = conn as RedisConfig;
        assertWritable(cfg, dbRecord);
        const client = await this.getClient(cfg, db, dbId, registerClientKey);

        if (ttlSeconds === null || ttlSeconds < 0) {
          const res = Number(await client.eval(PERSIST_KEY_LUA, 1, key));
          if (res === -2) {
            return { ok: false, ttl: -2 };
          }
          return { ok: true, ttl: -1 };
        }

        const seconds = Math.floor(ttlSeconds);
        const res = await client.expire(key, seconds);
        return {
          ok: res === 1,
          ttl: res === 1 ? seconds : -2,
        };
      },
    );
  }

  /** Inline add/update/remove mutations on `hash`, `list`, `set`, and `zset` keys. */
  async mutateCollection(
    dbId: string,
    params: RedisMutateCollectionParams,
  ): Promise<RedisMutateCollectionResult> {
    const { key, type, action, field, value, score, index, db } = params;
    if (!key) {
      throw createCodedError("VALIDATION_ERROR", "Missing key");
    }

    return this.dbService.withConnection(
      dbId,
      async (conn, dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const cfg = conn as RedisConfig;
        assertWritable(cfg, dbRecord);
        const client = await this.getClient(cfg, db, dbId, registerClientKey);

        const strVal = value === undefined || value === null ? "" : String(value);

        switch (type) {
          case "hash": {
            if (!field) {
              throw createCodedError("VALIDATION_ERROR", "Missing field for hash mutation");
            }
            if (action === "add" || action === "update" || action === "hset") {
              await client.hset(key, field, strVal);
            } else if (action === "remove" || action === "hdel") {
              await client.hdel(key, field);
            } else {
              throw createCodedError("VALIDATION_ERROR", `Unsupported hash action: ${action}`);
            }
            break;
          }
          case "list": {
            if (action === "lpush") {
              await client.lpush(key, strVal);
            } else if (action === "add" || action === "rpush") {
              await client.rpush(key, strVal);
            } else if (action === "update" || action === "lset") {
              if (typeof index !== "number" || !Number.isInteger(index)) {
                throw createCodedError("VALIDATION_ERROR", "Valid integer index required for LSET");
              }
              await client.lset(key, index, strVal);
            } else if (action === "remove" || action === "lrem") {
              if (typeof index === "number" && Number.isInteger(index) && index >= 0) {
                const tempKey = `__relwave:tmp:lrem:${randomUUID()}`;
                try {
                  await client.eval(
                    LIST_REMOVE_AT_INDEX_LUA,
                    2,
                    key,
                    tempKey,
                    String(index),
                    strVal,
                  );
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : String(err);
                  if (msg.includes("CONFLICT:")) {
                    throw createCodedError(
                      "CONFLICT",
                      "List element at index changed; refresh and retry",
                    );
                  }
                  if (msg.includes("LIST_TOO_LARGE")) {
                    throw createCodedError(
                      "VALIDATION_ERROR",
                      "List exceeds 5000 elements; remove by value instead",
                    );
                  }
                  throw err;
                }
              } else {
                await client.lrem(key, 1, strVal);
              }
            } else {
              throw createCodedError("VALIDATION_ERROR", `Unsupported list action: ${action}`);
            }
            break;
          }
          case "set": {
            if (action === "add" || action === "sadd") {
              await client.sadd(key, strVal);
            } else if (action === "remove" || action === "srem") {
              await client.srem(key, strVal);
            } else {
              throw createCodedError("VALIDATION_ERROR", `Unsupported set action: ${action}`);
            }
            break;
          }
          case "zset": {
            if (action === "add" || action === "update" || action === "zadd") {
              if (typeof score !== "number" || !Number.isFinite(score)) {
                throw createCodedError("VALIDATION_ERROR", "Valid numeric score required for ZADD");
              }
              await client.zadd(key, score, strVal);
            } else if (action === "remove" || action === "zrem") {
              await client.zrem(key, strVal);
            } else {
              throw createCodedError("VALIDATION_ERROR", `Unsupported zset action: ${action}`);
            }
            break;
          }
          default:
            throw createCodedError(
              "VALIDATION_ERROR",
              `Unsupported collection type: ${String(type)}`,
            );
        }

        return { ok: true, key };
      },
    );
  }

  /** Return parsed `INFO` summary including version, memory, ops/sec, hit rate, and keyspace. */
  async getServerInfo(dbId: string): Promise<RedisServerInfo> {
    return this.dbService.withConnection(
      dbId,
      async (conn, _dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const client = await this.getClient(
          conn as RedisConfig,
          undefined,
          dbId,
          registerClientKey,
        );

        const infoText = await client.info();
        const info = parseRedisInfo(infoText);

        const keyspace: NonNullable<RedisServerInfo["keyspace"]> = [];
        let totalKeys = 0;

        for (const [k, v] of Object.entries(info)) {
          if (!/^db\d+$/i.test(k)) continue;
          const keysMatch = v.match(/keys=(\d+)/i);
          const expiresMatch = v.match(/expires=(\d+)/i);
          const avgTtlMatch = v.match(/avg_ttl=(\d+)/i);
          const keysCount = keysMatch ? Number(keysMatch[1]) : 0;
          const expiresCount = expiresMatch ? Number(expiresMatch[1]) : 0;
          const avgTtl = avgTtlMatch ? Number(avgTtlMatch[1]) : undefined;
          totalKeys += keysCount;
          keyspace.push({
            db: k.toLowerCase(),
            keys: keysCount,
            expires: expiresCount,
            ...(avgTtl !== undefined ? { avgTtl } : {}),
          });
        }

        const hits = Number(info.keyspace_hits || 0) || 0;
        const misses = Number(info.keyspace_misses || 0) || 0;
        const hitRate =
          hits + misses > 0 ? Number(((hits / (hits + misses)) * 100).toFixed(2)) : undefined;

        return {
          version: info.redis_version || "unknown",
          mode: info.redis_mode || "standalone",
          uptimeSeconds: info.uptime_in_seconds ? Number(info.uptime_in_seconds) : undefined,
          connectedClients: Number(info.connected_clients || 0) || 0,
          usedMemoryBytes: Number(info.used_memory || 0) || 0,
          usedMemoryHuman: info.used_memory_human || undefined,
          peakMemoryBytes: info.used_memory_peak ? Number(info.used_memory_peak) : undefined,
          opsPerSec: Number(info.instantaneous_ops_per_sec || 0) || 0,
          ...(hitRate !== undefined ? { hitRate } : {}),
          evictedKeys: info.evicted_keys !== undefined ? Number(info.evicted_keys) : undefined,
          totalKeys,
          keyspace,
        };
      },
    );
  }

  /** Tokenize, classify, guard, and execute a raw Redis CLI command via `client.call`. */
  async executeCommand(
    dbId: string,
    params: RedisExecuteCommandParams,
  ): Promise<RedisExecuteCommandResult> {
    return this.dbService.withConnection(
      dbId,
      async (conn, dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const [rawCmd, ...args] = tokenizeRedisCommand(params.command);
        const cmd = rawCmd.toUpperCase();
        const cfg = conn as RedisConfig;
        const readOnly = Boolean(cfg.readOnly || dbRecord?.readOnly || dbRecord?.readonly);
        if (
          params.confirmDestructive !== undefined &&
          typeof params.confirmDestructive !== "boolean"
        ) {
          throw createCodedError(
            "VALIDATION_ERROR",
            "confirmDestructive must be a boolean when provided",
          );
        }
        const classification = assertRedisCommandAllowed(cmd, args, {
          readOnly,
          confirmDestructive: params.confirmDestructive === true,
        });

        const client = await this.getCliClient(cfg, params.db, dbId, registerClientKey);
        const startedAt = Date.now();
        const result = await client.call(cmd, ...args);
        const durationMs = Date.now() - startedAt;

        return {
          command: params.command.trim(),
          result,
          durationMs,
          classification,
        };
      },
    );
  }

  /** Fetch recent slowlog entries (`SLOWLOG GET <count>`) and total slowlog length (`SLOWLOG LEN`). */
  async getSlowlog(dbId: string, count = 50): Promise<RedisSlowlogResult> {
    if (
      count !== undefined &&
      (typeof count !== "number" || !Number.isFinite(count) || count < 1)
    ) {
      throw createCodedError("VALIDATION_ERROR", "Slowlog count must be a positive number");
    }
    const resolvedCount = Math.min(Math.floor(count), 1000);

    return this.dbService.withConnection(
      dbId,
      async (conn, _dbRecord, dbType, registerClientKey) => {
        assertRedisDbType(dbType);
        const client = await this.getClient(
          conn as RedisConfig,
          undefined,
          dbId,
          registerClientKey,
        );

        const [rawEntries, rawLen] = await Promise.all([
          client.call("SLOWLOG", "GET", resolvedCount),
          client.call("SLOWLOG", "LEN"),
        ]);

        const entries: RedisSlowlogEntry[] = [];
        if (Array.isArray(rawEntries)) {
          for (const item of rawEntries) {
            if (!Array.isArray(item)) continue;
            const rawArgs = Array.isArray(item[3]) ? item[3] : [];
            const args = rawArgs.map((arg: unknown) =>
              Buffer.isBuffer(arg) ? arg.toString("utf8") : String(arg),
            );
            const clientAddr =
              item[4] !== undefined && item[4] !== null
                ? Buffer.isBuffer(item[4])
                  ? item[4].toString("utf8")
                  : String(item[4])
                : "";
            const clientName =
              item[5] !== undefined && item[5] !== null
                ? Buffer.isBuffer(item[5])
                  ? item[5].toString("utf8")
                  : String(item[5])
                : "";

            entries.push({
              id: Number(item[0] ?? 0),
              timestamp: Number(item[1] ?? 0),
              durationUs: Number(item[2] ?? 0),
              args,
              ...(clientAddr ? { clientAddr } : {}),
              ...(clientName ? { clientName } : {}),
            });
          }
        }

        return {
          entries,
          totalLen: Number(rawLen ?? 0) || 0,
        };
      },
    );
  }
}

export const redisServiceInstance = new RedisService();
