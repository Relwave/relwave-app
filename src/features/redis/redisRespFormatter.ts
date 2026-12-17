export interface RedisCommandSuggestion {
  command: string;
  syntax: string;
  description: string;
}

export const COMMON_REDIS_COMMANDS: readonly RedisCommandSuggestion[] = [
  { command: "PING", syntax: "PING [message]", description: "Test server connectivity" },
  { command: "ECHO", syntax: "ECHO message", description: "Echo the given string" },
  { command: "INFO", syntax: "INFO [section]", description: "Get server information and stats" },
  { command: "DBSIZE", syntax: "DBSIZE", description: "Count keys in the selected database" },
  {
    command: "SCAN",
    syntax: "SCAN cursor [MATCH pattern] [COUNT count]",
    description: "Incrementally iterate keys",
  },
  { command: "KEYS", syntax: "KEYS pattern", description: "Find all keys matching a pattern" },
  { command: "TYPE", syntax: "TYPE key", description: "Determine the type stored at key" },
  { command: "TTL", syntax: "TTL key", description: "Get remaining time to live in seconds" },
  {
    command: "PTTL",
    syntax: "PTTL key",
    description: "Get remaining time to live in milliseconds",
  },
  { command: "EXISTS", syntax: "EXISTS key [key ...]", description: "Check if keys exist" },
  { command: "GET", syntax: "GET key", description: "Get the string value of a key" },
  {
    command: "SET",
    syntax: "SET key value [EX seconds]",
    description: "Set the string value of a key",
  },
  { command: "MGET", syntax: "MGET key [key ...]", description: "Get values of multiple keys" },
  { command: "DEL", syntax: "DEL key [key ...]", description: "Delete one or more keys" },
  { command: "UNLINK", syntax: "UNLINK key [key ...]", description: "Asynchronously delete keys" },
  { command: "EXPIRE", syntax: "EXPIRE key seconds", description: "Set a timeout on a key" },
  { command: "PERSIST", syntax: "PERSIST key", description: "Remove the expiration from a key" },
  { command: "INCR", syntax: "INCR key", description: "Increment the integer value of a key" },
  { command: "DECR", syntax: "DECR key", description: "Decrement the integer value of a key" },
  { command: "HGET", syntax: "HGET key field", description: "Get the value of a hash field" },
  { command: "HSET", syntax: "HSET key field value", description: "Set a hash field value" },
  { command: "HGETALL", syntax: "HGETALL key", description: "Get all fields and values in a hash" },
  {
    command: "HDEL",
    syntax: "HDEL key field [field ...]",
    description: "Delete one or more hash fields",
  },
  {
    command: "LRANGE",
    syntax: "LRANGE key start stop",
    description: "Get a range of elements from a list",
  },
  { command: "LLEN", syntax: "LLEN key", description: "Get the length of a list" },
  {
    command: "LPUSH",
    syntax: "LPUSH key element [element ...]",
    description: "Prepend values to a list",
  },
  {
    command: "RPUSH",
    syntax: "RPUSH key element [element ...]",
    description: "Append values to a list",
  },
  { command: "SMEMBERS", syntax: "SMEMBERS key", description: "Get all members in a set" },
  { command: "SCARD", syntax: "SCARD key", description: "Get the number of members in a set" },
  {
    command: "SADD",
    syntax: "SADD key member [member ...]",
    description: "Add members to a set",
  },
  {
    command: "ZRANGE",
    syntax: "ZRANGE key start stop [WITHSCORES]",
    description: "Return a range of members in a sorted set",
  },
  {
    command: "ZSCORE",
    syntax: "ZSCORE key member",
    description: "Get the score of a member in a sorted set",
  },
  {
    command: "ZCARD",
    syntax: "ZCARD key",
    description: "Get the number of members in a sorted set",
  },
  {
    command: "SLOWLOG",
    syntax: "SLOWLOG GET [count]",
    description: "Read entries from the slow query log",
  },
  { command: "CLIENT", syntax: "CLIENT LIST", description: "List connected clients" },
  {
    command: "CONFIG",
    syntax: "CONFIG GET parameter",
    description: "Read server configuration parameters",
  },
  {
    command: "FLUSHDB",
    syntax: "FLUSHDB [ASYNC | SYNC]",
    description: "Remove all keys from the current database",
  },
  {
    command: "FLUSHALL",
    syntax: "FLUSHALL [ASYNC | SYNC]",
    description: "Remove all keys from all databases",
  },
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Formats a JSON-decoded Redis RESP value into a `redis-cli`-style string.
 */
export function formatRedisRespValue(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);

  if (value === null || value === undefined) {
    return `${pad}(nil)`;
  }

  if (typeof value === "boolean") {
    return `${pad}${value ? "true" : "false"}`;
  }

  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return `${pad}(integer) ${value}`;
    }
    return `${pad}${String(value)}`;
  }

  if (typeof value === "string") {
    if (value.includes("\n")) {
      const normalized = value.replace(/\r\n/g, "\n").replace(/\n+$/, "");
      return normalized
        .split("\n")
        .map((line) => `${pad}${line}`)
        .join("\n");
    }
    return `${pad}${JSON.stringify(value)}`;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return `${pad}(empty array)`;
    }

    return value
      .map((item, idx) => {
        const indexLabel = `${idx + 1}) `;
        const childIndent = indent + indexLabel.length;

        if (Array.isArray(item)) {
          if (item.length === 0) {
            return `${pad}${indexLabel}(empty array)`;
          }
          const nested = formatRedisRespValue(item, childIndent);
          return `${pad}${indexLabel}${nested.slice(childIndent)}`;
        }

        if (isPlainObject(item)) {
          if (Object.keys(item).length === 0) {
            return `${pad}${indexLabel}(empty object)`;
          }
          const nested = formatRedisRespValue(item, childIndent);
          return `${pad}${indexLabel}${nested.slice(childIndent)}`;
        }

        const scalar = formatRedisRespValue(item, 0);
        if (scalar.includes("\n")) {
          const [first, ...rest] = scalar.split("\n");
          const childPad = " ".repeat(childIndent);
          return [`${pad}${indexLabel}${first}`, ...rest.map((line) => `${childPad}${line}`)].join(
            "\n",
          );
        }

        return `${pad}${indexLabel}${scalar}`;
      })
      .join("\n");
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return `${pad}(empty object)`;
    }

    return entries
      .map(([key, val]) => {
        const isComplex =
          (Array.isArray(val) && val.length > 0) ||
          (isPlainObject(val) && Object.keys(val).length > 0);
        if (isComplex) {
          return `${pad}${key}:\n${formatRedisRespValue(val, indent + 2)}`;
        }
        return `${pad}${key}: ${formatRedisRespValue(val, 0)}`;
      })
      .join("\n");
  }

  return `${pad}${String(value)}`;
}
