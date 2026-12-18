import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { DBType } from "../../src/types";
import type { RedisConfig } from "../../src/types/redis";
import { connectorKind } from "../../src/services/connectorKind";
import { getConnector } from "../../src/services/connectorRegistry";
import { DBTypeDetector } from "../../src/utils/dbTypeDetector";
import {
  ConnectionBuilder,
  cleanupStaleBuilderResources,
} from "../../src/services/connectionBuilder";
import { ConnectionPool } from "../../src/services/connectionPool";
import {
  closeAllRedisClients,
  closeRedisClient,
  createRedisClient,
  getOrCreateRedisClient,
  getRedisClientKey,
} from "../../src/connectors/redis";
import { sshTunnelServiceInstance } from "../../src/services/sshTunnelService";
import { databaseServiceInstance } from "../../src/services/databaseService";
import { dbStoreInstance } from "../../src/services/dbStore";
import { redisPubSubServiceInstance } from "../../src/services/redisPubSubService";

describe("Redis connection lifecycle", () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await closeAllRedisClients();
  });

  test("connectorKind maps DBType.REDIS to 'kv'", () => {
    expect(connectorKind(DBType.REDIS)).toBe("kv");
    expect(connectorKind(DBType.POSTGRES)).toBe("sql");
    expect(connectorKind(DBType.MONGODB)).toBe("nosql");
  });

  test("DBTypeDetector and connectorRegistry resolve DBType.REDIS", () => {
    expect(DBTypeDetector.detect({ type: "redis" })).toBe(DBType.REDIS);
    const connector = getConnector(DBType.REDIS) as typeof import("../../src/connectors/redis");
    expect(typeof connector.testConnection).toBe("function");
    expect(typeof connector.listTables).toBe("function");
    expect(typeof connector.getDBStats).toBe("function");
    expect(typeof connector.createRedisClient).toBe("function");
    expect(typeof connector.closeRedisClient).toBe("function");
  });

  test("ConnectionBuilder.buildConnection supports URI, host/port, TLS, and readOnly for Redis", async () => {
    const uriResult = await ConnectionBuilder.buildConnection(
      {
        url: "rediss://acluser@cache.example.com:6380/2",
        readOnly: true,
      },
      "secret-pass",
      DBType.REDIS,
    );
    const uriCfg = uriResult.config as RedisConfig;
    expect(uriCfg.host).toBe("cache.example.com");
    expect(uriCfg.port).toBe(6380);
    expect(uriCfg.username).toBe("acluser");
    expect(uriCfg.password).toBe("secret-pass");
    expect(uriCfg.db).toBe(2);
    expect(uriCfg.tls).toBe(true);
    expect(uriCfg.readOnly).toBe(true);
    expect(uriCfg.url).toBe("rediss://acluser:secret-pass@cache.example.com:6380/2");

    const hostResult = await ConnectionBuilder.buildConnection(
      {
        host: "127.0.0.1",
        port: 6379,
        db: 1,
        readonly: true,
      },
      "pw",
      DBType.REDIS,
    );
    const hostCfg = hostResult.config as RedisConfig;
    expect(hostCfg.host).toBe("127.0.0.1");
    expect(hostCfg.port).toBe(6379);
    expect(hostCfg.db).toBe(1);
    expect(hostCfg.tls).toBe(false);
    expect(hostCfg.readOnly).toBe(true);
    expect(hostCfg.url).toBe("redis://:pw@127.0.0.1:6379/1");
  });

  test("ConnectionPool getRedisClient, safeCloseRedisClient, and closeAll tear down cleanly", async () => {
    const pool = new ConnectionPool();
    const cfg: RedisConfig = {
      host: "127.0.0.1",
      port: 6399,
      db: 0,
      url: "redis://127.0.0.1:6399",
    };

    pool.set("redis-1", cfg, DBType.REDIS);
    const client = pool.getRedisClient("redis-1");
    expect(client).not.toBeNull();
    expect(pool.getRedisClient("non-existent")).toBeNull();

    const disconnectSpy = jest.spyOn(client!, "disconnect");

    // Still active in pool -> safeCloseRedisClient must NOT close it
    await pool.safeCloseRedisClient(cfg);
    expect(disconnectSpy).not.toHaveBeenCalled();

    // closeAll disposes pool entries and disconnects Redis clients
    await pool.closeAll();
    expect(pool.get("redis-1")).toBeNull();
    expect(disconnectSpy).toHaveBeenCalled();

    pool.destroy();
  });

  test("cleanupStaleBuilderResources closes unadopted Redis client and tunnel", async () => {
    const pool = new ConnectionPool();
    const cfg: RedisConfig = {
      host: "127.0.0.1",
      port: 6398,
      db: 0,
      url: "redis://127.0.0.1:6398",
    };

    // Create a pooled Redis client directly via ConnectionPool
    pool.set("temp-id", cfg, DBType.REDIS);
    const client = pool.getRedisClient("temp-id")!;
    const disconnectSpy = jest.spyOn(client, "disconnect");
    await pool.invalidate("temp-id");

    // Ensure key is deterministic without leaking password
    const key = getRedisClientKey(cfg);
    expect(key).toMatch(/^redis:\/\/127\.0\.0\.1:6398\/0#auth=[0-9a-f]{12}$/);
    expect(getRedisClientKey(cfg)).toBe(key);

    const tunnelClose = jest.fn();
    await cleanupStaleBuilderResources({ close: tunnelClose }, cfg, DBType.REDIS, pool);

    expect(tunnelClose).toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalled();

    pool.destroy();
  });

  test("getRedisClientKey and getOrCreateRedisClient isolate clients across credentials and CLI role", () => {
    const cfgA: RedisConfig = {
      host: "127.0.0.1",
      port: 6379,
      db: 0,
      username: "alice",
      password: "secret-password-a",
    };
    const cfgB: RedisConfig = {
      host: "127.0.0.1",
      port: 6379,
      db: 0,
      username: "alice",
      password: "secret-password-b",
    };

    const keyA = getRedisClientKey(cfgA);
    const keyB = getRedisClientKey(cfgB);
    const cliKeyA = getRedisClientKey(cfgA, "cli");

    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toContain("secret-password-a");
    expect(keyB).not.toContain("secret-password-b");
    expect(cliKeyA).not.toBe(keyA);

    const clientA = getOrCreateRedisClient(cfgA);
    const clientB = getOrCreateRedisClient(cfgB);
    const cliClientA = getOrCreateRedisClient(cfgA, "cli");

    expect(clientA).not.toBe(clientB);
    expect(cliClientA).not.toBe(clientA);
  });

  test("SSH-tunneled TLS Redis preserves targetHost as tlsServerName for SNI", async () => {
    const tunnelSpy = jest
      .spyOn(sshTunnelServiceInstance, "createSSHTunnel")
      .mockResolvedValue({ localPort: 54321, close: jest.fn() } as any);

    try {
      const built = await ConnectionBuilder.buildConnection(
        {
          host: "redis.prod.internal",
          port: 6380,
          tls: true,
          ssh: {
            host: "bastion.example.com",
            port: 22,
            username: "ec2-user",
            authMethod: "privateKey",
          },
        },
        "pw",
        DBType.REDIS,
      );

      const cfg = built.config as RedisConfig;
      expect(tunnelSpy).toHaveBeenCalled();
      expect(cfg.host).toBe("127.0.0.1");
      expect(cfg.port).toBe(54321);
      expect(cfg.tls).toBe(true);
      expect(cfg.tlsServerName).toBe("redis.prod.internal");

      const client = createRedisClient(cfg);
      expect(client.options.tls).toEqual({ servername: "redis.prod.internal" });
      client.disconnect();
    } finally {
      tunnelSpy.mockRestore();
    }
  });

  test("ConnectionPool tracks DB-override clients per profile and preserves clients shared with active profiles", async () => {
    const pool = new ConnectionPool();
    const cfgProfileA: RedisConfig = {
      host: "127.0.0.1",
      port: 6397,
      db: 0,
      url: "redis://127.0.0.1:6397/0",
    };
    const cfgProfileB: RedisConfig = {
      host: "127.0.0.1",
      port: 6397,
      db: 1,
      url: "redis://127.0.0.1:6397/1",
    };

    pool.set("profile-a", cfgProfileA, DBType.REDIS);
    pool.set("profile-b", cfgProfileB, DBType.REDIS);

    // Profile A opens its default (/0), a logical-DB override (/1), and a CLI override (/1::cli)
    const clientA0 = pool.getRedisClient("profile-a")!;
    const clientA1 = getOrCreateRedisClient({ ...cfgProfileA, db: 1 });
    pool.registerRedisClientKey("profile-a", getRedisClientKey({ ...cfgProfileA, db: 1 }));
    const clientA1Cli = getOrCreateRedisClient({ ...cfgProfileA, db: 1 }, "cli");
    pool.registerRedisClientKey("profile-a", getRedisClientKey({ ...cfgProfileA, db: 1 }, "cli"));

    // Profile B owns /1 by default
    const clientB1 = pool.getRedisClient("profile-b")!;
    expect(clientB1).toBe(clientA1);

    const spyA0 = jest.spyOn(clientA0, "disconnect");
    const spyA1Cli = jest.spyOn(clientA1Cli, "disconnect");
    const spyB1 = jest.spyOn(clientB1, "disconnect");

    // Invalidate Profile A: /0 and /1::cli must close, while /1 must remain open for Profile B
    await pool.invalidate("profile-a");
    await Promise.allSettled(Array.from(pool.getInProgressCleanups()));

    expect(spyA0).toHaveBeenCalled();
    expect(spyA1Cli).toHaveBeenCalled();
    expect(spyB1).not.toHaveBeenCalled();

    // Now invalidate Profile B -> /1 closes
    await pool.invalidate("profile-b");
    await Promise.allSettled(Array.from(pool.getInProgressCleanups()));
    expect(spyB1).toHaveBeenCalled();

    // closeRedisClient(cfg) also closes logical-DB override CLI clients
    const overrideCli = getOrCreateRedisClient({ ...cfgProfileA, db: 2 }, "cli");
    const spyOverrideCli = jest.spyOn(overrideCli, "disconnect");
    await closeRedisClient(cfgProfileA);
    expect(spyOverrideCli).toHaveBeenCalled();

    pool.destroy();
  });

  test("CLI clients are isolated per profileId even with identical host/port/auth/db", async () => {
    const sharedCfg: RedisConfig = {
      host: "127.0.0.1",
      port: 6396,
      db: 0,
      username: "default",
      password: "pw",
    };

    const cliKey1 = getRedisClientKey(sharedCfg, "cli", "profile-1");
    const cliKey2 = getRedisClientKey(sharedCfg, "cli", "profile-2");
    expect(cliKey1).not.toBe(cliKey2);

    const cliClient1 = getOrCreateRedisClient(sharedCfg, "cli", "profile-1");
    const cliClient2 = getOrCreateRedisClient(sharedCfg, "cli", "profile-2");
    expect(cliClient1).not.toBe(cliClient2);

    const spy1 = jest.spyOn(cliClient1, "disconnect");
    const spy2 = jest.spyOn(cliClient2, "disconnect");
    await closeRedisClient(sharedCfg);
    expect(spy1).toHaveBeenCalled();
    expect(spy2).toHaveBeenCalled();
  });

  test("registerRedisClientKeyForEntry tracks client keys on retired lease entry until release", async () => {
    const pool = new ConnectionPool();
    const cfg: RedisConfig = {
      host: "127.0.0.1",
      port: 6395,
      db: 0,
      url: "redis://127.0.0.1:6395/0",
    };

    pool.set("lease-profile", cfg, DBType.REDIS);
    const lease = pool.acquire("lease-profile")!;
    expect(lease).not.toBeNull();

    // Retire the pool entry while the lease is still active
    await pool.invalidate("lease-profile");
    expect(pool.get("lease-profile")).toBeNull();

    const overrideCfg: RedisConfig = { ...cfg, db: 4 };
    const overrideKey = getRedisClientKey(overrideCfg);
    const overrideClient = getOrCreateRedisClient(overrideCfg);
    const disconnectSpy = jest.spyOn(overrideClient, "disconnect");

    // Register against the retired lease entry -> must still be tracked
    pool.registerRedisClientKeyForEntry(lease.connection, overrideKey);
    expect(disconnectSpy).not.toHaveBeenCalled();

    // Releasing the lease triggers deferred cleanup for the override key
    lease.release();
    await Promise.allSettled(Array.from(pool.getInProgressCleanups()));
    expect(disconnectSpy).toHaveBeenCalled();

    pool.destroy();
  });

  test("updateDatabase sanitizes and normalizes Redis URL using stored profile type and holds Pub/Sub guard", async () => {
    const events: string[] = [];

    jest.spyOn(dbStoreInstance, "getDB").mockResolvedValue({
      id: "redis-upd-1",
      name: "My Redis",
      type: "redis",
      host: "old-host",
      port: 6379,
      db: 0,
    } as any);

    const updateDbSpy = jest.spyOn(dbStoreInstance, "updateDB").mockImplementation((async (
      _id: string,
      data: any,
    ) => {
      events.push("updateDB");
      return { id: "redis-upd-1", ...data };
    }) as any);

    jest.spyOn(redisPubSubServiceInstance, "beginDatabaseDeletion").mockImplementation(() => {
      events.push("beginGuard");
    });
    jest.spyOn(redisPubSubServiceInstance, "closeForDatabase").mockImplementation(async () => {
      events.push("closePubSub");
    });
    jest.spyOn(redisPubSubServiceInstance, "endDatabaseDeletion").mockImplementation(() => {
      events.push("endGuard");
    });

    // Omit payload.type; pass rediss:// URL with credentials and explicit port override
    await databaseServiceInstance.updateDatabase("redis-upd-1", {
      url: "rediss://alice:s3cr3t@new-redis.example.com:6380/5",
      port: 6381,
    });

    expect(updateDbSpy).toHaveBeenCalledWith(
      "redis-upd-1",
      expect.objectContaining({
        url: "rediss://alice@new-redis.example.com:6380/5",
        host: "new-redis.example.com",
        port: 6381,
        username: "alice",
        password: "s3cr3t",
        db: 5,
        tls: true,
      }),
    );

    expect(events.indexOf("beginGuard")).toBeLessThan(events.indexOf("closePubSub"));
    expect(events.indexOf("closePubSub")).toBeLessThan(events.indexOf("updateDB"));
    expect(events.indexOf("updateDB")).toBeLessThan(events.indexOf("endGuard"));
  });
});
