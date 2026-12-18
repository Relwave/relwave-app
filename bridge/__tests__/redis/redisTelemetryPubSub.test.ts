import { EventEmitter } from "events";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { DBType, type Rpc } from "../../src/types";
import type { RedisConfig } from "../../src/types/redis";
import * as redisConnector from "../../src/connectors/redis";
import { RedisService } from "../../src/services/redisService";
import { RedisPubSubService } from "../../src/services/redisPubSubService";
import { RedisHandlers } from "../../src/handlers/redisHandlers";
import { MonitoringService } from "../../src/services/monitoringService";
import type { DatabaseService } from "../../src/services/databaseService";

function createMockSubscriberClient() {
  const emitter = new EventEmitter();
  const client: any = Object.assign(emitter, {
    status: "ready",
    connect: jest.fn(async () => undefined),
    subscribe: jest.fn(async (..._channels: string[]) => 1),
    psubscribe: jest.fn(async (..._patterns: string[]) => 1),
    unsubscribe: jest.fn(async (..._channels: string[]) => 0),
    punsubscribe: jest.fn(async (..._patterns: string[]) => 0),
    quit: jest.fn(async () => {
      client.status = "end";
      return "OK";
    }),
    disconnect: jest.fn(() => {
      client.status = "end";
    }),
  });
  return client;
}

function createMockPooledClient() {
  return {
    status: "ready",
    connect: jest.fn(async () => undefined),
    ping: jest.fn(async () => "PONG"),
    info: jest.fn(async () => ""),
    publish: jest.fn(async () => 3),
    call: jest.fn(async () => "OK"),
  } as any;
}

function createMockLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as any;
}

describe("Phase M5: Redis Slowlog, Pub/Sub & Monitoring", () => {
  let mockCfg: RedisConfig;
  let mockDbRecord: { id: string; readOnly?: boolean };
  let mockDbService: DatabaseService;
  let mockPooledClient: ReturnType<typeof createMockPooledClient>;

  beforeEach(() => {
    jest.restoreAllMocks();
    mockCfg = { host: "127.0.0.1", port: 6379, db: 0, readOnly: false };
    mockDbRecord = { id: "redis-db-1", readOnly: false };
    mockPooledClient = createMockPooledClient();

    mockDbService = {
      withConnection: jest.fn(async (_dbId: string, op: any) =>
        op(mockCfg, mockDbRecord, DBType.REDIS),
      ),
    } as unknown as DatabaseService;

    jest.spyOn(redisConnector, "getOrCreateRedisClient").mockReturnValue(mockPooledClient);
    jest.spyOn(redisConnector, "ensureConnected").mockResolvedValue(undefined);
  });

  describe("RedisService.getSlowlog", () => {
    test("fetches SLOWLOG GET and SLOWLOG LEN and normalizes entries", async () => {
      const service = new RedisService(mockDbService);
      mockPooledClient.call
        .mockResolvedValueOnce([
          [14, 1700000000, 12500, [Buffer.from("KEYS"), "*"], "127.0.0.1:52144", "relwave-cli"],
          [13, 1699999900, 4200, ["GET", "session:1"]],
        ])
        .mockResolvedValueOnce(42);

      const res = await service.getSlowlog("redis-db-1", 25);

      expect(mockPooledClient.call).toHaveBeenCalledWith("SLOWLOG", "GET", 25);
      expect(mockPooledClient.call).toHaveBeenCalledWith("SLOWLOG", "LEN");
      expect(res).toEqual({
        totalLen: 42,
        entries: [
          {
            id: 14,
            timestamp: 1700000000,
            durationUs: 12500,
            args: ["KEYS", "*"],
            clientAddr: "127.0.0.1:52144",
            clientName: "relwave-cli",
          },
          {
            id: 13,
            timestamp: 1699999900,
            durationUs: 4200,
            args: ["GET", "session:1"],
          },
        ],
      });
    });

    test("rejects invalid slowlog count", async () => {
      const service = new RedisService(mockDbService);
      await expect(service.getSlowlog("redis-db-1", 0)).rejects.toThrow(
        "Slowlog count must be a positive number",
      );
    });
  });

  describe("RedisPubSubService", () => {
    test("subscribes with dedicated client, forwards message and pmessage, and unsubscribes cleanly", async () => {
      const subClient = createMockSubscriberClient();
      const createClientSpy = jest
        .spyOn(redisConnector, "createRedisClient")
        .mockReturnValue(subClient);

      const pubSub = new RedisPubSubService(mockDbService);
      const notifications: Array<{ method: string; params: any }> = [];

      const subRes = await pubSub.subscribe(
        {
          dbId: "redis-db-1",
          channels: ["orders", "events"],
          patterns: ["user:*"],
        },
        (method, params) => {
          notifications.push({ method, params });
        },
      );

      expect(createClientSpy).toHaveBeenCalledWith(mockCfg);
      expect(redisConnector.getOrCreateRedisClient).not.toHaveBeenCalled();
      expect(subClient.subscribe).toHaveBeenCalledWith("orders", "events");
      expect(subClient.psubscribe).toHaveBeenCalledWith("user:*");
      expect(subRes.dbId).toBe("redis-db-1");
      expect(subRes.channels).toEqual(["orders", "events"]);
      expect(subRes.patterns).toEqual(["user:*"]);
      expect(pubSub.getActiveSubscriptionCount()).toBe(1);

      subClient.emit("message", "orders", '{"id":1}');
      subClient.emit("pmessage", "user:*", "user:42", "updated");

      expect(notifications).toHaveLength(2);
      expect(notifications[0]).toEqual({
        method: "redis.pubsub.message",
        params: expect.objectContaining({
          subscriptionId: subRes.subscriptionId,
          sessionId: subRes.subscriptionId,
          dbId: "redis-db-1",
          channel: "orders",
          message: '{"id":1}',
          timestamp: expect.any(Number),
        }),
      });
      expect(notifications[1]).toEqual({
        method: "redis.pubsub.message",
        params: expect.objectContaining({
          subscriptionId: subRes.subscriptionId,
          sessionId: subRes.subscriptionId,
          dbId: "redis-db-1",
          channel: "user:42",
          pattern: "user:*",
          message: "updated",
          timestamp: expect.any(Number),
        }),
      });

      // Partial unsubscribe keeps subscription open
      const partialRes = await pubSub.unsubscribe({
        subscriptionId: subRes.subscriptionId,
        channels: ["orders"],
      });
      expect(subClient.unsubscribe).toHaveBeenCalledWith("orders");
      expect(partialRes.closed).toBe(false);
      expect(partialRes.remainingChannels).toEqual(["events"]);
      expect(partialRes.remainingPatterns).toEqual(["user:*"]);
      expect(subClient.quit).not.toHaveBeenCalled();

      // Unsubscribing remaining targets closes the subscriber client
      const finalRes = await pubSub.unsubscribe({
        subscriptionId: subRes.subscriptionId,
        channels: ["events"],
        patterns: ["user:*"],
      });
      expect(finalRes.closed).toBe(true);
      expect(subClient.quit).toHaveBeenCalled();
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
    });

    test("cleans up dedicated client and redacts URI credentials if subscribe fails", async () => {
      const subClient = createMockSubscriberClient();
      subClient.subscribe.mockRejectedValue(
        new Error("connect ECONNREFUSED redis://:supersecret@127.0.0.1:6379"),
      );
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      const pubSub = new RedisPubSubService(mockDbService);

      await expect(
        pubSub.subscribe({ dbId: "redis-db-1", channels: ["orders"] }, jest.fn()),
      ).rejects.toThrow("redis://<credentials>@127.0.0.1:6379");

      expect(subClient.quit).toHaveBeenCalled();
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
    });

    test("publish uses pooled client and enforces readOnly", async () => {
      const pubSub = new RedisPubSubService(mockDbService);

      const res = await pubSub.publish("redis-db-1", "orders", "created");
      expect(redisConnector.getOrCreateRedisClient).toHaveBeenCalledWith(mockCfg);
      expect(mockPooledClient.publish).toHaveBeenCalledWith("orders", "created");
      expect(res).toEqual({ receivers: 3 });

      mockCfg.readOnly = true;
      await expect(pubSub.publish("redis-db-1", "orders", "blocked")).rejects.toThrow(
        "read-only mode",
      );
    });

    test("closeForDatabase and closeAll cleanly tear down matching subscribers", async () => {
      const sub1 = createMockSubscriberClient();
      const sub2 = createMockSubscriberClient();
      const sub3 = createMockSubscriberClient();
      jest
        .spyOn(redisConnector, "createRedisClient")
        .mockReturnValueOnce(sub1)
        .mockReturnValueOnce(sub2)
        .mockReturnValueOnce(sub3);

      const pubSub = new RedisPubSubService(mockDbService);
      await pubSub.subscribe({ dbId: "db-a", channels: ["c1"] }, jest.fn());
      await pubSub.subscribe({ dbId: "db-b", patterns: ["p1:*"] }, jest.fn());
      await pubSub.subscribe({ dbId: "db-a", channels: ["c2"] }, jest.fn());

      expect(pubSub.getActiveSubscriptionCount()).toBe(3);

      await pubSub.closeForDatabase("db-a");
      expect(sub1.quit).toHaveBeenCalled();
      expect(sub3.quit).toHaveBeenCalled();
      expect(sub2.quit).not.toHaveBeenCalled();
      expect(pubSub.getActiveSubscriptionCount()).toBe(1);

      await pubSub.closeAll();
      expect(sub2.quit).toHaveBeenCalled();
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
    });

    test("includes connection acquisition in subscribe deadline and releases late lease", async () => {
      let resolveAcquire!: () => void;
      const acquireGate = new Promise<void>((resolve) => {
        resolveAcquire = resolve;
      });
      let leaseReleased = false;
      const slowDbService = {
        withConnection: jest.fn(async (_dbId: string, op: any) => {
          await acquireGate;
          try {
            return await op(mockCfg, mockDbRecord, DBType.REDIS);
          } finally {
            leaseReleased = true;
          }
        }),
      } as unknown as DatabaseService;

      const createClientSpy = jest.spyOn(redisConnector, "createRedisClient");
      const pubSub = new RedisPubSubService(slowDbService, 50);

      await expect(
        pubSub.subscribe({ dbId: "redis-db-1", channels: ["orders"] }, jest.fn()),
      ).rejects.toMatchObject({
        code: "REDIS_PUBSUB_ERROR",
        message: "Redis Pub/Sub subscribe timed out after 50ms",
      });

      // Late lease resolves after deadline -> must be released immediately without creating a subscriber
      resolveAcquire();
      await new Promise((r) => setTimeout(r, 10));

      expect(createClientSpy).not.toHaveBeenCalled();
      expect(leaseReleased).toBe(true);
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
    });
  });

  describe("RedisHandlers M5 RPCs", () => {
    test("routes getSlowlog, pubsubSubscribe, pubsubUnsubscribe, and pubsubPublish", async () => {
      const subClient = createMockSubscriberClient();
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      mockPooledClient.call
        .mockResolvedValueOnce([[1, 1700000000, 500, ["PING"]]])
        .mockResolvedValueOnce(1);

      const rpc: Rpc = {
        sendResponse: jest.fn(),
        sendError: jest.fn(),
        sendNotification: jest.fn(),
      };
      const service = new RedisService(mockDbService);
      const pubSub = new RedisPubSubService(mockDbService);
      const handlers = new RedisHandlers(rpc, createMockLogger(), service, pubSub);

      await handlers.handleGetSlowlog({ dbId: "redis-db-1", count: 10 }, 1);
      expect(rpc.sendResponse).toHaveBeenCalledWith(1, {
        entries: [{ id: 1, timestamp: 1700000000, durationUs: 500, args: ["PING"] }],
        totalLen: 1,
      });

      await handlers.handlePubSubSubscribe({ dbId: "redis-db-1", channels: ["news"] }, 2);
      const subPayload = (rpc.sendResponse as jest.Mock).mock.calls[1][1] as any;
      expect(subPayload.channels).toEqual(["news"]);

      subClient.emit("message", "news", "hello");
      expect(rpc.sendNotification).toHaveBeenCalledWith(
        "redis.pubsub.message",
        expect.objectContaining({
          subscriptionId: subPayload.subscriptionId,
          sessionId: subPayload.subscriptionId,
          dbId: "redis-db-1",
          channel: "news",
          message: "hello",
        }),
      );

      await handlers.handlePubSubPublish({ dbId: "redis-db-1", channel: "news", message: "hi" }, 3);
      expect(rpc.sendResponse).toHaveBeenCalledWith(3, { receivers: 3 });

      await handlers.handlePubSubUnsubscribe({ subscriptionId: subPayload.subscriptionId }, 4);
      expect(rpc.sendResponse).toHaveBeenCalledWith(4, {
        ok: true,
        subscriptionId: subPayload.subscriptionId,
        closed: true,
        remainingChannels: [],
        remainingPatterns: [],
      });
    });

    test("handlePubSubPublish returns READ_ONLY_VIOLATION when readOnly is enabled", async () => {
      mockDbRecord.readOnly = true;
      const rpc: Rpc = {
        sendResponse: jest.fn(),
        sendError: jest.fn(),
      };
      const service = new RedisService(mockDbService);
      const pubSub = new RedisPubSubService(mockDbService);
      const handlers = new RedisHandlers(rpc, createMockLogger(), service, pubSub);

      await handlers.handlePubSubPublish(
        { dbId: "redis-db-1", channel: "news", message: "hi" },
        10,
      );

      expect(rpc.sendError).toHaveBeenCalledWith(10, {
        code: "READ_ONLY_VIOLATION",
        message: "Operation blocked: connection is in read-only mode",
      });
    });
  });

  describe("MonitoringService Redis telemetry", () => {
    test("collects Redis INFO metrics into MonitoringSnapshot", async () => {
      mockPooledClient.info.mockResolvedValue(
        [
          "# Server",
          "uptime_in_seconds:3600",
          "# Clients",
          "connected_clients:12",
          "maxclients:10000",
          "# Memory",
          "used_memory:2097152",
          "used_memory_human:2.00M",
          "# Stats",
          "total_commands_processed:50000",
          "instantaneous_ops_per_sec:250",
          "keyspace_hits:800",
          "keyspace_misses:200",
        ].join("\r\n"),
      );

      const monitoring = new MonitoringService();
      const snapshot = await monitoring.getSnapshot("redis-db-1", mockCfg, DBType.REDIS);

      expect(snapshot.databaseType).toBe(DBType.REDIS);
      expect(snapshot.health.ok).toBe(true);
      expect(snapshot.health.latencyMs).toEqual(expect.any(Number));
      expect(snapshot.connections).toEqual({
        active: 12,
        max: 10000,
        usagePct: 0.12,
      });
      expect(snapshot.throughput).toEqual({
        qps: 250,
        totalQueries: 50000,
      });
      expect(snapshot.cacheHitRatio).toBe(80);
      expect(snapshot.redis).toEqual({
        connectedClients: 12,
        usedMemoryBytes: 2097152,
        usedMemoryHuman: "2.00M",
        instantaneousOpsPerSec: 250,
        keyspaceHits: 800,
        keyspaceMisses: 200,
        uptimeSeconds: 3600,
      });
    });

    test("redacts Redis credentials on monitoring error", async () => {
      mockPooledClient.ping.mockRejectedValue(
        new Error("Connection failed: rediss://admin:topsecret@cache.example.com:6380"),
      );

      const monitoring = new MonitoringService();
      const snapshot = await monitoring.getSnapshot("redis-db-1", mockCfg, DBType.REDIS);

      expect(snapshot.health.ok).toBe(false);
      expect(snapshot.health.message).toContain("rediss://<credentials>@cache.example.com:6380");
      expect(snapshot.health.message).not.toContain("topsecret");
    });
  });

  describe("RedisPubSubService lifecycle & teardown races", () => {
    test("retains withConnection lease until unsubscribe, end, or closeForDatabase", async () => {
      const subClient = createMockSubscriberClient();
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      let leaseActive = false;
      const leaseTrackingDbService = {
        withConnection: jest.fn(async (_dbId: string, op: any) => {
          leaseActive = true;
          try {
            return await op(mockCfg, mockDbRecord, DBType.REDIS);
          } finally {
            leaseActive = false;
          }
        }),
      } as unknown as DatabaseService;

      const pubSub = new RedisPubSubService(leaseTrackingDbService);
      const subRes = await pubSub.subscribe(
        { dbId: "redis-db-1", channels: ["events"] },
        () => undefined,
      );

      // Lease must still be active after subscribe() returns
      expect(leaseActive).toBe(true);

      await pubSub.unsubscribe({ subscriptionId: subRes.subscriptionId });
      // Allow microtask queue to flush finally() in withConnection
      await Promise.resolve();
      expect(leaseActive).toBe(false);
    });

    test("aborts pending subscription when closeForDatabase runs during connect/subscribe", async () => {
      const subClient = createMockSubscriberClient();
      let resolveSubscribe!: (val: number) => void;
      subClient.subscribe = jest.fn(
        () =>
          new Promise<number>((resolve) => {
            resolveSubscribe = resolve;
          }),
      );
      let resolveQuit!: (val: string) => void;
      subClient.quit = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveQuit = resolve;
          }),
      );
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      let leaseActive = false;
      const leaseTrackingDbService = {
        withConnection: jest.fn(async (_dbId: string, op: any) => {
          leaseActive = true;
          try {
            return await op(mockCfg, mockDbRecord, DBType.REDIS);
          } finally {
            leaseActive = false;
          }
        }),
      } as unknown as DatabaseService;

      const pubSub = new RedisPubSubService(leaseTrackingDbService);
      const subscribePromise = pubSub.subscribe(
        { dbId: "redis-db-1", channels: ["events"] },
        () => undefined,
      );

      // Wait for ensureConnected microtask so client.subscribe is in flight
      await Promise.resolve();
      await Promise.resolve();

      let closeSettled = false;
      const closePromise = pubSub.closeForDatabase("redis-db-1").then(() => {
        closeSettled = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(closeSettled).toBe(false);

      subClient.status = "end";
      resolveQuit("OK");
      await closePromise;
      expect(closeSettled).toBe(true);

      resolveSubscribe(1);

      await expect(subscribePromise).rejects.toThrow("Subscription cancelled during teardown");
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
      expect(subClient.disconnect).toHaveBeenCalled();
      await Promise.resolve();
      expect(leaseActive).toBe(false);
    });

    test("emits redis.pubsub.ended only on unexpected terminal end, not transient disconnect or intentional close", async () => {
      const subClient = createMockSubscriberClient();
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      let leaseActive = false;
      const leaseTrackingDbService = {
        withConnection: jest.fn(async (_dbId: string, op: any) => {
          leaseActive = true;
          try {
            return await op(mockCfg, mockDbRecord, DBType.REDIS);
          } finally {
            leaseActive = false;
          }
        }),
      } as unknown as DatabaseService;

      const pubSub = new RedisPubSubService(leaseTrackingDbService);
      const notifications: Array<{ method: string; params: any }> = [];
      const subRes = await pubSub.subscribe({ dbId: "redis-db-1", channels: ["events"] }, (m, p) =>
        notifications.push({ method: m, params: p }),
      );

      // Transient disconnect events must NOT emit redis.pubsub.ended
      subClient.emit("close");
      subClient.emit("reconnecting", 200);
      expect(notifications).toHaveLength(0);
      expect(pubSub.getActiveSubscriptionCount()).toBe(1);

      // Unexpected terminal end after error emits redis.pubsub.ended and releases lease
      subClient.emit("error", new Error("ECONNRESET"));
      subClient.emit("end");
      await new Promise((resolve) => setImmediate(resolve));

      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
      expect(leaseActive).toBe(false);
      expect(notifications).toEqual([
        {
          method: "redis.pubsub.ended",
          params: {
            subscriptionId: subRes.subscriptionId,
            sessionId: subRes.subscriptionId,
            dbId: "redis-db-1",
            reason: "ECONNRESET",
          },
        },
      ]);

      // Intentional unsubscribe must NOT emit redis.pubsub.ended even when quit triggers end
      const subClient2 = createMockSubscriberClient();
      subClient2.quit = jest.fn(async () => {
        subClient2.status = "end";
        subClient2.emit("end");
        return "OK";
      });
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient2);
      const notifications2: Array<{ method: string; params: any }> = [];
      const subRes2 = await pubSub.subscribe({ dbId: "redis-db-1", channels: ["events"] }, (m, p) =>
        notifications2.push({ method: m, params: p }),
      );
      await pubSub.unsubscribe({ subscriptionId: subRes2.subscriptionId });
      expect(notifications2).toHaveLength(0);
    });

    test("times out hanging subscribe setup, disconnects client, releases lease, and ignores late ack", async () => {
      const subClient = createMockSubscriberClient();
      let resolveSubscribe!: (val: number) => void;
      subClient.subscribe = jest.fn(
        () =>
          new Promise<number>((resolve) => {
            resolveSubscribe = resolve;
          }),
      );
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      let leaseActive = false;
      const leaseTrackingDbService = {
        withConnection: jest.fn(async (_dbId: string, op: any) => {
          leaseActive = true;
          try {
            return await op(mockCfg, mockDbRecord, DBType.REDIS);
          } finally {
            leaseActive = false;
          }
        }),
      } as unknown as DatabaseService;

      const pubSub = new RedisPubSubService(leaseTrackingDbService, 25);
      await expect(
        pubSub.subscribe({ dbId: "redis-db-1", channels: ["events"] }, () => undefined),
      ).rejects.toMatchObject({
        code: "REDIS_PUBSUB_ERROR",
        message: expect.stringContaining("timed out"),
      });

      expect(subClient.quit).toHaveBeenCalled();
      expect(subClient.status).toBe("end");
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
      await new Promise((resolve) => setImmediate(resolve));
      expect(leaseActive).toBe(false);

      // Late acknowledgment must not register the client
      resolveSubscribe(1);
      await Promise.resolve();
      expect(pubSub.getActiveSubscriptionCount()).toBe(0);
    });

    test("deletion admission guard blocks concurrent subscribe until deletion finishes", async () => {
      const subClient = createMockSubscriberClient();
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      const pubSub = new RedisPubSubService(mockDbService);
      pubSub.beginDatabaseDeletion("redis-db-1");
      await expect(
        pubSub.subscribe({ dbId: "redis-db-1", channels: ["events"] }, () => undefined),
      ).rejects.toMatchObject({
        code: "REDIS_PUBSUB_ERROR",
        message: "Database profile is being deleted",
      });

      pubSub.endDatabaseDeletion("redis-db-1");
      const subRes = await pubSub.subscribe(
        { dbId: "redis-db-1", channels: ["events"] },
        () => undefined,
      );
      expect(subRes.dbId).toBe("redis-db-1");
      await pubSub.unsubscribe({ subscriptionId: subRes.subscriptionId });
    });

    test("timeout keeps pending subscriber tracked until disconnect completes", async () => {
      const subClient = createMockSubscriberClient();
      let resolveQuit!: (val: string) => void;
      subClient.quit = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveQuit = resolve;
          }),
      );
      subClient.subscribe = jest.fn(() => new Promise<number>(() => undefined));
      jest.spyOn(redisConnector, "createRedisClient").mockReturnValue(subClient);

      const pubSub = new RedisPubSubService(mockDbService, 20);
      let settled = false;
      const subPromise = pubSub
        .subscribe({ dbId: "redis-db-1", channels: ["events"] }, () => undefined)
        .then(
          () => {
            settled = true;
          },
          (err) => {
            settled = true;
            throw err;
          },
        );

      // Wait for timeout to trigger quit()
      await new Promise((resolve) => setTimeout(resolve, 45));
      expect(subClient.quit).toHaveBeenCalled();
      expect(settled).toBe(false);
      expect((pubSub as any).pendingSubscriptions.size).toBe(1);

      resolveQuit("OK");
      await expect(subPromise).rejects.toMatchObject({ code: "REDIS_PUBSUB_ERROR" });
      expect((pubSub as any).pendingSubscriptions.size).toBe(0);
    });
  });
});
