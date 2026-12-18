export type RedisCommandClassification = "read" | "write" | "destructive" | "blocked";

export interface AssertRedisCommandAllowedOptions {
  readOnly: boolean;
  confirmDestructive?: boolean;
}

interface CodedError extends Error {
  code?: string;
}

function createCodedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

const BLOCKED_COMMANDS = new Set([
  "SUBSCRIBE",
  "PSUBSCRIBE",
  "SSUBSCRIBE",
  "UNSUBSCRIBE",
  "PUNSUBSCRIBE",
  "SUNSUBSCRIBE",
  "MONITOR",
  "SYNC",
  "PSYNC",
  "BGSAVE",
  "BGREWRITEAOF",
  "SHUTDOWN",
  "DEBUG",
  "SLAVEOF",
  "REPLICAOF",
  "FAILOVER",
  "SELECT",
  "BLPOP",
  "BRPOP",
  "BLMOVE",
  "BZPOPMIN",
  "BZPOPMAX",
  "BLMPOP",
  "BZMPOP",
  "MULTI",
  "EXEC",
  "DISCARD",
  "WATCH",
  "UNWATCH",
  "AUTH",
]);

const CLUSTER_READ_SUBCOMMANDS = new Set([
  "INFO",
  "NODES",
  "SLOTS",
  "SHARDS",
  "KEYSLOT",
  "COUNTKEYSINSLOT",
  "GETKEYSINSLOT",
  "MYID",
  "MYSHARDID",
  "REPLICAS",
  "SLAVES",
  "LINKS",
  "COUNT-FAILURE-REPORTS",
]);

const DESTRUCTIVE_COMMANDS = new Set([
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
  "EVAL_RO",
  "EVALSHA_RO",
  "FCALL",
  "FCALL_RO",
  "SCRIPT",
  "CONFIG",
  "ACL",
  "CLIENT",
  "MODULE",
  "KEYS",
]);

const READ_COMMANDS = new Set([
  "PING",
  "ECHO",
  "GET",
  "MGET",
  "GETRANGE",
  "GETBIT",
  "BITCOUNT",
  "BITPOS",
  "EXISTS",
  "TTL",
  "PTTL",
  "TYPE",
  "STRLEN",
  "HGET",
  "HMGET",
  "HGETALL",
  "HKEYS",
  "HVALS",
  "HLEN",
  "HEXISTS",
  "LRANGE",
  "LLEN",
  "LINDEX",
  "LPOS",
  "SMEMBERS",
  "SISMEMBER",
  "SMISMEMBER",
  "SCARD",
  "SRANDMEMBER",
  "ZRANGE",
  "ZREVRANGE",
  "ZRANGEBYSCORE",
  "ZREVRANGEBYSCORE",
  "ZSCORE",
  "ZMSCORE",
  "ZRANK",
  "ZREVRANK",
  "ZCARD",
  "ZCOUNT",
  "XRANGE",
  "XREVRANGE",
  "XLEN",
  "XREAD",
  "XINFO",
  "XPENDING",
  "SCAN",
  "HSCAN",
  "SSCAN",
  "ZSCAN",
  "DBSIZE",
  "INFO",
  "TIME",
  "ROLE",
  "SLOWLOG",
  "MEMORY",
  "OBJECT",
  "COMMAND",
  "PFCOUNT",
  "GEOPOS",
  "GEODIST",
  "GEOHASH",
  "GEOSEARCH",
  "DUMP",
  "RANDOMKEY",
  "HELLO",
]);

/**
 * Tokenize a Redis CLI command string, supporting single quotes, double quotes,
 * and backslash escapes. Throws `VALIDATION_ERROR` on empty input or unterminated quotes.
 */
export function tokenizeRedisCommand(input: string): string[] {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw createCodedError("VALIDATION_ERROR", "Redis command cannot be empty");
  }

  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (quote !== null) {
      if (ch === "\\") {
        if (i + 1 >= input.length) {
          throw createCodedError("VALIDATION_ERROR", "Unterminated quote in Redis command");
        }
        const next = input[++i];
        if (quote === '"') {
          if (next === "n") current += "\n";
          else if (next === "r") current += "\r";
          else if (next === "t") current += "\t";
          else current += next;
        } else {
          current += next;
        }
        hasToken = true;
        continue;
      }

      if (ch === quote) {
        quote = null;
        hasToken = true;
        continue;
      }

      current += ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (ch === "\\") {
      if (i + 1 >= input.length) {
        throw createCodedError("VALIDATION_ERROR", "Trailing backslash in Redis command");
      }
      current += input[++i];
      hasToken = true;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (quote !== null) {
    throw createCodedError("VALIDATION_ERROR", "Unterminated quote in Redis command");
  }

  if (hasToken) {
    tokens.push(current);
  }

  if (tokens.length === 0) {
    throw createCodedError("VALIDATION_ERROR", "Redis command cannot be empty");
  }

  return tokens;
}

/**
 * Classify a Redis command into `"read"`, `"write"`, `"destructive"`, or `"blocked"`.
 */
export function classifyRedisCommand(cmd: string, args: string[] = []): RedisCommandClassification {
  const upperCmd = cmd.trim().toUpperCase();

  if (BLOCKED_COMMANDS.has(upperCmd)) {
    return "blocked";
  }

  if (upperCmd === "CLUSTER") {
    const sub = (args[0] ?? "").trim().toUpperCase();
    return CLUSTER_READ_SUBCOMMANDS.has(sub) ? "read" : "blocked";
  }

  if (upperCmd === "FUNCTION") {
    const sub = (args[0] ?? "").trim().toUpperCase();
    if (sub === "FLUSH" || sub === "DELETE" || sub === "RESTORE") {
      return "destructive";
    }
    if (sub === "LIST" || sub === "DUMP" || sub === "STATS") {
      return "read";
    }
    return "write";
  }

  if (upperCmd === "XREAD" || upperCmd === "XREADGROUP") {
    const upperArgs = args.map((a) => a.trim().toUpperCase());
    const streamsIdx = upperArgs.indexOf("STREAMS");
    const optionArgs = streamsIdx === -1 ? upperArgs : upperArgs.slice(0, streamsIdx);
    if (optionArgs.includes("BLOCK")) {
      return "blocked";
    }
    return upperCmd === "XREAD" ? "read" : "write";
  }

  if (upperCmd === "HELLO") {
    if (args.some((a) => a.trim().toUpperCase() === "AUTH")) {
      return "blocked";
    }
    return "read";
  }

  if (DESTRUCTIVE_COMMANDS.has(upperCmd)) {
    return "destructive";
  }

  if (READ_COMMANDS.has(upperCmd)) {
    if (upperCmd === "SLOWLOG" && (args[0] ?? "").trim().toUpperCase() === "RESET") {
      return "write";
    }
    return "read";
  }

  return "write";
}

/**
 * Enforce read-only, blocked, and destructive-confirmation guardrails for a Redis command.
 */
export function assertRedisCommandAllowed(
  cmd: string,
  args: string[],
  options: AssertRedisCommandAllowedOptions,
): RedisCommandClassification {
  const upperCmd = cmd.trim().toUpperCase();
  const classification = classifyRedisCommand(upperCmd, args);

  if (classification === "blocked") {
    if (upperCmd === "SELECT") {
      throw createCodedError(
        "BLOCKED_COMMAND",
        "Use the workspace DB selector (db0–db15) to switch databases instead of raw SELECT",
      );
    }
    throw createCodedError(
      "BLOCKED_COMMAND",
      `Command '${upperCmd}' is blocked in the interactive console`,
    );
  }

  if (options.readOnly && classification !== "read") {
    throw createCodedError(
      "READ_ONLY_VIOLATION",
      `Command '${upperCmd}' is blocked: connection is in read-only mode`,
    );
  }

  if (classification === "destructive" && options.confirmDestructive !== true) {
    throw createCodedError(
      "DESTRUCTIVE_CONFIRMATION_REQUIRED",
      `Command '${upperCmd}' is destructive and requires confirmation`,
    );
  }

  return classification;
}
