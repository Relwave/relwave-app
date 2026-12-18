import { DBType } from "../types";

export class DBTypeDetector {
  static detect(db: any): DBType {
    if (db.type) {
      const normalized = db.type.toLowerCase();
      if (normalized.includes("mariadb")) return DBType.MARIADB;
      if (normalized.includes("mysql")) return DBType.MYSQL;
      if (normalized.includes("postgres") || normalized.includes("pg")) {
        return DBType.POSTGRES;
      }
      if (normalized.includes("sqlite")) return DBType.SQLITE;
      if (normalized.includes("duckdb")) return DBType.DUCKDB;
      if (normalized.includes("clickhouse")) return DBType.CLICKHOUSE;
      if (normalized.includes("mongo")) return DBType.MONGODB;
      if (normalized.includes("redis")) return DBType.REDIS;
    }
    return DBType.POSTGRES; // default
  }
}
