import type { SSHConfig } from "./common";

export interface RedisConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: boolean;
  tlsServerName?: string;
  url?: string;
  readOnly?: boolean;
  ssh?: SSHConfig;
}

export interface RedisUriParts {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
  tls: boolean;
}

export interface RedisDbStats {
  tableCount: number;
  totalSizeBytes: number;
  dbSizeFormatted: string;
  version: string;
  opsPerSec: number;
  connectedClients: number;
  usedMemoryBytes: number;
  keyCount: number;
}
