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

function skipSqlQuotedToken(sql: string, i: number, allowBackslashEscape = false): number | null {
  const ch = sql[i];
  if (ch === "'" || ch === '"' || ch === "`") {
    let j = i + 1;
    while (j < sql.length) {
      if (allowBackslashEscape && sql[j] === "\\" && j + 1 < sql.length) {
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

function unquoteViewColumnIdent(token: string, allowBackslashEscape: boolean): string {
  const trimmed = token.trim();
  if (!trimmed) return "";
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (
    trimmed.length >= 2 &&
    ((first === '"' && last === '"') ||
      (first === "`" && last === "`") ||
      (first === "'" && last === "'"))
  ) {
    let inner = trimmed.slice(1, -1).split(`${first}${first}`).join(first);
    if (allowBackslashEscape) {
      inner = inner.replace(/\\(.)/g, "$1");
    }
    return inner;
  }
  if (trimmed.length >= 2 && first === "[" && last === "]") {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseViewColumnList(inner: string, allowBackslashEscape: boolean): string[] | undefined {
  const columns: string[] = [];
  let i = 0;
  while (i < inner.length) {
    i = skipSqlTrivia(inner, i);
    if (i >= inner.length) break;

    if (inner[i] === ",") {
      i++;
      continue;
    }

    const quotedEnd = skipSqlQuotedToken(inner, i, allowBackslashEscape);
    if (quotedEnd !== null) {
      const colName = unquoteViewColumnIdent(inner.slice(i, quotedEnd), allowBackslashEscape);
      if (colName) columns.push(colName);
      i = quotedEnd;
    } else {
      const m = inner.slice(i).match(/^[\p{L}_][\p{L}\p{N}_\p{M}$]*/u);
      if (m) {
        columns.push(m[0]);
        i += m[0].length;
      }
    }

    // Advance to the next top-level comma (skipping optional ClickHouse types or trailing tokens)
    let nestedDepth = 0;
    while (i < inner.length) {
      i = skipSqlTrivia(inner, i);
      if (i >= inner.length) break;
      const qEnd = skipSqlQuotedToken(inner, i, allowBackslashEscape);
      if (qEnd !== null) {
        i = qEnd;
        continue;
      }
      const c = inner[i];
      if (c === "(") {
        nestedDepth++;
        i++;
        continue;
      }
      if (c === ")") {
        if (nestedDepth > 0) nestedDepth--;
        i++;
        continue;
      }
      if (c === "," && nestedDepth === 0) {
        i++;
        break;
      }
      i++;
    }
  }

  return columns.length > 0 ? columns : undefined;
}

export interface ExtractedViewMetadata {
  body: string;
  columns?: string[];
}

/**
 * Extract the query body and optional explicit column list from SQLite (`sqlite_master.sql`),
 * DuckDB, and ClickHouse `CREATE VIEW ... [(cols)] AS <body>` catalog DDL, preserving
 * PostgreSQL and MySQL/MariaDB query bodies.
 */
export function extractViewMetadata(rawDefinition: string, dbType: DBType): ExtractedViewMetadata {
  const raw = String(rawDefinition ?? "");
  if (dbType === DBType.POSTGRES || dbType === DBType.MYSQL || dbType === DBType.MARIADB) {
    return { body: raw };
  }

  const allowBackslashEscape = dbType === DBType.CLICKHOUSE;

  let i = skipSqlTrivia(raw, 0);
  const readWord = (pos: number): { word: string; next: number } | null => {
    const p = skipSqlTrivia(raw, pos);
    const m = raw.slice(p).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!m) return null;
    return { word: m[0].toUpperCase(), next: p + m[0].length };
  };

  const first = readWord(i);
  if (!first || first.word !== "CREATE") {
    return { body: raw.trim() };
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
    return { body: raw.trim() };
  }

  let parenDepth = 0;
  let colListStart: number | null = null;
  let colListEnd: number | null = null;
  while (i < raw.length) {
    i = skipSqlTrivia(raw, i);
    if (i >= raw.length) break;

    const quotedEnd = skipSqlQuotedToken(raw, i, allowBackslashEscape);
    if (quotedEnd !== null) {
      i = quotedEnd;
      continue;
    }

    const ch = raw[i];
    if (ch === "(") {
      if (parenDepth === 0 && colListStart === null) {
        colListStart = i + 1;
      }
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) {
        parenDepth--;
        if (parenDepth === 0 && colListStart !== null && colListEnd === null) {
          colListEnd = i;
        }
      }
      i++;
      continue;
    }

    if (/^[a-zA-Z_]|[\u0080-\u{10FFFF}]/u.test(ch)) {
      const m = raw
        .slice(i)
        .match(/^([a-zA-Z_]|[\u0080-\u{10FFFF}])([a-zA-Z0-9_$]|[\u0080-\u{10FFFF}])*/u);
      if (m) {
        const word = m[0].toUpperCase();
        i += m[0].length;
        if (parenDepth === 0 && word === "AS") {
          const body = raw.slice(i).trim().replace(/;\s*$/, "").trim();
          const columns =
            colListStart !== null && colListEnd !== null
              ? parseViewColumnList(raw.slice(colListStart, colListEnd), allowBackslashEscape)
              : undefined;
          return columns ? { body, columns } : { body };
        }
        continue;
      }
    }

    i++;
  }

  return { body: raw.trim() };
}

/**
 * Normalize SQLite (`sqlite_master.sql`) and DuckDB full `CREATE VIEW ... AS <body>`
 * catalog DDL into consistent query body text at the introspector boundary, preserving
 * PostgreSQL and MySQL/MariaDB query bodies.
 */
export function extractViewBody(rawDefinition: string, dbType: DBType): string {
  return extractViewMetadata(rawDefinition, dbType).body;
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
): Promise<Array<{ name: string; definition: string; columns?: string[] }>> {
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
  const byName = new Map<string, ExtractedViewMetadata>();
  for (const row of rows) {
    const name = row.name ?? row.viewname ?? row.TABLE_NAME ?? row.view_name;
    if (!name) continue;
    const def = row.definition ?? row.VIEW_DEFINITION ?? row.sql ?? row.create_table_query ?? "";
    byName.set(String(name), extractViewMetadata(String(def ?? ""), dbType));
  }

  // Ensure any view reported by listTables is included even if system catalog omitted its body
  for (const v of viewTables) {
    if (!byName.has(v.name)) {
      byName.set(v.name, { body: "" });
    }
  }

  return Array.from(byName.entries()).map(([name, meta]) => ({
    name,
    definition: meta.body,
    ...(meta.columns ? { columns: meta.columns } : {}),
  }));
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
        if (dbType === DBType.CLICKHOUSE) {
          if (
            batchData &&
            "indexMetadataError" in batchData &&
            batchData.indexMetadataError != null
          ) {
            const err = batchData.indexMetadataError;
            const msg = err instanceof Error ? err.message : String(err);
            throw Object.assign(
              new Error(`Incomplete ClickHouse index metadata for schema '${schema.name}': ${msg}`),
              { cause: err },
            );
          }
          if (
            batchData &&
            "primaryKeyMetadataError" in batchData &&
            batchData.primaryKeyMetadataError != null
          ) {
            const err = batchData.primaryKeyMetadataError;
            const msg = err instanceof Error ? err.message : String(err);
            throw Object.assign(
              new Error(
                `Incomplete ClickHouse primary key metadata for schema '${schema.name}': ${msg}`,
              ),
              { cause: err },
            );
          }
          const rawColErrors = batchData?.columnMetadataErrors;
          const colErrorEntries: Array<[string, unknown]> =
            rawColErrors instanceof Map
              ? Array.from(rawColErrors.entries())
              : Array.isArray(rawColErrors)
                ? rawColErrors.map((e: any, idx: number) => [
                    String(e?.table ?? e?.tableName ?? idx),
                    e?.error ?? e,
                  ])
                : rawColErrors && typeof rawColErrors === "object"
                  ? Object.entries(rawColErrors)
                  : [];
          if (colErrorEntries.length > 0) {
            const tableList = colErrorEntries.map(([tbl]) => tbl).join(", ");
            const firstErr = colErrorEntries[0][1];
            const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
            throw Object.assign(
              new Error(
                `Incomplete ClickHouse column metadata for schema '${schema.name}' (tables: ${tableList}): ${firstMsg}`,
              ),
              { cause: firstErr },
            );
          }
          if (
            batchData &&
            "columnMetadataError" in batchData &&
            batchData.columnMetadataError != null
          ) {
            const err = batchData.columnMetadataError;
            const msg = err instanceof Error ? err.message : String(err);
            throw Object.assign(
              new Error(
                `Incomplete ClickHouse column metadata for schema '${schema.name}': ${msg}`,
              ),
              { cause: err },
            );
          }
        }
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
          const primaryKeys =
            dbType === DBType.CLICKHOUSE && tableData?.reportedPrimaryKeys !== undefined
              ? tableData.reportedPrimaryKeys
              : (tableData?.primaryKeys ?? []);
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

    const rejections = settledSchemas.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    const rejected =
      (typeof dbService.isFatalConnectionError === "function"
        ? rejections.find((result) => dbService.isFatalConnectionError(result.reason))
        : undefined) ?? rejections[0];
    if (rejected) {
      throw rejected.reason;
    }

    const finalSchemas = settledSchemas.map(
      (result) => (result as PromiseFulfilledResult<Record<string, unknown>>).value,
    );

    return normalizeLiveSqlSchemas({ schemas: finalSchemas }, dbType);
  });
}
