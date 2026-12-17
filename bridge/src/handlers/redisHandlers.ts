import { Logger } from "pino";
import { Rpc } from "../types";
import { RedisService, redisServiceInstance } from "../services/redisService";
import { safeRedisError } from "../utils/redisUri";

function isNonEmptyString(val: unknown): val is string {
  return typeof val === "string" && val.trim().length > 0;
}

export class RedisHandlers {
  constructor(
    private rpc: Rpc,
    private logger: Logger,
    private redisService: RedisService = redisServiceInstance,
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
      const { dbId, key, type, value, ttlSeconds, ttl, db } = params || {};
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
      const { dbId, key, type, action, field, value, score, index, db } = params || {};
      if (
        !isNonEmptyString(dbId) ||
        typeof key !== "string" ||
        key.length === 0 ||
        !isNonEmptyString(type) ||
        !isNonEmptyString(action)
      ) {
        return this.rpc.sendError(id, {
          code: "VALIDATION_ERROR",
          message: "Missing or invalid required parameters: dbId, key, type, action",
        });
      }
      const result = await this.redisService.mutateCollection(dbId, {
        key,
        type: type as any,
        action: action as any,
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
}
