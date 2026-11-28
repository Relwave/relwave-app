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
    byName.set(String(name), String(def ?? ""));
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
            throw new Error(
              `Failed to introspect indexes for MongoDB collection '${name}': ${err?.message || String(err)}`,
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

    const finalSchemas = await Promise.all(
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
          return {
            name: table.name,
            type: table.type,
            columns: tableData?.columns.map(mapRawColumn) ?? [],
            primaryKeys: tableData?.primaryKeys ?? [],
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

    return normalizeLiveSqlSchemas({ schemas: finalSchemas }, dbType);
  });
}
