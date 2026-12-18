import { describe, expect, test } from "@jest/globals";
import {
  buildRedisConnectionUri,
  extractRedisCredentials,
  isRedisUri,
  parseRedisUrl,
  redactRedisUri,
  safeRedisError,
  sanitizeRedisUri,
} from "../../src/utils/redisUri";

describe("redisUri utilities", () => {
  test("isRedisUri recognizes redis:// and rediss:// schemes", () => {
    expect(isRedisUri("redis://localhost:6379")).toBe(true);
    expect(isRedisUri("rediss://cache.example.com:6380/1")).toBe(true);
    expect(isRedisUri("  REDIS://127.0.0.1:6379  ")).toBe(true);
    expect(isRedisUri("mongodb://localhost:27017")).toBe(false);
    expect(isRedisUri("")).toBe(false);
    expect(isRedisUri(undefined)).toBe(false);
  });

  test("parseRedisUrl extracts host, port, username, password, db, and tls", () => {
    expect(parseRedisUrl("redis://localhost:6379")).toEqual({
      host: "localhost",
      port: 6379,
      username: undefined,
      password: undefined,
      db: 0,
      tls: false,
    });

    expect(parseRedisUrl("rediss://alice:s3cr%40t@redis.example.com:6380/3")).toEqual({
      host: "redis.example.com",
      port: 6380,
      username: "alice",
      password: "s3cr@t",
      db: 3,
      tls: true,
    });

    expect(parseRedisUrl("redis://:onlypass@127.0.0.1/2")).toEqual({
      host: "127.0.0.1",
      port: 6379,
      username: undefined,
      password: "onlypass",
      db: 2,
      tls: false,
    });

    expect(parseRedisUrl("redis://[::1]:6381/4")).toEqual({
      host: "::1",
      port: 6381,
      username: undefined,
      password: undefined,
      db: 4,
      tls: false,
    });
  });

  test("parseRedisUrl rejects non-redis schemes without leaking credentials", () => {
    expect(() => parseRedisUrl("http://user:secret@localhost:6379")).toThrow(
      /Invalid Redis URI scheme/,
    );
    expect(() => parseRedisUrl("redis://user:supersecret@:badport")).toThrow(/Invalid Redis URI/);
    try {
      parseRedisUrl("redis://user:supersecret@:badport");
    } catch (err) {
      expect((err as Error).message).not.toContain("supersecret");
      expect((err as Error).message).not.toContain("badport");
    }
  });

  test("buildRedisConnectionUri constructs redis:// and rediss:// URIs cleanly", () => {
    expect(buildRedisConnectionUri({ host: "localhost", port: 6379 })).toBe(
      "redis://localhost:6379",
    );

    expect(
      buildRedisConnectionUri({
        host: "redis.prod.internal",
        port: 6380,
        username: "default",
        password: "p@ssword",
        db: 2,
        tls: true,
      }),
    ).toBe("rediss://default:p%40ssword@redis.prod.internal:6380/2");

    expect(
      buildRedisConnectionUri({
        host: "127.0.0.1",
        port: 6379,
        password: "secret",
      }),
    ).toBe("redis://:secret@127.0.0.1:6379");

    expect(
      buildRedisConnectionUri(
        {
          url: "rediss://acluser@cache.example.com:6380/5",
        },
        "runtime-pw",
      ),
    ).toBe("rediss://acluser:runtime-pw@cache.example.com:6380/5");
  });

  test("extractRedisCredentials and sanitizeRedisUri strip secrets", () => {
    const raw = "rediss://admin:top-secret@redis.example.com:6380/1";
    expect(extractRedisCredentials(raw)).toEqual({
      username: "admin",
      password: "top-secret",
    });
    const sanitized = sanitizeRedisUri(raw);
    expect(sanitized).toBe("rediss://admin@redis.example.com:6380/1");
    expect(sanitized).not.toContain("top-secret");
  });

  test("redactRedisUri and safeRedisError strip passwords from error and log strings", () => {
    const msg =
      "Failed to connect to redis://default:my-secret-pw@127.0.0.1:6379/0 and rediss://:another-pw@cache.example.com:6380";
    const redacted = redactRedisUri(msg);
    expect(redacted).not.toContain("my-secret-pw");
    expect(redacted).not.toContain("another-pw");
    expect(redacted).toContain("redis://<credentials>@127.0.0.1:6379/0");
    expect(redacted).toContain("rediss://<credentials>@cache.example.com:6380");

    const err = new Error("ECONNREFUSED rediss://alice:hunter2@redis.internal:6380/2");
    const safe = safeRedisError(err);
    expect(safe).not.toContain("hunter2");
    expect(safe).toBe("ECONNREFUSED rediss://<credentials>@redis.internal:6380/2");

    const malformed = redactRedisUri("ERR connect redis://:secret/x@host:6379");
    expect(malformed).not.toContain("secret");
    expect(malformed).toBe("ERR connect redis://<credentials>@host:6379");
  });
});
