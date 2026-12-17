import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildRedisKeyTree,
  formatBytes,
  formatTtl,
  MAX_TREE_DEPTH,
  type RedisKeyFolderNode,
  type RedisKeyLeafNode,
} from "@/features/redis/redisKeyTree";
import type { RedisKeySummary } from "@/services/bridge/redis";

describe("redisKeyTree helpers", () => {
  const sampleKeys: RedisKeySummary[] = [
    { key: "user:profile:42", type: "hash", ttl: 300 },
    { key: "user:profile:7", type: "hash", ttl: -1 },
    { key: "user:session:abc", type: "string", ttl: 1800 },
    { key: "config", type: "string", ttl: -1 },
    { key: "user", type: "string", ttl: 60 },
  ];

  it("returns empty array for empty keys", () => {
    assert.deepStrictEqual(buildRedisKeyTree([]), []);
  });

  it("groups keys into nested namespace folders using ':' delimiter", () => {
    const tree = buildRedisKeyTree(sampleKeys, ":");
    assert.strictEqual(tree.length, 3);

    // Folders come before leaf keys, sorted alphabetically
    const userFolder = tree[0] as RedisKeyFolderNode;
    assert.strictEqual(userFolder.kind, "folder");
    assert.strictEqual(userFolder.name, "user");
    assert.strictEqual(userFolder.prefix, "user");
    assert.strictEqual(userFolder.keyCount, 3);
    assert.strictEqual(userFolder.children.length, 2);

    const profileFolder = userFolder.children[0] as RedisKeyFolderNode;
    assert.strictEqual(profileFolder.kind, "folder");
    assert.strictEqual(profileFolder.name, "profile");
    assert.strictEqual(profileFolder.prefix, "user:profile");
    assert.strictEqual(profileFolder.keyCount, 2);
    assert.deepStrictEqual(
      profileFolder.children.map((c) => c.name),
      ["42", "7"],
    );

    const sessionFolder = userFolder.children[1] as RedisKeyFolderNode;
    assert.strictEqual(sessionFolder.kind, "folder");
    assert.strictEqual(sessionFolder.name, "session");
    assert.strictEqual(sessionFolder.keyCount, 1);

    // Root leaf keys (including 'user' coexisting with 'user:*' folder)
    assert.strictEqual(tree[1].kind, "key");
    assert.strictEqual(tree[1].name, "config");
    assert.strictEqual(tree[2].kind, "key");
    assert.strictEqual(tree[2].name, "user");
  });

  it("falls back to flat sorted list when delimiter is empty", () => {
    const tree = buildRedisKeyTree(sampleKeys, "");
    assert.strictEqual(tree.length, sampleKeys.length);
    assert.ok(tree.every((node) => node.kind === "key"));
    assert.deepStrictEqual(
      tree.map((node) => node.name),
      ["config", "user", "user:profile:42", "user:profile:7", "user:session:abc"],
    );
  });

  it("bounds namespace tree depth to MAX_TREE_DEPTH and preserves full key", () => {
    const segments = Array.from({ length: MAX_TREE_DEPTH + 4 }, (_, i) => `seg${i + 1}`);
    const deepKey = segments.join(":");
    const tree = buildRedisKeyTree([{ key: deepKey, type: "string", ttl: -1 }], ":");

    let depth = 0;
    let current = tree[0];
    while (current && current.kind === "folder") {
      depth += 1;
      assert.strictEqual(current.name, `seg${depth}`);
      current = current.children[0];
    }

    assert.strictEqual(depth, MAX_TREE_DEPTH);
    assert.ok(current && current.kind === "key");
    const leaf = current as RedisKeyLeafNode;
    assert.strictEqual(
      leaf.name,
      segments.slice(MAX_TREE_DEPTH).join(":"),
      "Remaining suffix should be collapsed into a single leaf label",
    );
    assert.strictEqual(leaf.key.key, deepKey, "Full original key must be preserved");
  });

  it("formats TTL values accurately", () => {
    assert.strictEqual(formatTtl(-1), "No expiry");
    assert.strictEqual(formatTtl(-2), "Expired");
    assert.strictEqual(formatTtl(0), "0s");
    assert.strictEqual(formatTtl(45), "45s");
    assert.strictEqual(formatTtl(120), "2m");
    assert.strictEqual(formatTtl(125), "2m 5s");
    assert.strictEqual(formatTtl(3600), "1h");
    assert.strictEqual(formatTtl(5400), "1h 30m");
    assert.strictEqual(formatTtl(86400), "1d");
    assert.strictEqual(formatTtl(90000), "1d 1h");
    assert.strictEqual(formatTtl(Number.NaN), "—");
  });

  it("formats byte counts accurately", () => {
    assert.strictEqual(formatBytes(undefined), "—");
    assert.strictEqual(formatBytes(-5), "—");
    assert.strictEqual(formatBytes(0), "0 B");
    assert.strictEqual(formatBytes(512), "512 B");
    assert.strictEqual(formatBytes(1536), "1.5 KB");
    assert.strictEqual(formatBytes(5 * 1024 * 1024), "5.0 MB");
    assert.strictEqual(formatBytes(2 * 1024 * 1024 * 1024), "2.00 GB");
  });
});
