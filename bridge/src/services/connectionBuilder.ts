import net from "net";
import { DBType, DatabaseConfig } from "../types";
import { SQLiteConfig } from "../types/sqlite";
import { MongoConfig } from "../types/mongo";
import { RedisConfig } from "../types/redis";
import { isWindowsDriveRootPath, normalizeSQLitePath } from "../utils/sqlitePath";
import { parseClickHouseUrl } from "../utils/clickhouseUrl";
import { buildMongoConnectionUri } from "../utils/mongoUri";
import { buildRedisConnectionUri, isRedisUri, parseRedisUrl } from "../utils/redisUri";
import { sshTunnelServiceInstance, TunnelInfo } from "./sshTunnelService";
import { ConnectionPool } from "./connectionPool";

export interface BuildResult {
  config: DatabaseConfig | SQLiteConfig | MongoConfig | RedisConfig;
  tunnel?: TunnelInfo;
}

export async function cleanupStaleBuilderResources(
  builtTunnel: any,
  builtConfig: any,
  builtDbType: DBType | undefined,
  connectionPool: ConnectionPool,
): Promise<void> {
  // 1. Separate SSH Tunnel Adoption Check (Strict Object Identity Equality):
  if (builtTunnel) {
    const isTunnelAdopted = Array.from(connectionPool.getAllEntries()).some(
      (entry) => entry.tunnel === builtTunnel,
    );
    if (!isTunnelAdopted) {
      try {
        builtTunnel.close();
      } catch {}
    }
  }

  // 2. Separate MongoClient / RedisClient Adoption Check (Canonical Client-Key Based):
  if (builtConfig && builtDbType === DBType.MONGODB) {
    await connectionPool.safeCloseMongoClient(builtConfig);
  } else if (builtConfig && builtDbType === DBType.REDIS) {
    await connectionPool.safeCloseRedisClient(builtConfig);
  }
}

export class ConnectionBuilder {
  static async buildConnection(db: any, pwd: string | null, dbType: DBType): Promise<BuildResult> {
    if (dbType === DBType.SQLITE || dbType === DBType.DUCKDB) {
      const engineName = dbType === DBType.DUCKDB ? "DuckDB" : "SQLite";
      const dbPath = normalizeSQLitePath(db.database || db.path);
      if (!dbPath || typeof dbPath !== "string" || !dbPath.trim()) {
        throw new Error(
          `${engineName} connection requires a non-empty file path. ` +
            `Got database=${JSON.stringify(db.database)}, path=${JSON.stringify(db.path)}`,
        );
      }
      if (isWindowsDriveRootPath(dbPath)) {
        throw new Error(
          `Invalid ${engineName} path "${dbPath}" — it points to a Windows drive root, not a database file.`,
        );
      }
      return {
        config: {
          path: dbPath,
          readonly: db.readonly ?? false,
        } as SQLiteConfig,
      };
    }

    if (dbType === DBType.CLICKHOUSE) {
      const rawTarget = db.url || db.host;
      if (!rawTarget) {
        throw new Error("ClickHouse connection requires a URL or host");
      }
      const parsed = parseClickHouseUrl(rawTarget);
      return {
        config: {
          url: parsed.url,
          host: db.host || parsed.host,
          port: db.port || parsed.port,
          user: db.user || "default",
          password: pwd ?? undefined,
          database: db.database || parsed.database || "default",
          ssl: db.ssl !== undefined ? db.ssl : parsed.ssl,
        } as any,
      };
    }

    if (dbType === DBType.MONGODB) {
      if (db.ssh) {
        const remoteHost = db.host || "127.0.0.1";
        const remotePort = db.port || 27017;
        const tunnel = await sshTunnelServiceInstance.createSSHTunnel(
          db.ssh,
          remoteHost,
          remotePort,
        );
        const tunnelDb = { ...db, host: "127.0.0.1", port: tunnel.localPort };
        const uri = buildMongoConnectionUri(tunnelDb, pwd);
        const config: MongoConfig = {
          uri,
          database: db.database,
          authSource: db.authSource,
          replicaSet: db.replicaSet,
          tls: db.tls,
          directConnection: db.directConnection,
          readonly: Boolean(db.readonly || db.readOnly),
        };
        return { config, tunnel };
      }

      // The persisted URI is credential-free; the runtime password is re-injected
      // here (in memory only) via the sanitized URI + decrypted pwd.
      const uri = buildMongoConnectionUri(db, pwd);
      const config: MongoConfig = {
        uri,
        database: db.database,
        authSource: db.authSource,
        replicaSet: db.replicaSet,
        tls: db.tls,
        directConnection: db.directConnection,
        readonly: Boolean(db.readonly || db.readOnly),
      };
      return { config };
    }

    if (dbType === DBType.REDIS) {
      if (!db.url && !db.host) {
        throw new Error("Redis connection requires a url (redis://...) or host");
      }

      const parsed = db.url && isRedisUri(db.url) ? parseRedisUrl(db.url) : undefined;
      const targetHost = db.host || parsed?.host || "127.0.0.1";
      const targetPort = db.port || parsed?.port || 6379;
      const username = db.username ?? db.user ?? parsed?.username;
      const password = pwd ?? db.password ?? parsed?.password;
      const dbIndex = db.db ?? parsed?.db ?? 0;
      const tls = db.tls !== undefined ? Boolean(db.tls) : Boolean(parsed?.tls ?? db.ssl);
      const readOnly = Boolean(db.readOnly || db.readonly);

      if (db.ssh) {
        const tunnel = await sshTunnelServiceInstance.createSSHTunnel(
          db.ssh,
          targetHost,
          targetPort,
        );
        const host = "127.0.0.1";
        const port = tunnel.localPort;
        const tlsServerName = tls && net.isIP(targetHost) === 0 ? targetHost : undefined;
        const url = buildRedisConnectionUri({
          host,
          port,
          username,
          password,
          db: dbIndex,
          tls,
        });
        const config: RedisConfig = {
          host,
          port,
          username,
          password,
          db: dbIndex,
          tls,
          ...(tlsServerName ? { tlsServerName } : {}),
          url,
          readOnly,
          ssh: db.ssh,
        };
        return { config, tunnel };
      }

      const url = buildRedisConnectionUri({
        host: targetHost,
        port: targetPort,
        username,
        password,
        db: dbIndex,
        tls,
      });
      const config: RedisConfig = {
        host: targetHost,
        port: targetPort,
        username,
        password,
        db: dbIndex,
        tls,
        url,
        readOnly,
      };
      return { config };
    }

    const defaultPort = dbType === DBType.MYSQL || dbType === DBType.MARIADB ? 3306 : 5432;

    const base: DatabaseConfig = {
      host: db.host,
      port: db.port || defaultPort,
      user: db.user || "",
      password: pwd ?? undefined,
      ssl: db.ssl,
      database: db.database || "",
      ssh: db.ssh,
    };

    if (base.ssh) {
      const tunnel = await sshTunnelServiceInstance.createSSHTunnel(base.ssh, base.host, base.port);
      // Rewrite host/port to point to the local tunnel endpoint
      return {
        config: {
          ...base,
          host: "127.0.0.1",
          port: tunnel.localPort,
        },
        tunnel,
      };
    }

    return { config: base };
  }

  static async buildPostgresConnection(db: any, pwd: string | null): Promise<BuildResult> {
    return this.buildConnection(db, pwd, DBType.POSTGRES);
  }

  static async buildMySQLConnection(db: any, pwd: string | null): Promise<BuildResult> {
    return this.buildConnection(db, pwd, DBType.MYSQL);
  }

  static async buildMariaDBConnection(db: any, pwd: string | null): Promise<BuildResult> {
    return this.buildConnection(db, pwd, DBType.MARIADB);
  }

  static async buildSQLiteConnection(db: any): Promise<BuildResult> {
    return this.buildConnection(db, null, DBType.SQLITE);
  }

  static async buildDuckDBConnection(db: any): Promise<BuildResult> {
    return this.buildConnection(db, null, DBType.DUCKDB);
  }

  static async buildClickHouseConnection(db: any, pwd: string | null): Promise<BuildResult> {
    return this.buildConnection(db, pwd, DBType.CLICKHOUSE);
  }

  static async buildRedisConnection(db: any, pwd: string | null): Promise<BuildResult> {
    return this.buildConnection(db, pwd, DBType.REDIS);
  }
}
