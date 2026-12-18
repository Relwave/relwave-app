import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  appendPubSubMessage,
  filterPubSubMessages,
  formatPubSubPayload,
  formatPubSubTimestamp,
  formatSlowlogCommand,
  formatSlowlogDuration,
  formatSlowlogTimestamp,
  getSlowlogSeverity,
  parsePubSubTargets,
} from "@/features/redis/redisTelemetryUtils";
import type { RedisPubSubMessage } from "@/services/bridge/redis";

describe("Slowlog formatting helpers", () => {
  it("formats durations across µs, ms, and s ranges", () => {
    assert.strictEqual(formatSlowlogDuration(-5), "0 µs");
    assert.strictEqual(formatSlowlogDuration(420), "420 µs");
    assert.strictEqual(formatSlowlogDuration(1_500), "1.50 ms");
    assert.strictEqual(formatSlowlogDuration(12_345), "12.35 ms");
    assert.strictEqual(formatSlowlogDuration(2_500_000), "2.50 s");
  });

  it("classifies slowlog severity thresholds", () => {
    assert.strictEqual(getSlowlogSeverity(9_999), "normal");
    assert.strictEqual(getSlowlogSeverity(10_000), "warn");
    assert.strictEqual(getSlowlogSeverity(99_999), "warn");
    assert.strictEqual(getSlowlogSeverity(100_000), "critical");
  });

  it("formats slowlog command and arguments", () => {
    assert.strictEqual(formatSlowlogCommand("KEYS", ["*"]), "KEYS *");
    assert.strictEqual(formatSlowlogCommand("HGETALL", ["user:1001"]), "HGETALL user:1001");
    assert.strictEqual(formatSlowlogCommand("INFO"), "INFO");
    assert.strictEqual(formatSlowlogCommand(undefined, ["GET", "session:123"]), "GET session:123");
  });

  it("handles invalid and valid timestamps", () => {
    assert.strictEqual(formatSlowlogTimestamp(0), "—");
    assert.strictEqual(formatSlowlogTimestamp(-10), "—");
    assert.notStrictEqual(formatSlowlogTimestamp(1_700_000_000), "—");
    assert.strictEqual(formatPubSubTimestamp(0), "—");
    assert.notStrictEqual(formatPubSubTimestamp(1_700_000_000_000), "—");
  });
});

describe("Pub/Sub state and filtering helpers", () => {
  const sampleMessages: RedisPubSubMessage[] = [
    {
      subscriptionId: "sub-1",
      dbId: "db-1",
      channel: "orders:created",
      pattern: "orders:*",
      message: '{"id":42,"status":"paid"}',
      timestamp: 1_700_000_001_000,
    },
    {
      subscriptionId: "sub-1",
      dbId: "db-1",
      channel: "chat:general",
      message: "hello world",
      timestamp: 1_700_000_002_000,
    },
  ];

  it("parses comma and whitespace separated targets with deduplication", () => {
    assert.deepStrictEqual(parsePubSubTargets("events:*, orders:created, events:*  chat:1"), [
      "events:*",
      "orders:created",
      "chat:1",
    ]);
    assert.deepStrictEqual(parsePubSubTargets("   "), []);
  });

  it("formats JSON payloads when prettyJson is enabled", () => {
    const pretty = formatPubSubPayload('{"a":1,"b":[2,3]}', true);
    assert.strictEqual(pretty.isJson, true);
    assert.strictEqual(pretty.text, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');

    const raw = formatPubSubPayload('{"a":1}', false);
    assert.strictEqual(raw.isJson, true);
    assert.strictEqual(raw.text, '{"a":1}');

    const plain = formatPubSubPayload("plain text", true);
    assert.strictEqual(plain.isJson, false);
    assert.strictEqual(plain.text, "plain text");

    const invalidJson = formatPubSubPayload("{not-json}", true);
    assert.strictEqual(invalidJson.isJson, false);
    assert.strictEqual(invalidJson.text, "{not-json}");
  });

  it("filters messages by channel, pattern, or payload", () => {
    assert.strictEqual(filterPubSubMessages(sampleMessages, "").length, 2);
    assert.strictEqual(filterPubSubMessages(sampleMessages, "orders:*").length, 1);
    assert.strictEqual(filterPubSubMessages(sampleMessages, "CHAT").length, 1);
    assert.strictEqual(filterPubSubMessages(sampleMessages, "paid").length, 1);
    assert.strictEqual(filterPubSubMessages(sampleMessages, "missing").length, 0);
  });

  it("appends messages and enforces max retention cap", () => {
    const next: RedisPubSubMessage = {
      subscriptionId: "sub-1",
      dbId: "db-1",
      channel: "metrics",
      message: "ok",
      timestamp: 1_700_000_003_000,
    };

    const capped = appendPubSubMessage(sampleMessages, next, 2);
    assert.strictEqual(capped.length, 2);
    assert.strictEqual(capped[0].channel, "chat:general");
    assert.strictEqual(capped[1].channel, "metrics");
  });
});
