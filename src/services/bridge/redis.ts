import { bridgeRequest, onBridgeNotification } from "./bridgeClient";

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
  preserveTtl?: boolean;
  createOnly?: boolean;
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
  command: string;
  result: unknown;
  durationMs: number;
  classification?: string;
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

export interface RedisSlowlogEntry {
  id: number;
  timestamp: number;
  durationUs: number;
  command?: string;
  args: string[];
  clientAddr?: string;
  clientAddress?: string;
  clientName?: string;
}

export interface RedisSlowlogResult {
  entries: RedisSlowlogEntry[];
  totalLen?: number;
}

export interface RedisPubSubMessage {
  subscriptionId: string;
  dbId: string;
  channel: string;
  pattern?: string;
  message: string;
  timestamp: number;
}

export interface RedisPubSubEndedEvent {
  subscriptionId: string;
  dbId?: string;
  reason?: string;
  error?: string;
  message?: string;
  timestamp?: number;
}

export interface RedisPubSubSubscribeResult {
  subscriptionId: string;
  channels: string[];
  patterns: string[];
}

export interface RedisPubSubUnsubscribeResult {
  ok: boolean;
  subscriptionId: string;
  closed?: boolean;
  remainingChannels?: string[];
  remainingPatterns?: string[];
  channels?: string[];
  patterns?: string[];
}

export interface RedisPubSubPublishResult {
  receivers: number;
}

export async function getRedisServerInfo(dbId: string, db?: number): Promise<RedisServerInfo> {
  return bridgeRequest("redis.getServerInfo", db !== undefined ? { dbId, db } : { dbId });
}

export async function getRedisSlowlog(dbId: string, count?: number): Promise<RedisSlowlogResult> {
  return bridgeRequest("redis.getSlowlog", count !== undefined ? { dbId, count } : { dbId });
}

export async function subscribeRedisPubSub(
  dbId: string,
  channels?: string[],
  patterns?: string[],
): Promise<RedisPubSubSubscribeResult> {
  return bridgeRequest("redis.pubsubSubscribe", {
    dbId,
    ...(channels ? { channels } : {}),
    ...(patterns ? { patterns } : {}),
  });
}

export async function unsubscribeRedisPubSub(
  subscriptionId: string,
  channels?: string[],
  patterns?: string[],
): Promise<RedisPubSubUnsubscribeResult> {
  return bridgeRequest("redis.pubsubUnsubscribe", {
    subscriptionId,
    ...(channels ? { channels } : {}),
    ...(patterns ? { patterns } : {}),
  });
}

export async function publishRedisPubSub(
  dbId: string,
  channel: string,
  message: string,
): Promise<RedisPubSubPublishResult> {
  return bridgeRequest("redis.pubsubPublish", { dbId, channel, message });
}

export function onRedisPubSubMessage(handler: (msg: RedisPubSubMessage) => void): () => void {
  const handleEvent = (msg: RedisPubSubMessage | undefined) => {
    if (msg && typeof msg === "object") {
      handler(msg);
    }
  };
  const unsubPrimary = onBridgeNotification<RedisPubSubMessage>("redis.pubsubMessage", handleEvent);
  const unsubAlt = onBridgeNotification<RedisPubSubMessage>("redis.pubsub.message", handleEvent);
  return () => {
    unsubPrimary();
    unsubAlt();
  };
}

export function onRedisPubSubEnded(handler: (event: RedisPubSubEndedEvent) => void): () => void {
  const handleEvent = (event: RedisPubSubEndedEvent | undefined) => {
    if (event && typeof event === "object" && typeof event.subscriptionId === "string") {
      handler(event);
    }
  };
  return onBridgeNotification<RedisPubSubEndedEvent>("redis.pubsub.ended", handleEvent);
}
