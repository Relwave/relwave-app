import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { DBType } from "../../src/types";
import type { RedisConfig } from "../../src/types/redis";
import * as redisConnector from "../../src/connectors/redis";
import { RedisService } from "../../src/services/redisService";
import { RedisHandlers } from "../../src/handlers/redisHandlers";
import type { DatabaseService } from "../../src/services/databaseService";

function createMockPipeline() {
  const queue: Array<[unknown, unknown]> = [];
  const pipe: any = {
    type: jest.fn(() => pipe),
    ttl: jest.fn(() => pipe),
    call: jest.fn(() => pipe),
    lrange: jest.fn(() => pipe),
    llen: jest.fn(() => pipe),
    zrange: jest.fn(() => pipe),
    zcard: jest.fn(() => pipe),
    xrange: jest.fn(() => pipe),
    xlen: jest.fn(() => pipe),
    del: jest.fn(() => pipe),
    hset: jest.fn(() => pipe),
    rpush: jest.fn(() => pipe),
    sadd: jest.fn(() => pipe),
    zadd: jest.fn(() => pipe),
    expire: jest.fn(() => pipe),
    pexpire: jest.fn(() => pipe),
    exec: jest.fn(async () => queue),
    _setResults(results: Array<[unknown, unknown]>) {
      queue.length = 0;
      queue.push(...results);
    },
  };
  return pipe;
}

function createMockRedisClient() {
  const pipeline = createMockPipeline();
  const multi = createMockPipeline();
  const client: any = {
    status: "ready",
    connect: jest.fn(async () => undefined),
    scan: jest.fn(async () => ["0", []]),
    get: jest.fn(async () => null),
    hgetall: jest.fn(async () => ({})),
    smembers: jest.fn(async () => []),
    set: jest.fn(async () => "OK"),
    del: jest.fn(async () => 0),
    exists: jest.fn(async () => 0),
    watch: jest.fn(async () => "OK"),
    unwatch: jest.fn(async () => "OK"),
    pttl: jest.fn(async () => -1),
    persist: jest.fn(async () => 1),
    expire: jest.fn(async () => 1),
    hset: jest.fn(async () => 1),
    hdel: jest.fn(async () => 1),
    lpush: jest.fn(async () => 1),
    rpush: jest.fn(async () => 1),
    lset: jest.fn(async () => "OK"),
    lrem: jest.fn(async () => 1),
    sadd: jest.fn(async () => 1),
    srem: jest.fn(async () => 1),
    zadd: jest.fn(async () => 1),
    zrem: jest.fn(async () => 1),
    info: jest.fn(async () => ""),
    call: jest.fn(async () => "OK"),
    eval: jest.fn(async () => "OK"),
    pipeline: jest.fn(() => pipeline),
    multi: jest.fn(() => multi),
    _pipeline: pipeline,
    _multi: multi,
  };
  return client;
}

describe("RedisService & RedisHandlers", () => {
  let mockClient: ReturnType<typeof createMockRedisClient>;
  let mockCfg: RedisConfig;
  let mockDbRecord: { id: string; readOnly?: boolean };
  let mockDbService: DatabaseService;
  let service: RedisService;

  beforeEach(() => {
    jest.restoreAllMocks();
    mockClient = createMockRedisClient();
    mockCfg = { host: "127.0.0.1", port: 6379, db: 0, readOnly: false };
    mockDbRecord = { id: "redis-db-1", readOnly: false };

    mockDbService = {
      withConnection: jest.fn(async (_dbId: string, op: any) =>
        op(mockCfg, mockDbRecord, DBType.REDIS),
      ),
    } as unknown as DatabaseService;

    jest.spyOn(redisConnector, "getOrCreateRedisClient").mockReturnValue(mockClient);
    jest.spyOn(redisConnector, "ensureConnected").mockResolvedValue(undefined);

    service = new RedisService(mockDbService);
  });

  test("scanKeys scans with cursor/pattern/count and pipelines TYPE and TTL", async () => {
    mockClient.scan.mockResolvedValue(["42", ["user:1", "session:2"]]);
    mockClient._pipeline._setResults([
      [null, "hash"],
      [null, -1],
      [null, "string"],
      [null, 300],
    ]);

    const res = await service.scanKeys("redis-db-1", {
      cursor: "0",
      pattern: "user:*",
      count: 50,
      db: 2,
    });

    expect(redisConnector.getOrCreateRedisClient).toHaveBeenCalledWith(
      expect.objectContaining({ host: "127.0.0.1", port: 6379, db: 2 }),
    );
    expect(mockClient.scan).toHaveBeenCalledWith("0", "MATCH", "user:*", "COUNT", 50);
    expect(mockClient._pipeline.type).toHaveBeenCalledWith("user:1");
    expect(mockClient._pipeline.ttl).toHaveBeenCalledWith("user:1");
    expect(mockClient._pipeline.type).toHaveBeenCalledWith("session:2");
    expect(mockClient._pipeline.ttl).toHaveBeenCalledWith("session:2");
    expect(res).toEqual({
      cursor: "42",
      hasMore: true,
      keys: [
        { key: "user:1", type: "hash", ttl: -1 },
        { key: "session:2", type: "string", ttl: 300 },
      ],
    });
  });

  test("scanKeys falls back to client-side TYPE filtering when server rejects TYPE option", async () => {
    mockClient.scan
      .mockRejectedValueOnce(new Error("ERR syntax error"))
      .mockResolvedValueOnce(["0", ["k1", "k2"]]);
    mockClient._pipeline._setResults([
      [null, "string"],
      [null, 60],
      [null, "hash"],
      [null, -1],
    ]);

    const res = await service.scanKeys("redis-db-1", { type: "hash" });
    expect(res).toEqual({
      cursor: "0",
      hasMore: false,
      keys: [{ key: "k2", type: "hash", ttl: -1 }],
    });
  });

  test("getKey returns string, hash, list, set, zset, and stream values", async () => {
    // 1. string (with MEMORY USAGE error caught gracefully)
    mockClient._pipeline._setResults([
      [null, "string"],
      [null, 120],
      [new Error("ERR unknown command 'MEMORY'"), null],
    ]);
    mockClient.get.mockResolvedValueOnce("hello");
    const strRes = await service.getKey("redis-db-1", "greeting");
    expect(strRes).toEqual({ key: "greeting", type: "string", ttl: 120, value: "hello" });

    // 2. hash
    mockClient._pipeline._setResults([
      [null, "hash"],
      [null, -1],
      [null, 64],
    ]);
    mockClient.hgetall.mockResolvedValueOnce({ name: "Alice", role: "admin" });
    const hashRes = await service.getKey("redis-db-1", "user:1");
    expect(hashRes).toEqual({
      key: "user:1",
      type: "hash",
      ttl: -1,
      memoryBytes: 64,
      value: { name: "Alice", role: "admin" },
    });

    // 3. list
    const listPipe = createMockPipeline();
    listPipe._setResults([
      [null, ["a", "b"]],
      [null, 2],
    ]);
    mockClient.pipeline.mockReturnValueOnce(mockClient._pipeline).mockReturnValueOnce(listPipe);
    mockClient._pipeline._setResults([
      [null, "list"],
      [null, -1],
      [null, 32],
    ]);
    const listRes = await service.getKey("redis-db-1", "jobs");
    expect(listPipe.lrange).toHaveBeenCalledWith("jobs", 0, 499);
    expect(listPipe.llen).toHaveBeenCalledWith("jobs");
    expect(listRes.value).toEqual({ items: ["a", "b"], totalLength: 2 });

    // 4. set
    mockClient._pipeline._setResults([
      [null, "set"],
      [null, -1],
      [null, 48],
    ]);
    mockClient.smembers.mockResolvedValueOnce(["x", "y"]);
    const setRes = await service.getKey("redis-db-1", "tags");
    expect(setRes.value).toEqual(["x", "y"]);

    // 5. zset
    const zsetPipe = createMockPipeline();
    zsetPipe._setResults([
      [null, ["alice", "10", "bob", "20.5"]],
      [null, 2],
    ]);
    mockClient.pipeline.mockReturnValueOnce(mockClient._pipeline).mockReturnValueOnce(zsetPipe);
    mockClient._pipeline._setResults([
      [null, "zset"],
      [null, -1],
      [null, 96],
    ]);
    const zsetRes = await service.getKey("redis-db-1", "leaderboard");
    expect(zsetPipe.zrange).toHaveBeenCalledWith("leaderboard", 0, 499, "WITHSCORES");
    expect(zsetRes.value).toEqual({
      members: [
        { member: "alice", score: 10 },
        { member: "bob", score: 20.5 },
      ],
      totalLength: 2,
    });

    // 6. stream
    const streamPipe = createMockPipeline();
    streamPipe._setResults([
      [null, [["1700000000000-0", ["event", "signup", "user", "42"]]]],
      [null, 1],
    ]);
    mockClient.pipeline.mockReturnValueOnce(mockClient._pipeline).mockReturnValueOnce(streamPipe);
    mockClient._pipeline._setResults([
      [null, "stream"],
      [null, -1],
      [null, 128],
    ]);
    const streamRes = await service.getKey("redis-db-1", "events");
    expect(streamPipe.xrange).toHaveBeenCalledWith("events", "-", "+", "COUNT", 100);
    expect(streamRes.value).toEqual({
      entries: [{ id: "1700000000000-0", fields: { event: "signup", user: "42" } }],
      totalLength: 1,
    });
  });

  test("enforces readOnly on setKey, deleteKeys, setTtl, and mutateCollection", async () => {
    mockCfg.readOnly = true;

    await expect(
      service.setKey("redis-db-1", { key: "k", type: "string", value: "v" }),
    ).rejects.toMatchObject({ code: "READ_ONLY_VIOLATION" });

    await expect(service.deleteKeys("redis-db-1", ["k"])).rejects.toMatchObject({
      code: "READ_ONLY_VIOLATION",
    });

    await expect(service.setTtl("redis-db-1", "k", 60)).rejects.toMatchObject({
      code: "READ_ONLY_VIOLATION",
    });

    await expect(
      service.mutateCollection("redis-db-1", {
        key: "h",
        type: "hash",
        action: "add",
        field: "f",
        value: "v",
      }),
    ).rejects.toMatchObject({ code: "READ_ONLY_VIOLATION" });
  });

  test("setTtl calls EXPIRE for positive TTL, atomic PERSIST Lua for null/negative, and validates TTL", async () => {
    const expRes = await service.setTtl("redis-db-1", "session:1", 120);
    expect(mockClient.expire).toHaveBeenCalledWith("session:1", 120);
    expect(expRes).toEqual({ ok: true, ttl: 120 });

    mockClient.eval.mockResolvedValueOnce(-1);
    const persistNull = await service.setTtl("redis-db-1", "session:1", null);
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("PERSIST"),
      1,
      "session:1",
    );
    expect(persistNull).toEqual({ ok: true, ttl: -1 });

    mockClient.eval.mockResolvedValueOnce(-1);
    const persistNeg = await service.setTtl("redis-db-1", "session:1", -1);
    expect(persistNeg).toEqual({ ok: true, ttl: -1 });

    // Missing key returns { ok: false, ttl: -2 }
    mockClient.eval.mockResolvedValueOnce(-2);
    const persistMissing = await service.setTtl("redis-db-1", "missing:key", null);
    expect(persistMissing).toEqual({ ok: false, ttl: -2 });

    // Subsecond and non-finite TTLs are rejected with VALIDATION_ERROR before EXPIRE
    await expect(service.setTtl("redis-db-1", "session:1", 0.5)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(service.setTtl("redis-db-1", "session:1", Number.NaN)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(
      service.setTtl("redis-db-1", "session:1", Number.POSITIVE_INFINITY),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(mockClient.expire).toHaveBeenCalledTimes(1);
  });

  test("mutateCollection executes hash, list, set, and zset commands", async () => {
    await service.mutateCollection("redis-db-1", {
      key: "h1",
      type: "hash",
      action: "add",
      field: "f1",
      value: "v1",
    });
    expect(mockClient.hset).toHaveBeenCalledWith("h1", "f1", "v1");

    await service.mutateCollection("redis-db-1", {
      key: "h1",
      type: "hash",
      action: "remove",
      field: "f1",
    });
    expect(mockClient.hdel).toHaveBeenCalledWith("h1", "f1");

    await service.mutateCollection("redis-db-1", {
      key: "l1",
      type: "list",
      action: "lpush",
      value: "head",
    });
    expect(mockClient.lpush).toHaveBeenCalledWith("l1", "head");

    await service.mutateCollection("redis-db-1", {
      key: "l1",
      type: "list",
      action: "update",
      index: 0,
      value: "updated",
    });
    expect(mockClient.lset).toHaveBeenCalledWith("l1", 0, "updated");

    await service.mutateCollection("redis-db-1", {
      key: "s1",
      type: "set",
      action: "add",
      value: "tag1",
    });
    expect(mockClient.sadd).toHaveBeenCalledWith("s1", "tag1");

    await service.mutateCollection("redis-db-1", {
      key: "s1",
      type: "set",
      action: "remove",
      value: "tag1",
    });
    expect(mockClient.srem).toHaveBeenCalledWith("s1", "tag1");

    await service.mutateCollection("redis-db-1", {
      key: "z1",
      type: "zset",
      action: "add",
      score: 99,
      value: "player1",
    });
    expect(mockClient.zadd).toHaveBeenCalledWith("z1", 99, "player1");

    await service.mutateCollection("redis-db-1", {
      key: "z1",
      type: "zset",
      action: "remove",
      value: "player1",
    });
    expect(mockClient.zrem).toHaveBeenCalledWith("z1", "player1");
  });

  test("getServerInfo parses INFO response into summary", async () => {
    mockClient.info.mockResolvedValue(
      [
        "# Server",
        "redis_version:7.2.4",
        "redis_mode:standalone",
        "uptime_in_seconds:3600",
        "# Clients",
        "connected_clients:5",
        "# Memory",
        "used_memory:1048576",
        "used_memory_human:1.00M",
        "used_memory_peak:2097152",
        "# Stats",
        "instantaneous_ops_per_sec:42",
        "keyspace_hits:90",
        "keyspace_misses:10",
        "evicted_keys:0",
        "# Keyspace",
        "db0:keys=12,expires=3,avg_ttl=60000",
      ].join("\r\n"),
    );

    const info = await service.getServerInfo("redis-db-1");
    expect(info).toEqual({
      version: "7.2.4",
      mode: "standalone",
      uptimeSeconds: 3600,
      connectedClients: 5,
      usedMemoryBytes: 1048576,
      usedMemoryHuman: "1.00M",
      peakMemoryBytes: 2097152,
      opsPerSec: 42,
      hitRate: 90,
      evictedKeys: 0,
      totalKeys: 12,
      keyspace: [{ db: "db0", keys: 12, expires: 3, avgTtl: 60000 }],
    });
  });

  test("RedisHandlers redacts Redis URI credentials in error responses", async () => {
    const rpc = {
      sendResponse: jest.fn(),
      sendError: jest.fn(),
    };
    const logger = {
      error: jest.fn(),
    } as any;
    const failingService = {
      getKey: jest.fn(async () => {
        throw new Error("Connection failed to redis://default:supersecret@redis.internal:6379/0");
      }),
    } as unknown as RedisService;

    const handlers = new RedisHandlers(rpc, logger, failingService);
    await handlers.handleGetKey({ dbId: "db1", key: "k1" }, 99);

    expect(rpc.sendError).toHaveBeenCalledWith(99, {
      code: "REDIS_ERROR",
      message: "Connection failed to redis://<credentials>@redis.internal:6379/0",
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        err: "Connection failed to redis://<credentials>@redis.internal:6379/0",
      }),
      "redis.getKey failed",
    );
  });

  test("executeCommand tokenizes, enforces guardrails, calls client.call, and returns timing", async () => {
    mockClient.call.mockResolvedValueOnce("bar");
    const readRes = await service.executeCommand("redis-db-1", {
      command: 'GET "foo key"',
      db: 3,
    });

    expect(redisConnector.getOrCreateRedisClient).toHaveBeenCalledWith(
      expect.objectContaining({ host: "127.0.0.1", port: 6379, db: 3 }),
      "cli",
      "redis-db-1",
    );
    expect(mockClient.call).toHaveBeenCalledWith("GET", "foo key");
    expect(readRes).toEqual({
      command: 'GET "foo key"',
      result: "bar",
      durationMs: expect.any(Number),
      classification: "read",
    });

    await expect(
      service.executeCommand("redis-db-1", { command: "MONITOR" }),
    ).rejects.toMatchObject({ code: "BLOCKED_COMMAND" });

    await expect(
      service.executeCommand("redis-db-1", { command: "FLUSHDB" }),
    ).rejects.toMatchObject({ code: "DESTRUCTIVE_CONFIRMATION_REQUIRED" });

    mockClient.call.mockResolvedValueOnce("OK");
    const destructiveRes = await service.executeCommand("redis-db-1", {
      command: "FLUSHDB",
      confirmDestructive: true,
    });
    expect(mockClient.call).toHaveBeenCalledWith("FLUSHDB");
    expect(destructiveRes.classification).toBe("destructive");

    mockCfg.readOnly = true;
    await expect(
      service.executeCommand("redis-db-1", { command: "SET a 1" }),
    ).rejects.toMatchObject({ code: "READ_ONLY_VIOLATION" });
  });

  test("RedisHandlers.handleExecuteCommand validates params and redacts errors", async () => {
    const rpc = {
      sendResponse: jest.fn(),
      sendError: jest.fn(),
    };
    const logger = {
      error: jest.fn(),
    } as any;
    const handlers = new RedisHandlers(rpc, logger, service);

    await handlers.handleExecuteCommand({ dbId: "db1" }, 10);
    expect(rpc.sendError).toHaveBeenCalledWith(10, {
      code: "VALIDATION_ERROR",
      message: "Missing or invalid required parameters: dbId, command",
    });

    mockClient.call.mockResolvedValueOnce("PONG");
    await handlers.handleExecuteCommand({ dbId: "redis-db-1", command: "PING" }, 11);
    expect(rpc.sendResponse).toHaveBeenCalledWith(11, {
      command: "PING",
      result: "PONG",
      durationMs: expect.any(Number),
      classification: "read",
    });

    const failingService = {
      executeCommand: jest.fn(async () => {
        throw new Error("Auth error on redis://:topsecret@10.0.0.5:6379/0");
      }),
    } as unknown as RedisService;
    const failingHandlers = new RedisHandlers(rpc, logger, failingService);
    await failingHandlers.handleExecuteCommand({ dbId: "db1", command: "PING" }, 12);
    expect(rpc.sendError).toHaveBeenCalledWith(12, {
      code: "REDIS_ERROR",
      message: "Auth error on redis://<credentials>@10.0.0.5:6379/0",
    });
  });

  test("setKey propagates Lua eval() errors across collection types", async () => {
    mockClient.eval.mockRejectedValueOnce(new Error("NOSCRIPT No matching script"));
    await expect(
      service.setKey("redis-db-1", { key: "h1", type: "hash", value: { a: "1" } }),
    ).rejects.toThrow("NOSCRIPT");

    mockClient.eval.mockRejectedValueOnce(
      new Error("WRONGTYPE Operation against a key holding the wrong kind of value"),
    );
    await expect(
      service.setKey("redis-db-1", { key: "l1", type: "list", value: ["x"] }),
    ).rejects.toThrow("WRONGTYPE");
  });

  test("setKey rejects empty hash, list, set, and zset values when createOnly is true before touching Redis", async () => {
    for (const [type, value] of [
      ["hash", {}],
      ["list", []],
      ["set", []],
      ["zset", []],
    ] as const) {
      await expect(
        service.setKey("redis-db-1", {
          key: `empty:${type}`,
          type,
          value,
          createOnly: true,
        }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect(mockClient.eval).not.toHaveBeenCalled();
  });

  test("setKey supports atomic preserveTtl and createOnly on strings and collections", async () => {
    // String preserveTtl -> KEEPTTL
    await service.setKey("redis-db-1", {
      key: "s1",
      type: "string",
      value: "updated",
      preserveTtl: true,
    });
    expect(mockClient.set).toHaveBeenCalledWith("s1", "updated", "KEEPTTL");

    // String createOnly -> NX, throws KEY_EXISTS on null
    mockClient.set.mockResolvedValueOnce(null);
    await expect(
      service.setKey("redis-db-1", {
        key: "s2",
        type: "string",
        value: "v",
        ttlSeconds: 30,
        createOnly: true,
      }),
    ).rejects.toMatchObject({ code: "KEY_EXISTS" });
    expect(mockClient.set).toHaveBeenCalledWith("s2", "v", "EX", 30, "NX");

    // Collection preserveTtl -> atomic temp-key Lua script (no separate PTTL/DEL/PEXPIRE calls)
    await service.setKey("redis-db-1", {
      key: "h1",
      type: "hash",
      value: { f: "v" },
      preserveTtl: true,
    });
    expect(mockClient.pttl).not.toHaveBeenCalled();
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("RENAME"),
      2,
      "h1",
      expect.stringMatching(/^__relwave:tmp:set:/),
      "HSET",
      "0",
      "1",
      "",
      "f",
      "v",
    );

    // Explicit ttlSeconds overrides preserveTtl
    await service.setKey("redis-db-1", {
      key: "l1",
      type: "list",
      value: ["a", "b"],
      preserveTtl: true,
      ttlSeconds: 60,
    });
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("PEXPIRE"),
      2,
      "l1",
      expect.stringMatching(/^__relwave:tmp:set:/),
      "RPUSH",
      "0",
      "1",
      "60",
      "a",
      "b",
    );

    // Collection createOnly -> atomic Lua script returns KEY_EXISTS (never WATCH/MULTI/DEL)
    mockClient.eval.mockResolvedValueOnce("KEY_EXISTS");
    await expect(
      service.setKey("redis-db-1", {
        key: "set1",
        type: "set",
        value: ["a"],
        createOnly: true,
      }),
    ).rejects.toMatchObject({ code: "KEY_EXISTS" });
    expect(mockClient.watch).not.toHaveBeenCalled();
    expect(mockClient.unwatch).not.toHaveBeenCalled();
    expect(mockClient.del).not.toHaveBeenCalled();

    // Collection createOnly succeeds when key does not exist
    mockClient.eval.mockResolvedValueOnce("OK");
    await service.setKey("redis-db-1", {
      key: "z1",
      type: "zset",
      value: [{ member: "m1", score: 10 }],
      createOnly: true,
    });
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("EXISTS"),
      2,
      "z1",
      expect.stringMatching(/^__relwave:tmp:set:/),
      "ZADD",
      "1",
      "0",
      "",
      "10",
      "m1",
    );
  });

  test("setKey rejects subsecond TTLs before touching Redis", async () => {
    await expect(
      service.setKey("redis-db-1", {
        key: "subsec:str",
        type: "string",
        value: "v",
        ttlSeconds: 0.5,
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "TTL must be at least 1 second",
    });

    await expect(
      service.setKey("redis-db-1", {
        key: "subsec:hash",
        type: "hash",
        value: { f: "v" },
        ttlSeconds: 0.25,
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "TTL must be at least 1 second",
    });

    expect(mockDbService.withConnection).not.toHaveBeenCalled();
    expect(mockClient.set).not.toHaveBeenCalled();
    expect(mockClient.eval).not.toHaveBeenCalled();
  });

  test("mutateCollection removes list element at exact index atomically and preserves TTL", async () => {
    const state = {
      items: ["A", "B", "A"],
      pttl: 45000,
    };

    mockClient.eval.mockImplementationOnce(
      async (
        _script: string,
        _numKeys: number,
        _key: string,
        _tmpKey: string,
        idxStr: string,
        expectedValue: string,
      ) => {
        const idx = Number(idxStr);
        if (state.items[idx] !== expectedValue) {
          throw new Error("CONFLICT: List element at index changed; refresh and retry");
        }
        const preservedPttl = state.pttl;
        state.items.splice(idx, 1);
        state.pttl = preservedPttl;
        return 1;
      },
    );

    const res = await service.mutateCollection("redis-db-1", {
      key: "dup-list",
      type: "list",
      action: "lrem",
      index: 2,
      value: "A",
    });

    expect(res).toEqual({ ok: true, key: "dup-list" });
    expect(mockClient.lrem).not.toHaveBeenCalled();
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("RENAME"),
      2,
      "dup-list",
      expect.stringMatching(/^__relwave:tmp:lrem:/),
      "2",
      "A",
    );
    expect(state.items).toEqual(["A", "B"]);
    expect(state.pttl).toBe(45000);
  });

  test("mutateCollection uses head LPOP for index 0 and detects conflicts or oversized lists", async () => {
    // Head LPOP at index 0
    mockClient.eval.mockResolvedValueOnce(1);
    await service.mutateCollection("redis-db-1", {
      key: "head-list",
      type: "list",
      action: "lrem",
      index: 0,
      value: "first",
    });
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("LPOP"),
      2,
      "head-list",
      expect.stringMatching(/^__relwave:tmp:lrem:/),
      "0",
      "first",
    );

    // Conflict when element at index changed
    mockClient.eval.mockRejectedValueOnce(
      new Error("CONFLICT: List element at index changed; refresh and retry"),
    );
    await expect(
      service.mutateCollection("redis-db-1", {
        key: "head-list",
        type: "list",
        action: "lrem",
        index: 1,
        value: "stale",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "List element at index changed; refresh and retry",
    });

    // Oversized list guard
    mockClient.eval.mockRejectedValueOnce(new Error("LIST_TOO_LARGE: List exceeds 5000 elements"));
    await expect(
      service.mutateCollection("redis-db-1", {
        key: "big-list",
        type: "list",
        action: "lrem",
        index: 10,
        value: "x",
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  test("RedisHandlers.handleMutateCollection maps frontend op payload and preserves type/action", async () => {
    const rpc = {
      sendResponse: jest.fn(),
      sendError: jest.fn(),
    };
    const logger = { error: jest.fn() } as any;
    const handlers = new RedisHandlers(rpc, logger, service);

    await handlers.handleMutateCollection(
      { dbId: "redis-db-1", key: "user:1", op: "hset", field: "role", value: "admin" },
      20,
    );
    expect(mockClient.hset).toHaveBeenCalledWith("user:1", "role", "admin");
    expect(rpc.sendResponse).toHaveBeenCalledWith(20, { ok: true, key: "user:1" });

    await handlers.handleMutateCollection(
      { dbId: "redis-db-1", key: "board", op: "zadd", value: "alice", score: 99 },
      21,
    );
    expect(mockClient.zadd).toHaveBeenCalledWith("board", 99, "alice");

    await handlers.handleMutateCollection({ dbId: "redis-db-1", key: "k", op: "bogus_op" }, 22);
    expect(rpc.sendError).toHaveBeenCalledWith(22, {
      code: "VALIDATION_ERROR",
      message: "Unsupported collection op: bogus_op",
    });
  });

  test("scanKeys and getKey propagate required pipeline errors while keeping MEMORY USAGE fallback", async () => {
    mockClient.scan.mockResolvedValueOnce(["0", ["k1"]]);
    mockClient._pipeline._setResults([
      [new Error("WRONGTYPE Operation against a key"), null],
      [null, -1],
    ]);
    await expect(service.scanKeys("redis-db-1", {})).rejects.toThrow(
      "WRONGTYPE Operation against a key",
    );

    // getKey propagates TYPE / TTL / LRANGE errors
    mockClient._pipeline._setResults([
      [null, "string"],
      [new Error("ERR ttl failure"), null],
      [new Error("ERR unknown command MEMORY"), null],
    ]);
    await expect(service.getKey("redis-db-1", "k1")).rejects.toThrow("ERR ttl failure");

    // getKey preserves valid TYPE === "none" and TTL === -2 and tolerates MEMORY USAGE error
    mockClient._pipeline._setResults([
      [null, "none"],
      [null, -2],
      [new Error("ERR unknown command MEMORY"), null],
    ]);
    const missing = await service.getKey("redis-db-1", "missing");
    expect(missing).toEqual({
      key: "missing",
      type: "none",
      ttl: -2,
      value: null,
    });

    // getKey propagates list LRANGE/LLEN pipeline errors
    mockClient._pipeline.exec
      .mockResolvedValueOnce([
        [null, "list"],
        [null, -1],
        [null, 64],
      ])
      .mockResolvedValueOnce([
        [null, ["a"]],
        [new Error("ERR llen failed"), null],
      ]);
    await expect(service.getKey("redis-db-1", "mylist")).rejects.toThrow("ERR llen failed");
  });

  test("executeCommand and handleExecuteCommand reject non-boolean confirmDestructive", async () => {
    await expect(
      service.executeCommand("redis-db-1", {
        command: "DEL k1",
        confirmDestructive: "false" as unknown as boolean,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const rpc = {
      sendResponse: jest.fn(),
      sendError: jest.fn(),
    };
    const logger = { error: jest.fn() } as any;
    const handlers = new RedisHandlers(rpc, logger, service);

    await handlers.handleExecuteCommand(
      { dbId: "redis-db-1", command: "DEL k1", confirmDestructive: "false" },
      30,
    );
    expect(rpc.sendError).toHaveBeenCalledWith(30, {
      code: "VALIDATION_ERROR",
      message: "Invalid parameter: confirmDestructive must be a boolean",
    });
    expect(mockClient.call).not.toHaveBeenCalled();
  });
});
