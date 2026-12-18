import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getDatabaseKind,
  getDatabaseMeta,
  getDefaultColumnType,
  isDocumentDatabase,
  isKeyValueDatabase,
} from "@/lib/databases";
import { getDatabasePanelItems } from "@/components/layout/panelItems";
import { buildConnectionUrl, parseConnectionUrl, parseRedisUrl } from "@/lib/parseConnectionUrl";
import { REDIS_REQUIRED_FIELDS } from "@/features/home/types";
import { buildRedisConnectionPayloadFields } from "@/features/home/utils/redisConnectionPayload";
import { formatDbType } from "@/lib/utils";

describe("Redis Engine Metadata, Kind Mapping & Connection Helpers", () => {
  it("registers Redis in database metadata with port 6379 and kv kind", () => {
    const meta = getDatabaseMeta("redis");
    assert.ok(meta, "Redis metadata should exist");
    assert.strictEqual(meta.id, "redis");
    assert.strictEqual(meta.type, "redis");
    assert.strictEqual(meta.name, "Redis");
    assert.strictEqual(meta.kind, "kv");
    assert.strictEqual(meta.category, "Key-Value");
    assert.strictEqual(meta.defaultPort, "6379");
    assert.strictEqual(meta.defaultDatabase, "0");
    assert.strictEqual(meta.supportsSsl, true);
    assert.strictEqual(meta.supportsSsh, true);
    assert.strictEqual(meta.foreignKeySupport.supported, false);
  });

  it("maps database kinds cleanly across sql, nosql, and kv", () => {
    assert.strictEqual(getDatabaseKind("redis"), "kv");
    assert.strictEqual(getDatabaseKind("REDIS"), "kv");
    assert.strictEqual(getDatabaseKind("mongodb"), "nosql");
    assert.strictEqual(getDatabaseKind("postgresql"), "sql");
    assert.strictEqual(getDatabaseKind("mysql"), "sql");

    assert.strictEqual(isKeyValueDatabase("redis"), true);
    assert.strictEqual(isKeyValueDatabase("mongodb"), false);
    assert.strictEqual(isDocumentDatabase("redis"), false);
    assert.strictEqual(getDefaultColumnType("redis"), "String");
    assert.strictEqual(formatDbType("redis"), "Redis");
  });

  it("routes kv connections to Redis workspace and hides SQL/Mongo panels", () => {
    const panels = getDatabasePanelItems("redis").map((item) => item.panel);
    assert.deepStrictEqual(panels, ["redis-workspace", "git-status"]);

    const forbiddenPanels = [
      "sql-workspace",
      "query-builder",
      "schema-explorer",
      "er-diagram",
      "migrations",
      "mongo-workspace",
      "mongo-aggregation",
      "mongo-migrations",
      "mongo-relationships",
      "mongo-bulk",
    ];
    for (const forbidden of forbiddenPanels) {
      assert.ok(!panels.includes(forbidden as any), `Panel ${forbidden} should be hidden for kv`);
    }
  });

  it("parses redis:// and rediss:// connection URLs", () => {
    const plain = parseConnectionUrl("redis://localhost:6379/0");
    assert.ok(plain);
    assert.strictEqual(plain.type, "redis");
    assert.strictEqual(plain.host, "localhost");
    assert.strictEqual(plain.port, "6379");
    assert.strictEqual(plain.database, "0");
    assert.strictEqual(plain.ssl, false);
    assert.strictEqual(plain.originalUri, "redis://localhost:6379/0");

    const tlsAuth = parseConnectionUrl("rediss://aclUser:s3cr%40t@redis.example.com:6380/4");
    assert.ok(tlsAuth);
    assert.strictEqual(tlsAuth.type, "redis");
    assert.strictEqual(tlsAuth.host, "redis.example.com");
    assert.strictEqual(tlsAuth.port, "6380");
    assert.strictEqual(tlsAuth.user, "aclUser");
    assert.strictEqual(tlsAuth.password, "s3cr@t");
    assert.strictEqual(tlsAuth.database, "4");
    assert.strictEqual(tlsAuth.ssl, true);

    const passwordOnly = parseRedisUrl("redis://:myPass@127.0.0.1:6379");
    assert.ok(passwordOnly);
    assert.strictEqual(passwordOnly.user, "");
    assert.strictEqual(passwordOnly.password, "myPass");
    assert.strictEqual(passwordOnly.database, "0");
  });

  it("rejects invalid or out-of-range Redis URLs", () => {
    assert.strictEqual(parseRedisUrl("redis://localhost:6379/16"), null);
    assert.strictEqual(parseRedisUrl("redis://localhost:6379/-1"), null);
    assert.strictEqual(parseRedisUrl("redis://localhost:6379/abc"), null);
    assert.strictEqual(parseRedisUrl("http://localhost:6379/0"), null);
    assert.strictEqual(parseRedisUrl("not a url"), null);
    assert.strictEqual(parseRedisUrl("   "), null);
  });

  it("builds redis:// and rediss:// URLs and defines REDIS_REQUIRED_FIELDS", () => {
    assert.deepStrictEqual(REDIS_REQUIRED_FIELDS, ["name", "type", "host", "port"]);

    const built = buildConnectionUrl({
      type: "redis",
      host: "127.0.0.1",
      port: "6379",
      user: "default",
      password: "secret",
      database: "2",
      ssl: true,
    });
    assert.strictEqual(built, "rediss://default:secret@127.0.0.1:6379/2");
  });

  it("ignores stale parameter-mode fields when building Redis payload in URL mode", () => {
    const parsedPlain = parseRedisUrl("redis://redis.internal:6380/3");
    assert.ok(parsedPlain);

    const urlPayload = buildRedisConnectionPayloadFields(
      {
        user: "staleUser",
        database: "12",
        ssl: true,
        readOnly: false,
      },
      parsedPlain,
    );

    assert.strictEqual(urlPayload.host, "redis.internal");
    assert.strictEqual(urlPayload.port, 6380);
    assert.strictEqual(urlPayload.user, "");
    assert.strictEqual(urlPayload.username, "");
    assert.strictEqual(urlPayload.password, "");
    assert.strictEqual(urlPayload.database, "3");
    assert.strictEqual(urlPayload.db, 3);
    assert.strictEqual(urlPayload.tls, false);
    assert.strictEqual(urlPayload.ssl, false);
    assert.strictEqual(urlPayload.sslmode, "disable");
    assert.strictEqual(urlPayload.url, "redis://redis.internal:6380/3");

    const paramPayload = buildRedisConnectionPayloadFields(
      {
        user: "paramUser",
        database: "7",
        ssl: true,
        readOnly: true,
      },
      null,
    );
    assert.strictEqual(paramPayload.db, 7);
    assert.strictEqual(paramPayload.database, "7");
    assert.strictEqual(paramPayload.username, "paramUser");
    assert.strictEqual(paramPayload.tls, true);
    assert.strictEqual(paramPayload.readOnly, true);
  });
});
