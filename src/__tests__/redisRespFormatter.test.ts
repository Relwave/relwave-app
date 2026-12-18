import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { COMMON_REDIS_COMMANDS, formatRedisRespValue } from "@/features/redis/redisRespFormatter";

describe("formatRedisRespValue", () => {
  it("formats null and undefined as (nil)", () => {
    assert.strictEqual(formatRedisRespValue(null), "(nil)");
    assert.strictEqual(formatRedisRespValue(undefined), "(nil)");
  });

  it("formats scalar values", () => {
    assert.strictEqual(formatRedisRespValue("PONG"), '"PONG"');
    assert.strictEqual(formatRedisRespValue(42), "(integer) 42");
    assert.strictEqual(formatRedisRespValue(0), "(integer) 0");
    assert.strictEqual(formatRedisRespValue(3.14), "3.14");
    assert.strictEqual(formatRedisRespValue(true), "true");
    assert.strictEqual(formatRedisRespValue(false), "false");
  });

  it("formats multi-line strings without escaping newlines", () => {
    const infoOutput = "# Keyspace\r\ndb0:keys=10,expires=2,avg_ttl=0\r\n";
    assert.strictEqual(
      formatRedisRespValue(infoOutput),
      "# Keyspace\ndb0:keys=10,expires=2,avg_ttl=0",
    );
  });

  it("formats empty arrays as (empty array)", () => {
    assert.strictEqual(formatRedisRespValue([]), "(empty array)");
  });

  it("formats flat arrays with 1-based redis-cli numbering", () => {
    assert.strictEqual(
      formatRedisRespValue(["alpha", 7, null]),
      '1) "alpha"\n2) (integer) 7\n3) (nil)',
    );
  });

  it("formats nested arrays with proper indentation", () => {
    const nested = [["a", "b"], "c", []];
    assert.strictEqual(
      formatRedisRespValue(nested),
      '1) 1) "a"\n   2) "b"\n2) "c"\n3) (empty array)',
    );
  });

  it("formats empty and populated plain objects", () => {
    assert.strictEqual(formatRedisRespValue({}), "(empty object)");
    assert.strictEqual(
      formatRedisRespValue({ ok: true, count: 3, tags: ["x", "y"] }),
      'ok: true\ncount: (integer) 3\ntags:\n  1) "x"\n  2) "y"',
    );
  });
});

describe("COMMON_REDIS_COMMANDS", () => {
  it("includes standard redis CLI commands for autocomplete", () => {
    const names = new Set(COMMON_REDIS_COMMANDS.map((item) => item.command));
    assert.ok(names.has("PING"));
    assert.ok(names.has("GET"));
    assert.ok(names.has("SET"));
    assert.ok(names.has("SCAN"));
    assert.ok(names.has("DBSIZE"));
    assert.ok(names.has("SLOWLOG"));
  });
});
