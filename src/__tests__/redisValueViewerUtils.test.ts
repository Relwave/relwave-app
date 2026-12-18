import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatJsonLossless } from "@/features/redis/redisJsonFormat";
import {
  unwrapListValue,
  unwrapStreamValue,
  unwrapZSetValue,
} from "@/features/redis/redisValueUtils";

describe("formatJsonLossless", () => {
  it("preserves large integers above Number.MAX_SAFE_INTEGER without precision loss", () => {
    const raw = '{"id":9007199254740993,"nested":{"big":-9007199254740999,"sci":1.2300e5}}';
    const formatted = formatJsonLossless(raw);
    assert.ok(formatted.includes("9007199254740993"));
    assert.ok(formatted.includes("-9007199254740999"));
    assert.ok(formatted.includes("1.2300e5"));
    assert.strictEqual(
      formatted,
      [
        "{",
        '  "id": 9007199254740993,',
        '  "nested": {',
        '    "big": -9007199254740999,',
        '    "sci": 1.2300e5',
        "  }",
        "}",
      ].join("\n"),
    );
  });

  it("handles empty objects/arrays and punctuation inside escaped strings", () => {
    const raw =
      '{"emptyObj":{},"emptyArr":[],"msg":"hello, {world}: [\\"ok\\"]","flags":[true,false,null]}';
    const formatted = formatJsonLossless(raw);
    assert.strictEqual(
      formatted,
      [
        "{",
        '  "emptyObj": {},',
        '  "emptyArr": [],',
        '  "msg": "hello, {world}: [\\"ok\\"]",',
        '  "flags": [',
        "    true,",
        "    false,",
        "    null",
        "  ]",
        "}",
      ].join("\n"),
    );
  });

  it("throws on invalid JSON", () => {
    assert.throws(() => formatJsonLossless("{bad json"));
  });

  it("bounds indentation depth and output size on deeply nested JSON while preserving numeric tokens", () => {
    const deepNested = "[".repeat(8000) + "9007199254740993" + "]".repeat(8000);
    const bounded = formatJsonLossless(deepNested);
    assert.ok(bounded.length <= 512_000, `Expected bounded output, got ${bounded.length}`);
    assert.ok(bounded.includes("9007199254740993"));

    const depth40 = "[".repeat(40) + "9007199254740993" + "]".repeat(40);
    const formattedDepth40 = formatJsonLossless(depth40);
    const numberLine = formattedDepth40
      .split("\n")
      .find((line) => line.includes("9007199254740993"));
    assert.ok(numberLine);
    const leadingSpaces = numberLine.length - numberLine.trimStart().length;
    assert.strictEqual(leadingSpaces, 64); // MAX_INDENT_DEPTH (32) * indentSize (2)
  });
});

describe("Redis collection payload unwrapping", () => {
  it("unwraps wrapped list payloads with totalLength and supports raw arrays", () => {
    assert.deepStrictEqual(unwrapListValue({ items: ["a", "b"], totalLength: 1200 }), {
      items: ["a", "b"],
      totalLength: 1200,
    });
    assert.deepStrictEqual(unwrapListValue(["x", "y"]), {
      items: ["x", "y"],
      totalLength: 2,
    });
    assert.deepStrictEqual(unwrapListValue(null), { items: [], totalLength: 0 });
  });

  it("unwraps wrapped zset payloads with totalLength and supports raw arrays", () => {
    assert.deepStrictEqual(
      unwrapZSetValue({
        members: [
          { member: "alice", score: 10 },
          { member: "bob", score: 20 },
        ],
        totalLength: 750,
      }),
      {
        entries: [
          { member: "alice", score: 10 },
          { member: "bob", score: 20 },
        ],
        totalLength: 750,
      },
    );
    assert.deepStrictEqual(unwrapZSetValue([{ member: "solo", score: 1.5 }]), {
      entries: [{ member: "solo", score: 1.5 }],
      totalLength: 1,
    });
  });

  it("unwraps wrapped stream payloads with totalLength and supports raw arrays", () => {
    assert.deepStrictEqual(
      unwrapStreamValue({
        entries: [{ id: "1700-0", fields: { event: "login" } }],
        totalLength: 500,
      }),
      {
        entries: [{ id: "1700-0", fields: { event: "login" } }],
        totalLength: 500,
      },
    );
    assert.deepStrictEqual(unwrapStreamValue([{ id: "1-0", fields: { k: "v" } }]), {
      entries: [{ id: "1-0", fields: { k: "v" } }],
      totalLength: 1,
    });
  });
});
