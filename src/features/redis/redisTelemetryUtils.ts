import { formatJsonLossless } from "@/features/redis/redisJsonFormat";
import type { RedisPubSubMessage } from "@/services/bridge/redis";

export type SlowlogSeverity = "normal" | "warn" | "critical";

/**
 * Formats a Redis SLOWLOG execution duration (in microseconds) into a readable unit (`µs`, `ms`, or `s`).
 */
export function formatSlowlogDuration(durationUs: number): string {
  if (!Number.isFinite(durationUs) || durationUs < 0) {
    return "0 µs";
  }
  if (durationUs < 1_000) {
    return `${Math.round(durationUs)} µs`;
  }
  if (durationUs < 1_000_000) {
    return `${(durationUs / 1_000).toFixed(2)} ms`;
  }
  return `${(durationUs / 1_000_000).toFixed(2)} s`;
}

/**
 * Classifies a SLOWLOG duration (in microseconds) for visual severity highlighting.
 */
export function getSlowlogSeverity(durationUs: number): SlowlogSeverity {
  if (durationUs >= 100_000) return "critical";
  if (durationUs >= 10_000) return "warn";
  return "normal";
}

/**
 * Formats a Unix timestamp (seconds or milliseconds) into a readable local date-time string.
 */
export function formatSlowlogTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return "—";
  }
  const ms = timestamp > 1e12 ? timestamp : timestamp * 1000;
  return new Date(ms).toLocaleString();
}

/**
 * Formats a Pub/Sub message timestamp (milliseconds or seconds) into a compact time string.
 */
export function formatPubSubTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return "—";
  }
  const ms = timestamp > 1e12 ? timestamp : timestamp * 1000;
  return new Date(ms).toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Joins a Redis command and its arguments into a single display string.
 */
export function formatSlowlogCommand(command?: string, args?: string[]): string {
  return [command, ...(Array.isArray(args) ? args : [])]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .map((part) => part.trim())
    .join(" ");
}

/**
 * Parses comma- or whitespace-separated channel/pattern inputs into unique non-empty targets.
 */
export function parsePubSubTargets(input: string): string[] {
  if (!input.trim()) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of input.split(/[\s,]+/)) {
    const trimmed = token.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Formats a Pub/Sub payload, optionally pretty-printing JSON objects/arrays.
 */
export function formatPubSubPayload(
  message: string,
  prettyJson: boolean,
): { text: string; isJson: boolean } {
  const trimmed = message.trim();
  const looksLikeJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'));

  if (!looksLikeJson) {
    return { text: message, isJson: false };
  }

  try {
    let candidate = trimmed;
    let parsed: unknown = JSON.parse(candidate);
    if (typeof parsed === "string") {
      const inner = parsed.trim();
      if (
        (inner.startsWith("{") && inner.endsWith("}")) ||
        (inner.startsWith("[") && inner.endsWith("]"))
      ) {
        candidate = inner;
        parsed = JSON.parse(candidate);
      }
    }
    if (parsed !== null && typeof parsed === "object") {
      return {
        text: prettyJson
          ? formatJsonLossless(candidate)
          : candidate.includes("\n")
            ? JSON.stringify(parsed)
            : message,
        isJson: true,
      };
    }
  } catch {
    // Not valid JSON; fall back to raw string.
  }

  return { text: message, isJson: false };
}

/**
 * Filters Pub/Sub messages by substring match on channel, matched pattern, or payload.
 */
export function filterPubSubMessages(
  messages: RedisPubSubMessage[],
  filterQuery: string,
): RedisPubSubMessage[] {
  const needle = filterQuery.trim().toLowerCase();
  if (!needle) return messages;
  return messages.filter(
    (msg) =>
      msg.channel.toLowerCase().includes(needle) ||
      (msg.pattern?.toLowerCase().includes(needle) ?? false) ||
      msg.message.toLowerCase().includes(needle),
  );
}

/**
 * Appends a Pub/Sub message to the feed while capping total retained entries.
 */
export function appendPubSubMessage(
  messages: RedisPubSubMessage[],
  next: RedisPubSubMessage,
  maxItems = 500,
): RedisPubSubMessage[] {
  if (maxItems <= 0) return [];
  const updated = [...messages, next];
  if (updated.length <= maxItems) {
    return updated;
  }
  return updated.slice(updated.length - maxItems);
}
