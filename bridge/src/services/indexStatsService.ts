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

interface IndexComparisonMeta {
  comparisonKeys?: string[];
  signature?: string;
  canReplace?: boolean;
  allowPrefix?: boolean;
  nullsNotDistinct?: boolean;
}

function indexGroupKey(schema: string | undefined, tableOrCollection: string): string {
  return JSON.stringify([schema ?? null, tableOrCollection]);
}

function indexIdentityKey(
  schema: string | undefined,
  tableOrCollection: string,
  indexName: string,
): string {
  return JSON.stringify([schema ?? null, tableOrCollection, indexName]);
}

/**
 * Pure helper that detects exact duplicate and prefix-redundant indexes
 * on the same schema + table/collection.
 *
 * A non-unique, non-primary index A is flagged as redundant with B when:
 * - A and B have the exact same ordered columns (canonical preference: primary > unique > first), OR
 * - A's columns form a strict prefix of B's columns.
 */
export function detectDuplicateIndexes(
  entries: IndexHealthEntry[],
  metaByEntry?: WeakMap<IndexHealthEntry, IndexComparisonMeta>,
): DuplicateIndexPair[] {
  const pairs: DuplicateIndexPair[] = [];
  const groups = new Map<string, IndexHealthEntry[]>();

  for (const entry of entries) {
    const keys = metaByEntry?.get(entry)?.comparisonKeys ?? entry.columns;
    if (keys.length === 0) continue;
    const key = indexGroupKey(entry.schema, entry.tableOrCollection);
    const list = groups.get(key);
    if (list) {
      list.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }

  for (const group of groups.values()) {
    // Sort canonical candidates first: replaceable > primary > unique > wider > earlier name
    const sorted = [...group].sort((a, b) => {
      const aCanReplace = metaByEntry?.get(a)?.canReplace !== false;
      const bCanReplace = metaByEntry?.get(b)?.canReplace !== false;
      if (aCanReplace !== bCanReplace) return aCanReplace ? -1 : 1;
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      if (a.isUnique !== b.isUnique) return a.isUnique ? -1 : 1;
      const aLen = (metaByEntry?.get(a)?.comparisonKeys ?? a.columns).length;
      const bLen = (metaByEntry?.get(b)?.comparisonKeys ?? b.columns).length;
      if (aLen !== bLen) return bLen - aLen;
      return a.indexName.localeCompare(b.indexName);
    });

    const flagged = new Set<IndexHealthEntry>();

    for (const candidate of group) {
      if (candidate.isPrimary) continue;
      if (flagged.has(candidate)) continue;

      const candidateMeta = metaByEntry?.get(candidate);
      const candidateKeys = candidateMeta?.comparisonKeys ?? candidate.columns;

      for (const other of sorted) {
        if (other === candidate || other.indexName === candidate.indexName) continue;

        const otherMeta = metaByEntry?.get(other);
        if (otherMeta?.canReplace === false) continue;

        const otherKeys = otherMeta?.comparisonKeys ?? other.columns;
        const sameSignature = (candidateMeta?.signature ?? null) === (otherMeta?.signature ?? null);

        if (sameSignature && arraysEqual(candidateKeys, otherKeys)) {
          // Only flag candidate if `other` outranks it in canonical order and preserves uniqueness
          const candidateIdx = sorted.indexOf(candidate);
          const otherIdx = sorted.indexOf(other);
          const candidateNullsNotDistinct = candidateMeta?.nullsNotDistinct ?? false;
          const otherNullsNotDistinct = otherMeta?.nullsNotDistinct ?? false;
          const preservesNullRule =
            !candidate.isUnique || candidateNullsNotDistinct === otherNullsNotDistinct;
          if (
            otherIdx < candidateIdx &&
            !candidate.isPrimary &&
            (!candidate.isUnique || ((other.isUnique || other.isPrimary) && preservesNullRule))
          ) {
            pairs.push({
              schema: candidate.schema,
              tableOrCollection: candidate.tableOrCollection,
              indexName: candidate.indexName,
              redundantWith: other.indexName,
              reason: `Exact duplicate of index '${other.indexName}' on (${candidate.columns.join(", ")})`,
            });
            flagged.add(candidate);
            break;
          }
        } else if (
          (candidateMeta?.allowPrefix ?? true) &&
          (otherMeta?.allowPrefix ?? true) &&
          sameSignature &&
          !candidate.isUnique &&
          !candidate.isPrimary &&
          isStrictPrefix(candidateKeys, otherKeys)
        ) {
          pairs.push({
            schema: candidate.schema,
            tableOrCollection: candidate.tableOrCollection,
            indexName: candidate.indexName,
            redundantWith: other.indexName,
            reason: `Columns (${candidate.columns.join(", ")}) are a strict prefix of index '${other.indexName}' (${other.columns.join(", ")})`,
          });
          flagged.add(candidate);
          break;
        }
      }
    }
  }

  return pairs;
}

function finalizeReport(
  dialect: string,
  indexes: IndexHealthEntry[],
  metaByEntry?: WeakMap<IndexHealthEntry, IndexComparisonMeta>,
): IndexHealthReport {
  const duplicateIndexes = detectDuplicateIndexes(indexes, metaByEntry);
  const dupMap = new Map<string, DuplicateIndexPair>();
  for (const pair of duplicateIndexes) {
    dupMap.set(indexIdentityKey(pair.schema, pair.tableOrCollection, pair.indexName), pair);
  }

  const enriched = indexes.map((entry) => {
    const pair = dupMap.get(
      indexIdentityKey(entry.schema, entry.tableOrCollection, entry.indexName),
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
        i.indisvalid AS is_valid,
        am.amname AS index_type,
        pg_get_indexdef(i.indexrelid) AS sql_definition,
        pg_get_expr(i.indpred, i.indrelid) AS predicate,
        (i.indpred IS NOT NULL) AS is_partial,
        (to_jsonb(i)->>'indnullsnotdistinct') = 'true' AS nulls_not_distinct,
        EXISTS (
          SELECT 1
          FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          WHERE k.ord <= i.indnkeyatts AND k.attnum = 0
        ) AS has_expression,
        ARRAY(
          SELECT a.attname
          FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
          WHERE k.ord <= i.indnkeyatts
          ORDER BY k.ord
        ) AS columns,
        ARRAY(
          SELECT COALESCE(cn.nspname || '.' || c.collname, c.collname, col.colloid::text, '0')
          FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
          LEFT JOIN unnest(i.indcollation) WITH ORDINALITY AS col(colloid, cord) ON col.cord = k.ord
          LEFT JOIN pg_collation c ON c.oid = col.colloid
          LEFT JOIN pg_namespace cn ON cn.oid = c.collnamespace
          WHERE k.ord <= i.indnkeyatts
          ORDER BY k.ord
        ) AS collations
      FROM pg_stat_user_indexes s
      JOIN pg_index i ON i.indexrelid = s.indexrelid
      JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_am am ON am.oid = ic.relam
      WHERE ($1::text IS NULL OR s.relname = $1)
      ORDER BY s.schemaname, s.relname, s.indexrelname
      `,
      [options?.tableOrCollection ?? null],
    );

    const metaByEntry = new WeakMap<IndexHealthEntry, IndexComparisonMeta>();
    const entries: IndexHealthEntry[] = res.rows.map((r: any) => {
      const scans = r.scans !== null && r.scans !== undefined ? Number(r.scans) : null;
      const sizeBytes =
        r.size_bytes !== null && r.size_bytes !== undefined ? Number(r.size_bytes) : null;
      const isUnique = Boolean(r.is_unique);
      const isPrimary = Boolean(r.is_primary);
      const isValid = r.is_valid !== false;
      const nullsNotDistinct = Boolean(r.nulls_not_distinct);
      const hasExpression = Boolean(r.has_expression);
      const indexType =
        typeof r.index_type === "string" && r.index_type.trim()
          ? r.index_type.trim().toLowerCase()
          : undefined;
      const sqlDefinition =
        typeof r.sql_definition === "string" && r.sql_definition.trim()
          ? r.sql_definition
          : undefined;
      const predicate =
        r.predicate !== null && r.predicate !== undefined ? String(r.predicate) : null;
      const isPartial = r.is_partial !== undefined ? Boolean(r.is_partial) : predicate !== null;
      const columns = Array.isArray(r.columns) ? r.columns.map(String) : [];
      const rawCollations = Array.isArray(r.collations)
        ? r.collations
        : Array.isArray(r.indcollation)
          ? r.indcollation
          : typeof r.indcollation === "string" && r.indcollation.trim()
            ? r.indcollation.trim().split(/\s+/)
            : null;
      const comparisonKeys = hasExpression
        ? []
        : rawCollations
          ? columns.map((col, idx) =>
              JSON.stringify([col, rawCollations[idx] != null ? String(rawCollations[idx]) : ""]),
            )
          : undefined;
      const status = scans === 0 && !isPrimary && !isUnique ? "unused" : "healthy";

      const entry: IndexHealthEntry = {
        schema: r.schema_name ? String(r.schema_name) : undefined,
        tableOrCollection: String(r.table_name),
        indexName: String(r.index_name),
        columns,
        ...(indexType !== undefined ? { indexType } : {}),
        isUnique,
        isPrimary,
        ...(sqlDefinition !== undefined ? { sqlDefinition } : {}),
        predicate,
        isPartial,
        scans,
        sizeBytes,
        status,
      };
      const meta: IndexComparisonMeta = {};
      if (isUnique) {
        meta.nullsNotDistinct = nullsNotDistinct;
      }
      if (comparisonKeys !== undefined) {
        meta.comparisonKeys = comparisonKeys;
      }
      if (indexType !== undefined) {
        meta.signature = indexType;
        if (indexType !== "btree") {
          meta.allowPrefix = false;
        }
      }
      if (!isValid || isPartial || hasExpression) {
        meta.canReplace = false;
      }
      if (Object.keys(meta).length > 0) {
        metaByEntry.set(entry, meta);
      }
      return entry;
    });

    return finalizeReport(DBType.POSTGRES, entries, metaByEntry);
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
        SEQ_IN_INDEX AS seq_in_index,
        SUB_PART AS sub_part,
        INDEX_TYPE AS index_type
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
        if (r.scans !== null && r.scans !== undefined) {
          scanCounts.set(
            JSON.stringify([String(r.table_name), String(r.index_name)]),
            Number(r.scans),
          );
        }
      }
    } catch {
      // performance_schema may be disabled or inaccessible; fall back to scans: null
      hasPerfSchema = false;
    }

    const grouped = new Map<string, IndexHealthEntry>();
    const metaByEntry = new WeakMap<IndexHealthEntry, IndexComparisonMeta>();
    const hasUnrepresentedKeyPart = new Set<string>();
    for (const row of statRows) {
      const schemaName = row.schema_name ? String(row.schema_name) : undefined;
      const tableName = String(row.table_name);
      const indexName = String(row.index_name);
      const key = indexIdentityKey(schemaName, tableName, indexName);

      let entry = grouped.get(key);
      if (!entry) {
        const isPrimary = indexName === "PRIMARY";
        const isUnique = Number(row.non_unique) === 0;
        const indexType =
          typeof row.index_type === "string" && row.index_type.trim()
            ? row.index_type.trim().toLowerCase()
            : undefined;
        const measuredScans = hasPerfSchema
          ? scanCounts.get(JSON.stringify([tableName, indexName]))
          : undefined;
        const scans = measuredScans !== undefined ? measuredScans : null;
        const status = scans === 0 && !isPrimary && !isUnique ? "unused" : "healthy";

        entry = {
          schema: schemaName,
          tableOrCollection: tableName,
          indexName,
          columns: [],
          ...(indexType !== undefined ? { indexType } : {}),
          isUnique,
          isPrimary,
          scans,
          sizeBytes: null,
          status,
        };
        grouped.set(key, entry);
        metaByEntry.set(entry, {
          comparisonKeys: [],
          ...(indexType !== undefined
            ? { signature: indexType, ...(indexType !== "btree" ? { allowPrefix: false } : {}) }
            : {}),
        });
      }

      if (row.column_name) {
        const colName = String(row.column_name);
        entry.columns.push(colName);
        const subPart =
          row.sub_part !== null && row.sub_part !== undefined ? Number(row.sub_part) : null;
        const comparisonKey =
          subPart !== null && !Number.isNaN(subPart) ? `${colName}(${subPart})` : colName;
        metaByEntry.get(entry)?.comparisonKeys?.push(comparisonKey);
      } else {
        hasUnrepresentedKeyPart.add(key);
      }
    }

    for (const key of hasUnrepresentedKeyPart) {
      const entry = grouped.get(key);
      if (entry) {
        const meta = metaByEntry.get(entry);
        if (meta) {
          meta.comparisonKeys = [];
          meta.canReplace = false;
        }
      }
    }

    return finalizeReport(dbType, Array.from(grouped.values()), metaByEntry);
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
              `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
            )
            .all() as Array<{ name: string }>
        ).map((r) => r.name);

    const entries: IndexHealthEntry[] = [];
    const metaByEntry = new WeakMap<IndexHealthEntry, IndexComparisonMeta>();
    for (const tableName of tables) {
      const idxList = db.pragma(`index_list(${quoteSqliteIdent(tableName)})`) as Array<{
        name: string;
        unique: number;
        origin: string;
        partial?: number;
      }>;

      for (const idx of idxList) {
        const keyRows = (
          db.pragma(`index_xinfo(${quoteSqliteIdent(idx.name)})`) as Array<{
            seqno: number;
            cid: number;
            name: string | null;
            coll?: string;
            key?: number;
          }>
        )
          .filter((c) => c.key === undefined || c.key === 1)
          .sort((a, b) => a.seqno - b.seqno);

        const hasExpressionKey = keyRows.some((c) => c.cid < 0 || !c.name);
        const cols = keyRows
          .filter((c): c is typeof c & { name: string } => c.cid >= 0 && Boolean(c.name))
          .map((c) => c.name);
        const comparisonKeys = hasExpressionKey
          ? []
          : keyRows
              .filter((c): c is typeof c & { name: string } => c.cid >= 0 && Boolean(c.name))
              .map((c) => `${c.name}:${(c.coll || "BINARY").toUpperCase()}`);
        const isPartial = idx.partial === 1;

        const entry: IndexHealthEntry = {
          schema: "main",
          tableOrCollection: tableName,
          indexName: idx.name,
          columns: cols,
          isUnique: idx.unique === 1,
          isPrimary: idx.origin === "pk",
          isPartial,
          scans: null,
          sizeBytes: null,
          status: "healthy",
        };
        metaByEntry.set(entry, {
          comparisonKeys,
          ...(isPartial || hasExpressionKey ? { canReplace: false } : {}),
        });
        entries.push(entry);
      }
    }

    return finalizeReport(DBType.SQLITE, entries, metaByEntry);
  } finally {
    db.close();
  }
}

function parseDuckdbIndexColumns(expressions?: unknown, sql?: string): string[] {
  if (Array.isArray(expressions)) {
    const cols = expressions.map((c) => String(c).trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (cols.length > 0) return cols;
  } else if (typeof expressions === "string" && expressions.trim()) {
    const stripped = expressions.trim().replace(/^\[|\]$/g, "");
    const cols = stripped
      .split(",")
      .map((c) => c.trim().replace(/^"|"$/g, ""))
      .filter(Boolean);
    if (cols.length > 0) return cols;
  }

  if (!sql) return [];
  const match = sql.match(/\(([^)]+)\)\s*;?\s*$/);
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
    `SELECT schema_name, table_name, index_name, is_unique, is_primary, expressions, sql FROM duckdb_indexes()`,
  );

  const filtered = options?.tableOrCollection
    ? rows.filter((r) => r.table_name === options.tableOrCollection)
    : rows;

  const metaByEntry = new WeakMap<IndexHealthEntry, IndexComparisonMeta>();
  const entries: IndexHealthEntry[] = filtered.map((r) => {
    const entry: IndexHealthEntry = {
      schema: r.schema_name ? String(r.schema_name) : undefined,
      tableOrCollection: String(r.table_name),
      indexName: String(r.index_name),
      columns: parseDuckdbIndexColumns(r.expressions, r.sql),
      isUnique: Boolean(r.is_unique),
      isPrimary: Boolean(r.is_primary),
      scans: null,
      sizeBytes: null,
      status: "healthy",
    };
    metaByEntry.set(entry, { allowPrefix: false });
    return entry;
  });

  return finalizeReport(DBType.DUCKDB, entries, metaByEntry);
}

async function collectClickhouseIndexHealth(
  cfg: ClickHouseConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const client = getClickHouseClient(cfg);
  const dbName = cfg.database || "default";
  const res = await client.query({
    query: `
      SELECT database, table, name AS index_name, expr, type_full, granularity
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
    type_full?: string;
    granularity?: number | string;
  }>;

  const filtered = options?.tableOrCollection
    ? rows.filter((r) => r.table === options.tableOrCollection)
    : rows;

  const metaByEntry = new WeakMap<IndexHealthEntry, IndexComparisonMeta>();
  const entries: IndexHealthEntry[] = filtered.map((r) => {
    const entry: IndexHealthEntry = {
      schema: r.database,
      tableOrCollection: r.table,
      indexName: r.index_name,
      columns: r.expr ? [r.expr] : [],
      isUnique: false,
      isPrimary: false,
      scans: null,
      sizeBytes: null,
      status: "healthy",
    };
    const hasComparableMeta =
      Boolean(r.type_full) && r.granularity !== null && r.granularity !== undefined;
    metaByEntry.set(
      entry,
      hasComparableMeta
        ? {
            signature: JSON.stringify([String(r.type_full), Number(r.granularity)]),
            allowPrefix: false,
          }
        : {
            canReplace: false,
            allowPrefix: false,
          },
    );
    return entry;
  });

  return finalizeReport(DBType.CLICKHOUSE, entries, metaByEntry);
}

async function collectMongoIndexHealth(
  cfg: MongoConfig,
  options?: CollectIndexHealthOptions,
): Promise<IndexHealthReport> {
  const collectionNames = options?.tableOrCollection
    ? [options.tableOrCollection]
    : (await listCollections(cfg))
        .filter((c) => c.type === undefined || c.type === "collection")
        .map((c) => c.name);

  const entries: IndexHealthEntry[] = [];
  const metaByEntry = new WeakMap<IndexHealthEntry, IndexComparisonMeta>();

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
      const status =
        scans === 0 && !isPrimary && !isUnique && idx.name !== "_id_" ? "unused" : "healthy";

      const keyEntries = Object.entries(idx.key || {});
      const entry: IndexHealthEntry = {
        tableOrCollection: collection,
        indexName: idx.name,
        columns: keyEntries.map(([k]) => k),
        isUnique,
        isPrimary,
        scans,
        sizeBytes: typeof idx.sizeBytes === "number" ? idx.sizeBytes : null,
        status,
      };
      metaByEntry.set(entry, {
        comparisonKeys: keyEntries.map(([k, v]) => `${k}:${JSON.stringify(v)}`),
      });
      entries.push(entry);
    }
  }

  return finalizeReport(DBType.MONGODB, entries, metaByEntry);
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
