/**
 * Live Schema Introspector
 *
 * Shared helper that introspects a live SQL or MongoDB connection
 * and normalizes it into a CanonicalSchemaAST.
 */

import { DBType } from "../types";
import type { CanonicalSchemaAST } from "../types/schemaDiff";
import type { DatabaseService } from "./databaseService";
import type { QueryExecutor } from "./queryExecutor";
import { getConnector } from "./connectorRegistry";
import { mongoConnector, selectDb } from "../connectors/mongo";
import {
  normalizeLiveSqlSchemas,
  normalizeMongoIntrospection,
  type MongoIntrospectionInput,
} from "./schemaSnapshotNormalizer";

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function skipSqlTrivia(sql: string, start: number): number {
  let i = start;
  while (i < sql.length) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close === -1 ? sql.length : close + 2;
      continue;
    }
    break;
  }
  return i;
}

function skipSqlQuotedToken(sql: string, i: number): number | null {
  const ch = sql[i];
  if (ch === "'" || ch === '"' || ch === "`") {
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === "\\" && j + 1 < sql.length) {
        j += 2;
        continue;
      }
      if (sql[j] === ch) {
        if (sql[j + 1] === ch) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    return sql.length;
  }
  if (ch === "[") {
    const close = sql.indexOf("]", i + 1);
    return close === -1 ? sql.length : close + 1;
  }
  if (ch === "$") {
    const prevTail = i > 0 ? sql.slice(Math.max(0, i - 2), i) : "";
    if (i === 0 || !/[\p{L}\p{N}_$]$/u.test(prevTail)) {
      const match = sql.slice(i).match(/^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u);
      if (match) {
        const delim = match[0];
        const close = sql.indexOf(delim, i + delim.length);
        if (close !== -1) {
          return close + delim.length;
        }
      }
    }
  }
  return null;
}

/**
 * Normalize SQLite (`sqlite_master.sql`) and DuckDB full `CREATE VIEW ... AS <body>`
 * catalog DDL into consistent query body text at the introspector boundary, preserving
 * PostgreSQL and MySQL/MariaDB query bodies.
 */
export function extractViewBody(rawDefinition: string, dbType: DBType): string {
  const raw = String(rawDefinition ?? "");
  if (dbType === DBType.POSTGRES || dbType === DBType.MYSQL || dbType === DBType.MARIADB) {
    return raw;
  }

  let i = skipSqlTrivia(raw, 0);
  const readWord = (pos: number): { word: string; next: number } | null => {
    const p = skipSqlTrivia(raw, pos);
    const m = raw.slice(p).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!m) return null;
    return { word: m[0].toUpperCase(), next: p + m[0].length };
  };

  const first = readWord(i);
  if (!first || first.word !== "CREATE") {
    return raw.trim();
  }
  i = first.next;

  let seenView = false;
  while (i < raw.length) {
    const tok = readWord(i);
    if (!tok) break;
    i = tok.next;
    if (tok.word === "VIEW") {
      seenView = true;
      break;
    }
    if (
      tok.word === "OR" ||
      tok.word === "REPLACE" ||
      tok.word === "TEMP" ||
      tok.word === "TEMPORARY" ||
      tok.word === "RECURSIVE"
    ) {
      continue;
    }
    break;
  }

  if (!seenView) {
    return raw.trim();
  }

  let parenDepth = 0;
  while (i < raw.length) {
    i = skipSqlTrivia(raw, i);
    if (i >= raw.length) break;

    const quotedEnd = skipSqlQuotedToken(raw, i);
    if (quotedEnd !== null) {
      i = quotedEnd;
      continue;
    }

    const ch = raw[i];
    if (ch === "(") {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const m = raw.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      if (m) {
        const word = m[0].toUpperCase();
        i += m[0].length;
        if (parenDepth === 0 && word === "AS") {
          return raw.slice(i).trim().replace(/;\s*$/, "").trim();
        }
        continue;
      }
    }

    i++;
  }

  return raw.trim();
}

async function queryConnectorRows(
  connector: any,
  conn: unknown,
  sql: string,
): Promise<Array<Record<string, any>>> {
  if (typeof connector.streamQueryCancelable !== "function") {
    return [];
  }
  const rows: Array<Record<string, any>> = [];
  const runner = connector.streamQueryCancelable(
    conn,
    sql,
    1000,
    (batch: Array<Record<string, any>>) => {
      rows.push(...batch);
    },
  );
  await runner.promise;
  return rows;
}

async function introspectSchemaViews(
  connector: any,
  conn: unknown,
  dbType: DBType,
  schemaName: string,
  tablesInSchema: Array<{ name: string; type?: string }>,
): Promise<Array<{ name: string; definition: string }>> {
  const viewTables = tablesInSchema.filter((t) => String(t.type || "").toUpperCase() === "VIEW");
  if (typeof connector.streamQueryCancelable !== "function") {
    return viewTables.map((v) => ({ name: v.name, definition: "" }));
  }

  const escaped = escapeSqlLiteral(schemaName);
  let sql: string | null = null;
  switch (dbType) {
    case DBType.POSTGRES:
      sql = `SELECT viewname AS name, definition FROM pg_views WHERE schemaname = '${escaped}' ORDER BY viewname`;
      break;
    case DBType.MYSQL:
    case DBType.MARIADB:
      sql = `SELECT TABLE_NAME AS name, VIEW_DEFINITION AS definition FROM information_schema.VIEWS WHERE TABLE_SCHEMA = '${escaped}' ORDER BY TABLE_NAME`;
      break;
    case DBType.SQLITE:
      sql = `SELECT name, sql AS definition FROM sqlite_master WHERE type = 'view' AND name NOT LIKE 'sqlite_%' ORDER BY name`;
      break;
    case DBType.DUCKDB:
      sql = `SELECT view_name AS name, sql AS definition FROM duckdb_views() WHERE schema_name = '${escaped}' AND NOT internal ORDER BY view_name`;
      break;
    case DBType.CLICKHOUSE:
      sql = `SELECT name, create_table_query AS definition FROM system.tables WHERE database = '${escaped}' AND engine = 'View' ORDER BY name`;
      break;
    default:
      break;
  }

  if (!sql) {
    return viewTables.map((v) => ({ name: v.name, definition: "" }));
  }

  const rows = await queryConnectorRows(connector, conn, sql);
  const byName = new Map<string, string>();
  for (const row of rows) {
    const name = row.name ?? row.viewname ?? row.TABLE_NAME ?? row.view_name;
    if (!name) continue;
    const def = row.definition ?? row.VIEW_DEFINITION ?? row.sql ?? row.create_table_query ?? "";
    byName.set(String(name), extractViewBody(String(def ?? ""), dbType));
  }

  // Ensure any view reported by listTables is included even if system catalog omitted its body
  for (const v of viewTables) {
    if (!byName.has(v.name)) {
      byName.set(v.name, "");
    }
  }

  return Array.from(byName.entries()).map(([name, definition]) => ({ name, definition }));
}

function mapRawColumn(col: any) {
  return {
    name: col.name,
    type: col.type,
    nullable: !col.not_nullable,
    isPrimaryKey: col.is_primary_key === true,
    isForeignKey: col.is_foreign_key === true,
    defaultValue: col.default_value || null,
    isUnique: col.is_unique === true,
    isSerial: col.is_serial === true,
    checkConstraint: col.check_constraint || null,
    comment: col.comment || null,
    maxLength: col.max_length || null,
    ordinalPosition: col.ordinal_position || 0,
  };
}

/**
 * Introspect a live database connection and return its CanonicalSchemaAST.
 */
export async function introspectLiveCanonicalAST(
  dbService: DatabaseService,
  _queryExecutor: QueryExecutor,
  databaseId: string,
): Promise<CanonicalSchemaAST> {
  return dbService.withConnection(databaseId, async (conn, _db, dbType) => {
    if (dbType === DBType.MONGODB) {
      const db = selectDb(conn as any);
      const rawInfos = await db.listCollections({}, { nameOnly: false }).toArray();
      const collections: MongoIntrospectionInput[] = [];

      for (const info of rawInfos) {
        const name = info.name;
        if (!name || name.startsWith("system.")) continue;
        const type = info.type === "view" ? "view" : "collection";
        let indexes: MongoIntrospectionInput["indexes"] = [];
        if (type === "collection") {
          let idxRes;
          try {
            idxRes = await mongoConnector.listIndexes(conn as any, { collection: name });
          } catch (err: any) {
            throw Object.assign(
              new Error(
                `Failed to introspect indexes for MongoDB collection '${name}': ${err?.message || String(err)}`,
              ),
              { cause: err },
            );
          }
          indexes = idxRes.indexes.map((idx) => ({
            name: idx.name,
            key: idx.key,
            unique: idx.unique,
            sparse: idx.sparse,
            expireAfterSeconds: idx.expireAfterSeconds,
            partialFilterExpression: idx.partialFilterExpression ?? null,
          }));
        }
        const opts = (info as any).options || {};
        collections.push({
          name,
          type,
          indexes,
          validator: opts.validator ?? null,
          validationLevel: opts.validationLevel ?? null,
          validationAction: opts.validationAction ?? null,
        });
      }

      return normalizeMongoIntrospection(collections);
    }

    const connector = getConnector(dbType) as any;
    const schemas: Array<{ name: string }> = await connector.listSchemas(conn);

    const settledSchemas = await Promise.allSettled(
      schemas.map(async (schema) => {
        const tablesInSchema = await connector.listTables(conn, schema.name);
        const batchData = await connector.getSchemaMetadataBatch(conn, schema.name);
        const views = await introspectSchemaViews(
          connector,
          conn,
          dbType,
          schema.name,
          tablesInSchema,
        );

        const finalTables = tablesInSchema.map((table: any) => {
          const tableData = batchData.tables.get(table.name);
          if (
            dbType === DBType.CLICKHOUSE &&
            String(table.type || "").toUpperCase() !== "VIEW" &&
            (!tableData || tableData.columns.length === 0)
          ) {
            throw new Error(
              `Incomplete ClickHouse metadata for table '${schema.name}.${table.name}': missing column definitions`,
            );
          }
          const primaryKeys = tableData?.primaryKeys ?? [];
          const primaryKeyColumns = primaryKeys
            .map((pk: any) =>
              typeof pk === "string"
                ? pk
                : String(pk?.column_name ?? pk?.columnName ?? pk?.name ?? ""),
            )
            .filter(Boolean);
          return {
            name: table.name,
            type: table.type,
            columns: tableData?.columns.map(mapRawColumn) ?? [],
            primaryKeys,
            ...(primaryKeyColumns.length > 0 ? { primaryKeyColumns } : {}),
            foreignKeys: tableData?.foreignKeys ?? [],
            indexes: tableData?.indexes ?? [],
            uniqueConstraints: tableData?.uniqueConstraints ?? [],
            checkConstraints: tableData?.checkConstraints ?? [],
          };
        });

        const extra: Record<string, unknown> = {};
        if (batchData.enumTypes !== undefined) extra.enumTypes = batchData.enumTypes;
        if (batchData.sequences !== undefined) extra.sequences = batchData.sequences;
        if (batchData.enumColumns !== undefined) extra.enumColumns = batchData.enumColumns;
        if (batchData.autoIncrements !== undefined) extra.autoIncrements = batchData.autoIncrements;

        return { name: schema.name, tables: finalTables, views, ...extra };
      }),
    );

    const rejected = settledSchemas.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (rejected) {
      throw rejected.reason;
    }

    const finalSchemas = settledSchemas.map(
      (result) => (result as PromiseFulfilledResult<Record<string, unknown>>).value,
    );

    return normalizeLiveSqlSchemas({ schemas: finalSchemas }, dbType);
  });
}
