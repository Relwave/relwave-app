import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { DBType } from "../types";
import type { RedisConfig } from "../types/redis";
import { createRedisClient, ensureConnected, getOrCreateRedisClient } from "../connectors/redis";
import { safeRedisError } from "../utils/redisUri";
import { databaseServiceInstance, type DatabaseService } from "./databaseService";
import logger from "./logger";

export interface RedisPubSubSubscribeParams {
  dbId: string;
  channels?: string[];
  patterns?: string[];
}

export interface RedisPubSubSubscribeResult {
  subscriptionId: string;
  dbId: string;
  channels: string[];
  patterns: string[];
}

export interface RedisPubSubUnsubscribeParams {
  subscriptionId: string;
  channels?: string[];
  patterns?: string[];
}

export interface RedisPubSubUnsubscribeResult {
  ok: boolean;
  subscriptionId: string;
  closed: boolean;
  remainingChannels: string[];
  remainingPatterns: string[];
}

export interface RedisPubSubPublishResult {
  receivers: number;
}

export type RedisPubSubNotify = (method: string, params: unknown) => void;

interface SubscriptionEntry {
  subscriptionId: string;
  dbId: string;
  client: Redis;
  channels: Set<string>;
  patterns: Set<string>;
}

interface CodedError extends Error {
  code?: string;
}

function createCodedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

function normalizeTargets(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  const unique = new Set<string>();
  for (const item of items) {
    if (typeof item === "string" && item.trim().length > 0) {
      unique.add(item);
    }
  }
  return Array.from(unique);
}

async function disconnectSubscriberClient(client: Redis): Promise<void> {
  try {
    if (client.status === "wait" || client.status === "end") {
      client.disconnect();
      return;
    }
    await Promise.race([client.quit(), new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
  } catch (err) {
    logger.debug({ err: safeRedisError(err) }, "Redis pubsub quit fallback to disconnect");
  } finally {
    try {
      if (client.status !== "end") {
        client.disconnect();
      }
    } catch {
      // ignore disconnect errors during teardown
    }
  }
}

export class RedisPubSubService {
  private subscriptions = new Map<string, SubscriptionEntry>();

  constructor(private dbService?: DatabaseService) {}

  private getDbService(): DatabaseService {
    return this.dbService ?? databaseServiceInstance;
  }

  /**
   * Open a dedicated `ioredis` subscriber connection and subscribe to channels and/or patterns.
   * Never reuses the pooled command client, because `SUBSCRIBE`/`PSUBSCRIBE` enters Pub/Sub mode.
   */
  async subscribe(
    params: RedisPubSubSubscribeParams,
    notify: RedisPubSubNotify,
  ): Promise<RedisPubSubSubscribeResult> {
    const { dbId } = params;
    const channels = normalizeTargets(params.channels);
    const patterns = normalizeTargets(params.patterns);

    if (!dbId || typeof dbId !== "string") {
      throw createCodedError("VALIDATION_ERROR", "Missing or invalid dbId");
    }
    if (channels.length === 0 && patterns.length === 0) {
      throw createCodedError(
        "VALIDATION_ERROR",
        "At least one channel or pattern is required to subscribe",
      );
    }

    const cfg = await this.getDbService().withConnection(dbId, async (conn, _dbRecord, dbType) => {
      if (dbType !== DBType.REDIS) {
        throw createCodedError(
          "VALIDATION_ERROR",
          `Database is not a Redis connection (${dbType})`,
        );
      }
      return conn as RedisConfig;
    });

    const subscriptionId = randomUUID();
    const client = createRedisClient(cfg);

    const entry: SubscriptionEntry = {
      subscriptionId,
      dbId,
      client,
      channels: new Set(channels),
      patterns: new Set(patterns),
    };

    client.on("message", (channel: string, message: string) => {
      notify("redis.pubsub.message", {
        subscriptionId,
        dbId,
        channel,
        message,
        timestamp: Date.now(),
      });
    });

    client.on("pmessage", (pattern: string, channel: string, message: string) => {
      notify("redis.pubsub.message", {
        subscriptionId,
        dbId,
        channel,
        pattern,
        message,
        timestamp: Date.now(),
      });
    });

    client.on("end", () => {
      if (this.subscriptions.get(subscriptionId) === entry) {
        this.subscriptions.delete(subscriptionId);
      }
    });

    try {
      await ensureConnected(client);
      if (channels.length > 0) {
        await client.subscribe(...channels);
      }
      if (patterns.length > 0) {
        await client.psubscribe(...patterns);
      }
    } catch (err) {
      await disconnectSubscriberClient(client);
      throw createCodedError("REDIS_PUBSUB_ERROR", safeRedisError(err));
    }

    this.subscriptions.set(subscriptionId, entry);

    return {
      subscriptionId,
      dbId,
      channels,
      patterns,
    };
  }

  /**
   * Unsubscribe from specific channels/patterns, or close the subscriber if none are specified
   * or no subscriptions remain.
   */
  async unsubscribe(params: RedisPubSubUnsubscribeParams): Promise<RedisPubSubUnsubscribeResult> {
    const { subscriptionId } = params;
    const entry = this.subscriptions.get(subscriptionId);
    if (!entry) {
      return {
        ok: true,
        subscriptionId,
        closed: true,
        remainingChannels: [],
        remainingPatterns: [],
      };
    }

    const channels = normalizeTargets(params.channels);
    const patterns = normalizeTargets(params.patterns);
    const closeAll = channels.length === 0 && patterns.length === 0;

    if (closeAll) {
      await this.closeEntry(entry);
      return {
        ok: true,
        subscriptionId,
        closed: true,
        remainingChannels: [],
        remainingPatterns: [],
      };
    }

    if (channels.length > 0) {
      const toRemove = channels.filter((ch) => entry.channels.has(ch));
      if (toRemove.length > 0) {
        await entry.client.unsubscribe(...toRemove);
        for (const ch of toRemove) entry.channels.delete(ch);
      }
    }

    if (patterns.length > 0) {
      const toRemove = patterns.filter((pat) => entry.patterns.has(pat));
      if (toRemove.length > 0) {
        await entry.client.punsubscribe(...toRemove);
        for (const pat of toRemove) entry.patterns.delete(pat);
      }
    }

    if (entry.channels.size === 0 && entry.patterns.size === 0) {
      await this.closeEntry(entry);
      return {
        ok: true,
        subscriptionId,
        closed: true,
        remainingChannels: [],
        remainingPatterns: [],
      };
    }

    return {
      ok: true,
      subscriptionId,
      closed: false,
      remainingChannels: Array.from(entry.channels),
      remainingPatterns: Array.from(entry.patterns),
    };
  }

  /** Publish a message to a Redis channel using the pooled command client (blocks in read-only mode). */
  async publish(dbId: string, channel: string, message: string): Promise<RedisPubSubPublishResult> {
    if (!dbId || typeof dbId !== "string") {
      throw createCodedError("VALIDATION_ERROR", "Missing or invalid dbId");
    }
    if (!channel || typeof channel !== "string") {
      throw createCodedError("VALIDATION_ERROR", "Missing or invalid channel");
    }
    if (typeof message !== "string") {
      throw createCodedError("VALIDATION_ERROR", "Message must be a string");
    }

    return this.getDbService().withConnection(dbId, async (conn, dbRecord, dbType) => {
      if (dbType !== DBType.REDIS) {
        throw createCodedError(
          "VALIDATION_ERROR",
          `Database is not a Redis connection (${dbType})`,
        );
      }
      const cfg = conn as RedisConfig;
      if (cfg.readOnly || dbRecord?.readOnly || dbRecord?.readonly) {
        throw createCodedError(
          "READ_ONLY_VIOLATION",
          "Operation blocked: connection is in read-only mode",
        );
      }

      const client = getOrCreateRedisClient(cfg);
      await ensureConnected(client);
      const receivers = await client.publish(channel, message);
      return { receivers };
    });
  }

  /** Cleanly unsubscribe and close all subscriber connections associated with a database. */
  async closeForDatabase(dbId: string): Promise<void> {
    const matching = Array.from(this.subscriptions.values()).filter((e) => e.dbId === dbId);
    await Promise.allSettled(matching.map((entry) => this.closeEntry(entry)));
  }

  /** Cleanly unsubscribe and close all active subscriber connections. */
  async closeAll(): Promise<void> {
    const all = Array.from(this.subscriptions.values());
    await Promise.allSettled(all.map((entry) => this.closeEntry(entry)));
  }

  /** Return active subscription count (for diagnostics/testing). */
  getActiveSubscriptionCount(): number {
    return this.subscriptions.size;
  }

  private async closeEntry(entry: SubscriptionEntry): Promise<void> {
    this.subscriptions.delete(entry.subscriptionId);
    try {
      if (entry.channels.size > 0 && entry.client.status === "ready") {
        await Promise.race([
          entry.client.unsubscribe(...Array.from(entry.channels)),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
      }
      if (entry.patterns.size > 0 && entry.client.status === "ready") {
        await Promise.race([
          entry.client.punsubscribe(...Array.from(entry.patterns)),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
      }
    } catch (err) {
      logger.debug({ err: safeRedisError(err) }, "Error unsubscribing Redis pubsub client");
    } finally {
      entry.channels.clear();
      entry.patterns.clear();
      await disconnectSubscriberClient(entry.client);
    }
  }
}

export const redisPubSubServiceInstance = new RedisPubSubService();
