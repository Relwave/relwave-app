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
  createRedisClient,
  getOrCreateRedisClient,
  getRedisClientKey,
} from "../../src/connectors/redis";
import { sshTunnelServiceInstance } from "../../src/services/sshTunnelService";

describe("Redis connection lifecycle", () => {
  afterEach(async () => {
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
});
