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
  CanonicalSchema,
  CanonicalSchemaAST,
  CanonicalTable,
  CanonicalView,
  SchemaDiffItem,
  SchemaDiffResult,
} from "../types/schemaDiff";
import type { MongoMigrationManifest, MongoMigrationStep } from "../types/mongoMigration";
import { diffSchemas } from "./schemaDiffEngine";
import { generateMigrationVersion } from "../utils/migrationGenerator";

export class UnsupportedMigrationError extends Error {
  readonly code = "UNSUPPORTED_OPERATION";

  constructor(message: string) {
    super(message);
    this.name = "UnsupportedMigrationError";
  }
}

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

function buildColumnDefinition(
  col: CanonicalColumn,
  dialect: CanonicalDialect,
  omitInlinePrimaryKey = false,
): string {
  let def = `${quoteIdent(col.name, dialect)} ${col.type}`;
  if (!col.nullable && dialect !== "clickhouse") {
    def += " NOT NULL";
  }
  if (col.defaultValue !== null && col.defaultValue !== undefined) {
    def += ` DEFAULT ${col.defaultValue}`;
  }
  if (col.isPrimaryKey && !omitInlinePrimaryKey && dialect !== "clickhouse") {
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
  omitFkNames?: Set<string>,
): string {
  const tableRef = qualifyName(schema, overrideTableName || table.name, dialect);
  const explicitPkCols = (table as CanonicalTable & { primaryKeyColumns?: string[] })
    .primaryKeyColumns;
  const colNames = new Set(table.columns.map((c) => c.name));
  const validExplicitPkCols = Array.isArray(explicitPkCols)
    ? explicitPkCols.filter((name) => colNames.has(name))
    : [];
  const pkColNames =
    validExplicitPkCols.length > 0
      ? validExplicitPkCols
      : table.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);

  if (dialect !== "clickhouse") {
    const hasCompositePk = pkColNames.length > 1;
    const defs = table.columns.map((c) => `  ${buildColumnDefinition(c, dialect, hasCompositePk)}`);
    if (hasCompositePk) {
      defs.push(
        `  PRIMARY KEY (${pkColNames.map((name) => quoteIdent(name, dialect)).join(", ")})`,
      );
    }
    for (const chk of table.checks || []) {
      defs.push(`  CONSTRAINT ${quoteIdent(chk.name, dialect)} CHECK (${chk.expression})`);
    }
    for (const fk of table.foreignKeys || []) {
      if (omitFkNames?.has(fk.name)) continue;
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

  const defs = table.columns.map((c) => `  ${buildColumnDefinition(c, dialect)}`);
  const pkCols = pkColNames.map((name) => quoteIdent(name, dialect));
  const orderClause = pkCols.length > 0 ? pkCols.join(", ") : "tuple()";
  return `CREATE TABLE ${tableRef} (\n${defs.join(",\n")}\n) ENGINE = MergeTree() ORDER BY (${orderClause});`;
}

function assertClickHouseIndexSupported(dialect: CanonicalDialect): void {
  if (dialect === "clickhouse") {
    throw new UnsupportedMigrationError(
      "ClickHouse index migrations are not supported: ClickHouse data-skipping indexes require ALTER TABLE ... ADD/DROP INDEX with index type and granularity metadata.",
    );
  }
}

const SUPPORTED_PG_INDEX_METHODS = new Set(["btree", "hash", "gin", "gist", "spgist", "brin"]);

function getUnsupportedSqlIndexReason(
  idx: CanonicalIndex,
  dialect: CanonicalDialect,
): string | null {
  if (!idx.columns || idx.columns.length === 0) {
    return "index has no simple column list";
  }
  if (dialect === "postgresql") {
    const method = idx.indexType?.trim().toLowerCase();
    if (method && !SUPPORTED_PG_INDEX_METHODS.has(method)) {
      return `unsupported PostgreSQL access method '${idx.indexType}'`;
    }
  }
  return null;
}

function buildCreateIndexSql(
  schema: string | undefined,
  tableName: string,
  idx: CanonicalIndex,
  dialect: CanonicalDialect,
  concurrent?: boolean,
): string {
  assertClickHouseIndexSupported(dialect);
  const tableRef = qualifyName(schema, tableName, dialect);
  const cols = idx.columns.map((c) => quoteIdent(c, dialect)).join(", ");
  const uniqueStr = idx.unique ? "UNIQUE " : "";
  const concurrentStr = dialect === "postgresql" && concurrent ? "CONCURRENTLY " : "";
  const method = idx.indexType?.trim().toLowerCase();
  let usingClause = "";
  if (dialect === "postgresql" && method && method !== "btree") {
    if (!SUPPORTED_PG_INDEX_METHODS.has(method)) {
      throw new UnsupportedMigrationError(
        `PostgreSQL index '${idx.name}' uses unsupported access method '${idx.indexType}'.`,
      );
    }
    usingClause = ` USING ${method}`;
  }
  const whereClause = idx.partial ? ` WHERE ${idx.partial}` : "";
  return `CREATE ${uniqueStr}INDEX ${concurrentStr}${quoteIdent(idx.name, dialect)} ON ${tableRef}${usingClause} (${cols})${whereClause};`;
}

/**
 * Normalizes a view definition into its query body and optional explicit column list
 * so full `CREATE VIEW ... (<cols>) AS` DDL is not double-prefixed and preserves
 * explicit view column names in both forward and rollback SQL.
 */
function extractViewSpec(
  view: CanonicalView & { columns?: string[] },
  dialect: CanonicalDialect,
): { columnListClause: string; body: string } {
  const trimmed = view.definition.trim().replace(/;+\s*$/, "");
  let extractedColumnList: string | undefined;
  let body = trimmed;

  const prefixMatch = trimmed.match(
    /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?/i,
  );
  if (prefixMatch) {
    let pos = prefixMatch[0].length;

    const skipWs = () => {
      while (pos < trimmed.length && /\s/.test(trimmed[pos])) pos++;
    };
    const skipIdent = (): boolean => {
      skipWs();
      if (pos >= trimmed.length) return false;
      const ch = trimmed[pos];
      if (ch === '"' || ch === "`") {
        pos++;
        while (pos < trimmed.length) {
          if (trimmed[pos] === ch) {
            if (trimmed[pos + 1] === ch) {
              pos += 2;
              continue;
            }
            pos++;
            return true;
          }
          pos++;
        }
        return false;
      }
      if (ch === "[") {
        const end = trimmed.indexOf("]", pos + 1);
        if (end === -1) return false;
        pos = end + 1;
        return true;
      }
      const start = pos;
      while (pos < trimmed.length && !/[\s.(]/.test(trimmed[pos])) pos++;
      return pos > start;
    };

    if (skipIdent()) {
      skipWs();
      if (trimmed[pos] === ".") {
        pos++;
        skipIdent();
      }
      skipWs();
      if (trimmed[pos] === "(") {
        const openPos = pos;
        pos++;
        let depth = 1;
        while (pos < trimmed.length && depth > 0) {
          const c = trimmed[pos];
          if (c === '"' || c === "`" || c === "'") {
            pos++;
            while (pos < trimmed.length) {
              if (trimmed[pos] === c) {
                if (trimmed[pos + 1] === c) {
                  pos += 2;
                  continue;
                }
                pos++;
                break;
              }
              pos++;
            }
            continue;
          }
          if (c === "[") {
            const end = trimmed.indexOf("]", pos + 1);
            pos = end === -1 ? trimmed.length : end + 1;
            continue;
          }
          if (c === "(") depth++;
          else if (c === ")") depth--;
          pos++;
        }
        if (depth === 0) {
          const inner = trimmed.slice(openPos + 1, pos - 1).trim();
          if (inner) {
            extractedColumnList = `(${inner})`;
          }
        }
      }
      skipWs();
      const asMatch = trimmed.slice(pos).match(/^AS\s+([\s\S]+)$/i);
      if (asMatch) {
        body = asMatch[1].trim().replace(/;+\s*$/, "");
      } else {
        extractedColumnList = undefined;
      }
    }
  }

  let columnListClause = "";
  if (Array.isArray(view.columns) && view.columns.length > 0) {
    columnListClause = ` (${view.columns.map((c) => quoteIdent(c, dialect)).join(", ")})`;
  } else if (extractedColumnList) {
    columnListClause = ` ${extractedColumnList}`;
  }

  return { columnListClause, body };
}

function buildDropIndexSql(
  schema: string | undefined,
  tableName: string,
  indexName: string,
  dialect: CanonicalDialect,
  concurrent?: boolean,
): string {
  assertClickHouseIndexSupported(dialect);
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

type SqliteTriggerDef = { name: string; sql?: string };
type CanonicalTableWithTriggers = CanonicalTable & { triggers?: SqliteTriggerDef[] };

interface SqliteToken {
  kind: "word" | "quotedIdent" | "other";
  value: string;
}

/**
 * Tokenizes a SQLite trigger DDL statement and extracts identifier tokens that may
 * reference table columns, throwing `UnsupportedMigrationError` if the trigger
 * syntax cannot be reliably verified (e.g. unclosed quotes/comments or missing BEGIN..END).
 */
function extractSqliteTriggerReferencedIdentifiers(sql: string, triggerName: string): Set<string> {
  const tokens: SqliteToken[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Line comment
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    // Block comment
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) {
        throw new UnsupportedMigrationError(
          `SQLite trigger '${triggerName}' has an unterminated block comment and cannot be verified.`,
        );
      }
      i = end + 2;
      continue;
    }
    // Blob literal x'...'
    if ((ch === "x" || ch === "X") && sql[i + 1] === "'") {
      i += 2;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "'") {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new UnsupportedMigrationError(
          `SQLite trigger '${triggerName}' has an unterminated blob literal and cannot be verified.`,
        );
      }
      tokens.push({ kind: "other", value: "" });
      continue;
    }
    // Single-quoted string literal (or qualified identifier in SQLite such as NEW.'qty$')
    if (ch === "'") {
      i++;
      let text = "";
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            text += "'";
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        text += sql[i];
        i++;
      }
      if (!closed) {
        throw new UnsupportedMigrationError(
          `SQLite trigger '${triggerName}' has an unterminated string literal and cannot be verified.`,
        );
      }
      const prevTok = tokens[tokens.length - 1];
      const isQualifiedIdent = prevTok?.kind === "other" && prevTok.value === ".";
      tokens.push(
        isQualifiedIdent ? { kind: "quotedIdent", value: text } : { kind: "other", value: "" },
      );
      continue;
    }
    // Double-quoted or backtick-quoted identifier
    if (ch === '"' || ch === "`") {
      const quote = ch;
      i++;
      let ident = "";
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            ident += quote;
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        ident += sql[i];
        i++;
      }
      if (!closed) {
        throw new UnsupportedMigrationError(
          `SQLite trigger '${triggerName}' has an unterminated quoted identifier and cannot be verified.`,
        );
      }
      tokens.push({ kind: "quotedIdent", value: ident });
      continue;
    }
    // Bracketed identifier [...]
    if (ch === "[") {
      const end = sql.indexOf("]", i + 1);
      if (end === -1) {
        throw new UnsupportedMigrationError(
          `SQLite trigger '${triggerName}' has an unterminated bracketed identifier and cannot be verified.`,
        );
      }
      tokens.push({ kind: "quotedIdent", value: sql.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    // Unquoted identifier / keyword
    if (/[A-Za-z_\x80-\uffff]/.test(ch)) {
      let end = i + 1;
      while (end < sql.length && /[A-Za-z0-9_$\x80-\uffff]/.test(sql[end])) {
        end++;
      }
      tokens.push({ kind: "word", value: sql.slice(i, end) });
      i = end;
      continue;
    }
    // Numeric literal
    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < sql.length && /[0-9a-fA-FxX._+-]/.test(sql[end])) {
        if ((sql[end] === "+" || sql[end] === "-") && !/[eE]/.test(sql[end - 1])) break;
        end++;
      }
      tokens.push({ kind: "other", value: sql.slice(i, end) });
      i = end;
      continue;
    }
    tokens.push({ kind: "other", value: ch });
    i++;
  }

  const upperWord = (idx: number) =>
    tokens[idx]?.kind === "word" ? tokens[idx].value.toUpperCase() : "";

  // Verify CREATE [TEMP|TEMPORARY] TRIGGER ... BEGIN ... END structure
  let pos = 0;
  if (upperWord(pos) !== "CREATE") {
    throw new UnsupportedMigrationError(
      `SQLite trigger '${triggerName}' does not start with CREATE TRIGGER and cannot be verified.`,
    );
  }
  pos++;
  if (upperWord(pos) === "TEMP" || upperWord(pos) === "TEMPORARY") pos++;
  if (upperWord(pos) !== "TRIGGER") {
    throw new UnsupportedMigrationError(
      `SQLite trigger '${triggerName}' is not a valid CREATE TRIGGER statement and cannot be verified.`,
    );
  }
  pos++;
  if (upperWord(pos) === "IF" && upperWord(pos + 1) === "NOT" && upperWord(pos + 2) === "EXISTS") {
    pos += 3;
  }
  // Skip [schema.]trigger_name
  if (pos >= tokens.length) {
    throw new UnsupportedMigrationError(
      `SQLite trigger '${triggerName}' is incomplete and cannot be verified.`,
    );
  }
  pos++;
  if (tokens[pos]?.kind === "other" && tokens[pos].value === ".") {
    pos += 2;
  }

  const beginIdx = tokens.findIndex(
    (t, idx) => idx >= pos && t.kind === "word" && t.value.toUpperCase() === "BEGIN",
  );
  const lastNonSemi =
    tokens[tokens.length - 1]?.kind === "other" && tokens[tokens.length - 1].value === ";"
      ? tokens.length - 2
      : tokens.length - 1;
  if (beginIdx === -1 || lastNonSemi <= beginIdx || upperWord(lastNonSemi) !== "END") {
    throw new UnsupportedMigrationError(
      `SQLite trigger '${triggerName}' is missing a valid BEGIN ... END body and cannot be verified.`,
    );
  }

  // Find target table token after `ON` before `BEGIN` so `ON <table>` isn't treated as a column ref
  let headerOnTableIdx = -1;
  for (let idx = pos; idx < beginIdx; idx++) {
    if (upperWord(idx) === "ON") {
      if (idx + 1 < beginIdx) {
        headerOnTableIdx = idx + 1;
        if (tokens[idx + 2]?.kind === "other" && tokens[idx + 2].value === ".") {
          headerOnTableIdx = idx + 3;
        }
      }
      break;
    }
  }

  const identifiers = new Set<string>();
  for (let idx = pos; idx <= lastNonSemi; idx++) {
    if (idx === headerOnTableIdx) continue;
    const tok = tokens[idx];
    if (tok.kind === "word" || tok.kind === "quotedIdent") {
      identifiers.add(tok.value.toLowerCase());
    }
  }
  return identifiers;
}

/**
 * Emits the SQLite 12-step table rebuild sequence to transform `fromTable` into `toTable`.
 */
function buildSqliteRebuildSql(
  schema: string | undefined,
  fromTable: CanonicalTable,
  toTable: CanonicalTable,
  columnRenames: Map<string, string> = new Map(),
): { sql: string; triggerWarning?: string } {
  const tempName = `__relwave_new_${toTable.name}`;
  const tempRef = quoteIdent(tempName, "sqlite");
  const origRef = quoteIdent(toTable.name, "sqlite");
  const fromRef = quoteIdent(fromTable.name, "sqlite");
  const fromCols = new Set(fromTable.columns.map((c) => c.name));

  const targetColIdents: string[] = [];
  const sourceColIdents: string[] = [];
  const preservedCols = new Set<string>();
  for (const col of toTable.columns) {
    const mappedOld = columnRenames.get(col.name);
    if (mappedOld && fromCols.has(mappedOld)) {
      targetColIdents.push(quoteIdent(col.name, "sqlite"));
      sourceColIdents.push(quoteIdent(mappedOld, "sqlite"));
      preservedCols.add(col.name);
    } else if (fromCols.has(col.name)) {
      targetColIdents.push(quoteIdent(col.name, "sqlite"));
      sourceColIdents.push(quoteIdent(col.name, "sqlite"));
      preservedCols.add(col.name);
    }
  }

  // Validate triggers before emitting destructive rebuild statements
  const triggers = (fromTable as CanonicalTableWithTriggers).triggers;
  const preservedTriggers: string[] = [];
  if (triggers && triggers.length > 0) {
    const droppedCols = fromTable.columns
      .map((c) => c.name)
      .filter(
        (name) => !preservedCols.has(name) && !Array.from(columnRenames.values()).includes(name),
      );
    const droppedColsLower = droppedCols.map((c) => c.toLowerCase());
    for (const trig of triggers) {
      if (!trig.sql || !trig.sql.trim()) {
        throw new UnsupportedMigrationError(
          `SQLite table rebuild for '${toTable.name}' cannot preserve trigger '${trig.name}' without its SQL definition.`,
        );
      }
      const referencedIdentifiers = extractSqliteTriggerReferencedIdentifiers(trig.sql, trig.name);
      const referencesDropped = droppedColsLower.some((colLower) =>
        referencedIdentifiers.has(colLower),
      );
      if (referencesDropped || columnRenames.size > 0) {
        throw new UnsupportedMigrationError(
          `SQLite table rebuild for '${toTable.name}' cannot automatically preserve trigger '${trig.name}' across column drops or renames.`,
        );
      }
      const trimmed = trig.sql.trim();
      preservedTriggers.push(trimmed.endsWith(";") ? trimmed : `${trimmed};`);
    }
  }

  let insertStmt: string;
  if (targetColIdents.length > 0) {
    insertStmt = `INSERT INTO ${tempRef} (${targetColIdents.join(", ")}) SELECT ${sourceColIdents.join(", ")} FROM ${fromRef};`;
  } else {
    // No columns map between source and target: preserve one defaulted row per source row if defaults permit.
    const defaultCols: string[] = [];
    const defaultExprs: string[] = [];
    for (const col of toTable.columns) {
      if (col.defaultValue !== null && col.defaultValue !== undefined) {
        defaultCols.push(quoteIdent(col.name, "sqlite"));
        defaultExprs.push(col.defaultValue);
      } else if (col.nullable || (col.isPrimaryKey && /^integer$/i.test(col.type.trim()))) {
        defaultCols.push(quoteIdent(col.name, "sqlite"));
        defaultExprs.push("NULL");
      } else {
        throw new UnsupportedMigrationError(
          `SQLite table rebuild for '${toTable.name}' cannot preserve existing rows: no columns map from '${fromTable.name}' and target column '${col.name}' is NOT NULL without a default.`,
        );
      }
    }
    if (defaultCols.length === 0) {
      throw new UnsupportedMigrationError(
        `SQLite table rebuild for '${toTable.name}' cannot preserve existing rows: target table has no columns.`,
      );
    }
    insertStmt = `INSERT INTO ${tempRef} (${defaultCols.join(", ")}) SELECT ${defaultExprs.join(", ")} FROM ${fromRef};`;
  }

  // Note: RelWave's SQLite migration runner checks for `-- @relwave-sqlite-rebuild` and disables
  // PRAGMA foreign_keys before opening db.transaction(), executes PRAGMA foreign_key_check inside
  // the transaction, and restores the prior foreign_keys setting afterwards. Keep these pragmas for
  // standalone CLI runs too.
  const lines: string[] = [
    "-- @relwave-sqlite-rebuild",
    "PRAGMA foreign_keys=OFF;",
    buildCreateTableSql(schema, toTable, "sqlite", tempName),
    insertStmt,
    `DROP TABLE ${fromRef};`,
    `ALTER TABLE ${tempRef} RENAME TO ${origRef};`,
  ];

  for (const idx of toTable.indexes || []) {
    lines.push(buildCreateIndexSql(schema, toTable.name, idx, "sqlite"));
  }

  let triggerWarning: string | undefined;
  if (preservedTriggers.length > 0) {
    lines.push(...preservedTriggers);
  } else if (!triggers) {
    triggerWarning = `SQLite table rebuild for '${toTable.name}' drops any triggers attached to the table; verify and recreate triggers manually if present.`;
    lines.push(
      `-- NOTE: SQLite table rebuilds drop any triggers attached to ${origRef}; verify and recreate triggers manually if present.`,
    );
  }

  lines.push("PRAGMA foreign_key_check;");
  lines.push("-- Verify PRAGMA foreign_key_check returns no rows before committing.");
  lines.push("PRAGMA foreign_keys=ON;");
  return { sql: lines.join("\n"), triggerWarning };
}

function buildColumnModifyStatements(
  tableRef: string,
  before: CanonicalColumn,
  after: CanonicalColumn,
  dialect: CanonicalDialect,
): string[] {
  if (dialect === "sqlite") {
    throw new UnsupportedMigrationError(
      `SQLite does not support ALTER/MODIFY COLUMN on ${tableRef}; a table rebuild is required.`,
    );
  }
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

const SQL_PHASE_ORDER: Record<string, number> = {
  SCHEMA_ADDED: 0,
  ENUM_ADDED: 1,
  ENUM_MODIFIED: 1,
  VIEW_DROPPED: 2,
  FK_DROPPED: 3,
  CHECK_DROPPED: 4,
  INDEX_DROPPED: 4,
  TABLE_DROPPED: 5,
  TABLE_RENAME: 5.5,
  COLUMN_DROPPED: 6,
  COLUMN_MODIFIED: 6,
  COLUMN_ADDED: 6,
  COLUMN_RENAME: 6,
  SQLITE_REBUILD: 6,
  TABLE_ADDED: 7,
  CHECK_ADDED: 8,
  CHECK_MODIFIED: 8,
  INDEX_ADDED: 8,
  INDEX_MODIFIED: 8,
  FK_ADDED: 8.5,
  VIEW_ADDED: 9,
  VIEW_MODIFIED: 9,
  ENUM_DROPPED: 10,
  SCHEMA_DROPPED: 11,
};

function tableDependencyKey(schema: string | undefined, table: string): string {
  return JSON.stringify([schema || "", table]);
}

function hasColumnResidualChange(before: CanonicalColumn, after: CanonicalColumn): boolean {
  return (
    before.type !== after.type ||
    before.nullable !== after.nullable ||
    (before.defaultValue ?? null) !== (after.defaultValue ?? null) ||
    before.isPrimaryKey !== after.isPrimaryKey ||
    before.isUnique !== after.isUnique
  );
}

function splitFkModifiedItem(item: SchemaDiffItem): SchemaDiffItem[] {
  if (item.type !== "FK_MODIFIED") return [item];
  return [
    {
      ...item,
      id: `${item.id}:drop`,
      type: "FK_DROPPED",
      after: undefined,
    },
    {
      ...item,
      id: `${item.id}:add`,
      type: "FK_ADDED",
      before: undefined,
    },
  ];
}

function sortTableAddedByDependencies(items: SchemaDiffItem[]): {
  ordered: SchemaDiffItem[];
  cycleKeys: Set<string>;
} {
  const keyToItem = new Map<string, SchemaDiffItem>();
  const keyOrder: string[] = [];
  for (const item of items) {
    const tbl = item.after as CanonicalTable | undefined;
    const key = tableDependencyKey(item.schema, tbl?.name || item.tableOrCollection);
    keyToItem.set(key, item);
    keyOrder.push(key);
  }

  const deps = new Map<string, Set<string>>();
  const dependents = new Map<string, string[]>();
  for (const key of keyOrder) {
    deps.set(key, new Set());
    dependents.set(key, []);
  }

  for (const key of keyOrder) {
    const item = keyToItem.get(key)!;
    const tbl = item.after as CanonicalTable | undefined;
    for (const fk of tbl?.foreignKeys || []) {
      const targetKey = tableDependencyKey(fk.referencedSchema || item.schema, fk.referencedTable);
      if (targetKey !== key && keyToItem.has(targetKey)) {
        if (!deps.get(key)!.has(targetKey)) {
          deps.get(key)!.add(targetKey);
          dependents.get(targetKey)!.push(key);
        }
      }
    }
  }

  const queue: string[] = keyOrder.filter((k) => deps.get(k)!.size === 0);
  const orderedKeys: string[] = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    orderedKeys.push(cur);
    for (const dep of dependents.get(cur) || []) {
      deps.get(dep)!.delete(cur);
      if (deps.get(dep)!.size === 0) {
        queue.push(dep);
      }
    }
  }

  const cycleKeys = new Set<string>();
  for (const key of keyOrder) {
    if (!visited.has(key)) {
      cycleKeys.add(key);
      orderedKeys.push(key);
    }
  }

  return {
    ordered: orderedKeys.map((k) => keyToItem.get(k)!),
    cycleKeys,
  };
}

function sortTableDroppedByDependencies(items: SchemaDiffItem[]): {
  ordered: SchemaDiffItem[];
  cycleKeys: Set<string>;
} {
  const keyToItem = new Map<string, SchemaDiffItem>();
  const keyOrder: string[] = [];
  for (const item of items) {
    const tbl = item.before as CanonicalTable | undefined;
    const key = tableDependencyKey(item.schema, tbl?.name || item.tableOrCollection);
    keyToItem.set(key, item);
    keyOrder.push(key);
  }

  // Child (referencing) table must be dropped before parent (referenced) table.
  const deps = new Map<string, Set<string>>();
  const dependents = new Map<string, string[]>();
  for (const key of keyOrder) {
    deps.set(key, new Set());
    dependents.set(key, []);
  }

  for (const key of keyOrder) {
    const item = keyToItem.get(key)!;
    const tbl = item.before as CanonicalTable | undefined;
    for (const fk of tbl?.foreignKeys || []) {
      const parentKey = tableDependencyKey(fk.referencedSchema || item.schema, fk.referencedTable);
      if (parentKey !== key && keyToItem.has(parentKey)) {
        if (!deps.get(parentKey)!.has(key)) {
          deps.get(parentKey)!.add(key);
          dependents.get(key)!.push(parentKey);
        }
      }
    }
  }

  const queue: string[] = keyOrder.filter((k) => deps.get(k)!.size === 0);
  const orderedKeys: string[] = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    orderedKeys.push(cur);
    for (const dep of dependents.get(cur) || []) {
      deps.get(dep)!.delete(cur);
      if (deps.get(dep)!.size === 0) {
        queue.push(dep);
      }
    }
  }

  const cycleKeys = new Set<string>();
  for (const key of keyOrder) {
    if (!visited.has(key)) {
      cycleKeys.add(key);
      orderedKeys.push(key);
    }
  }

  return {
    ordered: orderedKeys.map((k) => keyToItem.get(k)!),
    cycleKeys,
  };
}

function expandSchemaAddedItems(items: SchemaDiffItem[]): SchemaDiffItem[] {
  const expanded: SchemaDiffItem[] = [];
  for (const item of items) {
    expanded.push(item);
    if (item.type !== "SCHEMA_ADDED" || !item.after) continue;
    const schemaObj = item.after as CanonicalSchema;
    const schemaName = schemaObj.name || item.tableOrCollection;

    for (const en of schemaObj.enums || []) {
      expanded.push({
        id: `${item.id}:enum:${en.name}`,
        type: "ENUM_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: en.name,
        after: en,
        details: `Add enum ${schemaName}.${en.name}`,
      });
    }
    for (const tbl of schemaObj.tables || []) {
      expanded.push({
        id: `${item.id}:table:${tbl.name}`,
        type: "TABLE_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: tbl.name,
        after: tbl,
        details: `Add table ${schemaName}.${tbl.name}`,
      });
    }
    for (const view of schemaObj.views || []) {
      expanded.push({
        id: `${item.id}:view:${view.name}`,
        type: "VIEW_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: view.name,
        after: view,
        details: `Add view ${schemaName}.${view.name}`,
      });
    }
  }
  return expanded;
}

function buildSqlStatementsFromDiff(
  diff: SchemaDiffResult,
  sourceAst: CanonicalSchemaAST,
  targetAst: CanonicalSchemaAST,
  dialect: CanonicalDialect,
  options: GenerateMigrationOptions,
): {
  upStmts: string[];
  downStmts: string[];
  warnings: string[];
  hasDestructive: boolean;
} {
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

  // Scheduled actions executed in strict SQL_PHASE_ORDER
  const scheduledPhaseActions: Array<{ phase: number; seq: number; emit: () => void }> = [];
  let actionSeq = 0;
  const scheduleAction = (phase: number, emit: () => void) => {
    scheduledPhaseActions.push({ phase, seq: actionSeq++, emit });
  };

  // Residual items emitted by accepted table renames, routed into the outer phase pipeline
  const tableRenameResidualItems: SchemaDiffItem[] = [];

  for (const { drop, add } of tableRenames) {
    const oldRef = qualifyName(drop.schema, drop.tableOrCollection, dialect);
    const newRef = qualifyName(add.schema, add.tableOrCollection, dialect);
    scheduleAction(SQL_PHASE_ORDER.TABLE_RENAME, () => {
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
    });

    const oldTable = drop.before as CanonicalTable | undefined;
    const newTable = add.after as CanonicalTable | undefined;
    if (oldTable && newTable) {
      const schemaName = add.schema || drop.schema || "public";
      const renamedOldTable: CanonicalTable = { ...oldTable, name: newTable.name };
      const residualSource: CanonicalSchemaAST = {
        dialect,
        schemas: [{ name: schemaName, tables: [renamedOldTable], enums: [], views: [] }],
      };
      const residualTarget: CanonicalSchemaAST = {
        dialect,
        schemas: [{ name: schemaName, tables: [newTable], enums: [], views: [] }],
      };
      const residualDiff = diffSchemas(residualSource, residualTarget, { detectRenames: false });
      if (residualDiff.items.length > 0) {
        if (dialect === "sqlite") {
          scheduleAction(SQL_PHASE_ORDER.SQLITE_REBUILD, () => {
            const residual = buildSqlStatementsFromDiff(
              residualDiff,
              residualSource,
              residualTarget,
              dialect,
              { concurrentIndexes: options.concurrentIndexes },
            );
            upStmts.push(...residual.upStmts);
            downStmts.push(...residual.downStmts);
            warnings.push(...residual.warnings);
            if (residual.hasDestructive) hasDestructive = true;
          });
        } else {
          for (const rawItem of residualDiff.items) {
            for (const splitItem of splitFkModifiedItem(rawItem)) {
              const phase = SQL_PHASE_ORDER[splitItem.type] ?? 50;
              if (phase < SQL_PHASE_ORDER.TABLE_DROPPED) {
                tableRenameResidualItems.push({
                  ...splitItem,
                  schema: drop.schema,
                  tableOrCollection: drop.tableOrCollection,
                });
              } else {
                tableRenameResidualItems.push({
                  ...splitItem,
                  schema: add.schema,
                  tableOrCollection: add.tableOrCollection,
                });
              }
            }
          }
        }
      }
    }
  }

  // SQLite: group table-rebuild triggers (and column renames with residual changes) by table
  const sqliteRebuildTables = new Map<string, { schema: string; tableName: string }>();
  if (dialect === "sqlite") {
    for (const item of diff.items) {
      if (consumedIds.has(item.id)) continue;
      if (SQLITE_REBUILD_TRIGGER_TYPES.has(item.type)) {
        const key = tableDependencyKey(item.schema, item.tableOrCollection);
        if (!sqliteRebuildTables.has(key)) {
          sqliteRebuildTables.set(key, {
            schema: item.schema || "",
            tableName: item.tableOrCollection,
          });
        }
      }
    }

    for (const { drop, add } of columnRenames) {
      const beforeCol = drop.before as CanonicalColumn | undefined;
      const afterCol = add.after as CanonicalColumn | undefined;
      if (beforeCol && afterCol && hasColumnResidualChange(beforeCol, afterCol)) {
        const key = tableDependencyKey(drop.schema, drop.tableOrCollection);
        if (!sqliteRebuildTables.has(key)) {
          sqliteRebuildTables.set(key, {
            schema: drop.schema || "",
            tableName: drop.tableOrCollection,
          });
        }
      }
    }

    for (const { schema, tableName } of sqliteRebuildTables.values()) {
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

      for (const i of tableItems) {
        consumedIds.add(i.id);
      }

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

      scheduleAction(SQL_PHASE_ORDER.SQLITE_REBUILD, () => {
        const destructiveItems = tableItems.filter((i) => i.severity === "destructive");
        const upRebuild = buildSqliteRebuildSql(
          schema || undefined,
          srcTable,
          tgtTable,
          renameMapUp,
        );
        const downRebuild = buildSqliteRebuildSql(
          schema || undefined,
          tgtTable,
          srcTable,
          renameMapDown,
        );

        if (upRebuild.triggerWarning) {
          warnings.push(upRebuild.triggerWarning);
        }

        if (destructiveItems.length > 0) {
          hasDestructive = true;
          const details = destructiveItems.map((d) => d.details).join("; ");
          warnings.push(...destructiveItems.map((d) => d.details));
          upStmts.push(`-- WARNING: Destructive operation: ${details}\n${upRebuild.sql}`);
        } else {
          upStmts.push(upRebuild.sql);
        }
        downStmts.push(downRebuild.sql);
      });
    }
  }

  // Remaining column renames (non-rebuilt tables), plus residual column modifications
  for (const { drop, add } of columnRenames) {
    const key = tableDependencyKey(drop.schema, drop.tableOrCollection);
    if (sqliteRebuildTables.has(key)) continue;
    scheduleAction(SQL_PHASE_ORDER.COLUMN_RENAME, () => {
      const tableRef = qualifyName(drop.schema, drop.tableOrCollection, dialect);
      const oldCol = quoteIdent(drop.objectName!, dialect);
      const newCol = quoteIdent(add.objectName!, dialect);
      upStmts.push(`ALTER TABLE ${tableRef} RENAME COLUMN ${oldCol} TO ${newCol};`);
      downStmts.push(`ALTER TABLE ${tableRef} RENAME COLUMN ${newCol} TO ${oldCol};`);

      const beforeCol = drop.before as CanonicalColumn | undefined;
      const afterCol = add.after as CanonicalColumn | undefined;
      if (beforeCol && afterCol) {
        const normalizedBefore: CanonicalColumn = { ...beforeCol, name: afterCol.name };
        if (dialect === "sqlite") {
          if (hasColumnResidualChange(normalizedBefore, afterCol)) {
            throw new UnsupportedMigrationError(
              `SQLite column rename on '${drop.tableOrCollection}.${afterCol.name}' with residual column changes requires a table rebuild.`,
            );
          }
          return;
        }
        const upMod = buildColumnModifyStatements(tableRef, normalizedBefore, afterCol, dialect);
        const downMod = buildColumnModifyStatements(tableRef, afterCol, normalizedBefore, dialect);
        if (normalizedBefore.isPrimaryKey !== afterCol.isPrimaryKey) {
          const msg = `Primary key change on '${drop.tableOrCollection}.${afterCol.name}' requires manual SQL.`;
          warnings.push(msg);
          upMod.push(
            `-- WARNING: Unsupported automatic primary-key change on ${tableRef}.${newCol}; manual SQL required.`,
          );
          downMod.push(
            `-- WARNING: Unsupported automatic primary-key change on ${tableRef}.${newCol}; manual SQL required.`,
          );
        }
        if (upMod.length > 0) upStmts.push(upMod.join("\n"));
        if (downMod.length > 0) downStmts.push(downMod.join("\n"));
      }
    });
  }

  const rawRemainingItems = expandSchemaAddedItems(
    diff.items.filter((item) => !consumedIds.has(item.id)),
  );
  const remainingItems: SchemaDiffItem[] = [];
  for (const item of rawRemainingItems) {
    for (const splitItem of splitFkModifiedItem(item)) {
      remainingItems.push(splitItem);
    }
  }
  remainingItems.push(...tableRenameResidualItems);

  // Order remaining items by dependency phase, with topological sorting for TABLE_ADDED & TABLE_DROPPED
  const rawTableAdded = remainingItems.filter((i) => i.type === "TABLE_ADDED");
  const rawTableDropped = remainingItems.filter((i) => i.type === "TABLE_DROPPED");
  const { ordered: sortedTableAdded, cycleKeys } = sortTableAddedByDependencies(rawTableAdded);
  const { ordered: sortedTableDropped, cycleKeys: dropCycleKeys } =
    sortTableDroppedByDependencies(rawTableDropped);

  const dropCycleOmitFkNames = new Map<string, Set<string>>();
  if (dropCycleKeys.size > 0 && dialect !== "sqlite" && dialect !== "clickhouse") {
    for (const item of sortedTableDropped) {
      const before = item.before as CanonicalTable | undefined;
      if (!before) continue;
      const key = tableDependencyKey(item.schema, before.name || item.tableOrCollection);
      if (!dropCycleKeys.has(key)) continue;
      const omitNames = new Set<string>();
      for (const fk of before.foreignKeys || []) {
        const targetKey = tableDependencyKey(
          fk.referencedSchema || item.schema,
          fk.referencedTable,
        );
        if (targetKey !== key && dropCycleKeys.has(targetKey)) {
          omitNames.add(fk.name);
          scheduleAction(SQL_PHASE_ORDER.TABLE_DROPPED, () => {
            upStmts.push(buildDropFkSql(item.schema, item.tableOrCollection, fk.name, dialect));
            downStmts.push(buildAddFkSql(item.schema, item.tableOrCollection, fk, dialect));
          });
        }
      }
      if (omitNames.size > 0) {
        dropCycleOmitFkNames.set(key, omitNames);
      }
    }
  }

  const deferredCycleFks: Array<{ schema?: string; tableName: string; fk: CanonicalForeignKey }> =
    [];
  const deferredPostIndexFks: Array<{
    schema?: string;
    tableName: string;
    fk: CanonicalForeignKey;
  }> = [];

  const normalizedColSetKey = (cols: string[]) => JSON.stringify([...cols].sort());
  const addedTableKeys = new Set(
    rawTableAdded.map((item) => {
      const tbl = item.after as CanonicalTable | undefined;
      return tableDependencyKey(item.schema, tbl?.name || item.tableOrCollection);
    }),
  );

  const newUniqueIndexSpecsByTable = new Map<string, Map<string, SchemaDiffItem[]>>();
  for (const item of remainingItems) {
    if (item.type !== "INDEX_ADDED" && item.type !== "INDEX_MODIFIED") continue;
    const afterIdx = item.after as CanonicalIndex | undefined;
    if (!afterIdx?.unique || afterIdx.partial || !afterIdx.columns?.length) continue;
    const tblKey = tableDependencyKey(item.schema, item.tableOrCollection);
    if (!newUniqueIndexSpecsByTable.has(tblKey)) {
      newUniqueIndexSpecsByTable.set(tblKey, new Map());
    }
    const byCols = newUniqueIndexSpecsByTable.get(tblKey)!;
    const colKey = normalizedColSetKey(afterIdx.columns);
    if (!byCols.has(colKey)) {
      byCols.set(colKey, []);
    }
    byCols.get(colKey)!.push(item);
  }

  const hasExistingUniqueKeyInSource = (
    schemaName: string | undefined,
    tableName: string,
    cols: string[],
  ): boolean => {
    const srcTable = findTableInAst(sourceAst, schemaName, tableName);
    if (!srcTable) return false;
    const targetColsKey = normalizedColSetKey(cols);
    const pkCols =
      Array.isArray(srcTable.primaryKeyColumns) && srcTable.primaryKeyColumns.length > 0
        ? srcTable.primaryKeyColumns
        : srcTable.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
    if (pkCols.length > 0 && normalizedColSetKey(pkCols) === targetColsKey) {
      return true;
    }
    if (cols.length === 1 && srcTable.columns.some((c) => c.name === cols[0] && c.isUnique)) {
      return true;
    }
    return (srcTable.indexes || []).some(
      (idx) => idx.unique && !idx.partial && normalizedColSetKey(idx.columns) === targetColsKey,
    );
  };

  // For SQLite (which cannot defer FKs via ALTER TABLE ADD CONSTRAINT), schedule supporting
  // unique indexes on existing tables before TABLE_ADDED.
  const earlySqliteSupportingIndexIds = new Set<string>();
  if (dialect === "sqlite") {
    for (const item of sortedTableAdded) {
      const table = item.after as CanonicalTable;
      for (const fk of table.foreignKeys || []) {
        const refSchema = fk.referencedSchema || item.schema;
        const targetKey = tableDependencyKey(refSchema, fk.referencedTable);
        if (addedTableKeys.has(targetKey)) continue;
        if (hasExistingUniqueKeyInSource(refSchema, fk.referencedTable, fk.referencedColumns)) {
          continue;
        }
        const matchingItems = newUniqueIndexSpecsByTable
          .get(targetKey)
          ?.get(normalizedColSetKey(fk.referencedColumns));
        if (matchingItems) {
          for (const idxItem of matchingItems) {
            earlySqliteSupportingIndexIds.add(idxItem.id);
          }
        }
      }
    }
  }

  const buildRollbackIndexSql = (
    schema: string | undefined,
    tableName: string,
    idx: CanonicalIndex,
    concurrentFlag: boolean,
  ): string => {
    const unsupportedReason = getUnsupportedSqlIndexReason(idx, dialect);
    if (unsupportedReason) {
      warnings.push(
        `Rollback for dropped index '${idx.name}' on '${tableName}' requires manual recreation (${unsupportedReason}).`,
      );
      return `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped index ${quoteIdent(idx.name, dialect)} (${unsupportedReason}).`;
    }
    try {
      return buildCreateIndexSql(schema, tableName, idx, dialect, concurrentFlag);
    } catch (err) {
      if (err instanceof UnsupportedMigrationError) {
        warnings.push(
          `Rollback for dropped index '${idx.name}' on '${tableName}' requires manual recreation (${err.message}).`,
        );
        return `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped index ${quoteIdent(idx.name, dialect)} (${err.message}).`;
      }
      throw err;
    }
  };

  const emitDiffItem = (item: SchemaDiffItem) => {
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
        const afterSet = new Set(after.values);

        const beforeCommon = before.values.filter((v) => afterSet.has(v));
        const afterCommon = after.values.filter((v) => beforeSet.has(v));
        if (beforeCommon.some((v, idx) => v !== afterCommon[idx])) {
          const msg = `PostgreSQL cannot reorder existing enum values for ${after.name} (${beforeCommon.join(", ")} -> ${afterCommon.join(", ")}); manual migration required.`;
          warnings.push(msg);
          upStmts.push(`-- WARNING: ${msg}`);
        }

        const currentValues = [...before.values];
        for (let i = 0; i < after.values.length; i++) {
          const val = after.values[i];
          if (currentValues.includes(val)) continue;
          const escVal = val.replace(/'/g, "''");

          let prevAnchor: string | undefined;
          for (let j = i - 1; j >= 0; j--) {
            if (currentValues.includes(after.values[j])) {
              prevAnchor = after.values[j];
              break;
            }
          }
          let nextAnchor: string | undefined;
          for (let j = i + 1; j < after.values.length; j++) {
            if (currentValues.includes(after.values[j])) {
              nextAnchor = after.values[j];
              break;
            }
          }

          if (prevAnchor !== undefined && nextAnchor !== undefined) {
            upStmts.push(
              `ALTER TYPE ${enumRef} ADD VALUE IF NOT EXISTS '${escVal}' AFTER '${prevAnchor.replace(/'/g, "''")}';`,
            );
            currentValues.splice(currentValues.indexOf(prevAnchor) + 1, 0, val);
          } else if (nextAnchor !== undefined) {
            upStmts.push(
              `ALTER TYPE ${enumRef} ADD VALUE IF NOT EXISTS '${escVal}' BEFORE '${nextAnchor.replace(/'/g, "''")}';`,
            );
            currentValues.splice(currentValues.indexOf(nextAnchor), 0, val);
          } else {
            upStmts.push(`ALTER TYPE ${enumRef} ADD VALUE IF NOT EXISTS '${escVal}';`);
            currentValues.push(val);
          }
        }

        const removed = before.values.filter((v) => !afterSet.has(v));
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
        const key = tableDependencyKey(item.schema, table.name);
        let omitFkNames: Set<string> | undefined;
        if (dialect !== "sqlite" && dialect !== "clickhouse") {
          for (const fk of table.foreignKeys || []) {
            const refSchema = fk.referencedSchema || item.schema;
            const targetKey = tableDependencyKey(refSchema, fk.referencedTable);
            const hasSupportingNewIdx =
              Boolean(
                newUniqueIndexSpecsByTable
                  .get(targetKey)
                  ?.has(normalizedColSetKey(fk.referencedColumns)),
              ) &&
              !hasExistingUniqueKeyInSource(refSchema, fk.referencedTable, fk.referencedColumns);
            if (hasSupportingNewIdx) {
              if (!omitFkNames) omitFkNames = new Set<string>();
              omitFkNames.add(fk.name);
              deferredPostIndexFks.push({ schema: item.schema, tableName: table.name, fk });
            } else if (cycleKeys.has(key) && targetKey !== key && cycleKeys.has(targetKey)) {
              if (!omitFkNames) omitFkNames = new Set<string>();
              omitFkNames.add(fk.name);
              deferredCycleFks.push({ schema: item.schema, tableName: table.name, fk });
            }
          }
        }
        const createSql = buildCreateTableSql(item.schema, table, dialect, undefined, omitFkNames);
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
        const key = tableDependencyKey(item.schema, before?.name || item.tableOrCollection);
        const omitFkNames = dropCycleOmitFkNames.get(key);
        const downSql = before
          ? [
              buildCreateTableSql(item.schema, before, dialect, undefined, omitFkNames),
              ...(before.indexes || []).map((idx) =>
                buildRollbackIndexSql(item.schema, before.name, idx, false),
              ),
            ].join("\n")
          : `-- WARNING: Cannot automatically reverse DROP TABLE ${item.tableOrCollection}.`;
        pushDestructive(item, `DROP TABLE IF EXISTS ${tableRef};`, downSql);
        break;
      }
      case "TABLE_MODIFIED": {
        const beforeMeta = item.before as { primaryKeyColumns?: unknown } | undefined;
        const afterMeta = item.after as { primaryKeyColumns?: unknown } | undefined;
        const isPkDiff =
          item.objectName === "primaryKey" ||
          item.objectName === "primary_key" ||
          Array.isArray(beforeMeta?.primaryKeyColumns) ||
          Array.isArray(afterMeta?.primaryKeyColumns);
        if (isPkDiff) {
          const hasColPkWarning = diff.items.some(
            (other) =>
              other.type === "COLUMN_MODIFIED" &&
              (other.schema || "") === (item.schema || "") &&
              other.tableOrCollection === item.tableOrCollection &&
              Boolean((other.before as CanonicalColumn | undefined)?.isPrimaryKey) !==
                Boolean((other.after as CanonicalColumn | undefined)?.isPrimaryKey),
          );
          if (!hasColPkWarning) {
            throw new UnsupportedMigrationError(
              `Primary key modification on '${item.tableOrCollection}' is not supported automatically; manual SQL is required.`,
            );
          }
        }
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
        const upParts = buildColumnModifyStatements(tableRef, before, after, dialect);
        const downParts = buildColumnModifyStatements(tableRef, after, before, dialect);
        if (before.isPrimaryKey !== after.isPrimaryKey) {
          const msg = `Primary key change on '${item.tableOrCollection}.${after.name}' requires manual SQL.`;
          warnings.push(msg);
          const colIdent = quoteIdent(after.name, dialect);
          upParts.push(
            `-- WARNING: Unsupported automatic primary-key change on ${tableRef}.${colIdent}; manual SQL required.`,
          );
          downParts.push(
            `-- WARNING: Unsupported automatic primary-key change on ${tableRef}.${colIdent}; manual SQL required.`,
          );
        }
        const upSql = upParts.join("\n");
        const downSql = downParts.join("\n");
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
            buildRollbackIndexSql(item.schema, item.tableOrCollection, before, concurrent),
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
        const { columnListClause, body } = extractViewSpec(after, dialect);
        upStmts.push(`CREATE VIEW ${viewRef}${columnListClause} AS ${body};`);
        downStmts.push(`DROP VIEW IF EXISTS ${viewRef};`);
        break;
      }
      case "VIEW_DROPPED": {
        const before = item.before as CanonicalView | undefined;
        const viewRef = qualifyName(item.schema, item.tableOrCollection, dialect);
        upStmts.push(`DROP VIEW IF EXISTS ${viewRef};`);
        if (before) {
          const { columnListClause, body } = extractViewSpec(before, dialect);
          downStmts.push(`CREATE VIEW ${viewRef}${columnListClause} AS ${body};`);
        }
        break;
      }
      case "VIEW_MODIFIED": {
        const before = item.before as CanonicalView;
        const after = item.after as CanonicalView;
        const viewRef = qualifyName(item.schema, after.name, dialect);
        const { columnListClause: afterCols, body: afterBody } = extractViewSpec(after, dialect);
        const { columnListClause: beforeCols, body: beforeBody } = extractViewSpec(before, dialect);
        if (dialect === "sqlite") {
          upStmts.push(
            `DROP VIEW IF EXISTS ${viewRef};\nCREATE VIEW ${viewRef}${afterCols} AS ${afterBody};`,
          );
          downStmts.push(
            `DROP VIEW IF EXISTS ${viewRef};\nCREATE VIEW ${viewRef}${beforeCols} AS ${beforeBody};`,
          );
        } else {
          upStmts.push(`CREATE OR REPLACE VIEW ${viewRef}${afterCols} AS ${afterBody};`);
          downStmts.push(`CREATE OR REPLACE VIEW ${viewRef}${beforeCols} AS ${beforeBody};`);
        }
        break;
      }
    }
  };

  for (const item of sortedTableDropped) {
    scheduleAction(SQL_PHASE_ORDER.TABLE_DROPPED, () => emitDiffItem(item));
  }
  for (const item of sortedTableAdded) {
    scheduleAction(SQL_PHASE_ORDER.TABLE_ADDED, () => emitDiffItem(item));
  }
  for (const item of remainingItems) {
    if (item.type === "TABLE_ADDED" || item.type === "TABLE_DROPPED") continue;
    const phase = earlySqliteSupportingIndexIds.has(item.id)
      ? 6.5
      : (SQL_PHASE_ORDER[item.type] ?? 50);
    scheduleAction(phase, () => emitDiffItem(item));
  }

  scheduledPhaseActions.sort((a, b) => a.phase - b.phase || a.seq - b.seq);

  let deferredCycleFksEmitted = false;
  let deferredPostIndexFksEmitted = false;
  for (const action of scheduledPhaseActions) {
    if (!deferredCycleFksEmitted && action.phase > SQL_PHASE_ORDER.TABLE_ADDED) {
      for (const { schema, tableName, fk } of deferredCycleFks) {
        upStmts.push(buildAddFkSql(schema, tableName, fk, dialect));
        downStmts.push(buildDropFkSql(schema, tableName, fk.name, dialect));
      }
      deferredCycleFksEmitted = true;
    }
    if (!deferredPostIndexFksEmitted && action.phase > SQL_PHASE_ORDER.INDEX_ADDED) {
      for (const { schema, tableName, fk } of deferredPostIndexFks) {
        upStmts.push(buildAddFkSql(schema, tableName, fk, dialect));
        downStmts.push(buildDropFkSql(schema, tableName, fk.name, dialect));
      }
      deferredPostIndexFksEmitted = true;
    }
    action.emit();
  }
  if (!deferredCycleFksEmitted) {
    for (const { schema, tableName, fk } of deferredCycleFks) {
      upStmts.push(buildAddFkSql(schema, tableName, fk, dialect));
      downStmts.push(buildDropFkSql(schema, tableName, fk.name, dialect));
    }
  }
  if (!deferredPostIndexFksEmitted) {
    for (const { schema, tableName, fk } of deferredPostIndexFks) {
      upStmts.push(buildAddFkSql(schema, tableName, fk, dialect));
      downStmts.push(buildDropFkSql(schema, tableName, fk.name, dialect));
    }
  }

  return { upStmts, downStmts, warnings, hasDestructive };
}

function generateSqlMigration(
  diff: SchemaDiffResult,
  sourceAst: CanonicalSchemaAST,
  targetAst: CanonicalSchemaAST,
  dialect: CanonicalDialect,
  version: string,
  slug: string,
  options: GenerateMigrationOptions,
): GeneratedMigrationResult {
  const { upStmts, downStmts, warnings, hasDestructive } = buildSqlStatementsFromDiff(
    diff,
    sourceAst,
    targetAst,
    dialect,
    options,
  );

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
  const downGroups: MongoMigrationStep[][] = [];
  const warnings: string[] = [];
  let hasDestructive = false;
  let allowIrreversible = false;

  for (const item of diff.items) {
    const coll = item.tableOrCollection;

    switch (item.type) {
      case "TABLE_MODIFIED": {
        const before = item.before as CanonicalCollection | undefined;
        const after = item.after as CanonicalCollection | undefined;
        if (before?.type === "view" || after?.type === "view") {
          throw new UnsupportedMigrationError(
            `MongoDB view/collection type transition for '${coll}' (${before?.type ?? "unknown"} -> ${after?.type ?? "unknown"}) is not supported in declarative .mql.json migrations.`,
          );
        }
        throw new UnsupportedMigrationError(
          `Unsupported MongoDB collection modification for '${coll}': ${item.details}`,
        );
      }
      case "COLLECTION_ADDED": {
        const after = item.after as CanonicalCollection;
        if (after.type === "view") {
          throw new UnsupportedMigrationError(
            `MongoDB view creation for '${coll}' is not supported in declarative .mql.json migrations (views require viewOn and pipeline definitions).`,
          );
        }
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
        downGroups.push([{ type: "dropCollection", collection: coll }]);
        break;
      }
      case "COLLECTION_DROPPED": {
        hasDestructive = true;
        allowIrreversible = true;
        warnings.push(`Destructive operation: ${item.details}`);
        up.push({ type: "dropCollection", collection: coll });
        const before = item.before as CanonicalCollection | undefined;
        if (before && before.type !== "view") {
          downGroups.push([{ type: "createCollection", collection: coll }]);
        } else if (before?.type === "view") {
          warnings.push(`Rollback for dropped MongoDB view '${coll}' requires manual recreation.`);
        }
        break;
      }
      case "MONGO_INDEX_ADDED": {
        const after = item.after as CanonicalMongoIndex;
        up.push(toMongoCreateIndexStep(coll, after));
        downGroups.push([{ type: "dropIndex", collection: coll, indexName: after.name }]);
        break;
      }
      case "MONGO_INDEX_DROPPED": {
        const before = item.before as CanonicalMongoIndex | undefined;
        const indexName = item.objectName || before?.name || "";
        warnings.push(`Dropping index '${indexName}' on collection '${coll}'`);
        up.push({ type: "dropIndex", collection: coll, indexName });
        if (before) {
          downGroups.push([toMongoCreateIndexStep(coll, before)]);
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
        downGroups.push([
          { type: "dropIndex", collection: coll, indexName: after.name },
          toMongoCreateIndexStep(coll, before),
        ]);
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
        downGroups.push([{ type: "setValidator", collection: coll, validator: {} }]);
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
          downGroups.push([
            {
              type: "setValidator",
              collection: coll,
              validator: before.validator,
              ...(before.validationLevel ? { validationLevel: before.validationLevel as any } : {}),
              ...(before.validationAction
                ? { validationAction: before.validationAction as any }
                : {}),
            },
          ]);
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
        downGroups.push([
          {
            type: "setValidator",
            collection: coll,
            validator: before.validator || {},
            ...(before.validationLevel ? { validationLevel: before.validationLevel as any } : {}),
            ...(before.validationAction
              ? { validationAction: before.validationAction as any }
              : {}),
          },
        ]);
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
    down: [...downGroups].reverse().flat(),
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
  sqlDefinition?: CanonicalIndex;
  mongoDefinition?: CanonicalMongoIndex;
  unique?: boolean;
  partial?: string | null;
  predicate?: string | null;
  isPartial?: boolean;
  indexType?: string;
  key?: Record<string, 1 | -1 | "text" | "2dsphere" | "hashed">;
  sparse?: boolean;
  expireAfterSeconds?: number;
  partialFilterExpression?: Record<string, unknown> | null;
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

  if (dialect === "clickhouse" && (createIndexes.length > 0 || dropIndexes.length > 0)) {
    assertClickHouseIndexSupported(dialect);
  }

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
      if (idx.mongoDefinition) {
        down.push(toMongoCreateIndexStep(idx.tableOrCollection, idx.mongoDefinition));
      } else if (idx.key && Object.keys(idx.key).length > 0) {
        down.push({
          type: "createIndex",
          collection: idx.tableOrCollection,
          key: idx.key,
          options: {
            name: idx.indexName,
            ...(idx.unique !== undefined ? { unique: idx.unique } : {}),
            ...(idx.sparse !== undefined ? { sparse: idx.sparse } : {}),
            ...(idx.expireAfterSeconds !== undefined
              ? { expireAfterSeconds: idx.expireAfterSeconds }
              : {}),
            ...(idx.partialFilterExpression
              ? { partialFilterExpression: idx.partialFilterExpression }
              : {}),
          },
        });
      } else {
        allowIrreversible = true;
        warnings.push(
          `Rollback for dropped index '${idx.indexName}' on '${idx.tableOrCollection}' requires manual recreation (full index key/options definition unavailable).`,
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
    const rawPredicate = idx.predicate ?? idx.partial ?? null;
    const normalizedPredicate = rawPredicate?.trim().replace(/^WHERE\s+/i, "") || null;

    if (idx.sqlDefinition) {
      const effectivePartial =
        idx.sqlDefinition.partial?.trim().replace(/^WHERE\s+/i, "") || normalizedPredicate;
      const effectiveDef: CanonicalIndex = {
        ...idx.sqlDefinition,
        partial: effectivePartial,
      };
      if (idx.isPartial && !effectiveDef.partial) {
        warnings.push(
          `Rollback for dropped partial index '${idx.indexName}' on '${idx.tableOrCollection}' requires manual recreation (partial predicate unavailable).`,
        );
        downStmts.push(
          `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped partial index ${quoteIdent(idx.indexName, dialect)} without its WHERE predicate.`,
        );
      } else {
        const unsupportedReason = getUnsupportedSqlIndexReason(effectiveDef, dialect);
        if (unsupportedReason) {
          warnings.push(
            `Rollback for dropped index '${idx.indexName}' on '${idx.tableOrCollection}' requires manual recreation (${unsupportedReason}).`,
          );
          downStmts.push(
            `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped index ${quoteIdent(idx.indexName, dialect)} (${unsupportedReason}).`,
          );
        } else {
          downStmts.push(
            buildCreateIndexSql(
              idx.schema,
              idx.tableOrCollection,
              effectiveDef,
              dialect,
              concurrentIndexes,
            ),
          );
        }
      }
    } else if (idx.columns && idx.columns.length > 0 && idx.unique !== undefined) {
      if (idx.isPartial && !normalizedPredicate) {
        warnings.push(
          `Rollback for dropped partial index '${idx.indexName}' on '${idx.tableOrCollection}' requires manual recreation (partial predicate unavailable).`,
        );
        downStmts.push(
          `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped partial index ${quoteIdent(idx.indexName, dialect)} without its WHERE predicate.`,
        );
      } else {
        const effectiveDef: CanonicalIndex = {
          name: idx.indexName,
          columns: idx.columns,
          unique: idx.unique,
          partial: normalizedPredicate,
          ...(idx.indexType ? { indexType: idx.indexType } : {}),
        };
        const unsupportedReason = getUnsupportedSqlIndexReason(effectiveDef, dialect);
        if (unsupportedReason) {
          warnings.push(
            `Rollback for dropped index '${idx.indexName}' on '${idx.tableOrCollection}' requires manual recreation (${unsupportedReason}).`,
          );
          downStmts.push(
            `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped index ${quoteIdent(idx.indexName, dialect)} (${unsupportedReason}).`,
          );
        } else {
          downStmts.push(
            buildCreateIndexSql(
              idx.schema,
              idx.tableOrCollection,
              effectiveDef,
              dialect,
              concurrentIndexes,
            ),
          );
        }
      }
    } else {
      warnings.push(
        `Rollback for dropped index '${idx.indexName}' on '${idx.tableOrCollection}' requires manual recreation (full index definition unavailable).`,
      );
      downStmts.push(
        `-- MANUAL ROLLBACK REQUIRED: Cannot automatically recreate dropped index ${quoteIdent(idx.indexName, dialect)} without full index definition (uniqueness/columns).`,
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
