import type { ParsedConnectionUrl } from "@/lib/parseConnectionUrl";
import type { ConnectionFormData } from "@/features/home/types";

export interface RedisConnectionPayloadFields {
  host?: string;
  port?: number;
  user?: string;
  username?: string;
  password?: string;
  database: string;
  db: number;
  tls: boolean;
  ssl?: boolean;
  sslmode?: string;
  url?: string;
  readOnly: boolean;
}

/**
 * Builds the Redis-specific payload fields for adding a connection.
 * In URL mode (`parsedRedisUrl !== null`), all connection fields come strictly
 * from the parsed URL so stale parameter-mode form values never leak through.
 */
export function buildRedisConnectionPayloadFields(
  formData: Pick<ConnectionFormData, "user" | "database" | "ssl" | "readOnly">,
  parsedRedisUrl: ParsedConnectionUrl | null,
): RedisConnectionPayloadFields {
  if (parsedRedisUrl) {
    const parsedDb = Number.parseInt(parsedRedisUrl.database, 10);
    return {
      host: parsedRedisUrl.host,
      port: parseInt(parsedRedisUrl.port, 10) || 6379,
      user: parsedRedisUrl.user,
      username: parsedRedisUrl.user,
      password: parsedRedisUrl.password,
      database: parsedRedisUrl.database,
      db: Number.isInteger(parsedDb) && parsedDb >= 0 && parsedDb <= 15 ? parsedDb : 0,
      tls: parsedRedisUrl.ssl,
      ssl: parsedRedisUrl.ssl,
      sslmode: parsedRedisUrl.ssl ? parsedRedisUrl.sslmode || "require" : "disable",
      url: parsedRedisUrl.originalUri,
      readOnly: Boolean(formData.readOnly),
    };
  }

  const parsedDb = Number.parseInt(formData.database || "0", 10);
  const db = Number.isInteger(parsedDb) && parsedDb >= 0 && parsedDb <= 15 ? parsedDb : 0;
  return {
    db,
    database: String(db),
    username: formData.user || undefined,
    tls: Boolean(formData.ssl),
    readOnly: Boolean(formData.readOnly),
  };
}
