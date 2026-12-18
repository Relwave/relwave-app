import { Logger } from "pino";
import { Rpc } from "../types";
import { RedisService, redisServiceInstance } from "../services/redisService";
import { RedisPubSubService, redisPubSubServiceInstance } from "../services/redisPubSubService";
import { safeRedisError } from "../utils/redisUri";

function isNonEmptyString(val: unknown): val is string {
  return typeof val === "string" && val.trim().length > 0;
}

const OP_TO_TYPE_ACTION: Record<
  string,
  { type: "hash" | "list" | "set" | "zset"; action: string }
> = {
  hset: { type: "hash", action: "hset" },
  hdel: { type: "hash", action: "hdel" },
  lpush: { type: "list", action: "lpush" },
  rpush: { type: "list", action: "rpush" },
  lset: { type: "list", action: "lset" },
  lrem: { type: "list", action: "lrem" },
  sadd: { type: "set", action: "sadd" },
  srem: { type: "set", action: "srem" },
  zadd: { type: "zset", action: "zadd" },
  zrem: { type: "zset", action: "zrem" },
};

export class RedisHandlers {
  constructor(
    private rpc: Rpc,
    private logger: Logger,
    private redisService: RedisService = redisServiceInstance,
    private redisPubSubService: RedisPubSubService = redisPubSubServiceInstance,
  ) {}

  private sendRedisError(id: number | string, method: string, err: unknown): void {
    const safeMessage = safeRedisError(err);
    const code =
      err &&
      typeof err === "object" &&
      "code" in err &&
      typeof (err as { code?: unknown }).code === "string"
        ? (err as { code: string }).code || "REDIS_ERROR"
        : "REDIS_ERROR";
    this.logger.error({ code, err: safeMessage }, `${method} failed`);
    this.rpc.sendError(id, { code, message: safeMessage });
  }

  async handleScanKeys(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, db, cursor, pattern, count, type } = params || {};
      if (!isNonEmptyString(dbId)) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameter: dbId",
        });
      }
      const result = await this.redisService.scanKeys(dbId, { db, cursor, pattern, count, type });
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.scanKeys", err);
    }
  }

  async handleGetKey(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, key, db } = params || {};
      if (!isNonEmptyString(dbId) || typeof key !== "string" || key.length === 0) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, key",
        });
      }
      const result = await this.redisService.getKey(dbId, key, db);
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.getKey", err);
    }
  }

  async handleSetKey(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, key, type, value, ttlSeconds, ttl, db, createOnly, preserveTtl } = params || {};
      if (
        !isNonEmptyString(dbId) ||
        typeof key !== "string" ||
        key.length === 0 ||
        !isNonEmptyString(type)
      ) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, key, type",
        });
      }
      const resolvedTtl = ttlSeconds !== undefined ? ttlSeconds : ttl;
      const result = await this.redisService.setKey(dbId, {
        key,
        type,
        value,
        ttlSeconds: resolvedTtl,
        db,
        ...(createOnly !== undefined ? { createOnly: Boolean(createOnly) } : {}),
        ...(preserveTtl !== undefined ? { preserveTtl: Boolean(preserveTtl) } : {}),
      });
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.setKey", err);
    }
  }

  async handleDeleteKeys(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, keys, db } = params || {};
      if (!isNonEmptyString(dbId) || !Array.isArray(keys)) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, keys",
        });
      }
      const result = await this.redisService.deleteKeys(dbId, keys, db);
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.deleteKeys", err);
    }
  }

  async handleSetTtl(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, key, ttlSeconds, ttl, db } = params || {};
      const resolvedTtl = ttlSeconds !== undefined ? ttlSeconds : ttl;
      if (
        !isNonEmptyString(dbId) ||
        typeof key !== "string" ||
        key.length === 0 ||
        (resolvedTtl !== null && (typeof resolvedTtl !== "number" || !Number.isFinite(resolvedTtl)))
      ) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, key, ttl",
        });
      }
      const result = await this.redisService.setTtl(dbId, key, resolvedTtl, db);
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.setTtl", err);
    }
  }

  async handleMutateCollection(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, key, op, type, action, field, value, score, index, db } = params || {};
      let resolvedType = type;
      let resolvedAction = action;

      if (isNonEmptyString(op)) {
        const mapped = OP_TO_TYPE_ACTION[op];
        if (mapped) {
          resolvedType = mapped.type;
          resolvedAction = mapped.action;
        } else if (!isNonEmptyString(resolvedType) || !isNonEmptyString(resolvedAction)) {
          return this.rpc.sendError(id, {
            code: "VALIDATION_ERROR",
            message: `Unsupported collection op: ${op}`,
          });
        }
      }

      if (
        !isNonEmptyString(dbId) ||
        typeof key !== "string" ||
        key.length === 0 ||
        !isNonEmptyString(resolvedType) ||
        !isNonEmptyString(resolvedAction)
      ) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, key, op (or type, action)",
        });
      }
      const result = await this.redisService.mutateCollection(dbId, {
        key,
        type: resolvedType as any,
        action: resolvedAction as any,
        field,
        value,
        score,
        index,
        db,
      });
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.mutateCollection", err);
    }
  }

  async handleGetServerInfo(params: any, id: number | string): Promise<void> {
    try {
      const { dbId } = params || {};
      if (!isNonEmptyString(dbId)) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameter: dbId",
        });
      }
      const result = await this.redisService.getServerInfo(dbId);
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.getServerInfo", err);
    }
  }

  async handleExecuteCommand(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, command, db, confirmDestructive } = params || {};
      if (!isNonEmptyString(dbId) || typeof command !== "string") {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, command",
        });
      }
      if (confirmDestructive !== undefined && typeof confirmDestructive !== "boolean") {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Invalid parameter: confirmDestructive must be a boolean",
        });
      }
      const result = await this.redisService.executeCommand(dbId, {
        command,
        db,
        confirmDestructive,
      });
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.executeCommand", err);
    }
  }

  async handleGetSlowlog(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, count } = params || {};
      if (!isNonEmptyString(dbId)) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameter: dbId",
        });
      }
      if (
        count !== undefined &&
        (typeof count !== "number" || !Number.isFinite(count) || count < 1)
      ) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Invalid parameter: count must be a positive number",
        });
      }
      const result = await this.redisService.getSlowlog(dbId, count);
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.getSlowlog", err);
    }
  }

  async handlePubSubSubscribe(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, channels, patterns } = params || {};
      const hasChannels =
        Array.isArray(channels) && channels.some((c: unknown) => isNonEmptyString(c));
      const hasPatterns =
        Array.isArray(patterns) && patterns.some((p: unknown) => isNonEmptyString(p));

      if (!isNonEmptyString(dbId) || (!hasChannels && !hasPatterns)) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId and channels/patterns",
        });
      }

      const result = await this.redisPubSubService.subscribe(
        { dbId, channels, patterns },
        (method, payload) => {
          this.rpc.sendNotification?.(method, payload);
        },
      );
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.pubsubSubscribe", err);
    }
  }

  async handlePubSubUnsubscribe(params: any, id: number | string): Promise<void> {
    try {
      const { subscriptionId, channels, patterns } = params || {};
      if (!isNonEmptyString(subscriptionId)) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameter: subscriptionId",
        });
      }

      const result = await this.redisPubSubService.unsubscribe({
        subscriptionId,
        channels,
        patterns,
      });
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.pubsubUnsubscribe", err);
    }
  }

  async handlePubSubPublish(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, channel, message } = params || {};
      if (!isNonEmptyString(dbId) || !isNonEmptyString(channel) || typeof message !== "string") {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, channel, message",
        });
      }

      const result = await this.redisPubSubService.publish(dbId, channel, message);
      this.rpc.sendResponse(id, result);
    } catch (err) {
      this.sendRedisError(id, "redis.pubsubPublish", err);
    }
  }
}
