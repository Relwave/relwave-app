import { describe, expect, test } from "@jest/globals";
import {
  assertRedisCommandAllowed,
  classifyRedisCommand,
  tokenizeRedisCommand,
} from "../../src/services/redisCommandGuard";

describe("redisCommandGuard", () => {
  describe("tokenizeRedisCommand", () => {
    test("splits unquoted command and arguments", () => {
      expect(tokenizeRedisCommand("  GET   user:1  ")).toEqual(["GET", "user:1"]);
      expect(tokenizeRedisCommand("SET counter 42 EX 60")).toEqual([
        "SET",
        "counter",
        "42",
        "EX",
        "60",
      ]);
    });

    test("parses double-quoted and single-quoted arguments with spaces", () => {
      expect(tokenizeRedisCommand('SET "my key" "hello world"')).toEqual([
        "SET",
        "my key",
        "hello world",
      ]);
      expect(tokenizeRedisCommand("SET 'another key' 'value with \"quotes\"'")).toEqual([
        "SET",
        "another key",
        'value with "quotes"',
      ]);
      expect(tokenizeRedisCommand('SET k ""')).toEqual(["SET", "k", ""]);
    });

    test("handles escaped quotes, backslashes, and whitespace", () => {
      expect(tokenizeRedisCommand('SET k "hello \\"world\\" \\\\ path\\nline"')).toEqual([
        "SET",
        "k",
        'hello "world" \\ path\nline',
      ]);
      expect(tokenizeRedisCommand("SET k 'it\\'s \\\\ ok'")).toEqual(["SET", "k", "it's \\ ok"]);
      expect(tokenizeRedisCommand("GET my\\ spaced\\ key")).toEqual(["GET", "my spaced key"]);
    });

    test("throws VALIDATION_ERROR on empty input or unterminated quotes", () => {
      expect(() => tokenizeRedisCommand("")).toThrow("Redis command cannot be empty");
      expect(() => tokenizeRedisCommand("   \t\n ")).toThrow("Redis command cannot be empty");

      try {
        tokenizeRedisCommand('SET k "unterminated');
        throw new Error("Expected to throw");
      } catch (err: any) {
        expect(err.code).toBe("VALIDATION_ERROR");
      }

      try {
        tokenizeRedisCommand("SET k 'unterminated");
        throw new Error("Expected to throw");
      } catch (err: any) {
        expect(err.code).toBe("VALIDATION_ERROR");
      }

      try {
        tokenizeRedisCommand("SET k trailing\\");
        throw new Error("Expected to throw");
      } catch (err: any) {
        expect(err.code).toBe("VALIDATION_ERROR");
      }
    });
  });

  describe("classifyRedisCommand", () => {
    test("classifies blocked commands and cluster admin mutations", () => {
      for (const cmd of [
        "SUBSCRIBE",
        "PSUBSCRIBE",
        "MONITOR",
        "SYNC",
        "PSYNC",
        "BGSAVE",
        "SHUTDOWN",
        "DEBUG",
        "SLAVEOF",
        "REPLICAOF",
        "FAILOVER",
        "SELECT",
      ]) {
        expect(classifyRedisCommand(cmd)).toBe("blocked");
      }
      expect(classifyRedisCommand("cluster", ["RESET"])).toBe("blocked");
      expect(classifyRedisCommand("CLUSTER", ["FAILOVER"])).toBe("blocked");
      expect(classifyRedisCommand("CLUSTER", ["ADDSLOTS", "0"])).toBe("blocked");
    });

    test("classifies destructive commands", () => {
      for (const cmd of [
        "FLUSHDB",
        "FLUSHALL",
        "SWAPDB",
        "DEL",
        "UNLINK",
        "RENAME",
        "RENAMENX",
        "MIGRATE",
        "RESTORE",
        "EVAL",
        "EVALSHA",
        "FCALL",
        "SCRIPT",
        "CONFIG",
        "ACL",
        "CLIENT",
        "MODULE",
        "KEYS",
      ]) {
        expect(classifyRedisCommand(cmd.toLowerCase())).toBe("destructive");
      }
    });

    test("classifies read commands including read-only cluster subcommands", () => {
      for (const cmd of [
        "PING",
        "ECHO",
        "GET",
        "MGET",
        "EXISTS",
        "TTL",
        "PTTL",
        "TYPE",
        "STRLEN",
        "HGET",
        "HMGET",
        "HGETALL",
        "LRANGE",
        "SMEMBERS",
        "ZRANGE",
        "XRANGE",
        "SCAN",
        "DBSIZE",
        "INFO",
        "TIME",
        "ROLE",
        "SLOWLOG",
        "MEMORY",
        "OBJECT",
        "COMMAND",
      ]) {
        expect(classifyRedisCommand(cmd)).toBe("read");
      }
      expect(classifyRedisCommand("CLUSTER", ["INFO"])).toBe("read");
      expect(classifyRedisCommand("CLUSTER", ["NODES"])).toBe("read");
    });

    test("classifies mutating commands as write", () => {
      for (const cmd of [
        "SET",
        "SETEX",
        "PSETEX",
        "MSET",
        "INCR",
        "DECR",
        "APPEND",
        "HSET",
        "LPUSH",
        "SADD",
        "ZADD",
        "EXPIRE",
        "PERSIST",
        "XADD",
      ]) {
        expect(classifyRedisCommand(cmd)).toBe("write");
      }
      expect(classifyRedisCommand("SLOWLOG", ["RESET"])).toBe("write");
    });
  });

  describe("assertRedisCommandAllowed", () => {
    test("allows read commands even in readOnly mode", () => {
      expect(assertRedisCommandAllowed("GET", ["k1"], { readOnly: true })).toBe("read");
    });

    test("throws READ_ONLY_VIOLATION for write and destructive commands when readOnly is true", () => {
      expect(() => assertRedisCommandAllowed("SET", ["k1", "v1"], { readOnly: true })).toThrow(
        expect.objectContaining({ code: "READ_ONLY_VIOLATION" }),
      );
      expect(() =>
        assertRedisCommandAllowed("FLUSHDB", [], { readOnly: true, confirmDestructive: true }),
      ).toThrow(expect.objectContaining({ code: "READ_ONLY_VIOLATION" }));
    });

    test("throws BLOCKED_COMMAND for blocked commands regardless of flags", () => {
      expect(() =>
        assertRedisCommandAllowed("MONITOR", [], { readOnly: false, confirmDestructive: true }),
      ).toThrow(expect.objectContaining({ code: "BLOCKED_COMMAND" }));
      expect(() =>
        assertRedisCommandAllowed("SELECT", ["1"], { readOnly: false, confirmDestructive: true }),
      ).toThrow(
        expect.objectContaining({
          code: "BLOCKED_COMMAND",
          message:
            "Use the workspace DB selector (db0–db15) to switch databases instead of raw SELECT",
        }),
      );
    });

    test("throws DESTRUCTIVE_CONFIRMATION_REQUIRED unless confirmDestructive is true", () => {
      expect(() =>
        assertRedisCommandAllowed("DEL", ["k1"], { readOnly: false, confirmDestructive: false }),
      ).toThrow(expect.objectContaining({ code: "DESTRUCTIVE_CONFIRMATION_REQUIRED" }));

      expect(
        assertRedisCommandAllowed("DEL", ["k1"], { readOnly: false, confirmDestructive: true }),
      ).toBe("destructive");
    });
  });
});
