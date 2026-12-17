import { bridgeRequest } from "./bridgeClient";

export type RedisKeyType = "string" | "hash" | "list" | "set" | "zset" | "stream" | "none" | string;

export interface RedisKeySummary {
  key: string;
  type: RedisKeyType;
  ttl: number;
  memoryBytes?: number;
}

export interface RedisScanKeysRequest {
  dbId: string;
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

export interface RedisGetKeyRequest {
  dbId: string;
  key: string;
  db?: number;
}

export interface RedisGetKeyResult {
  key: string;
  type: RedisKeyType;
  ttl: number;
  memoryBytes?: number;
  value: unknown;
}

export interface RedisSetKeyRequest {
  dbId: string;
  key: string;
  type: RedisKeyType;
  value: unknown;
  ttl?: number;
  db?: number;
}

export interface RedisSetKeyResult {
  ok: boolean;
  key: string;
}

export interface RedisDeleteKeysRequest {
  dbId: string;
  keys: string[];
  db?: number;
}

export interface RedisDeleteKeysResult {
  deletedCount: number;
}

export interface RedisSetTtlRequest {
  dbId: string;
  key: string;
  ttl: number | null;
  db?: number;
}

export interface RedisSetTtlResult {
  ok: boolean;
  ttl: number;
}

export type RedisCollectionOp =
  "hset" | "hdel" | "lpush" | "rpush" | "lset" | "lrem" | "sadd" | "srem" | "zadd" | "zrem";

export interface RedisMutateCollectionRequest {
  dbId: string;
  key: string;
  op: RedisCollectionOp;
  db?: number;
  field?: string;
  value?: string;
  index?: number;
  score?: number;
  count?: number;
}

export interface RedisMutateCollectionResult {
  ok: boolean;
  key: string;
  op: RedisCollectionOp;
}

export interface RedisExecuteCommandRequest {
  dbId: string;
  command: string;
  db?: number;
  confirmDestructive?: boolean;
}

export interface RedisExecuteCommandResult {
  ok: boolean;
  result: unknown;
  executionTimeMs: number;
  requiresConfirmation?: boolean;
  warning?: string;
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

export async function scanRedisKeys(params: RedisScanKeysRequest): Promise<RedisScanKeysResult> {
  return bridgeRequest("redis.scanKeys", params);
}

export async function getRedisKey(params: RedisGetKeyRequest): Promise<RedisGetKeyResult> {
  return bridgeRequest("redis.getKey", params);
}

export async function setRedisKey(params: RedisSetKeyRequest): Promise<RedisSetKeyResult> {
  return bridgeRequest("redis.setKey", params);
}

export async function deleteRedisKeys(
  params: RedisDeleteKeysRequest,
): Promise<RedisDeleteKeysResult> {
  return bridgeRequest("redis.deleteKeys", params);
}

export async function setRedisTtl(params: RedisSetTtlRequest): Promise<RedisSetTtlResult> {
  return bridgeRequest("redis.setTtl", params);
}

export async function mutateRedisCollection(
  params: RedisMutateCollectionRequest,
): Promise<RedisMutateCollectionResult> {
  return bridgeRequest("redis.mutateCollection", params);
}

export async function executeRedisCommand(
  params: RedisExecuteCommandRequest,
): Promise<RedisExecuteCommandResult> {
  return bridgeRequest("redis.executeCommand", params);
}

export async function getRedisServerInfo(dbId: string, db?: number): Promise<RedisServerInfo> {
  return bridgeRequest("redis.getServerInfo", db !== undefined ? { dbId, db } : { dbId });
}
