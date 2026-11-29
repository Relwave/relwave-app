/**
 * Schema Snapshot Normalizer
 *
 * Normalizes saved SchemaFile / SchemaSnapshot[] snapshots, live SQL
 * introspection results (from QueryExecutor.listSchemas), and MongoDB
 * collection/index/validator metadata into a deterministic CanonicalSchemaAST.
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
} from "../types/schemaDiff";
import type { SchemaFile, SchemaSnapshot } from "./projectStore";

/** Internal migration tracking tables excluded from schema diffs. */
export const INTERNAL_MIGRATION_TABLES: ReadonlySet<string> = new Set([
  "schema_migrations",
  "__relwave_migrations",
  "relwave_migrations",
  "_relwave_migrations",
  "_relwave_migration_events",
  "_relwave_migrations_lock",
]);

/** Compare two strings deterministically without locale variance. */
function compareNames(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Map a raw engine/dialect string to a CanonicalDialect.
 */
export function normalizeDialect(rawDialect?: string | null): CanonicalDialect {
  const value = (rawDialect || "").trim().toLowerCase();
  switch (value) {
    case "postgres":
    case "postgresql":
    case "pg":
      return "postgresql";
    case "mysql":
      return "mysql";
    case "mariadb":
      return "mariadb";
    case "sqlite":
    case "sqlite3":
      return "sqlite";
    case "duckdb":
      return "duckdb";
    case "clickhouse":
      return "clickhouse";
    case "mongo":
    case "mongodb":
      return "mongodb";
    default:
      return "postgresql";
  }
}

function isMySqlCommentStart(input: string, dashIndex: number): boolean {
  const nextIdx = dashIndex + 2;
  if (nextIdx >= input.length) return true;
  const nextChar = input[nextIdx];
  const code = nextChar.charCodeAt(0);
  return (code >= 0x00 && code <= 0x1f) || code === 0x7f || /\s/.test(nextChar);
}

/**
 * Split a SQL fragment into quoted and unquoted segments, preserving
 * single-quoted string literals, dollar-quoted PostgreSQL string literals,
 * and double-quoted/backtick-quoted identifiers.
 */
function splitSqlQuoted(
  input: string,
  dialect?: CanonicalDialect,
): Array<{ text: string; quoted: boolean; quoteChar?: string; comment?: boolean }> {
  const parts: Array<{ text: string; quoted: boolean; quoteChar?: string; comment?: boolean }> = [];
  const isMySqlLikeDashComment = dialect === "mysql" || dialect === "mariadb";
  let buf = "";
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      if (buf) {
        parts.push({ text: buf, quoted: false });
        buf = "";
      }
      const quote = ch;
      let token = quote;
      i++;
      while (i < input.length) {
        const c = input[i];
        token += c;
        if (c === "\\" && i + 1 < input.length) {
          i++;
          token += input[i];
          i++;
          continue;
        }
        if (c === quote) {
          if (i + 1 < input.length && input[i + 1] === quote) {
            i++;
            token += input[i];
            i++;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      parts.push({ text: token, quoted: true, quoteChar: quote });
    } else if (
      (ch === "-" &&
        input[i + 1] === "-" &&
        (!isMySqlLikeDashComment || isMySqlCommentStart(input, i))) ||
      (ch === "#" && (dialect === "mysql" || dialect === "mariadb"))
    ) {
      if (buf) {
        parts.push({ text: buf, quoted: false });
        buf = "";
      }
      let end = i + (ch === "#" ? 1 : 2);
      while (end < input.length && input[end] !== "\n" && input[end] !== "\r") {
        end++;
      }
      if (end < input.length) {
        while (end < input.length && /\s/.test(input[end])) {
          end++;
        }
      }
      parts.push({ text: input.slice(i, end), quoted: false, comment: true });
      i = end;
    } else if (ch === "/" && input[i + 1] === "*") {
      if (buf) {
        parts.push({ text: buf, quoted: false });
        buf = "";
      }
      const closeIdx = input.indexOf("*/", i + 2);
      const end = closeIdx === -1 ? input.length : closeIdx + 2;
      parts.push({ text: input.slice(i, end), quoted: false, comment: true });
      i = end;
    } else if (ch === "$") {
      // Only start a dollar-quoted string when NOT immediately preceded by an identifier character
      const prevTail = i > 0 ? input.slice(Math.max(0, i - 2), i) : "";
      const precededByIdent = i > 0 && /[\p{L}\p{N}_$]$/u.test(prevTail);
      if (!precededByIdent) {
        const dollarMatch = input.slice(i).match(/^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u);
        if (dollarMatch) {
          const delim = dollarMatch[0];
          const closeIdx = input.indexOf(delim, i + delim.length);
          if (closeIdx !== -1) {
            if (buf) {
              parts.push({ text: buf, quoted: false });
              buf = "";
            }
            const end = closeIdx + delim.length;
            parts.push({ text: input.slice(i, end), quoted: true, quoteChar: "$" });
            i = end;
            continue;
          }
        }
      }
      buf += ch;
      i++;
    } else {
      buf += ch;
      i++;
    }
  }

  if (buf) {
    parts.push({ text: buf, quoted: false });
  }
  return parts;
}

/**
 * Canonicalize a SQL column type string for a given dialect.
 * Collapses whitespace, lowercases, and normalizes dialect-specific aliases
 * (e.g. Postgres `int4` -> `integer`, MySQL `int(11)` -> `int`) outside quoted values.
 */
export function canonicalizeType(
  rawType: string | null | undefined,
  dialect: CanonicalDialect,
): string {
  if (!rawType) return "unknown";
  const trimmed = rawType.trim();
  if (!trimmed) return "unknown";

  let normalized = splitSqlQuoted(trimmed, dialect)
    .map((part) => {
      if (part.quoted) return part.text;
      return part.text
        .toLowerCase()
        .replace(/\s+/g, " ")
        .replace(/\s*\(\s*/g, "(")
        .replace(/\s*\)/g, ")")
        .replace(/\)(?=[a-z])/g, ") ")
        .replace(/\s*,\s*/g, ", ");
    })
    .join("");

  if (dialect === "postgresql" || dialect === "duckdb") {
    normalized = normalized
      .replace(/^character varying(\(.*\))?$/, "varchar$1")
      .replace(/^character(\(.*\))?$/, "char$1")
      .replace(/^decimal(\(.*\))?$/, "numeric$1");

    const pgAliases: Record<string, string> = {
      int4: "integer",
      int: "integer",
      int8: "bigint",
      int2: "smallint",
      bool: "boolean",
      float4: "real",
      float8: dialect === "duckdb" ? "double" : "double precision",
      timestamptz: "timestamp with time zone",
      timetz: "time with time zone",
      serial4: "serial",
      serial8: "bigserial",
      serial2: "smallserial",
    };
    if (Object.prototype.hasOwnProperty.call(pgAliases, normalized)) {
      return pgAliases[normalized];
    }
    return normalized;
  }

  if (dialect === "mysql" || dialect === "mariadb") {
    // Strip integer display widths like int(11), bigint(20), tinyint(4)
    normalized = normalized.replace(
      /^(tinyint|smallint|mediumint|int|integer|bigint)\(\d+\)(\s+unsigned)?$/,
      (_m, base, unsigned) => {
        const canonicalBase = base === "integer" ? "int" : base;
        return `${canonicalBase}${unsigned || ""}`;
      },
    );
    if (normalized === "integer") return "int";
    if (normalized === "integer unsigned") return "int unsigned";
    if (normalized === "bool") return "boolean";
    return normalized;
  }

  if (dialect === "sqlite") {
    if (normalized === "int") return "integer";
    if (normalized === "bool") return "boolean";
    return normalized;
  }

  return normalized;
}

const SQL_RESERVED_KEYWORDS: ReadonlySet<string> = new Set([
  "all",
  "alter",
  "analyse",
  "analyze",
  "and",
  "any",
  "array",
  "as",
  "asc",
  "asymmetric",
  "authorization",
  "begin",
  "between",
  "binary",
  "both",
  "by",
  "case",
  "cast",
  "check",
  "collate",
  "collation",
  "column",
  "commit",
  "concurrently",
  "constraint",
  "create",
  "cross",
  "current_catalog",
  "current_date",
  "current_role",
  "current_schema",
  "current_time",
  "current_timestamp",
  "current_user",
  "default",
  "deferrable",
  "delete",
  "desc",
  "distinct",
  "do",
  "drop",
  "else",
  "end",
  "except",
  "exists",
  "false",
  "fetch",
  "filter",
  "for",
  "foreign",
  "freeze",
  "from",
  "full",
  "grant",
  "group",
  "having",
  "if",
  "ilike",
  "in",
  "index",
  "initially",
  "inner",
  "insert",
  "intersect",
  "into",
  "is",
  "isnull",
  "join",
  "key",
  "lateral",
  "leading",
  "left",
  "like",
  "limit",
  "localtime",
  "localtimestamp",
  "natural",
  "not",
  "notnull",
  "null",
  "nulls",
  "offset",
  "on",
  "only",
  "or",
  "order",
  "outer",
  "over",
  "overlaps",
  "partition",
  "placing",
  "primary",
  "references",
  "returning",
  "revoke",
  "right",
  "rollback",
  "row",
  "rows",
  "schema",
  "select",
  "session_user",
  "set",
  "similar",
  "some",
  "symmetric",
  "system_user",
  "table",
  "tablesample",
  "then",
  "to",
  "trailing",
  "trigger",
  "true",
  "truncate",
  "type",
  "union",
  "unique",
  "update",
  "user",
  "using",
  "values",
  "variadic",
  "verbose",
  "view",
  "when",
  "where",
  "window",
  "with",
]);

const DIALECT_EXTRA_RESERVED_KEYWORDS: Partial<Record<CanonicalDialect, ReadonlySet<string>>> = {
  mysql: new Set([
    "accessible",
    "add",
    "asensitive",
    "before",
    "bigint",
    "blob",
    "call",
    "cascade",
    "change",
    "char",
    "character",
    "condition",
    "continue",
    "convert",
    "cube",
    "cume_dist",
    "cursor",
    "database",
    "databases",
    "dec",
    "decimal",
    "declare",
    "delayed",
    "dense_rank",
    "describe",
    "deterministic",
    "distinctrow",
    "div",
    "double",
    "dual",
    "each",
    "elseif",
    "empty",
    "enclosed",
    "escaped",
    "exit",
    "explain",
    "first_value",
    "float",
    "force",
    "fulltext",
    "function",
    "generated",
    "get",
    "grouping",
    "groups",
    "high_priority",
    "ignore",
    "infile",
    "inout",
    "insensitive",
    "int",
    "integer",
    "interval",
    "iterate",
    "json_table",
    "keys",
    "kill",
    "lag",
    "last_value",
    "lead",
    "leave",
    "linear",
    "lines",
    "load",
    "lock",
    "long",
    "longblob",
    "longtext",
    "loop",
    "low_priority",
    "match",
    "maxvalue",
    "mediumblob",
    "mediumint",
    "mediumtext",
    "mod",
    "modifies",
    "no_write_to_binlog",
    "nth_value",
    "ntile",
    "numeric",
    "of",
    "optimize",
    "option",
    "optionally",
    "out",
    "outfile",
    "percent_rank",
    "persist",
    "persist_only",
    "precision",
    "procedure",
    "purge",
    "range",
    "rank",
    "read",
    "reads",
    "read_write",
    "real",
    "recursive",
    "regexp",
    "release",
    "rename",
    "repeat",
    "replace",
    "require",
    "resignal",
    "restrict",
    "return",
    "rlike",
    "row_number",
    "schemas",
    "sensitive",
    "separator",
    "show",
    "signal",
    "smallint",
    "spatial",
    "specific",
    "sql",
    "sqlexception",
    "sqlstate",
    "sqlwarning",
    "ssl",
    "starting",
    "stored",
    "straight_join",
    "system",
    "terminated",
    "tinyblob",
    "tinyint",
    "tinytext",
    "undo",
    "unlock",
    "unsigned",
    "usage",
    "use",
    "utc_date",
    "utc_time",
    "utc_timestamp",
    "varbinary",
    "varchar",
    "varying",
    "virtual",
    "while",
    "write",
    "xor",
    "zerofill",
  ]),
  mariadb: new Set([
    "accessible",
    "add",
    "asensitive",
    "before",
    "bigint",
    "blob",
    "call",
    "cascade",
    "change",
    "char",
    "character",
    "condition",
    "continue",
    "convert",
    "cursor",
    "database",
    "databases",
    "dec",
    "decimal",
    "declare",
    "delayed",
    "describe",
    "deterministic",
    "distinctrow",
    "div",
    "double",
    "dual",
    "each",
    "elseif",
    "enclosed",
    "escaped",
    "exit",
    "explain",
    "float",
    "force",
    "fulltext",
    "generated",
    "get",
    "high_priority",
    "ignore",
    "infile",
    "inout",
    "insensitive",
    "int",
    "integer",
    "interval",
    "iterate",
    "keys",
    "kill",
    "leave",
    "linear",
    "lines",
    "load",
    "lock",
    "long",
    "longblob",
    "longtext",
    "loop",
    "low_priority",
    "match",
    "maxvalue",
    "mediumblob",
    "mediumint",
    "mediumtext",
    "mod",
    "modifies",
    "no_write_to_binlog",
    "numeric",
    "optimize",
    "option",
    "optionally",
    "out",
    "outfile",
    "precision",
    "procedure",
    "purge",
    "range",
    "read",
    "reads",
    "read_write",
    "real",
    "recursive",
    "regexp",
    "release",
    "rename",
    "repeat",
    "replace",
    "require",
    "resignal",
    "restrict",
    "return",
    "rlike",
    "schemas",
    "sensitive",
    "separator",
    "show",
    "signal",
    "smallint",
    "spatial",
    "specific",
    "sql",
    "sqlexception",
    "sqlstate",
    "sqlwarning",
    "ssl",
    "starting",
    "stored",
    "straight_join",
    "terminated",
    "tinyblob",
    "tinyint",
    "tinytext",
    "undo",
    "unlock",
    "unsigned",
    "usage",
    "use",
    "utc_date",
    "utc_time",
    "utc_timestamp",
    "varbinary",
    "varchar",
    "varying",
    "virtual",
    "while",
    "write",
    "xor",
    "zerofill",
  ]),
  sqlite: new Set([
    "abort",
    "action",
    "add",
    "after",
    "always",
    "attach",
    "autoincrement",
    "before",
    "cascade",
    "conflict",
    "current",
    "database",
    "deferred",
    "detach",
    "each",
    "escape",
    "exclude",
    "exclusive",
    "explain",
    "fail",
    "first",
    "following",
    "generated",
    "glob",
    "groups",
    "ignore",
    "immediate",
    "indexed",
    "instead",
    "last",
    "match",
    "materialized",
    "no",
    "nothing",
    "of",
    "others",
    "plan",
    "pragma",
    "preceding",
    "query",
    "raise",
    "range",
    "recursive",
    "regexp",
    "reindex",
    "release",
    "rename",
    "replace",
    "restrict",
    "savepoint",
    "temp",
    "temporary",
    "ties",
    "transaction",
    "unbounded",
    "vacuum",
    "virtual",
    "without",
  ]),
  duckdb: new Set([
    "anti",
    "asof",
    "describe",
    "pivot",
    "positional",
    "qualify",
    "semi",
    "summarize",
    "try_cast",
    "unpivot",
  ]),
  clickhouse: new Set([
    "final",
    "format",
    "global",
    "paste",
    "prewhere",
    "sample",
    "settings",
    "totals",
  ]),
};

function isNonUnquotableKeyword(identifier: string, dialect?: CanonicalDialect): boolean {
  if (SQL_RESERVED_KEYWORDS.has(identifier)) return true;
  if (dialect) {
    return DIALECT_EXTRA_RESERVED_KEYWORDS[dialect]?.has(identifier) ?? false;
  }
  return false;
}

/**
 * Normalize SQL expressions (defaults, check constraints, index predicates, view definitions).
 * Collapses whitespace outside quoted literals/identifiers while preserving all quoted tokens verbatim
 * and keeping line-comment newline terminators intact.
 */
export function normalizeExpression(
  expr: string | null | undefined,
  dialect?: CanonicalDialect,
): string | null {
  if (expr === null || expr === undefined) return null;
  const trimmed = String(expr).trim();
  if (!trimmed) return null;

  return splitSqlQuoted(trimmed, dialect)
    .map((part, idx, parts) => {
      if (part.quoted) {
        return part.text;
      }
      if (part.comment) {
        return part.text.startsWith("--") || part.text.startsWith("#")
          ? part.text.replace(/\r?\n\s*$/, "\n")
          : part.text;
      }
      if (
        dialect === "postgresql" &&
        idx > 0 &&
        idx < parts.length - 1 &&
        parts[idx - 1].quoted &&
        parts[idx - 1].quoteChar === "'" &&
        parts[idx + 1].quoted &&
        parts[idx + 1].quoteChar === "'" &&
        /^\s*[\r\n]\s*$/.test(part.text)
      ) {
        return "\n";
      }
      return part.text.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
    })
    .join("")
    .trim();
}

/**
 * Compute a dialect-aware comparison-only form of a SQL expression that equates
 * simple unquoted identifiers with quoted lowercase non-keyword identifiers
 * without mutating the executable SQL stored on the AST.
 */
export function normalizeExpressionForComparison(
  expr: string | null | undefined,
  dialect?: CanonicalDialect,
): string | null {
  const normalized = normalizeExpression(expr, dialect);
  if (normalized === null) return null;

  const isMySqlLike = dialect === "mysql" || dialect === "mariadb" || dialect === "clickhouse";
  const allowedQuotes = isMySqlLike
    ? new Set(["`"])
    : dialect === "sqlite"
      ? new Set(['"', "`"])
      : new Set(['"']);

  return splitSqlQuoted(normalized, dialect)
    .map((part) => {
      if (!part.quoted || !part.quoteChar || !allowedQuotes.has(part.quoteChar)) {
        return part.text;
      }
      const inner = part.text.slice(1, -1);
      if (/^[a-z_][a-z0-9_]*$/.test(inner) && !isNonUnquotableKeyword(inner, dialect)) {
        return inner;
      }
      return part.text;
    })
    .join("")
    .trim();
}

function isInternalTable(name: string): boolean {
  return INTERNAL_MIGRATION_TABLES.has(name.toLowerCase());
}

function normalizeRule(rule?: string | null): string {
  return (rule || "NO ACTION").trim().toUpperCase();
}

function normalizeColumns(
  rawColumns: any[] | undefined,
  dialect: CanonicalDialect,
): CanonicalColumn[] {
  const cols: CanonicalColumn[] = (rawColumns || []).map((c: any, idx: number) => ({
    name: String(c.name),
    type: canonicalizeType(c.type, dialect),
    nullable: c.nullable !== undefined ? Boolean(c.nullable) : !c.not_nullable,
    isPrimaryKey: Boolean(c.isPrimaryKey ?? c.is_primary_key),
    isForeignKey: Boolean(c.isForeignKey ?? c.is_foreign_key),
    defaultValue: normalizeExpression(c.defaultValue ?? c.default_value ?? null, dialect),
    isUnique: Boolean(c.isUnique ?? c.is_unique),
    isSerial: Boolean(c.isSerial ?? c.is_serial),
    ordinalPosition: Number(c.ordinalPosition ?? c.ordinal_position ?? idx + 1),
    comment: c.comment ?? null,
  }));

  cols.sort((a, b) => compareNames(a.name, b.name));
  return cols;
}

function normalizeIndexes(
  rawIndexes: any[] | undefined,
  dialect: CanonicalDialect,
): CanonicalIndex[] {
  if (!rawIndexes || rawIndexes.length === 0) return [];

  // Already grouped (IndexSnapshot[] / CanonicalIndex[])
  if (Array.isArray(rawIndexes[0]?.columns)) {
    const result: CanonicalIndex[] = rawIndexes.map((idx: any) => ({
      name: String(idx.name),
      columns: [...idx.columns].map(String),
      unique: Boolean(idx.unique),
      partial: normalizeExpression(idx.partial ?? null, dialect),
      ...(idx.indexType ? { indexType: String(idx.indexType).toLowerCase() } : {}),
    }));
    result.sort((a, b) => compareNames(a.name, b.name));
    return result;
  }

  // Flat rows (IndexInfo[] from live connector introspection)
  const grouped = new Map<
    string,
    {
      name: string;
      cols: Array<{ name: string; pos: number }>;
      unique: boolean;
      partial: string | null;
      indexType?: string;
    }
  >();

  for (const row of rawIndexes) {
    const name = String(row.index_name || row.name);
    if (!grouped.has(name)) {
      grouped.set(name, {
        name,
        cols: [],
        unique: Boolean(row.is_unique ?? row.unique),
        partial: normalizeExpression(row.predicate ?? row.partial ?? null, dialect),
        indexType: row.index_type ? String(row.index_type).toLowerCase() : undefined,
      });
    }
    const entry = grouped.get(name)!;
    const colName = row.column_name ?? row.column;
    if (colName) {
      entry.cols.push({
        name: String(colName),
        pos: Number(row.seq_in_index ?? row.ordinal_position ?? entry.cols.length + 1),
      });
    }
  }

  const result: CanonicalIndex[] = Array.from(grouped.values()).map((g) => {
    g.cols.sort((a, b) => a.pos - b.pos);
    return {
      name: g.name,
      columns: g.cols.map((c) => c.name),
      unique: g.unique,
      partial: g.partial,
      ...(g.indexType ? { indexType: g.indexType } : {}),
    };
  });

  result.sort((a, b) => compareNames(a.name, b.name));
  return result;
}

function normalizeForeignKeys(rawFks: any[] | undefined): CanonicalForeignKey[] {
  if (!rawFks || rawFks.length === 0) return [];

  // Already grouped (ForeignKeySnapshot[] / CanonicalForeignKey[])
  if (Array.isArray(rawFks[0]?.columns)) {
    const result: CanonicalForeignKey[] = rawFks.map((fk: any) => ({
      name: String(fk.name),
      columns: [...fk.columns].map(String),
      referencedSchema: String(fk.referencedSchema || ""),
      referencedTable: String(fk.referencedTable),
      referencedColumns: [...(fk.referencedColumns || [])].map(String),
      onDelete: normalizeRule(fk.onDelete),
      onUpdate: normalizeRule(fk.onUpdate),
    }));
    result.sort((a, b) => compareNames(a.name, b.name));
    return result;
  }

  // Flat rows (ForeignKeyInfo[] from live connector introspection)
  const grouped = new Map<
    string,
    {
      name: string;
      pairs: Array<{ sourceCol: string; targetCol: string; pos: number }>;
      referencedSchema: string;
      referencedTable: string;
      onDelete: string;
      onUpdate: string;
    }
  >();

  for (const row of rawFks) {
    const name = String(row.constraint_name || row.name);
    if (!grouped.has(name)) {
      grouped.set(name, {
        name,
        pairs: [],
        referencedSchema: String(row.target_schema || row.referencedSchema || ""),
        referencedTable: String(row.target_table || row.referencedTable || ""),
        onDelete: normalizeRule(row.delete_rule ?? row.onDelete),
        onUpdate: normalizeRule(row.update_rule ?? row.onUpdate),
      });
    }
    const entry = grouped.get(name)!;
    if (row.source_column) {
      entry.pairs.push({
        sourceCol: String(row.source_column),
        targetCol: String(row.target_column || ""),
        pos: Number(row.ordinal_position ?? entry.pairs.length + 1),
      });
    }
  }

  const result: CanonicalForeignKey[] = Array.from(grouped.values()).map((g) => {
    g.pairs.sort((a, b) => a.pos - b.pos);
    return {
      name: g.name,
      columns: g.pairs.map((p) => p.sourceCol),
      referencedSchema: g.referencedSchema,
      referencedTable: g.referencedTable,
      referencedColumns: g.pairs.map((p) => p.targetCol),
      onDelete: g.onDelete,
      onUpdate: g.onUpdate,
    };
  });

  result.sort((a, b) => compareNames(a.name, b.name));
  return result;
}

function normalizeChecks(
  rawChecks: any[] | undefined,
  dialect: CanonicalDialect,
): CanonicalCheck[] {
  const checks: CanonicalCheck[] = (rawChecks || []).map((c: any) => ({
    name: String(c.name ?? c.constraint_name),
    expression:
      normalizeExpression(c.expression ?? c.definition ?? c.check_clause ?? "", dialect) || "",
  }));
  checks.sort((a, b) => compareNames(a.name, b.name));
  return checks;
}

function normalizeEnums(rawEnums: any[] | undefined): CanonicalEnum[] {
  if (!rawEnums || rawEnums.length === 0) return [];

  // Already grouped ({ name, values })
  if (Array.isArray(rawEnums[0]?.values)) {
    const result: CanonicalEnum[] = rawEnums.map((e: any) => ({
      name: String(e.name),
      values: [...e.values].map(String),
    }));
    result.sort((a, b) => compareNames(a.name, b.name));
    return result;
  }

  // Flat rows ({ enum_name, enum_value })
  const grouped = new Map<string, string[]>();
  for (const row of rawEnums) {
    const name = String(row.enum_name || row.name);
    if (!grouped.has(name)) grouped.set(name, []);
    if (row.enum_value !== undefined) {
      grouped.get(name)!.push(String(row.enum_value));
    }
  }

  const result: CanonicalEnum[] = Array.from(grouped.entries()).map(([name, values]) => ({
    name,
    values,
  }));
  result.sort((a, b) => compareNames(a.name, b.name));
  return result;
}

function normalizeViews(rawViews: any[] | undefined, dialect: CanonicalDialect): CanonicalView[] {
  const views: CanonicalView[] = (rawViews || []).map((v: any) => {
    const columns = Array.isArray(v.columns)
      ? v.columns.map((c: unknown) => String(c)).filter(Boolean)
      : undefined;
    return {
      name: String(v.name),
      definition: normalizeExpression(v.definition, dialect) || "",
      ...(columns && columns.length > 0 ? { columns } : {}),
    };
  });
  views.sort((a, b) => compareNames(a.name, b.name));
  return views;
}

function normalizePrimaryKeyColumns(t: any): string[] | undefined {
  const seen = new Set<string>();
  const addUnique = (name: string, out: string[]) => {
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  };

  if (Array.isArray(t.primaryKeyColumns) && t.primaryKeyColumns.length > 0) {
    const out: string[] = [];
    for (const col of t.primaryKeyColumns) {
      addUnique(String(col), out);
    }
    if (out.length > 0) return out;
  }

  if (Array.isArray(t.primaryKeys) && t.primaryKeys.length > 0) {
    const out: string[] = [];
    for (const pk of t.primaryKeys) {
      const name =
        typeof pk === "string" ? pk : String(pk?.column_name ?? pk?.columnName ?? pk?.name ?? "");
      addUnique(name, out);
    }
    if (out.length > 0) return out;
  }

  // Do not infer composite or single-column PK order from column ordinalPosition when
  // explicit primaryKeyColumns/primaryKeys metadata is absent; leave primaryKeyColumns undefined.
  return undefined;
}

function normalizeSqlSchemaArray(rawSchemas: any[], dialect: CanonicalDialect): CanonicalSchema[] {
  const schemas: CanonicalSchema[] = (rawSchemas || []).map((s: any) => {
    const tables: CanonicalTable[] = (s.tables || [])
      .filter((t: any) => t?.name && !isInternalTable(String(t.name)))
      .map((t: any) => {
        const primaryKeyColumns = normalizePrimaryKeyColumns(t);
        return {
          name: String(t.name),
          type: String(t.type || "BASE TABLE").toUpperCase(),
          columns: normalizeColumns(t.columns, dialect),
          ...(primaryKeyColumns && primaryKeyColumns.length > 0 ? { primaryKeyColumns } : {}),
          indexes: normalizeIndexes(t.indexes, dialect),
          foreignKeys: normalizeForeignKeys(t.foreignKeys),
          checks: normalizeChecks(t.checks ?? t.checkConstraints, dialect),
          comment: t.comment ?? null,
        };
      });
    tables.sort((a, b) => compareNames(a.name, b.name));

    const enums = normalizeEnums(s.enums ?? s.enumTypes);
    const views = normalizeViews(s.views, dialect);

    return {
      name: String(s.name),
      tables,
      enums,
      views,
    };
  });

  schemas.sort((a, b) => compareNames(a.name, b.name));
  return schemas;
}

/**
 * Normalize a saved SchemaFile (or SchemaSnapshot[]) into a CanonicalSchemaAST.
 */
export function normalizeSchemaFile(
  input:
    | SchemaFile
    | {
        dialect?: string;
        engine?: string;
        schemas?: SchemaSnapshot[];
        collections?: MongoIntrospectionInput[];
      },
  dialectOverride?: string | CanonicalDialect,
): CanonicalSchemaAST {
  const dialect = normalizeDialect(
    dialectOverride ?? (input as any)?.engine ?? (input as any)?.dialect,
  );
  if (dialect === "mongodb") {
    const rawCollections = (input as any)?.collections || [];
    return normalizeMongoIntrospection(rawCollections);
  }
  const schemas = normalizeSqlSchemaArray((input as any)?.schemas || [], dialect);
  return { dialect, schemas };
}

/**
 * Normalize a live SQL introspection result (from `QueryExecutor.listSchemas`)
 * into a CanonicalSchemaAST.
 */
export function normalizeLiveSqlSchemas(
  liveResult: { schemas?: any[] } | any[],
  dialect: string | CanonicalDialect,
): CanonicalSchemaAST {
  const canonicalDialect = normalizeDialect(dialect);
  const rawSchemas = Array.isArray(liveResult) ? liveResult : liveResult?.schemas || [];
  const schemas = normalizeSqlSchemaArray(rawSchemas, canonicalDialect);
  return { dialect: canonicalDialect, schemas };
}

export interface MongoIntrospectionInput {
  name: string;
  type?: "collection" | "view";
  indexes?: Array<{
    name: string;
    key: Record<string, number | string>;
    unique?: boolean;
    sparse?: boolean;
    expireAfterSeconds?: number;
    partialFilterExpression?: Record<string, unknown> | null;
  }>;
  validator?: Record<string, unknown> | null;
  validationLevel?: string | null;
  validationAction?: string | null;
}

/**
 * Normalize MongoDB collections, indexes, and validators into a CanonicalSchemaAST.
 */
export function normalizeMongoIntrospection(
  rawCollections: MongoIntrospectionInput[],
): CanonicalSchemaAST {
  const collections: CanonicalCollection[] = (rawCollections || [])
    .filter((c) => c?.name && !isInternalTable(c.name) && !c.name.startsWith("system."))
    .map((c) => {
      const indexes: CanonicalMongoIndex[] = (c.indexes || []).map((idx) => ({
        name: String(idx.name),
        key: idx.key || {},
        unique: Boolean(idx.unique),
        sparse: Boolean(idx.sparse),
        ...(idx.expireAfterSeconds !== undefined
          ? { expireAfterSeconds: idx.expireAfterSeconds }
          : {}),
        partialFilterExpression: idx.partialFilterExpression ?? null,
      }));
      indexes.sort((a, b) => compareNames(a.name, b.name));

      return {
        name: String(c.name),
        type: c.type === "view" ? "view" : "collection",
        indexes,
        validator: c.validator ?? null,
        validationLevel: c.validationLevel ?? null,
        validationAction: c.validationAction ?? null,
      };
    });

  collections.sort((a, b) => compareNames(a.name, b.name));
  return {
    dialect: "mongodb",
    schemas: [],
    collections,
  };
}
