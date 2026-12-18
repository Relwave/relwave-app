import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { DBType } from "../types";
import type { RedisConfig } from "../types/redis";
import {
  createRedisClient,
  ensureConnected,
  getOrCreateRedisClient,
  getRedisClientKey,
} from "../connectors/redis";
import { safeRedisError } from "../utils/redisUri";
import { connectionPool } from "./connectionPool";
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
  releaseLease: () => void;
  intentionalClose: boolean;
}

interface PendingSubscription {
  subscriptionId: string;
  dbId: string;
  aborted: boolean;
  client?: Redis;
  releaseLease?: () => void;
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
  private pendingSubscriptions = new Map<string, PendingSubscription>();
  private dbTeardownEpochs = new Map<string, number>();
  private deletingDatabases = new Set<string>();
  private teardownEpoch = 0;

  constructor(
    private dbService?: DatabaseService,
    private setupTimeoutMs = 25_000,
  ) {}

  beginDatabaseDeletion(dbId: string): void {
    this.deletingDatabases.add(dbId);
  }

  endDatabaseDeletion(dbId: string): void {
    this.deletingDatabases.delete(dbId);
  }

  private getDbService(): DatabaseService {
    return this.dbService ?? databaseServiceInstance;
  }

  /**
   * Open a dedicated `ioredis` subscriber connection and subscribe to channels and/or patterns.
   * Never reuses the pooled command client, because `SUBSCRIBE`/`PSUBSCRIBE` enters Pub/Sub mode.
   * Retains the `withConnection` lease (and any SSH tunnel) for the lifetime of the subscription.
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
    if (this.deletingDatabases.has(dbId)) {
      throw createCodedError("REDIS_PUBSUB_ERROR", "Database profile is being deleted");
    }
    if (channels.length === 0 && patterns.length === 0) {
      throw createCodedError(
        "VALIDATION_ERROR",
        "At least one channel or pattern is required to subscribe",
      );
    }

    const startEpoch = this.teardownEpoch;
    const startDbEpoch = this.dbTeardownEpochs.get(dbId) ?? 0;
    const subscriptionId = randomUUID();
    const deadline = Date.now() + this.setupTimeoutMs;
    const getRemainingMs = () => deadline - Date.now();

    const pending: PendingSubscription = {
      subscriptionId,
      dbId,
      aborted: false,
    };
    this.pendingSubscriptions.set(subscriptionId, pending);

    const isAborted = (): boolean =>
      pending.aborted ||
      this.deletingDatabases.has(dbId) ||
      this.teardownEpoch !== startEpoch ||
      (this.dbTeardownEpochs.get(dbId) ?? 0) !== startDbEpoch;

    let readySettled = false;
    let resolveReady!: (res: RedisPubSubSubscribeResult) => void;
    let rejectReady!: (err: unknown) => void;
    const readyPromise = new Promise<RedisPubSubSubscribeResult>((resolve, reject) => {
      resolveReady = (res) => {
        if (!readySettled) {
          readySettled = true;
          resolve(res);
        }
      };
      rejectReady = (err) => {
        if (!readySettled) {
          readySettled = true;
          reject(err);
        }
      };
    });

    let outerSetupTimer: ReturnType<typeof setTimeout> | undefined;
    const clearOuterSetupTimer = () => {
      if (outerSetupTimer) {
        clearTimeout(outerSetupTimer);
        outerSetupTimer = undefined;
      }
    };

    outerSetupTimer = setTimeout(() => {
      pending.aborted = true;
      const timeoutErr = createCodedError(
        "REDIS_PUBSUB_ERROR",
        `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`,
      );
      if (pending.client) {
        void disconnectSubscriberClient(pending.client)
          .catch(() => undefined)
          .finally(() => {
            this.pendingSubscriptions.delete(subscriptionId);
            pending.releaseLease?.();
            rejectReady(timeoutErr);
          });
      } else {
        this.pendingSubscriptions.delete(subscriptionId);
        pending.releaseLease?.();
        rejectReady(timeoutErr);
      }
    }, this.setupTimeoutMs);
    outerSetupTimer.unref?.();

    const leaseTask = this.getDbService().withConnection(dbId, async (conn, _dbRecord, dbType) => {
      if (dbType !== DBType.REDIS) {
        throw createCodedError(
          "VALIDATION_ERROR",
          `Database is not a Redis connection (${dbType})`,
        );
      }

      let leaseReleased = false;
      let resolveLease!: () => void;
      const leasePromise = new Promise<void>((resolve) => {
        resolveLease = resolve;
      });
      const releaseLease = () => {
        if (!leaseReleased) {
          leaseReleased = true;
          resolveLease();
        }
      };
      pending.releaseLease = releaseLease;

      if (isAborted() || getRemainingMs() <= 0) {
        this.pendingSubscriptions.delete(subscriptionId);
        releaseLease();
        throw createCodedError(
          "REDIS_PUBSUB_ERROR",
          getRemainingMs() <= 0
            ? `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`
            : "Subscription cancelled during teardown",
        );
      }

      const cfg = conn as RedisConfig;
      const client = createRedisClient(cfg);
      pending.client = client;

      const entry: SubscriptionEntry = {
        subscriptionId,
        dbId,
        client,
        channels: new Set(channels),
        patterns: new Set(patterns),
        releaseLease,
        intentionalClose: false,
      };

      let lastError: string | undefined;
      client.on("error", (err: unknown) => {
        lastError = safeRedisError(err);
      });

      client.on("message", (channel: string, message: string) => {
        notify("redis.pubsub.message", {
          subscriptionId,
          sessionId: subscriptionId,
          dbId,
          channel,
          message,
          timestamp: Date.now(),
        });
      });

      client.on("pmessage", (pattern: string, channel: string, message: string) => {
        notify("redis.pubsub.message", {
          subscriptionId,
          sessionId: subscriptionId,
          dbId,
          channel,
          pattern,
          message,
          timestamp: Date.now(),
        });
      });

      client.on("end", () => {
        const wasActive = this.subscriptions.get(subscriptionId) === entry;
        if (wasActive) {
          this.subscriptions.delete(subscriptionId);
        }
        releaseLease();
        if (wasActive && !entry.intentionalClose) {
          notify("redis.pubsub.ended", {
            subscriptionId,
            sessionId: subscriptionId,
            dbId,
            reason: lastError ?? "Connection ended",
          });
        }
      });

      let setupTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const remainingMs = getRemainingMs();
        if (isAborted() || remainingMs <= 0) {
          throw createCodedError(
            "REDIS_PUBSUB_ERROR",
            remainingMs <= 0
              ? `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`
              : "Subscription cancelled during teardown",
          );
        }

        const setupPromise = (async () => {
          await ensureConnected(client);
          if (isAborted() || getRemainingMs() <= 0) {
            throw createCodedError(
              "REDIS_PUBSUB_ERROR",
              getRemainingMs() <= 0
                ? `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`
                : "Subscription cancelled during teardown",
            );
          }
          if (channels.length > 0) {
            await client.subscribe(...channels);
          }
          if (isAborted() || getRemainingMs() <= 0) {
            throw createCodedError(
              "REDIS_PUBSUB_ERROR",
              getRemainingMs() <= 0
                ? `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`
                : "Subscription cancelled during teardown",
            );
          }
          if (patterns.length > 0) {
            await client.psubscribe(...patterns);
          }
          if (isAborted() || getRemainingMs() <= 0) {
            throw createCodedError(
              "REDIS_PUBSUB_ERROR",
              getRemainingMs() <= 0
                ? `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`
                : "Subscription cancelled during teardown",
            );
          }
        })();

        const timeoutPromise = new Promise<never>((_, reject) => {
          setupTimer = setTimeout(() => {
            pending.aborted = true;
            reject(
              createCodedError(
                "REDIS_PUBSUB_ERROR",
                `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`,
              ),
            );
          }, remainingMs);
          setupTimer.unref?.();
        });

        await Promise.race([setupPromise, timeoutPromise]);
      } catch (err) {
        try {
          await disconnectSubscriberClient(client);
        } finally {
          this.pendingSubscriptions.delete(subscriptionId);
          releaseLease();
        }
        if (
          err &&
          typeof err === "object" &&
          "code" in err &&
          (err as CodedError).code === "REDIS_PUBSUB_ERROR"
        ) {
          throw err;
        }
        throw createCodedError("REDIS_PUBSUB_ERROR", safeRedisError(err));
      } finally {
        if (setupTimer) {
          clearTimeout(setupTimer);
        }
      }

      clearOuterSetupTimer();

      if (isAborted() || getRemainingMs() <= 0) {
        try {
          await disconnectSubscriberClient(client);
        } finally {
          this.pendingSubscriptions.delete(subscriptionId);
          releaseLease();
        }
        throw createCodedError(
          "REDIS_PUBSUB_ERROR",
          getRemainingMs() <= 0
            ? `Redis Pub/Sub subscribe timed out after ${this.setupTimeoutMs}ms`
            : "Subscription cancelled during teardown",
        );
      }

      this.pendingSubscriptions.delete(subscriptionId);
      this.subscriptions.set(subscriptionId, entry);

      resolveReady({
        subscriptionId,
        dbId,
        channels,
        patterns,
      });

      await leasePromise;
    });

    leaseTask.catch((err) => {
      clearOuterSetupTimer();
      this.pendingSubscriptions.delete(subscriptionId);
      pending.releaseLease?.();
      rejectReady(err);
    });

    try {
      return await readyPromise;
    } finally {
      clearOuterSetupTimer();
      this.pendingSubscriptions.delete(subscriptionId);
    }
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

    return this.getDbService().withConnection(
      dbId,
      async (conn, dbRecord, dbType, registerClientKey) => {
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

        const clientKey = getRedisClientKey(cfg);
        if (registerClientKey) {
          registerClientKey(clientKey);
        } else {
          connectionPool.registerRedisClientKey(dbId, clientKey);
        }
        const client = getOrCreateRedisClient(cfg);
        await ensureConnected(client);
        const receivers = await client.publish(channel, message);
        return { receivers };
      },
    );
  }

  /** Cleanly unsubscribe and close all subscriber connections associated with a database. */
  async closeForDatabase(dbId: string): Promise<void> {
    this.dbTeardownEpochs.set(dbId, (this.dbTeardownEpochs.get(dbId) ?? 0) + 1);
    const pendingTeardowns: Array<Promise<void>> = [];
    for (const pending of this.pendingSubscriptions.values()) {
      if (pending.dbId === dbId) {
        pending.aborted = true;
        if (pending.client) {
          pendingTeardowns.push(disconnectSubscriberClient(pending.client));
        }
        pending.releaseLease?.();
      }
    }
    const matching = Array.from(this.subscriptions.values()).filter((e) => e.dbId === dbId);
    await Promise.allSettled([
      ...pendingTeardowns,
      ...matching.map((entry) => this.closeEntry(entry)),
    ]);
  }

  /** Cleanly unsubscribe and close all active subscriber connections. */
  async closeAll(): Promise<void> {
    this.teardownEpoch++;
    const pendingTeardowns: Array<Promise<void>> = [];
    for (const pending of this.pendingSubscriptions.values()) {
      pending.aborted = true;
      if (pending.client) {
        pendingTeardowns.push(disconnectSubscriberClient(pending.client));
      }
      pending.releaseLease?.();
    }
    const all = Array.from(this.subscriptions.values());
    await Promise.allSettled([...pendingTeardowns, ...all.map((entry) => this.closeEntry(entry))]);
  }

  /** Return active subscription count (for diagnostics/testing). */
  getActiveSubscriptionCount(): number {
    return this.subscriptions.size;
  }

  private async closeEntry(entry: SubscriptionEntry): Promise<void> {
    entry.intentionalClose = true;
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
      entry.releaseLease();
    }
  }
}

export const redisPubSubServiceInstance = new RedisPubSubService();
