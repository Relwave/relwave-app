/**
 * Database Discovery Service
 *
 * Automatically discovers locally running databases by scanning common ports
 * and detecting Docker containers with database images.
 */

import { exec } from "child_process";
import { promisify } from "util";
import * as net from "net";

const execAsync = promisify(exec);

// Port configurations for each database type
const DATABASE_PORTS: Record<string, number[]> = {
  postgresql: [5432, 5433, 5434],
  mysql: [3306, 3307, 3308],
  mariadb: [3306, 3307, 3308],
  clickhouse: [8123, 8124],
  mongodb: [27017, 27018, 27019],
  redis: [6379],
};

// Fun adjectives and nouns for generating database names
const ADJECTIVES = [
  "swift",
  "cosmic",
  "stellar",
  "nimble",
  "turbo",
  "quantum",
  "neon",
  "cyber",
  "atomic",
  "hyper",
  "mega",
  "ultra",
  "blazing",
  "electric",
  "dynamic",
  "rapid",
  "mighty",
  "brave",
  "clever",
  "noble",
  "fierce",
  "silent",
  "golden",
  "crystal",
  "shadow",
  "frost",
  "thunder",
  "ember",
  "azure",
  "crimson",
  "violet",
  "lunar",
];

const NOUNS = [
  "phoenix",
  "dragon",
  "falcon",
  "panther",
  "tiger",
  "wolf",
  "hawk",
  "eagle",
  "lion",
  "bear",
  "shark",
  "cobra",
  "viper",
  "raven",
  "storm",
  "blaze",
  "nova",
  "comet",
  "nebula",
  "galaxy",
  "cosmos",
  "orbit",
  "pulse",
  "flux",
  "spark",
  "bolt",
  "wave",
  "surge",
  "core",
  "nexus",
  "vertex",
  "matrix",
];

export type DiscoveredDatabaseType =
  "postgresql" | "mysql" | "mariadb" | "clickhouse" | "mongodb" | "redis";

export interface DiscoveredDatabase {
  type: DiscoveredDatabaseType;
  host: string;
  port: number;
  source: "local" | "docker";
  containerName?: string;
  suggestedName: string;
  defaultUser: string;
  defaultDatabase: string;
  defaultPassword?: string; // Only available for Docker containers
}

export class DiscoveryService {
  private connectionTimeout = 500; // ms to wait for port response

  /**
   * Generate a fun name for a database connection
   */
  generateFunName(type: string, port: number): string {
    const adjective = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    const suffix = port !== this.getDefaultPort(type) ? `-${port}` : "";
    return `${adjective}-${noun}${suffix}`;
  }

  /**
   * Get the default port for a database type
   */
  private getDefaultPort(type: string): number {
    switch (type) {
      case "postgresql":
        return 5432;
      case "mysql":
      case "mariadb":
        return 3306;
      case "clickhouse":
        return 8123;
      case "mongodb":
        return 27017;
      case "redis":
        return 6379;
      default:
        return 0;
    }
  }

  /**
   * Get default username for a database type
   */
  private getDefaultUser(type: string): string {
    switch (type) {
      case "postgresql":
        return "postgres";
      case "mysql":
      case "mariadb":
        return "root";
      case "clickhouse":
        return "default";
      case "mongodb":
      case "redis":
        return "";
      default:
        return "";
    }
  }

  /**
   * Get default database name for a database type
   */
  private getDefaultDatabase(type: string): string {
    switch (type) {
      case "postgresql":
        return "postgres";
      case "mysql":
      case "mariadb":
        return "mysql";
      case "clickhouse":
        return "default";
      case "mongodb":
        return "admin";
      case "redis":
        return "0";
      default:
        return "";
    }
  }

  /**
   * Check if a specific port is open on a host
   */
  private async isPortOpen(host: string, port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new net.Socket();

      socket.setTimeout(this.connectionTimeout);

      socket.on("connect", () => {
        socket.destroy();
        resolve(true);
      });

      socket.on("timeout", () => {
        socket.destroy();
        resolve(false);
      });

      socket.on("error", () => {
        socket.destroy();
        resolve(false);
      });

      socket.connect(port, host);
    });
  }

  /**
   * Scan localhost for open database ports
   */
  private async scanLocalPorts(): Promise<DiscoveredDatabase[]> {
    const discovered: DiscoveredDatabase[] = [];
    const hosts = ["127.0.0.1", "localhost"];
    const scannedPorts = new Set<string>();

    for (const host of hosts) {
      for (const [dbType, ports] of Object.entries(DATABASE_PORTS)) {
        for (const port of ports) {
          const key = `${port}`;
          if (scannedPorts.has(key)) continue;

          const isOpen = await this.isPortOpen(host, port);
          if (isOpen) {
            scannedPorts.add(key);

            // Determine the actual type based on the port
            let actualType: DiscoveredDatabaseType = dbType as DiscoveredDatabaseType;
            if (port >= 5432 && port <= 5434) {
              actualType = "postgresql";
            } else if (port >= 3306 && port <= 3308) {
              // Can't distinguish MySQL from MariaDB by port alone
              actualType = "mysql";
            } else if (port === 8123 || port === 8124) {
              actualType = "clickhouse";
            } else if (port >= 27017 && port <= 27019) {
              actualType = "mongodb";
            } else if (port === 6379) {
              actualType = "redis";
            }

            discovered.push({
              type: actualType,
              host: "localhost",
              port,
              source: "local",
              suggestedName: this.generateFunName(actualType, port),
              defaultUser: this.getDefaultUser(actualType),
              defaultDatabase: this.getDefaultDatabase(actualType),
            });
          }
        }
      }
    }

    return discovered;
  }

  /**
   * Get environment variables from a Docker container
   */
  private async getContainerEnvVars(containerName: string): Promise<Map<string, string>> {
    const envMap = new Map<string, string>();

    try {
      const { stdout } = await execAsync(
        `docker inspect --format "{{range .Config.Env}}{{println .}}{{end}}" "${containerName}"`,
        { timeout: 3000 },
      );

      const lines = stdout.trim().split("\n").filter(Boolean);
      for (const line of lines) {
        const eqIndex = line.indexOf("=");
        if (eqIndex > 0) {
          const key = line.substring(0, eqIndex);
          const value = line.substring(eqIndex + 1);
          envMap.set(key, value);
        }
      }
    } catch {
      // Ignore errors - we'll just use defaults
    }

    return envMap;
  }

  /**
   * Extract database credentials from container environment variables
   */
  private extractCredentialsFromEnv(
    dbType: DiscoveredDatabaseType,
    envVars: Map<string, string>,
  ): { user: string; password: string; database: string } {
    if (dbType === "postgresql") {
      return {
        user: envVars.get("POSTGRES_USER") || "postgres",
        password: envVars.get("POSTGRES_PASSWORD") || "",
        database: envVars.get("POSTGRES_DB") || envVars.get("POSTGRES_USER") || "postgres",
      };
    } else if (dbType === "mongodb") {
      const rootUser =
        envVars.get("MONGO_INITDB_ROOT_USERNAME") ||
        envVars.get("MONGODB_ROOT_USER") ||
        (envVars.has("MONGODB_ROOT_PASSWORD") ? "root" : "");
      const rootPassword =
        envVars.get("MONGO_INITDB_ROOT_PASSWORD") || envVars.get("MONGODB_ROOT_PASSWORD") || "";
      const normalUser = envVars.get("MONGODB_USERNAME") || "";
      const normalPassword = envVars.get("MONGODB_PASSWORD") || "";

      if (rootUser || rootPassword) {
        return {
          user: rootUser,
          password: rootPassword,
          database: "admin",
        };
      } else if (normalUser || normalPassword) {
        return {
          user: normalUser,
          password: normalPassword,
          database:
            envVars.get("MONGODB_DATABASE") || envVars.get("MONGO_INITDB_DATABASE") || "admin",
        };
      } else {
        return {
          user: "",
          password: "",
          database:
            envVars.get("MONGO_INITDB_DATABASE") || envVars.get("MONGODB_DATABASE") || "admin",
        };
      }
    } else if (dbType === "mysql") {
      // MySQL can use MYSQL_USER or root with MYSQL_ROOT_PASSWORD
      const user = envVars.get("MYSQL_USER") || "root";
      const password =
        user === "root"
          ? envVars.get("MYSQL_ROOT_PASSWORD") || ""
          : envVars.get("MYSQL_PASSWORD") || "";
      return {
        user,
        password,
        database: envVars.get("MYSQL_DATABASE") || "mysql",
      };
    } else if (dbType === "clickhouse") {
      return {
        user: envVars.get("CLICKHOUSE_USER") || envVars.get("CLICKHOUSE_DEFAULT_USER") || "default",
        password:
          envVars.get("CLICKHOUSE_PASSWORD") || envVars.get("CLICKHOUSE_DEFAULT_PASSWORD") || "",
        database: envVars.get("CLICKHOUSE_DB") || "default",
      };
    } else if (dbType === "redis") {
      return {
        user: envVars.get("REDIS_USER") || "",
        password: envVars.get("REDIS_PASSWORD") || envVars.get("REDISCLI_AUTH") || "",
        database: "0",
      };
    } else {
      // MariaDB - similar to MySQL
      const user = envVars.get("MARIADB_USER") || envVars.get("MYSQL_USER") || "root";
      const password =
        user === "root"
          ? envVars.get("MARIADB_ROOT_PASSWORD") || envVars.get("MYSQL_ROOT_PASSWORD") || ""
          : envVars.get("MARIADB_PASSWORD") || envVars.get("MYSQL_PASSWORD") || "";
      return {
        user,
        password,
        database: envVars.get("MARIADB_DATABASE") || envVars.get("MYSQL_DATABASE") || "mysql",
      };
    }
  }

  /**
   * Determine database type from Docker image name
   */
  private matchImageType(image: string): DiscoveredDatabaseType | null {
    const isMongo =
      /(?:^|\/)(?:mongo|mongodb|mongodb-community-server|mongodb-enterprise-server|percona-server-mongodb)(?::|$)/i.test(
        image,
      ) && !image.toLowerCase().includes("mongo-express");
    const lowerImage = image.toLowerCase();
    const isRedis =
      /(?:^|\/)(?:redis|redis-stack|redis-stack-server|valkey)(?::|$)/i.test(image) &&
      !lowerImage.includes("redis-commander") &&
      !lowerImage.includes("redisinsight");

    if (image.includes("postgres") || image.includes("pg") || image.includes("postgresql")) {
      return "postgresql";
    } else if (image.includes("mariadb")) {
      return "mariadb";
    } else if (image.includes("mysql")) {
      return "mysql";
    } else if (image.includes("clickhouse")) {
      return "clickhouse";
    } else if (isMongo) {
      return "mongodb";
    } else if (isRedis) {
      return "redis";
    }
    return null;
  }

  /**
   * Parse port mapping string and filter out excluded ports
   */
  private parsePortMapping(
    ports: string,
    dbType: DiscoveredDatabaseType,
  ): { hostPort: number; containerPort: number } | null {
    const mappings = ports.split(",");
    for (const mapping of mappings) {
      const portMatch = mapping.match(
        /(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1|\[::\]|::):(\d+)->(\d+)/,
      );
      if (!portMatch) continue;
      const hostPort = parseInt(portMatch[1], 10);
      const containerPort = parseInt(portMatch[2], 10);
      if (dbType === "mongodb" && containerPort === 28017) {
        continue;
      }
      return { hostPort, containerPort };
    }
    return null;
  }

  /**
   * Discover databases running in Docker containers
   */
  private async discoverDockerDatabases(): Promise<DiscoveredDatabase[]> {
    const discovered: DiscoveredDatabase[] = [];

    try {
      // Check if Docker is available
      const { stdout } = await execAsync('docker ps --format "{{.Names}}|{{.Image}}|{{.Ports}}"', {
        timeout: 5000,
      });

      const lines = stdout.trim().split("\n").filter(Boolean);

      for (const line of lines) {
        const [containerName, image, ports] = line.split("|");

        const dbType = this.matchImageType(image);

        if (dbType && ports) {
          const portMapping = this.parsePortMapping(ports, dbType);
          if (portMapping) {
            const hostPort = portMapping.hostPort;

            // Get environment variables from the container
            const envVars = await this.getContainerEnvVars(containerName);
            const credentials = this.extractCredentialsFromEnv(dbType, envVars);

            discovered.push({
              type: dbType,
              host: "localhost",
              port: hostPort,
              source: "docker",
              containerName,
              suggestedName: this.generateFunName(dbType, hostPort),
              defaultUser: credentials.user,
              defaultDatabase: credentials.database,
              defaultPassword: credentials.password,
            });
          }
        }
      }
    } catch {
      // Docker not available or error running command - silently ignore
    }

    return discovered;
  }

  /**
   * Discover all locally running databases
   * Combines local port scanning and Docker container detection
   */
  async discoverLocalDatabases(): Promise<DiscoveredDatabase[]> {
    // Run both discovery methods in parallel
    const [localDbs, dockerDbs] = await Promise.all([
      this.scanLocalPorts(),
      this.discoverDockerDatabases(),
    ]);

    // Merge results, preferring Docker source info when available
    const merged = new Map<string, DiscoveredDatabase>();

    for (const db of localDbs) {
      const key = `${db.host}:${db.port}`;
      merged.set(key, db);
    }

    // Docker info takes precedence (has container name)
    for (const db of dockerDbs) {
      const key = `${db.host}:${db.port}`;
      merged.set(key, db);
    }

    return Array.from(merged.values());
  }
}

// Export singleton instance
export const discoveryService = new DiscoveryService();
