import mysql, { RowDataPacket } from "mysql2/promise";
import { DBType } from "../types";
import { DuplicateIndexPair, IndexHealthEntry, IndexHealthReport } from "../types/performance";
import { getPool as getPgPool } from "../connectors/postgres";
import { createPoolConfig as createMysqlPoolConfig } from "../connectors/mysql";
import { createPoolConfig as createMariaPoolConfig } from "../connectors/mariadb";
import { openSQLiteDB } from "../connectors/sqlite";
import { runQuery as runDuckDBQuery } from "../connectors/duckdb";
import { getClient as getClickHouseClient } from "../connectors/clickhouse";
import { listCollections, mongoConnector } from "../connectors/mongo";
import { PGConfig } from "../types/postgres";
import { MySQLConfig } from "../types/mysql";
import { SQLiteConfig } from "../types/sqlite";
import { DuckDBConfig } from "../types/duckdb";
import { ClickHouseConfig } from "../types/clickhouse";
import { MongoConfig } from "../types/mongo";

export interface CollectIndexHealthOptions {
  tableOrCollection?: string;
}

function quoteSqliteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isStrictPrefix(prefix: string[], full: string[]): boolean {
  if (prefix.length === 0 || prefix.length >= full.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
}

/**
 * Pure helper that detects exact duplicate and prefix-redundant indexes
 * on the same schema + table/collection.
 *
 * A non-unique, non-primary index A is flagged as redundant with B when:
 * - A and B have the exact same ordered columns (canonical preference: primary > unique > first), OR
 * - A's columns form a strict prefix of B's columns.
 */
export function detectDuplicateIndexes(entries: IndexHealthEntry[]): DuplicateIndexPair[] {
  const pairs: DuplicateIndexPair[] = [];
  const groups = new Map<string, IndexHealthEntry[]>();

  for (const entry of entries) {
    if (entry.columns.length === 0) continue;
    const key = `${entry.schema ?? ""}::${entry.tableOrCollection}`;
    const list = groups.get(key);
    if (list) {
      list.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }

  for (const group of groups.values()) {
    // Sort canonical candidates first: primary > unique > wider > earlier name
    const sorted = [...group].sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      if (a.isUnique !== b.isUnique) return a.isUnique ? -1 : 1;
      if (a.columns.length !== b.columns.length) return b.columns.length - a.columns.length;
      return a.indexName.localeCompare(b.indexName);
    });

    const flagged = new Set<string>();

    for (const candidate of group) {
      if (candidate.isPrimary) continue;
      if (flagged.has(candidate.indexName)) continue;

      for (const other of sorted) {
        if (other.indexName === candidate.indexName) continue;

        if (arraysEqual(candidate.columns, other.columns)) {
          // Only flag candidate if `other` outranks it in canonical order
          const candidateIdx = sorted.indexOf(candidate);
          const otherIdx = sorted.indexOf(other);
          if (otherIdx < candidateIdx && !candidate.isPrimary) {
            pairs.push({
              schema: candidate.schema,
              tableOrCollection: candidate.tableOrCollection,
              indexName: candidate.indexName,
              redundantWith: other.indexName,
              reason: `Exact duplicate of index '${other.indexName}' on (${candidate.columns.join(", ")})`,
            });
            flagged.add(candidate.indexName);
            break;
          }
        } else if (
          !candidate.isUnique &&
          !candidate.isPrimary &&
          isStrictPrefix(candidate.columns, other.columns)
        ) {
          pairs.push({
            schema: candidate.schema,
            tableOrCollection: candidate.tableOrCollection,
            indexName: candidate.indexName,
            redundantWith: other.indexName,
            reason: `Columns (${candidate.columns.join(", ")}) are a strict prefix of index '${other.indexName}' (${other.columns.join(", ")})`,
          });
          flagged.add(candidate.indexName);
          break;
        }
      }
    }
  }

  return pairs;
}

function finalizeReport(dialect: string, indexes: IndexHealthEntry[]): IndexHealthReport {
  const duplicateIndexes = detectDuplicateIndexes(indexes);
  const dupMap = new Map<string, DuplicateIndexPair>();
  for (const pair of duplicateIndexes) {
    dupMap.set(`${pair.schema ?? ""}::${pair.tableOrCollection}::${pair.indexName}`, pair);
  }

  const enriched = indexes.map((entry) => {
    const pair = dupMap.get(
      `${entry.schema ?? ""}::${entry.tableOrCollection}::${entry.indexName}`,
    );
    if (pair) {
      return {
        ...entry,
        status: "duplicate" as const,
        duplicateOf: pair.redundantWith,
      };
    }
    return entry;
  });

  const unusedIndexes = enriched.filter((e) => e.status === "unused");
  const totalSizeBytes = enriched.reduce((sum, e) => sum + (e.sizeBytes ?? 0), 0);

  return {
    dialect,
    indexes: enriched,
    unusedIndexes,
    duplicateIndexes,
    summary: {
      total: enriched.length,
      unusedCount: unusedIndexes.length,
      duplicateCount: duplicateIndexes.length,
      totalSizeBytes,
    },
  };
}

async function collectPostgresIndexHealth(
  cfg: PGConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const pool = getPgPool(cfg);
  const client = await pool.connect();
  try {
    const res = await client.query(
      `
      SELECT
        s.schemaname AS schema_name,
        s.relname AS table_name,
        s.indexrelname AS index_name,
        s.idx_scan AS scans,
        pg_relation_size(s.indexrelid) AS size_bytes,
        i.indisunique AS is_unique,
        i.indisprimary AS is_primary,
        ARRAY(
          SELECT a.attname
          FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
          ORDER BY k.ord
        ) AS columns
      FROM pg_stat_user_indexes s
      JOIN pg_index i ON i.indexrelid = s.indexrelid
      WHERE ($1::text IS NULL OR s.relname = $1)
      ORDER BY s.schemaname, s.relname, s.indexrelname
      `,
      [options?.tableOrCollection ?? null],
    );

    const entries: IndexHealthEntry[] = res.rows.map((r: any) => {
      const scans = r.scans !== null && r.scans !== undefined ? Number(r.scans) : null;
      const sizeBytes =
        r.size_bytes !== null && r.size_bytes !== undefined ? Number(r.size_bytes) : null;
      const isUnique = Boolean(r.is_unique);
      const isPrimary = Boolean(r.is_primary);
      const columns = Array.isArray(r.columns) ? r.columns.map(String) : [];
      const status = scans === 0 && !isPrimary && !isUnique ? "unused" : "healthy";

      return {
        schema: r.schema_name ? String(r.schema_name) : undefined,
        tableOrCollection: String(r.table_name),
        indexName: String(r.index_name),
        columns,
        isUnique,
        isPrimary,
        scans,
        sizeBytes,
        status,
      };
    });

    return finalizeReport(DBType.POSTGRES, entries);
  } finally {
    client.release();
  }
}

async function collectMysqlIndexHealth(
  cfg: MySQLConfig,
  dbType: DBType.MYSQL | DBType.MARIADB,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const poolConfig =
    dbType === DBType.MARIADB ? createMariaPoolConfig(cfg) : createMysqlPoolConfig(cfg);
  const pool = mysql.createPool(poolConfig);
  let connection: mysql.PoolConnection | null = null;

  try {
    connection = await pool.getConnection();
    const tableFilter = options?.tableOrCollection ?? null;

    const [statRows] = await connection.query<RowDataPacket[]>(
      `
      SELECT
        TABLE_SCHEMA AS schema_name,
        TABLE_NAME AS table_name,
        INDEX_NAME AS index_name,
        NON_UNIQUE AS non_unique,
        COLUMN_NAME AS column_name,
        SEQ_IN_INDEX AS seq_in_index
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND (? IS NULL OR TABLE_NAME = ?)
      ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
      `,
      [tableFilter, tableFilter],
    );

    const scanCounts = new Map<string, number>();
    let hasPerfSchema = false;
    try {
      const [perfRows] = await connection.query<RowDataPacket[]>(
        `
        SELECT
          OBJECT_NAME AS table_name,
          INDEX_NAME AS index_name,
          COUNT_STAR AS scans
        FROM performance_schema.table_io_waits_summary_by_index_usage
        WHERE OBJECT_SCHEMA = DATABASE()
          AND INDEX_NAME IS NOT NULL
          AND (? IS NULL OR OBJECT_NAME = ?)
        `,
        [tableFilter, tableFilter],
      );
      hasPerfSchema = true;
      for (const r of perfRows) {
        scanCounts.set(`${r.table_name}::${r.index_name}`, Number(r.scans || 0));
      }
    } catch {
      // performance_schema may be disabled or inaccessible; fall back to scans: null
      hasPerfSchema = false;
    }

    const grouped = new Map<string, IndexHealthEntry>();
    for (const row of statRows) {
      const tableName = String(row.table_name);
      const indexName = String(row.index_name);
      const key = `${row.schema_name ?? ""}::${tableName}::${indexName}`;

      let entry = grouped.get(key);
      if (!entry) {
        const isPrimary = indexName === "PRIMARY";
        const isUnique = Number(row.non_unique) === 0;
        const scans = hasPerfSchema ? (scanCounts.get(`${tableName}::${indexName}`) ?? 0) : null;
        const status = scans === 0 && !isPrimary && !isUnique ? "unused" : "healthy";

        entry = {
          schema: row.schema_name ? String(row.schema_name) : undefined,
          tableOrCollection: tableName,
          indexName,
          columns: [],
          isUnique,
          isPrimary,
          scans,
          sizeBytes: null,
          status,
        };
        grouped.set(key, entry);
      }

      if (row.column_name) {
        entry.columns.push(String(row.column_name));
      }
    }

    return finalizeReport(dbType, Array.from(grouped.values()));
  } finally {
    if (connection) connection.release();
    await pool.end();
  }
}

async function collectSqliteIndexHealth(
  cfg: SQLiteConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const db = openSQLiteDB(cfg, { readonly: true });
  try {
    const tables: string[] = options?.tableOrCollection
      ? [options.tableOrCollection]
      : (
          db
            .prepare(
              `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
            )
            .all() as Array<{ name: string }>
        ).map((r) => r.name);

    const entries: IndexHealthEntry[] = [];
    for (const tableName of tables) {
      const idxList = db.pragma(`index_list(${quoteSqliteIdent(tableName)})`) as Array<{
        name: string;
        unique: number;
        origin: string;
      }>;

      for (const idx of idxList) {
        const cols = (
          db.pragma(`index_info(${quoteSqliteIdent(idx.name)})`) as Array<{
            seqno: number;
            name: string | null;
          }>
        )
          .sort((a, b) => a.seqno - b.seqno)
          .map((c) => c.name)
          .filter((c): c is string => Boolean(c));

        entries.push({
          schema: "main",
          tableOrCollection: tableName,
          indexName: idx.name,
          columns: cols,
          isUnique: idx.unique === 1,
          isPrimary: idx.origin === "pk",
          scans: null,
          sizeBytes: null,
          status: "healthy",
        });
      }
    }

    return finalizeReport(DBType.SQLITE, entries);
  } finally {
    db.close();
  }
}

function parseDuckdbIndexColumns(sql?: string): string[] {
  if (!sql) return [];
  const match = sql.match(/\(([^)]+)\)\s*$/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((c) => c.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

async function collectDuckdbIndexHealth(
  cfg: DuckDBConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const rows = await runDuckDBQuery<any>(
    cfg,
    `SELECT schema_name, table_name, index_name, is_unique, is_primary, sql FROM duckdb_indexes()`,
  );

  const filtered = options?.tableOrCollection
    ? rows.filter((r) => r.table_name === options.tableOrCollection)
    : rows;

  const entries: IndexHealthEntry[] = filtered.map((r) => ({
    schema: r.schema_name ? String(r.schema_name) : undefined,
    tableOrCollection: String(r.table_name),
    indexName: String(r.index_name),
    columns: parseDuckdbIndexColumns(r.sql),
    isUnique: Boolean(r.is_unique),
    isPrimary: Boolean(r.is_primary),
    scans: null,
    sizeBytes: null,
    status: "healthy",
  }));

  return finalizeReport(DBType.DUCKDB, entries);
}

async function collectClickhouseIndexHealth(
  cfg: ClickHouseConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const client = getClickHouseClient(cfg);
  const dbName = cfg.database || "default";
  const res = await client.query({
    query: `
      SELECT database, table, name AS index_name, expr
      FROM system.data_skipping_indices
      WHERE database = {db:String}
    `,
    query_params: { db: dbName },
    format: "JSONEachRow",
  });
  const rows = (await res.json()) as Array<{
    database: string;
    table: string;
    index_name: string;
    expr: string;
  }>;

  const filtered = options?.tableOrCollection
    ? rows.filter((r) => r.table === options.tableOrCollection)
    : rows;

  const entries: IndexHealthEntry[] = filtered.map((r) => ({
    schema: r.database,
    tableOrCollection: r.table,
    indexName: r.index_name,
    columns: r.expr ? [r.expr] : [],
    isUnique: false,
    isPrimary: false,
    scans: null,
    sizeBytes: null,
    status: "healthy",
  }));

  return finalizeReport(DBType.CLICKHOUSE, entries);
}

async function collectMongoIndexHealth(
  cfg: MongoConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const collectionNames = options?.tableOrCollection
    ? [options.tableOrCollection]
    : (await listCollections(cfg)).map((c) => c.name);

  const entries: IndexHealthEntry[] = [];

  for (const collection of collectionNames) {
    const indexList = await mongoConnector.listIndexes(cfg, { collection });
    let statsMap: Record<string, { ops: number }> = {};
    try {
      const statsResult = await mongoConnector.getIndexStats(cfg, { collection });
      statsMap = statsResult.stats;
    } catch {
      statsMap = {};
    }

    for (const idx of indexList.indexes) {
      const isPrimary = idx.isIdIndex || idx.name === "_id_";
      const isUnique = Boolean(idx.unique);
      const stat = statsMap[idx.name];
      const scans = stat ? stat.ops : null;
      const status = scans === 0 && !isPrimary && idx.name !== "_id_" ? "unused" : "healthy";

      entries.push({
        tableOrCollection: collection,
        indexName: idx.name,
        columns: Object.keys(idx.key || {}),
        isUnique,
        isPrimary,
        scans,
        sizeBytes: typeof idx.sizeBytes === "number" ? idx.sizeBytes : null,
        status,
      });
    }
  }

  return finalizeReport(DBType.MONGODB, entries);
}

/**
 * Collect index usage statistics, unused index flags, and duplicate/prefix-redundant
 * index diagnostics for the specified database connection.
 */
export async function collectIndexHealth(
  conn: unknown,
  dbType: DBType,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  switch (dbType) {
    case DBType.POSTGRES:
      return collectPostgresIndexHealth(conn as PGConfig, options);
    case DBType.MYSQL:
      return collectMysqlIndexHealth(conn as MySQLConfig, DBType.MYSQL, options);
    case DBType.MARIADB:
      return collectMysqlIndexHealth(conn as MySQLConfig, DBType.MARIADB, options);
    case DBType.SQLITE:
      return collectSqliteIndexHealth(conn as SQLiteConfig, options);
    case DBType.DUCKDB:
      return collectDuckdbIndexHealth(conn as DuckDBConfig, options);
    case DBType.CLICKHOUSE:
      return collectClickhouseIndexHealth(conn as ClickHouseConfig, options);
    case DBType.MONGODB:
      return collectMongoIndexHealth(conn as MongoConfig, options);
    default: {
      const err = new Error(`Index health is not supported for dialect '${dbType}'`) as Error & {
        code: string;
      };
      err.code = "VALIDATION_ERROR";
      throw err;
    }
  }
}
