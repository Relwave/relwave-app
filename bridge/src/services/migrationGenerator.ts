/**
 * Migration Generator Service
 *
 * Converts a SchemaDiffResult + source/target CanonicalSchemaASTs into either
 * a RelWave SQL migration file (-- +up / -- +down) or a MongoDB declarative
 * migration manifest (.mql.json).
 */

import type {
  CanonicalCheck,
  CanonicalCollection,
  CanonicalColumn,
  CanonicalDialect,
  CanonicalEnum,
  CanonicalForeignKey,
  CanonicalIndex,
  CanonicalMongoIndex,
  CanonicalSchemaAST,
  CanonicalTable,
  CanonicalView,
  SchemaDiffItem,
  SchemaDiffResult,
} from "../types/schemaDiff";
import type { MongoMigrationManifest, MongoMigrationStep } from "../types/mongoMigration";
import { generateMigrationVersion } from "../utils/migrationGenerator";

export interface GenerateMigrationOptions {
  name?: string;
  version?: string;
  acceptRenameIds?: string[];
  concurrentIndexes?: boolean;
}

export interface GeneratedMigrationResult {
  format: "sql" | "mql";
  filename: string;
  version: string;
  content: string;
  upSql?: string;
  downSql?: string;
  manifest?: MongoMigrationManifest;
  warnings: string[];
  hasDestructive: boolean;
}

/**
 * Safely slugifies a migration name to `[a-zA-Z0-9_-]+`, falling back to `"schema_diff"`.
 */
export function slugifyMigrationName(name?: string): string {
  if (!name) return "schema_diff";
  const slug = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "schema_diff";
}

function quoteIdent(name: string, dialect: CanonicalDialect): string {
  if (dialect === "mysql" || dialect === "mariadb" || dialect === "clickhouse") {
    return `\`${name.replace(/`/g, "``")}\``;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

function qualifyName(schema: string | undefined, name: string, dialect: CanonicalDialect): string {
  if (dialect === "sqlite" || !schema) {
    return quoteIdent(name, dialect);
  }
  return `${quoteIdent(schema, dialect)}.${quoteIdent(name, dialect)}`;
}

function buildColumnDefinition(col: CanonicalColumn, dialect: CanonicalDialect): string {
  let def = `${quoteIdent(col.name, dialect)} ${col.type}`;
  if (!col.nullable && dialect !== "clickhouse") {
    def += " NOT NULL";
  }
  if (col.defaultValue !== null && col.defaultValue !== undefined) {
    def += ` DEFAULT ${col.defaultValue}`;
  }
  if (col.isPrimaryKey && dialect !== "clickhouse") {
    def += " PRIMARY KEY";
  }
  if (col.isUnique && !col.isPrimaryKey && dialect !== "clickhouse") {
    def += " UNIQUE";
  }
  return def;
}

function buildCreateTableSql(
  schema: string | undefined,
  table: CanonicalTable,
  dialect: CanonicalDialect,
  overrideTableName?: string,
): string {
  const tableRef = qualifyName(schema, overrideTableName || table.name, dialect);
  const defs = table.columns.map((c) => `  ${buildColumnDefinition(c, dialect)}`);

  if (dialect !== "clickhouse") {
    for (const chk of table.checks || []) {
      defs.push(`  CONSTRAINT ${quoteIdent(chk.name, dialect)} CHECK (${chk.expression})`);
    }
    for (const fk of table.foreignKeys || []) {
      const targetRef = qualifyName(fk.referencedSchema || schema, fk.referencedTable, dialect);
      const srcCols = fk.columns.map((c) => quoteIdent(c, dialect)).join(", ");
      const tgtCols = fk.referencedColumns.map((c) => quoteIdent(c, dialect)).join(", ");
      const onDelete = fk.onDelete || "NO ACTION";
      const onUpdate = fk.onUpdate || "NO ACTION";
      defs.push(
        `  CONSTRAINT ${quoteIdent(fk.name, dialect)} FOREIGN KEY (${srcCols}) REFERENCES ${targetRef}(${tgtCols}) ON DELETE ${onDelete} ON UPDATE ${onUpdate}`,
      );
    }
    return `CREATE TABLE ${tableRef} (\n${defs.join(",\n")}\n);`;
  }

  const pkCols = table.columns
    .filter((c) => c.isPrimaryKey)
    .map((c) => quoteIdent(c.name, dialect));
  const orderClause = pkCols.length > 0 ? pkCols.join(", ") : "tuple()";
  return `CREATE TABLE ${tableRef} (\n${defs.join(",\n")}\n) ENGINE = MergeTree() ORDER BY (${orderClause});`;
}

function buildCreateIndexSql(
  schema: string | undefined,
  tableName: string,
  idx: CanonicalIndex,
  dialect: CanonicalDialect,
  concurrent?: boolean,
): string {
  const tableRef = qualifyName(schema, tableName, dialect);
  const cols = idx.columns.map((c) => quoteIdent(c, dialect)).join(", ");
  const uniqueStr = idx.unique ? "UNIQUE " : "";
  const concurrentStr = dialect === "postgresql" && concurrent ? "CONCURRENTLY " : "";
  const whereClause = idx.partial ? ` WHERE ${idx.partial}` : "";
  return `CREATE ${uniqueStr}INDEX ${concurrentStr}${quoteIdent(idx.name, dialect)} ON ${tableRef} (${cols})${whereClause};`;
}

function buildDropIndexSql(
  schema: string | undefined,
  tableName: string,
  indexName: string,
  dialect: CanonicalDialect,
  concurrent?: boolean,
): string {
  if (dialect === "mysql" || dialect === "mariadb") {
    return `DROP INDEX ${quoteIdent(indexName, dialect)} ON ${qualifyName(schema, tableName, dialect)};`;
  }
  const concurrentStr = dialect === "postgresql" && concurrent ? "CONCURRENTLY " : "";
  return `DROP INDEX ${concurrentStr}IF EXISTS ${qualifyName(schema, indexName, dialect)};`;
}

function buildAddFkSql(
  schema: string | undefined,
  tableName: string,
  fk: CanonicalForeignKey,
  dialect: CanonicalDialect,
): string {
  const tableRef = qualifyName(schema, tableName, dialect);
  const targetRef = qualifyName(fk.referencedSchema || schema, fk.referencedTable, dialect);
  const srcCols = fk.columns.map((c) => quoteIdent(c, dialect)).join(", ");
  const tgtCols = fk.referencedColumns.map((c) => quoteIdent(c, dialect)).join(", ");
  return `ALTER TABLE ${tableRef} ADD CONSTRAINT ${quoteIdent(fk.name, dialect)} FOREIGN KEY (${srcCols}) REFERENCES ${targetRef}(${tgtCols}) ON DELETE ${fk.onDelete || "NO ACTION"} ON UPDATE ${fk.onUpdate || "NO ACTION"};`;
}

function buildDropFkSql(
  schema: string | undefined,
  tableName: string,
  fkName: string,
  dialect: CanonicalDialect,
): string {
  const tableRef = qualifyName(schema, tableName, dialect);
  if (dialect === "mysql" || dialect === "mariadb") {
    return `ALTER TABLE ${tableRef} DROP FOREIGN KEY ${quoteIdent(fkName, dialect)};`;
  }
  return `ALTER TABLE ${tableRef} DROP CONSTRAINT IF EXISTS ${quoteIdent(fkName, dialect)};`;
}

function buildAddCheckSql(
  schema: string | undefined,
  tableName: string,
  chk: CanonicalCheck,
  dialect: CanonicalDialect,
): string {
  const tableRef = qualifyName(schema, tableName, dialect);
  return `ALTER TABLE ${tableRef} ADD CONSTRAINT ${quoteIdent(chk.name, dialect)} CHECK (${chk.expression});`;
}

function buildDropCheckSql(
  schema: string | undefined,
  tableName: string,
  chkName: string,
  dialect: CanonicalDialect,
): string {
  const tableRef = qualifyName(schema, tableName, dialect);
  if (dialect === "mysql" || dialect === "mariadb") {
    return `ALTER TABLE ${tableRef} DROP CHECK ${quoteIdent(chkName, dialect)};`;
  }
  return `ALTER TABLE ${tableRef} DROP CONSTRAINT IF EXISTS ${quoteIdent(chkName, dialect)};`;
}

function findTableInAst(
  ast: CanonicalSchemaAST,
  schemaName: string | undefined,
  tableName: string,
): CanonicalTable | undefined {
  const schema = ast.schemas.find((s) => (schemaName ? s.name === schemaName : true));
  return schema?.tables.find((t) => t.name === tableName);
}

/**
 * Emits the SQLite 12-step table rebuild sequence to transform `fromTable` into `toTable`.
 */
function buildSqliteRebuildSql(
  schema: string | undefined,
  fromTable: CanonicalTable,
  toTable: CanonicalTable,
  columnRenames: Map<string, string> = new Map(),
): string {
  const tempName = `__relwave_new_${toTable.name}`;
  const tempRef = quoteIdent(tempName, "sqlite");
  const origRef = quoteIdent(toTable.name, "sqlite");
  const fromCols = new Set(fromTable.columns.map((c) => c.name));

  const targetColIdents: string[] = [];
  const sourceColIdents: string[] = [];
  for (const col of toTable.columns) {
    const mappedOld = columnRenames.get(col.name);
    if (mappedOld && fromCols.has(mappedOld)) {
      targetColIdents.push(quoteIdent(col.name, "sqlite"));
      sourceColIdents.push(quoteIdent(mappedOld, "sqlite"));
    } else if (fromCols.has(col.name)) {
      targetColIdents.push(quoteIdent(col.name, "sqlite"));
      sourceColIdents.push(quoteIdent(col.name, "sqlite"));
    }
  }

  const lines: string[] = [
    "PRAGMA foreign_keys=OFF;",
    "BEGIN;",
    buildCreateTableSql(schema, toTable, "sqlite", tempName),
  ];

  if (targetColIdents.length > 0) {
    lines.push(
      `INSERT INTO ${tempRef} (${targetColIdents.join(", ")}) SELECT ${sourceColIdents.join(", ")} FROM ${quoteIdent(fromTable.name, "sqlite")};`,
    );
  }

  lines.push(`DROP TABLE ${quoteIdent(fromTable.name, "sqlite")};`);
  lines.push(`ALTER TABLE ${tempRef} RENAME TO ${origRef};`);

  for (const idx of toTable.indexes || []) {
    lines.push(buildCreateIndexSql(schema, toTable.name, idx, "sqlite"));
  }

  lines.push("PRAGMA foreign_key_check;");
  lines.push("COMMIT;");
  lines.push("PRAGMA foreign_keys=ON;");
  return lines.join("\n");
}

function buildColumnModifyStatements(
  tableRef: string,
  before: CanonicalColumn,
  after: CanonicalColumn,
  dialect: CanonicalDialect,
): string[] {
  const colIdent = quoteIdent(after.name, dialect);
  if (dialect === "postgresql" || dialect === "duckdb") {
    const stmts: string[] = [];
    if (before.type !== after.type) {
      stmts.push(`ALTER TABLE ${tableRef} ALTER COLUMN ${colIdent} TYPE ${after.type};`);
    }
    if (before.nullable !== after.nullable) {
      stmts.push(
        `ALTER TABLE ${tableRef} ALTER COLUMN ${colIdent} ${after.nullable ? "DROP NOT NULL" : "SET NOT NULL"};`,
      );
    }
    if (before.defaultValue !== after.defaultValue) {
      if (after.defaultValue !== null && after.defaultValue !== undefined) {
        stmts.push(
          `ALTER TABLE ${tableRef} ALTER COLUMN ${colIdent} SET DEFAULT ${after.defaultValue};`,
        );
      } else {
        stmts.push(`ALTER TABLE ${tableRef} ALTER COLUMN ${colIdent} DROP DEFAULT;`);
      }
    }
    return stmts;
  }

  if (dialect === "clickhouse") {
    const defClause =
      after.defaultValue !== null && after.defaultValue !== undefined
        ? ` DEFAULT ${after.defaultValue}`
        : "";
    return [`ALTER TABLE ${tableRef} MODIFY COLUMN ${colIdent} ${after.type}${defClause};`];
  }

  // MySQL / MariaDB
  const nullClause = after.nullable ? " NULL" : " NOT NULL";
  const defClause =
    after.defaultValue !== null && after.defaultValue !== undefined
      ? ` DEFAULT ${after.defaultValue}`
      : "";
  return [
    `ALTER TABLE ${tableRef} MODIFY COLUMN ${colIdent} ${after.type}${nullClause}${defClause};`,
  ];
}

function collectAcceptedRenamePairs(
  items: SchemaDiffItem[],
  acceptIds: Set<string>,
): {
  consumedIds: Set<string>;
  tableRenames: Array<{ drop: SchemaDiffItem; add: SchemaDiffItem }>;
  columnRenames: Array<{ drop: SchemaDiffItem; add: SchemaDiffItem }>;
} {
  const consumedIds = new Set<string>();
  const tableRenames: Array<{ drop: SchemaDiffItem; add: SchemaDiffItem }> = [];
  const columnRenames: Array<{ drop: SchemaDiffItem; add: SchemaDiffItem }> = [];

  for (const item of items) {
    if (!item.renameCandidate || consumedIds.has(item.id)) continue;

    if (item.type === "TABLE_DROPPED" || item.type === "TABLE_ADDED") {
      const isDrop = item.type === "TABLE_DROPPED";
      const peerType = isDrop ? "TABLE_ADDED" : "TABLE_DROPPED";
      const peer = items.find(
        (other) =>
          other.type === peerType &&
          (other.schema || "") === (item.schema || "") &&
          other.tableOrCollection === item.renameCandidate &&
          other.renameCandidate === item.tableOrCollection,
      );
      if (peer && (acceptIds.has(item.id) || acceptIds.has(peer.id))) {
        consumedIds.add(item.id);
        consumedIds.add(peer.id);
        tableRenames.push(isDrop ? { drop: item, add: peer } : { drop: peer, add: item });
      }
    } else if (item.type === "COLUMN_DROPPED" || item.type === "COLUMN_ADDED") {
      const isDrop = item.type === "COLUMN_DROPPED";
      const peerType = isDrop ? "COLUMN_ADDED" : "COLUMN_DROPPED";
      const peer = items.find(
        (other) =>
          other.type === peerType &&
          (other.schema || "") === (item.schema || "") &&
          other.tableOrCollection === item.tableOrCollection &&
          other.objectName === item.renameCandidate &&
          other.renameCandidate === item.objectName,
      );
      if (peer && (acceptIds.has(item.id) || acceptIds.has(peer.id))) {
        consumedIds.add(item.id);
        consumedIds.add(peer.id);
        columnRenames.push(isDrop ? { drop: item, add: peer } : { drop: peer, add: item });
      }
    }
  }

  return { consumedIds, tableRenames, columnRenames };
}

const SQLITE_REBUILD_TRIGGER_TYPES = new Set([
  "COLUMN_MODIFIED",
  "COLUMN_DROPPED",
  "FK_ADDED",
  "FK_DROPPED",
  "FK_MODIFIED",
  "CHECK_ADDED",
  "CHECK_DROPPED",
  "CHECK_MODIFIED",
]);

function generateSqlMigration(
  diff: SchemaDiffResult,
  sourceAst: CanonicalSchemaAST,
  targetAst: CanonicalSchemaAST,
  dialect: CanonicalDialect,
  version: string,
  slug: string,
  options: GenerateMigrationOptions,
): GeneratedMigrationResult {
  const acceptIds = new Set(options.acceptRenameIds || []);
  const concurrent = Boolean(options.concurrentIndexes);
  const warnings: string[] = [];
  let hasDestructive = false;

  const upStmts: string[] = [];
  const downStmts: string[] = [];

  const pushDestructive = (item: SchemaDiffItem, upSql: string, downSql?: string) => {
    hasDestructive = true;
    warnings.push(item.details);
    upStmts.push(`-- WARNING: Destructive operation: ${item.details}\n${upSql}`);
    if (downSql) downStmts.push(downSql);
  };

  const { consumedIds, tableRenames, columnRenames } = collectAcceptedRenamePairs(
    diff.items,
    acceptIds,
  );

  // Table renames
  for (const { drop, add } of tableRenames) {
    const oldRef = qualifyName(drop.schema, drop.tableOrCollection, dialect);
    const newRef = qualifyName(add.schema, add.tableOrCollection, dialect);
    if (dialect === "mysql" || dialect === "mariadb" || dialect === "clickhouse") {
      upStmts.push(`RENAME TABLE ${oldRef} TO ${newRef};`);
      downStmts.push(`RENAME TABLE ${newRef} TO ${oldRef};`);
    } else {
      upStmts.push(
        `ALTER TABLE ${oldRef} RENAME TO ${quoteIdent(add.tableOrCollection, dialect)};`,
      );
      downStmts.push(
        `ALTER TABLE ${newRef} RENAME TO ${quoteIdent(drop.tableOrCollection, dialect)};`,
      );
    }
  }

  // SQLite: group table-rebuild triggers by table
  const sqliteRebuildTables = new Set<string>();
  if (dialect === "sqlite") {
    for (const item of diff.items) {
      if (consumedIds.has(item.id)) continue;
      if (SQLITE_REBUILD_TRIGGER_TYPES.has(item.type)) {
        sqliteRebuildTables.add(`${item.schema || ""}:${item.tableOrCollection}`);
      }
    }

    for (const key of sqliteRebuildTables) {
      const [schema, tableName] = key.split(":");
      const srcTable = findTableInAst(sourceAst, schema || undefined, tableName);
      const tgtTable = findTableInAst(targetAst, schema || undefined, tableName);
      if (!srcTable || !tgtTable) continue;

      const tableItems = diff.items.filter(
        (i) =>
          !consumedIds.has(i.id) &&
          (i.schema || "") === schema &&
          i.tableOrCollection === tableName &&
          (SQLITE_REBUILD_TRIGGER_TYPES.has(i.type) ||
            i.type === "COLUMN_ADDED" ||
            i.type === "INDEX_ADDED" ||
            i.type === "INDEX_DROPPED" ||
            i.type === "INDEX_MODIFIED"),
      );

      const renameMapUp = new Map<string, string>();
      const renameMapDown = new Map<string, string>();
      for (const pair of columnRenames) {
        if ((pair.drop.schema || "") === schema && pair.drop.tableOrCollection === tableName) {
          const oldCol = pair.drop.objectName!;
          const newCol = pair.add.objectName!;
          renameMapUp.set(newCol, oldCol);
          renameMapDown.set(oldCol, newCol);
        }
      }

      const destructiveItems = tableItems.filter((i) => i.severity === "destructive");
      const upRebuild = buildSqliteRebuildSql(schema || undefined, srcTable, tgtTable, renameMapUp);
      const downRebuild = buildSqliteRebuildSql(
        schema || undefined,
        tgtTable,
        srcTable,
        renameMapDown,
      );

      if (destructiveItems.length > 0) {
        hasDestructive = true;
        const details = destructiveItems.map((d) => d.details).join("; ");
        warnings.push(...destructiveItems.map((d) => d.details));
        upStmts.push(`-- WARNING: Destructive operation: ${details}\n${upRebuild}`);
      } else {
        upStmts.push(upRebuild);
      }
      downStmts.push(downRebuild);

      for (const i of tableItems) {
        consumedIds.add(i.id);
      }
    }
  }

  // Remaining column renames (non-rebuilt tables)
  for (const { drop, add } of columnRenames) {
    const key = `${drop.schema || ""}:${drop.tableOrCollection}`;
    if (sqliteRebuildTables.has(key)) continue;
    const tableRef = qualifyName(drop.schema, drop.tableOrCollection, dialect);
    const oldCol = quoteIdent(drop.objectName!, dialect);
    const newCol = quoteIdent(add.objectName!, dialect);
    upStmts.push(`ALTER TABLE ${tableRef} RENAME COLUMN ${oldCol} TO ${newCol};`);
    downStmts.push(`ALTER TABLE ${tableRef} RENAME COLUMN ${newCol} TO ${oldCol};`);
  }

  for (const item of diff.items) {
    if (consumedIds.has(item.id)) continue;

    switch (item.type) {
      case "SCHEMA_ADDED": {
        const schemaIdent = quoteIdent(item.tableOrCollection, dialect);
        if (dialect === "sqlite") break;
        if (dialect === "mysql" || dialect === "mariadb") {
          upStmts.push(`CREATE DATABASE IF NOT EXISTS ${schemaIdent};`);
          downStmts.push(`DROP DATABASE IF EXISTS ${schemaIdent};`);
        } else {
          upStmts.push(`CREATE SCHEMA IF NOT EXISTS ${schemaIdent};`);
          downStmts.push(`DROP SCHEMA IF EXISTS ${schemaIdent} CASCADE;`);
        }
        break;
      }
      case "SCHEMA_DROPPED": {
        const schemaIdent = quoteIdent(item.tableOrCollection, dialect);
        if (dialect === "sqlite") break;
        const dropSql =
          dialect === "mysql" || dialect === "mariadb" || dialect === "clickhouse"
            ? `DROP DATABASE IF EXISTS ${schemaIdent};`
            : `DROP SCHEMA IF EXISTS ${schemaIdent} CASCADE;`;
        pushDestructive(
          item,
          dropSql,
          `-- WARNING: Cannot automatically reverse DROP SCHEMA ${item.tableOrCollection}.`,
        );
        break;
      }
      case "ENUM_ADDED": {
        if (dialect !== "postgresql") break;
        const after = item.after as CanonicalEnum;
        const enumRef = qualifyName(item.schema, after.name, dialect);
        const vals = after.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
        upStmts.push(`CREATE TYPE ${enumRef} AS ENUM (${vals});`);
        downStmts.push(`DROP TYPE IF EXISTS ${enumRef};`);
        break;
      }
      case "ENUM_DROPPED": {
        if (dialect !== "postgresql") break;
        const before = item.before as CanonicalEnum | undefined;
        const enumRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        upStmts.push(`DROP TYPE IF EXISTS ${enumRef};`);
        if (before) {
          const vals = before.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
          downStmts.push(`CREATE TYPE ${enumRef} AS ENUM (${vals});`);
        }
        break;
      }
      case "ENUM_MODIFIED": {
        if (dialect !== "postgresql") break;
        const before = item.before as CanonicalEnum;
        const after = item.after as CanonicalEnum;
        const enumRef = qualifyName(item.schema, after.name, dialect);
        const beforeSet = new Set(before.values);
        for (const val of after.values) {
          if (!beforeSet.has(val)) {
            upStmts.push(
              `ALTER TYPE ${enumRef} ADD VALUE IF NOT EXISTS '${val.replace(/'/g, "''")}';`,
            );
          }
        }
        const removed = before.values.filter((v) => !after.values.includes(v));
        if (removed.length > 0) {
          const msg = `PostgreSQL does not support removing enum values (${removed.join(", ")}) from ${after.name}`;
          warnings.push(msg);
          upStmts.push(`-- WARNING: ${msg}`);
        }
        downStmts.push(
          `-- WARNING: PostgreSQL enum value additions cannot be automatically reversed for ${after.name}.`,
        );
        break;
      }
      case "TABLE_ADDED": {
        const table = item.after as CanonicalTable;
        const tableRef = qualifyName(item.schema, table.name, dialect);
        const createSql = buildCreateTableSql(item.schema, table, dialect);
        const indexSqls = (table.indexes || []).map((idx) =>
          buildCreateIndexSql(item.schema, table.name, idx, dialect, false),
        );
        upStmts.push([createSql, ...indexSqls].join("\n"));
        downStmts.push(`DROP TABLE IF EXISTS ${tableRef};`);
        break;
      }
      case "TABLE_DROPPED": {
        const tableRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        const before = item.before as CanonicalTable | undefined;
        const downSql = before
          ? [
              buildCreateTableSql(item.schema, before, dialect),
              ...(before.indexes || []).map((idx) =>
                buildCreateIndexSql(item.schema, before.name, idx, dialect, false),
              ),
            ].join("\n")
          : `-- WARNING: Cannot automatically reverse DROP TABLE ${item.tableOrCollection}.`;
        pushDestructive(item, `DROP TABLE IF EXISTS ${tableRef};`, downSql);
        break;
      }
      case "COLUMN_ADDED": {
        const after = item.after as CanonicalColumn;
        const tableRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        upStmts.push(
          `ALTER TABLE ${tableRef} ADD COLUMN ${buildColumnDefinition(after, dialect)};`,
        );
        downStmts.push(`ALTER TABLE ${tableRef} DROP COLUMN ${quoteIdent(after.name, dialect)};`);
        break;
      }
      case "COLUMN_DROPPED": {
        const before = item.before as CanonicalColumn | undefined;
        const tableRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        const colName = item.objectName || before?.name || "";
        const downSql = before
          ? `ALTER TABLE ${tableRef} ADD COLUMN ${buildColumnDefinition(before, dialect)};`
          : `-- WARNING: Cannot automatically reverse DROP COLUMN ${colName}.`;
        pushDestructive(
          item,
          `ALTER TABLE ${tableRef} DROP COLUMN ${quoteIdent(colName, dialect)};`,
          downSql,
        );
        break;
      }
      case "COLUMN_MODIFIED": {
        const before = item.before as CanonicalColumn;
        const after = item.after as CanonicalColumn;
        const tableRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        const upSql = buildColumnModifyStatements(tableRef, before, after, dialect).join("\n");
        const downSql = buildColumnModifyStatements(tableRef, after, before, dialect).join("\n");
        if (item.severity === "destructive") {
          pushDestructive(item, upSql, downSql);
        } else {
          if (upSql) upStmts.push(upSql);
          if (downSql) downStmts.push(downSql);
        }
        break;
      }
      case "INDEX_ADDED": {
        const after = item.after as CanonicalIndex;
        upStmts.push(
          buildCreateIndexSql(item.schema, item.tableOrCollection, after, dialect, concurrent),
        );
        downStmts.push(
          buildDropIndexSql(item.schema, item.tableOrCollection, after.name, dialect, concurrent),
        );
        break;
      }
      case "INDEX_DROPPED": {
        const before = item.before as CanonicalIndex | undefined;
        const idxName = item.objectName || before?.name || "";
        upStmts.push(
          buildDropIndexSql(item.schema, item.tableOrCollection, idxName, dialect, concurrent),
        );
        if (before) {
          downStmts.push(
            buildCreateIndexSql(item.schema, item.tableOrCollection, before, dialect, concurrent),
          );
        }
        break;
      }
      case "INDEX_MODIFIED": {
        const before = item.before as CanonicalIndex;
        const after = item.after as CanonicalIndex;
        upStmts.push(
          [
            buildDropIndexSql(
              item.schema,
              item.tableOrCollection,
              before.name,
              dialect,
              concurrent,
            ),
            buildCreateIndexSql(item.schema, item.tableOrCollection, after, dialect, concurrent),
          ].join("\n"),
        );
        downStmts.push(
          [
            buildDropIndexSql(item.schema, item.tableOrCollection, after.name, dialect, concurrent),
            buildCreateIndexSql(item.schema, item.tableOrCollection, before, dialect, concurrent),
          ].join("\n"),
        );
        break;
      }
      case "FK_ADDED": {
        const after = item.after as CanonicalForeignKey;
        upStmts.push(buildAddFkSql(item.schema, item.tableOrCollection, after, dialect));
        downStmts.push(buildDropFkSql(item.schema, item.tableOrCollection, after.name, dialect));
        break;
      }
      case "FK_DROPPED": {
        const before = item.before as CanonicalForeignKey | undefined;
        const fkName = item.objectName || before?.name || "";
        upStmts.push(buildDropFkSql(item.schema, item.tableOrCollection, fkName, dialect));
        if (before) {
          downStmts.push(buildAddFkSql(item.schema, item.tableOrCollection, before, dialect));
        }
        break;
      }
      case "FK_MODIFIED": {
        const before = item.before as CanonicalForeignKey;
        const after = item.after as CanonicalForeignKey;
        upStmts.push(
          [
            buildDropFkSql(item.schema, item.tableOrCollection, before.name, dialect),
            buildAddFkSql(item.schema, item.tableOrCollection, after, dialect),
          ].join("\n"),
        );
        downStmts.push(
          [
            buildDropFkSql(item.schema, item.tableOrCollection, after.name, dialect),
            buildAddFkSql(item.schema, item.tableOrCollection, before, dialect),
          ].join("\n"),
        );
        break;
      }
      case "CHECK_ADDED": {
        const after = item.after as CanonicalCheck;
        upStmts.push(buildAddCheckSql(item.schema, item.tableOrCollection, after, dialect));
        downStmts.push(buildDropCheckSql(item.schema, item.tableOrCollection, after.name, dialect));
        break;
      }
      case "CHECK_DROPPED": {
        const before = item.before as CanonicalCheck | undefined;
        const chkName = item.objectName || before?.name || "";
        upStmts.push(buildDropCheckSql(item.schema, item.tableOrCollection, chkName, dialect));
        if (before) {
          downStmts.push(buildAddCheckSql(item.schema, item.tableOrCollection, before, dialect));
        }
        break;
      }
      case "CHECK_MODIFIED": {
        const before = item.before as CanonicalCheck;
        const after = item.after as CanonicalCheck;
        upStmts.push(
          [
            buildDropCheckSql(item.schema, item.tableOrCollection, before.name, dialect),
            buildAddCheckSql(item.schema, item.tableOrCollection, after, dialect),
          ].join("\n"),
        );
        downStmts.push(
          [
            buildDropCheckSql(item.schema, item.tableOrCollection, after.name, dialect),
            buildAddCheckSql(item.schema, item.tableOrCollection, before, dialect),
          ].join("\n"),
        );
        break;
      }
      case "VIEW_ADDED": {
        const after = item.after as CanonicalView;
        const viewRef = qualifyName(item.schema, after.name, dialect);
        upStmts.push(`CREATE VIEW ${viewRef} AS ${after.definition};`);
        downStmts.push(`DROP VIEW IF EXISTS ${viewRef};`);
        break;
      }
      case "VIEW_DROPPED": {
        const before = item.before as CanonicalView | undefined;
        const viewRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        upStmts.push(`DROP VIEW IF EXISTS ${viewRef};`);
        if (before) {
          downStmts.push(`CREATE VIEW ${viewRef} AS ${before.definition};`);
        }
        break;
      }
      case "VIEW_MODIFIED": {
        const before = item.before as CanonicalView;
        const after = item.after as CanonicalView;
        const viewRef = qualifyName(item.schema, after.name, dialect);
        if (dialect === "sqlite") {
          upStmts.push(
            `DROP VIEW IF EXISTS ${viewRef};\nCREATE VIEW ${viewRef} AS ${after.definition};`,
          );
          downStmts.push(
            `DROP VIEW IF EXISTS ${viewRef};\nCREATE VIEW ${viewRef} AS ${before.definition};`,
          );
        } else {
          upStmts.push(`CREATE OR REPLACE VIEW ${viewRef} AS ${after.definition};`);
          downStmts.push(`CREATE OR REPLACE VIEW ${viewRef} AS ${before.definition};`);
        }
        break;
      }
    }
  }

  const filename = `${version}_${slug}.sql`;
  const upSql = upStmts.length > 0 ? upStmts.join("\n\n") : "-- No changes detected";
  const downSql =
    downStmts.length > 0 ? [...downStmts].reverse().join("\n\n") : "-- No rollback statements";
  const content = `-- ${filename}\n\n-- +up\n${upSql}\n\n-- +down\n${downSql}\n`;

  return {
    format: "sql",
    filename,
    version,
    content,
    upSql,
    downSql,
    warnings,
    hasDestructive,
  };
}

function toMongoCreateIndexStep(collection: string, idx: CanonicalMongoIndex): MongoMigrationStep {
  return {
    type: "createIndex",
    collection,
    key: idx.key as Record<string, 1 | -1 | "text" | "2dsphere" | "hashed">,
    options: {
      name: idx.name,
      unique: idx.unique,
      sparse: idx.sparse,
      ...(idx.expireAfterSeconds !== undefined
        ? { expireAfterSeconds: idx.expireAfterSeconds }
        : {}),
      ...(idx.partialFilterExpression
        ? { partialFilterExpression: idx.partialFilterExpression }
        : {}),
    },
  };
}

function generateMongoMigration(
  diff: SchemaDiffResult,
  version: string,
  slug: string,
): GeneratedMigrationResult {
  const up: MongoMigrationStep[] = [];
  const down: MongoMigrationStep[] = [];
  const warnings: string[] = [];
  let hasDestructive = false;
  let allowIrreversible = false;

  for (const item of diff.items) {
    const coll = item.tableOrCollection;

    switch (item.type) {
      case "COLLECTION_ADDED": {
        const after = item.after as CanonicalCollection;
        const options: Record<string, unknown> = {};
        if (after.validator) options.validator = after.validator;
        if (after.validationLevel) options.validationLevel = after.validationLevel;
        if (after.validationAction) options.validationAction = after.validationAction;

        up.push({
          type: "createCollection",
          collection: coll,
          ...(Object.keys(options).length > 0 ? { options: options as any } : {}),
        });
        for (const idx of after.indexes || []) {
          if (idx.name === "_id_") continue;
          up.push(toMongoCreateIndexStep(coll, idx));
        }
        down.push({ type: "dropCollection", collection: coll });
        break;
      }
      case "COLLECTION_DROPPED": {
        hasDestructive = true;
        allowIrreversible = true;
        warnings.push(`Destructive operation: ${item.details}`);
        up.push({ type: "dropCollection", collection: coll });
        const before = item.before as CanonicalCollection | undefined;
        if (before) {
          down.push({ type: "createCollection", collection: coll });
        }
        break;
      }
      case "MONGO_INDEX_ADDED": {
        const after = item.after as CanonicalMongoIndex;
        up.push(toMongoCreateIndexStep(coll, after));
        down.push({ type: "dropIndex", collection: coll, indexName: after.name });
        break;
      }
      case "MONGO_INDEX_DROPPED": {
        const before = item.before as CanonicalMongoIndex | undefined;
        const indexName = item.objectName || before?.name || "";
        warnings.push(`Dropping index '${indexName}' on collection '${coll}'`);
        up.push({ type: "dropIndex", collection: coll, indexName });
        if (before) {
          down.push(toMongoCreateIndexStep(coll, before));
        }
        break;
      }
      case "MONGO_INDEX_MODIFIED": {
        const before = item.before as CanonicalMongoIndex;
        const after = item.after as CanonicalMongoIndex;
        warnings.push(
          `Modifying index '${after.name}' on collection '${coll}' will drop and recreate it`,
        );
        up.push({ type: "dropIndex", collection: coll, indexName: before.name });
        up.push(toMongoCreateIndexStep(coll, after));
        down.push({ type: "dropIndex", collection: coll, indexName: after.name });
        down.push(toMongoCreateIndexStep(coll, before));
        break;
      }
      case "VALIDATOR_ADDED": {
        const after = item.after as {
          validator: Record<string, unknown>;
          validationLevel?: string | null;
          validationAction?: string | null;
        };
        up.push({
          type: "setValidator",
          collection: coll,
          validator: after.validator,
          ...(after.validationLevel ? { validationLevel: after.validationLevel as any } : {}),
          ...(after.validationAction ? { validationAction: after.validationAction as any } : {}),
        });
        down.push({ type: "setValidator", collection: coll, validator: {} });
        break;
      }
      case "VALIDATOR_DROPPED": {
        const before = item.before as {
          validator: Record<string, unknown>;
          validationLevel?: string | null;
          validationAction?: string | null;
        };
        warnings.push(`Dropping schema validator on collection '${coll}'`);
        up.push({ type: "setValidator", collection: coll, validator: {} });
        if (before?.validator) {
          down.push({
            type: "setValidator",
            collection: coll,
            validator: before.validator,
            ...(before.validationLevel ? { validationLevel: before.validationLevel as any } : {}),
            ...(before.validationAction
              ? { validationAction: before.validationAction as any }
              : {}),
          });
        }
        break;
      }
      case "VALIDATOR_MODIFIED": {
        const before = item.before as {
          validator: Record<string, unknown>;
          validationLevel?: string | null;
          validationAction?: string | null;
        };
        const after = item.after as {
          validator: Record<string, unknown>;
          validationLevel?: string | null;
          validationAction?: string | null;
        };
        up.push({
          type: "setValidator",
          collection: coll,
          validator: after.validator || {},
          ...(after.validationLevel ? { validationLevel: after.validationLevel as any } : {}),
          ...(after.validationAction ? { validationAction: after.validationAction as any } : {}),
        });
        down.push({
          type: "setValidator",
          collection: coll,
          validator: before.validator || {},
          ...(before.validationLevel ? { validationLevel: before.validationLevel as any } : {}),
          ...(before.validationAction ? { validationAction: before.validationAction as any } : {}),
        });
        break;
      }
    }
  }

  const manifest: MongoMigrationManifest = {
    version,
    id: `${version}_${slug}`,
    name: slug,
    description: `Generated from schema diff (${diff.sourceLabel} -> ${diff.targetLabel})`,
    ...(allowIrreversible ? { allowIrreversible: true } : {}),
    up,
    down: [...down].reverse(),
  };

  const filename = `${version}_${slug}.mql.json`;
  const content = JSON.stringify(manifest, null, 2);

  return {
    format: "mql",
    filename,
    version,
    content,
    manifest,
    warnings,
    hasDestructive,
  };
}

/**
 * Generate a SQL or MongoDB migration artifact from a SchemaDiffResult and its
 * source/target CanonicalSchemaASTs.
 */
export function generateMigrationFromDiff(
  diff: SchemaDiffResult,
  sourceAst: CanonicalSchemaAST,
  targetAst: CanonicalSchemaAST,
  options: GenerateMigrationOptions = {},
): GeneratedMigrationResult {
  const version = options.version || generateMigrationVersion();
  const slug = slugifyMigrationName(options.name);
  const dialect = diff.dialect || targetAst.dialect || sourceAst.dialect;

  if (dialect === "mongodb") {
    return generateMongoMigration(diff, version, slug);
  }

  return generateSqlMigration(diff, sourceAst, targetAst, dialect, version, slug, options);
}

export interface IndexMigrationCreateItem {
  schema?: string;
  tableOrCollection: string;
  indexName: string;
  columns: string[];
  unique?: boolean;
}

export interface IndexMigrationDropItem {
  schema?: string;
  tableOrCollection: string;
  indexName: string;
  columns?: string[];
}

export interface GenerateIndexMigrationOptions {
  dialect: CanonicalDialect;
  name?: string;
  version?: string;
  concurrentIndexes?: boolean;
  createIndexes?: IndexMigrationCreateItem[];
  dropIndexes?: IndexMigrationDropItem[];
}

function toMongoKeySpec(columns: string[]): Record<string, 1> {
  const key: Record<string, 1> = {};
  for (const col of columns) {
    if (col) key[col] = 1;
  }
  return key;
}

/**
 * Generate a reversible SQL (`.sql`) or MongoDB (`.mql.json`) migration for
 * creating and/or dropping indexes recommended by the AI Performance Copilot.
 */
export function generateIndexMigration(
  options: GenerateIndexMigrationOptions,
): GeneratedMigrationResult {
  const { dialect, concurrentIndexes = false } = options;
  const createIndexes = options.createIndexes ?? [];
  const dropIndexes = options.dropIndexes ?? [];
  const version = options.version || generateMigrationVersion();
  const slug = slugifyMigrationName(options.name || "index_copilot");
  const warnings: string[] = [];
  const hasDestructive = dropIndexes.length > 0;

  if (dialect === "mongodb") {
    const up: MongoMigrationStep[] = [];
    const down: MongoMigrationStep[] = [];
    let allowIrreversible = false;

    for (const idx of createIndexes) {
      up.push({
        type: "createIndex",
        collection: idx.tableOrCollection,
        key: toMongoKeySpec(idx.columns),
        options: {
          name: idx.indexName,
          ...(idx.unique !== undefined ? { unique: idx.unique } : {}),
        },
      });
      down.push({
        type: "dropIndex",
        collection: idx.tableOrCollection,
        indexName: idx.indexName,
      });
    }

    for (const idx of dropIndexes) {
      warnings.push(`Dropping index '${idx.indexName}' on collection '${idx.tableOrCollection}'`);
      up.push({
        type: "dropIndex",
        collection: idx.tableOrCollection,
        indexName: idx.indexName,
      });
      if (idx.columns && idx.columns.length > 0) {
        down.push({
          type: "createIndex",
          collection: idx.tableOrCollection,
          key: toMongoKeySpec(idx.columns),
          options: { name: idx.indexName },
        });
      } else {
        allowIrreversible = true;
        warnings.push(
          `Rollback for dropped index '${idx.indexName}' on '${idx.tableOrCollection}' cannot recreate it without column definitions.`,
        );
      }
    }

    const manifest: MongoMigrationManifest = {
      version,
      id: `${version}_${slug}`,
      name: slug,
      description: "Generated from AI Performance & Index Copilot",
      ...(allowIrreversible ? { allowIrreversible: true } : {}),
      up,
      down: [...down].reverse(),
    };

    const filename = `${version}_${slug}.mql.json`;
    const content = JSON.stringify(manifest, null, 2);

    return {
      format: "mql",
      filename,
      version,
      content,
      manifest,
      warnings,
      hasDestructive,
    };
  }

  const upStmts: string[] = [];
  const downStmts: string[] = [];

  for (const idx of createIndexes) {
    upStmts.push(
      buildCreateIndexSql(
        idx.schema,
        idx.tableOrCollection,
        {
          name: idx.indexName,
          columns: idx.columns,
          unique: Boolean(idx.unique),
        },
        dialect,
        concurrentIndexes,
      ),
    );
    downStmts.push(
      buildDropIndexSql(
        idx.schema,
        idx.tableOrCollection,
        idx.indexName,
        dialect,
        concurrentIndexes,
      ),
    );
  }

  for (const idx of dropIndexes) {
    warnings.push(`Dropping index '${idx.indexName}' on '${idx.tableOrCollection}'`);
    upStmts.push(
      buildDropIndexSql(
        idx.schema,
        idx.tableOrCollection,
        idx.indexName,
        dialect,
        concurrentIndexes,
      ),
    );
    if (idx.columns && idx.columns.length > 0) {
      downStmts.push(
        buildCreateIndexSql(
          idx.schema,
          idx.tableOrCollection,
          {
            name: idx.indexName,
            columns: idx.columns,
            unique: false,
          },
          dialect,
          concurrentIndexes,
        ),
      );
    } else {
      downStmts.push(
        `-- Cannot automatically recreate dropped index ${quoteIdent(idx.indexName, dialect)} without column definitions`,
      );
    }
  }

  const filename = `${version}_${slug}.sql`;
  const upSql = upStmts.length > 0 ? upStmts.join("\n\n") : "-- No index changes";
  const downSql =
    downStmts.length > 0 ? [...downStmts].reverse().join("\n\n") : "-- No rollback statements";
  const content = `-- ${filename}\n\n-- +up\n${upSql}\n\n-- +down\n${downSql}\n`;

  return {
    format: "sql",
    filename,
    version,
    content,
    upSql,
    downSql,
    warnings,
    hasDestructive,
  };
}
