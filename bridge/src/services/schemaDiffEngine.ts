/**
 * Schema Diff Engine
 *
 * Pure AST comparison engine that diffs two CanonicalSchemaAST trees
 * (SQL or MongoDB) and produces classified, deterministic SchemaDiffResult items.
 */

import type {
  CanonicalCollection,
  CanonicalColumn,
  CanonicalDialect,
  CanonicalMongoIndex,
  CanonicalSchemaAST,
  CanonicalTable,
  DiffSeverity,
  SchemaDiffItem,
  SchemaDiffResult,
  SchemaDiffSummary,
} from "../types/schemaDiff";
import { normalizeExpressionForComparison } from "./schemaSnapshotNormalizer";

export interface DiffSchemasOptions {
  sourceLabel?: string;
  targetLabel?: string;
  detectRenames?: boolean;
}

/** Deterministic JSON serialization with sorted object keys. */
function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

const INT_RANKS: Record<string, number> = {
  tinyint: 1,
  smallint: 2,
  mediumint: 3,
  int: 4,
  integer: 4,
  bigint: 5,
};

const FLOAT_RANKS: Record<string, number> = {
  real: 1,
  float: 1,
  double: 2,
  "double precision": 2,
};

function parseSizedType(typeStr: string): { base: string; params: number[] } | null {
  const match = typeStr.match(/^([a-z][a-z0-9\s]*)\(\s*([+-]?\d+(?:\s*,\s*[+-]?\d+)*)\s*\)$/);
  if (!match) return null;
  const base = match[1].trim();
  const params = match[2].split(",").map((p) => parseInt(p.trim(), 10));
  return { base, params };
}

function isNumericPrecisionType(base: string): boolean {
  return base === "numeric" || base === "decimal";
}

/**
 * Determine whether changing a column type from `fromType` to `toType`
 * narrows its value range or length (potentially truncating data).
 */
export function isTypeNarrowing(fromType: string, toType: string): boolean {
  const from = fromType.trim().toLowerCase();
  const to = toType.trim().toLowerCase();
  if (from === to) return false;

  if (INT_RANKS[from] !== undefined && INT_RANKS[to] !== undefined) {
    return INT_RANKS[to] < INT_RANKS[from];
  }

  if (FLOAT_RANKS[from] !== undefined && FLOAT_RANKS[to] !== undefined) {
    return FLOAT_RANKS[to] < FLOAT_RANKS[from];
  }

  // Unbounded text -> bounded varchar/char
  if (from === "text" && /^(varchar|char)\(\d+\)$/.test(to)) {
    return true;
  }

  const parsedFrom = parseSizedType(from);
  const parsedTo = parseSizedType(to);
  if (isNumericPrecisionType(from) && parsedTo && isNumericPrecisionType(parsedTo.base)) {
    return true;
  }
  if (parsedFrom && parsedTo) {
    if (isNumericPrecisionType(parsedFrom.base) && isNumericPrecisionType(parsedTo.base)) {
      const fromPrecision = parsedFrom.params[0];
      const fromScale = parsedFrom.params[1] ?? 0;
      const toPrecision = parsedTo.params[0];
      const toScale = parsedTo.params[1] ?? 0;
      const fromIntDigits = fromPrecision - fromScale;
      const toIntDigits = toPrecision - toScale;
      return toIntDigits < fromIntDigits || toScale < fromScale;
    }

    if (parsedFrom.base === parsedTo.base) {
      if (parsedFrom.params.length === 1 && parsedTo.params.length === 1) {
        return parsedTo.params[0] < parsedFrom.params[0];
      }
      if (parsedFrom.params.length >= 2 && parsedTo.params.length >= 2) {
        const fromIntDigits = parsedFrom.params[0] - parsedFrom.params[1];
        const toIntDigits = parsedTo.params[0] - parsedTo.params[1];
        return toIntDigits < fromIntDigits || parsedTo.params[1] < parsedFrom.params[1];
      }
    }
  }

  return false;
}

function classifyColumnModification(before: CanonicalColumn, after: CanonicalColumn): DiffSeverity {
  if (isTypeNarrowing(before.type, after.type)) {
    return "destructive";
  }
  // Making a nullable column NOT NULL can fail on existing NULL rows even when a default is set
  if (before.nullable && !after.nullable) {
    return "destructive";
  }
  return "warning";
}

function describeColumnChanges(before: CanonicalColumn, after: CanonicalColumn): string {
  const changes: string[] = [];
  if (before.type !== after.type) changes.push(`type ${before.type} -> ${after.type}`);
  if (before.nullable !== after.nullable) {
    changes.push(
      after.nullable
        ? "NULLABLE"
        : "NOT NULL (requires backfill or verification that no NULL rows exist)",
    );
  }
  if (before.defaultValue !== after.defaultValue) {
    changes.push(`default ${before.defaultValue ?? "none"} -> ${after.defaultValue ?? "none"}`);
  }
  if (before.isPrimaryKey !== after.isPrimaryKey) {
    changes.push(after.isPrimaryKey ? "added PK" : "removed PK");
  }
  if (before.isUnique !== after.isUnique) {
    changes.push(after.isUnique ? "added UNIQUE" : "removed UNIQUE");
  }
  if ((before.comment ?? null) !== (after.comment ?? null)) {
    changes.push("comment changed");
  }
  return changes.join(", ");
}

function buildItemId(
  type: SchemaDiffItem["type"],
  schema: string | undefined,
  tableOrCollection: string,
  objectName?: string,
): string {
  return JSON.stringify([type, schema || "", tableOrCollection, objectName || ""]);
}

function tableSignature(table: CanonicalTable): Set<string> {
  return new Set(table.columns.map((c) => `${c.name}:${c.type}`));
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function detectTableRenames(
  items: SchemaDiffItem[],
  sourceTablesBySchema: Map<string, Map<string, CanonicalTable>>,
  targetTablesBySchema: Map<string, Map<string, CanonicalTable>>,
): void {
  const dropped = items.filter((i) => i.type === "TABLE_DROPPED");
  const added = items.filter((i) => i.type === "TABLE_ADDED");
  const matchedAdded = new Set<string>();

  for (const dropItem of dropped) {
    const schema = dropItem.schema || "";
    const srcTable = sourceTablesBySchema.get(schema)?.get(dropItem.tableOrCollection);
    if (!srcTable || srcTable.columns.length === 0) continue;

    const srcSig = tableSignature(srcTable);
    let bestMatch: SchemaDiffItem | null = null;
    let bestScore = 0;

    for (const addItem of added) {
      if ((addItem.schema || "") !== schema) continue;
      if (matchedAdded.has(addItem.id)) continue;

      const tgtTable = targetTablesBySchema.get(schema)?.get(addItem.tableOrCollection);
      if (!tgtTable || tgtTable.columns.length === 0) continue;

      const score = jaccardSimilarity(srcSig, tableSignature(tgtTable));
      if (score >= 0.6 && score > bestScore) {
        bestScore = score;
        bestMatch = addItem;
      }
    }

    if (bestMatch) {
      matchedAdded.add(bestMatch.id);
      dropItem.renameCandidate = bestMatch.tableOrCollection;
      bestMatch.renameCandidate = dropItem.tableOrCollection;
    }
  }
}

function detectColumnRenames(items: SchemaDiffItem[]): void {
  const dropped = items.filter((i) => i.type === "COLUMN_DROPPED");
  const added = items.filter((i) => i.type === "COLUMN_ADDED");
  const matchedAdded = new Set<string>();

  for (const dropItem of dropped) {
    const beforeCol = dropItem.before as CanonicalColumn | undefined;
    if (!beforeCol) continue;

    for (const addItem of added) {
      if (matchedAdded.has(addItem.id)) continue;
      if (
        (addItem.schema || "") !== (dropItem.schema || "") ||
        addItem.tableOrCollection !== dropItem.tableOrCollection
      ) {
        continue;
      }
      const afterCol = addItem.after as CanonicalColumn | undefined;
      if (!afterCol) continue;

      if (beforeCol.type === afterCol.type && beforeCol.nullable === afterCol.nullable) {
        matchedAdded.add(addItem.id);
        dropItem.renameCandidate = afterCol.name;
        addItem.renameCandidate = beforeCol.name;
        break;
      }
    }
  }
}

function getEffectivePrimaryKeyColumns(table: CanonicalTable): string[] {
  if (table.primaryKeyColumns !== undefined) {
    return table.primaryKeyColumns;
  }
  return [...table.columns]
    .filter((c) => c.isPrimaryKey)
    .sort((a, b) => a.ordinalPosition - b.ordinalPosition)
    .map((c) => c.name);
}

function primaryKeysMatch(
  srcTable: CanonicalTable,
  tgtTable: CanonicalTable,
  srcPkCols: string[],
  tgtPkCols: string[],
): boolean {
  if (srcTable.primaryKeyColumns !== undefined && tgtTable.primaryKeyColumns !== undefined) {
    return (
      srcPkCols.length === tgtPkCols.length && srcPkCols.every((col, idx) => col === tgtPkCols[idx])
    );
  }

  // Either side lacks ordered primaryKeyColumns metadata (e.g., legacy column-flag-only
  // snapshots): compare PK column sets without order sensitivity.
  const srcSet = new Set(srcPkCols);
  const tgtSet = new Set(tgtPkCols);
  return srcSet.size === tgtSet.size && Array.from(srcSet).every((col) => tgtSet.has(col));
}

function diffTableObjects(
  schemaName: string,
  srcTable: CanonicalTable,
  tgtTable: CanonicalTable,
  items: SchemaDiffItem[],
  dialect: CanonicalDialect,
): void {
  if (
    srcTable.type !== tgtTable.type ||
    (srcTable.comment ?? null) !== (tgtTable.comment ?? null)
  ) {
    items.push({
      id: buildItemId("TABLE_MODIFIED", schemaName, srcTable.name),
      type: "TABLE_MODIFIED",
      severity: "warning",
      schema: schemaName,
      tableOrCollection: srcTable.name,
      before: { type: srcTable.type, comment: srcTable.comment ?? null },
      after: { type: tgtTable.type, comment: tgtTable.comment ?? null },
      details: `Table ${schemaName}.${srcTable.name} metadata modified`,
    });
  }

  const srcPkCols = getEffectivePrimaryKeyColumns(srcTable);
  const tgtPkCols = getEffectivePrimaryKeyColumns(tgtTable);
  if (!primaryKeysMatch(srcTable, tgtTable, srcPkCols, tgtPkCols)) {
    items.push({
      id: buildItemId("TABLE_MODIFIED", schemaName, srcTable.name, "primaryKey"),
      type: "TABLE_MODIFIED",
      severity: srcPkCols.length > 0 ? "destructive" : "warning",
      schema: schemaName,
      tableOrCollection: srcTable.name,
      objectName: "primaryKey",
      before: srcPkCols,
      after: tgtPkCols,
      details: `Primary key on ${schemaName}.${srcTable.name} changed: (${srcPkCols.join(", ") || "none"}) -> (${tgtPkCols.join(", ") || "none"})`,
    });
  }

  // Columns
  const srcCols = new Map(srcTable.columns.map((c) => [c.name, c]));
  const tgtCols = new Map(tgtTable.columns.map((c) => [c.name, c]));

  for (const [colName, srcCol] of srcCols) {
    const tgtCol = tgtCols.get(colName);
    if (!tgtCol) {
      items.push({
        id: buildItemId("COLUMN_DROPPED", schemaName, srcTable.name, colName),
        type: "COLUMN_DROPPED",
        severity: "destructive",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: colName,
        before: srcCol,
        details: `Column ${colName} (${srcCol.type}) dropped from ${schemaName}.${srcTable.name}`,
      });
    } else if (!deepEqual(srcCol, tgtCol)) {
      // Ignore pure ordinalPosition shifts and comparison-equivalent quoting when everything semantic is identical
      const semBefore = {
        ...srcCol,
        ordinalPosition: 0,
        defaultValue: normalizeExpressionForComparison(srcCol.defaultValue, dialect),
      };
      const semAfter = {
        ...tgtCol,
        ordinalPosition: 0,
        defaultValue: normalizeExpressionForComparison(tgtCol.defaultValue, dialect),
      };
      if (!deepEqual(semBefore, semAfter)) {
        items.push({
          id: buildItemId("COLUMN_MODIFIED", schemaName, srcTable.name, colName),
          type: "COLUMN_MODIFIED",
          severity: classifyColumnModification(srcCol, tgtCol),
          schema: schemaName,
          tableOrCollection: srcTable.name,
          objectName: colName,
          before: srcCol,
          after: tgtCol,
          details: `Column ${colName} modified: ${describeColumnChanges(srcCol, tgtCol)}`,
        });
      }
    }
  }

  for (const [colName, tgtCol] of tgtCols) {
    if (!srcCols.has(colName)) {
      items.push({
        id: buildItemId("COLUMN_ADDED", schemaName, srcTable.name, colName),
        type: "COLUMN_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: colName,
        after: tgtCol,
        details: `Column ${colName} (${tgtCol.type}) added to ${schemaName}.${srcTable.name}`,
      });
    }
  }

  // Indexes
  const srcIdx = new Map(srcTable.indexes.map((i) => [i.name, i]));
  const tgtIdx = new Map(tgtTable.indexes.map((i) => [i.name, i]));

  for (const [idxName, before] of srcIdx) {
    const after = tgtIdx.get(idxName);
    if (!after) {
      items.push({
        id: buildItemId("INDEX_DROPPED", schemaName, srcTable.name, idxName),
        type: "INDEX_DROPPED",
        severity: "warning",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: idxName,
        before,
        details: `Index ${idxName} dropped from ${schemaName}.${srcTable.name}`,
      });
    } else {
      const cmpBefore = {
        ...before,
        partial: normalizeExpressionForComparison(before.partial ?? null, dialect),
      };
      const cmpAfter = {
        ...after,
        partial: normalizeExpressionForComparison(after.partial ?? null, dialect),
      };
      if (!deepEqual(cmpBefore, cmpAfter)) {
        items.push({
          id: buildItemId("INDEX_MODIFIED", schemaName, srcTable.name, idxName),
          type: "INDEX_MODIFIED",
          severity: "warning",
          schema: schemaName,
          tableOrCollection: srcTable.name,
          objectName: idxName,
          before,
          after,
          details: `Index ${idxName} modified on ${schemaName}.${srcTable.name}`,
        });
      }
    }
  }
  for (const [idxName, after] of tgtIdx) {
    if (!srcIdx.has(idxName)) {
      items.push({
        id: buildItemId("INDEX_ADDED", schemaName, srcTable.name, idxName),
        type: "INDEX_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: idxName,
        after,
        details: `Index ${idxName} added on ${schemaName}.${srcTable.name}`,
      });
    }
  }

  // Foreign keys
  const srcFks = new Map(srcTable.foreignKeys.map((fk) => [fk.name, fk]));
  const tgtFks = new Map(tgtTable.foreignKeys.map((fk) => [fk.name, fk]));

  for (const [fkName, before] of srcFks) {
    const after = tgtFks.get(fkName);
    if (!after) {
      items.push({
        id: buildItemId("FK_DROPPED", schemaName, srcTable.name, fkName),
        type: "FK_DROPPED",
        severity: "warning",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: fkName,
        before,
        details: `Foreign key ${fkName} dropped from ${schemaName}.${srcTable.name}`,
      });
    } else if (!deepEqual(before, after)) {
      items.push({
        id: buildItemId("FK_MODIFIED", schemaName, srcTable.name, fkName),
        type: "FK_MODIFIED",
        severity: "warning",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: fkName,
        before,
        after,
        details: `Foreign key ${fkName} modified on ${schemaName}.${srcTable.name}`,
      });
    }
  }
  for (const [fkName, after] of tgtFks) {
    if (!srcFks.has(fkName)) {
      items.push({
        id: buildItemId("FK_ADDED", schemaName, srcTable.name, fkName),
        type: "FK_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: fkName,
        after,
        details: `Foreign key ${fkName} added on ${schemaName}.${srcTable.name}`,
      });
    }
  }

  // Check constraints
  const srcChecks = new Map(srcTable.checks.map((c) => [c.name, c]));
  const tgtChecks = new Map(tgtTable.checks.map((c) => [c.name, c]));

  for (const [chkName, before] of srcChecks) {
    const after = tgtChecks.get(chkName);
    if (!after) {
      items.push({
        id: buildItemId("CHECK_DROPPED", schemaName, srcTable.name, chkName),
        type: "CHECK_DROPPED",
        severity: "warning",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: chkName,
        before,
        details: `Check constraint ${chkName} dropped from ${schemaName}.${srcTable.name}`,
      });
    } else {
      const cmpBefore = {
        ...before,
        expression: normalizeExpressionForComparison(before.expression, dialect) || "",
      };
      const cmpAfter = {
        ...after,
        expression: normalizeExpressionForComparison(after.expression, dialect) || "",
      };
      if (!deepEqual(cmpBefore, cmpAfter)) {
        items.push({
          id: buildItemId("CHECK_MODIFIED", schemaName, srcTable.name, chkName),
          type: "CHECK_MODIFIED",
          severity: "warning",
          schema: schemaName,
          tableOrCollection: srcTable.name,
          objectName: chkName,
          before,
          after,
          details: `Check constraint ${chkName} modified on ${schemaName}.${srcTable.name}`,
        });
      }
    }
  }
  for (const [chkName, after] of tgtChecks) {
    if (!srcChecks.has(chkName)) {
      items.push({
        id: buildItemId("CHECK_ADDED", schemaName, srcTable.name, chkName),
        type: "CHECK_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: srcTable.name,
        objectName: chkName,
        after,
        details: `Check constraint ${chkName} added on ${schemaName}.${srcTable.name}`,
      });
    }
  }
}

function diffSqlSchemas(
  source: CanonicalSchemaAST,
  target: CanonicalSchemaAST,
  detectRenames: boolean,
): SchemaDiffItem[] {
  const items: SchemaDiffItem[] = [];
  const dialect = target.dialect || source.dialect;
  const srcSchemas = new Map(source.schemas.map((s) => [s.name, s]));
  const tgtSchemas = new Map(target.schemas.map((s) => [s.name, s]));

  const srcTablesBySchema = new Map<string, Map<string, CanonicalTable>>();
  const tgtTablesBySchema = new Map<string, Map<string, CanonicalTable>>();

  for (const [schemaName, srcSchema] of srcSchemas) {
    const tgtSchema = tgtSchemas.get(schemaName);
    if (!tgtSchema) {
      items.push({
        id: buildItemId("SCHEMA_DROPPED", schemaName, schemaName),
        type: "SCHEMA_DROPPED",
        severity: "destructive",
        schema: schemaName,
        tableOrCollection: schemaName,
        before: srcSchema,
        details: `Schema ${schemaName} dropped`,
      });
      continue;
    }

    const srcTables = new Map(srcSchema.tables.map((t) => [t.name, t]));
    const tgtTables = new Map(tgtSchema.tables.map((t) => [t.name, t]));
    srcTablesBySchema.set(schemaName, srcTables);
    tgtTablesBySchema.set(schemaName, tgtTables);

    for (const [tableName, srcTable] of srcTables) {
      const tgtTable = tgtTables.get(tableName);
      if (!tgtTable) {
        items.push({
          id: buildItemId("TABLE_DROPPED", schemaName, tableName),
          type: "TABLE_DROPPED",
          severity: "destructive",
          schema: schemaName,
          tableOrCollection: tableName,
          before: srcTable,
          details: `Table ${schemaName}.${tableName} dropped`,
        });
      } else {
        diffTableObjects(schemaName, srcTable, tgtTable, items, dialect);
      }
    }

    for (const [tableName, tgtTable] of tgtTables) {
      if (!srcTables.has(tableName)) {
        items.push({
          id: buildItemId("TABLE_ADDED", schemaName, tableName),
          type: "TABLE_ADDED",
          severity: "safe",
          schema: schemaName,
          tableOrCollection: tableName,
          after: tgtTable,
          details: `Table ${schemaName}.${tableName} added`,
        });
      }
    }

    // Enums
    const srcEnums = new Map(srcSchema.enums.map((e) => [e.name, e]));
    const tgtEnums = new Map(tgtSchema.enums.map((e) => [e.name, e]));

    for (const [enumName, before] of srcEnums) {
      const after = tgtEnums.get(enumName);
      if (!after) {
        items.push({
          id: buildItemId("ENUM_DROPPED", schemaName, enumName, enumName),
          type: "ENUM_DROPPED",
          severity: "warning",
          schema: schemaName,
          tableOrCollection: enumName,
          objectName: enumName,
          before,
          details: `Enum ${schemaName}.${enumName} dropped`,
        });
      } else if (!deepEqual(before, after)) {
        items.push({
          id: buildItemId("ENUM_MODIFIED", schemaName, enumName, enumName),
          type: "ENUM_MODIFIED",
          severity: "warning",
          schema: schemaName,
          tableOrCollection: enumName,
          objectName: enumName,
          before,
          after,
          details: `Enum ${schemaName}.${enumName} values modified`,
        });
      }
    }
    for (const [enumName, after] of tgtEnums) {
      if (!srcEnums.has(enumName)) {
        items.push({
          id: buildItemId("ENUM_ADDED", schemaName, enumName, enumName),
          type: "ENUM_ADDED",
          severity: "safe",
          schema: schemaName,
          tableOrCollection: enumName,
          objectName: enumName,
          after,
          details: `Enum ${schemaName}.${enumName} added`,
        });
      }
    }

    // Views
    const srcViews = new Map(srcSchema.views.map((v) => [v.name, v]));
    const tgtViews = new Map(tgtSchema.views.map((v) => [v.name, v]));

    for (const [viewName, before] of srcViews) {
      const after = tgtViews.get(viewName);
      if (!after) {
        items.push({
          id: buildItemId("VIEW_DROPPED", schemaName, viewName, viewName),
          type: "VIEW_DROPPED",
          severity: "warning",
          schema: schemaName,
          tableOrCollection: viewName,
          objectName: viewName,
          before,
          details: `View ${schemaName}.${viewName} dropped`,
        });
      } else {
        const cmpBefore = {
          name: before.name,
          definition: normalizeExpressionForComparison(before.definition, dialect) || "",
          columns: before.columns?.length ? before.columns : undefined,
        };
        const cmpAfter = {
          name: after.name,
          definition: normalizeExpressionForComparison(after.definition, dialect) || "",
          columns: after.columns?.length ? after.columns : undefined,
        };
        if (!deepEqual(cmpBefore, cmpAfter)) {
          items.push({
            id: buildItemId("VIEW_MODIFIED", schemaName, viewName, viewName),
            type: "VIEW_MODIFIED",
            severity: "warning",
            schema: schemaName,
            tableOrCollection: viewName,
            objectName: viewName,
            before,
            after,
            details: `View ${schemaName}.${viewName} definition modified`,
          });
        }
      }
    }
    for (const [viewName, after] of tgtViews) {
      if (!srcViews.has(viewName)) {
        items.push({
          id: buildItemId("VIEW_ADDED", schemaName, viewName, viewName),
          type: "VIEW_ADDED",
          severity: "safe",
          schema: schemaName,
          tableOrCollection: viewName,
          objectName: viewName,
          after,
          details: `View ${schemaName}.${viewName} added`,
        });
      }
    }
  }

  for (const [schemaName, tgtSchema] of tgtSchemas) {
    if (!srcSchemas.has(schemaName)) {
      items.push({
        id: buildItemId("SCHEMA_ADDED", schemaName, schemaName),
        type: "SCHEMA_ADDED",
        severity: "safe",
        schema: schemaName,
        tableOrCollection: schemaName,
        after: tgtSchema,
        details: `Schema ${schemaName} added`,
      });
    }
  }

  if (detectRenames) {
    detectTableRenames(items, srcTablesBySchema, tgtTablesBySchema);
    detectColumnRenames(items);
  }

  return items;
}

function mongoIndexKeySignature(key: Record<string, number | string>): string {
  return JSON.stringify(Object.entries(key));
}

function mongoIndexesEqual(a: CanonicalMongoIndex, b: CanonicalMongoIndex): boolean {
  if (a.name !== b.name || a.unique !== b.unique || a.sparse !== b.sparse) return false;
  if ((a.expireAfterSeconds ?? undefined) !== (b.expireAfterSeconds ?? undefined)) return false;
  if (mongoIndexKeySignature(a.key) !== mongoIndexKeySignature(b.key)) return false;
  return deepEqual(a.partialFilterExpression ?? null, b.partialFilterExpression ?? null);
}

function diffMongoCollections(
  source: CanonicalSchemaAST,
  target: CanonicalSchemaAST,
  detectRenames: boolean,
): SchemaDiffItem[] {
  const items: SchemaDiffItem[] = [];
  const srcColls = new Map((source.collections || []).map((c) => [c.name, c]));
  const tgtColls = new Map((target.collections || []).map((c) => [c.name, c]));

  for (const [collName, srcColl] of srcColls) {
    const tgtColl = tgtColls.get(collName);
    if (!tgtColl) {
      items.push({
        id: buildItemId("COLLECTION_DROPPED", undefined, collName),
        type: "COLLECTION_DROPPED",
        severity: "destructive",
        tableOrCollection: collName,
        before: srcColl,
        details: `Collection ${collName} dropped`,
      });
      continue;
    }

    if (srcColl.type !== tgtColl.type) {
      items.push({
        id: buildItemId("TABLE_MODIFIED", undefined, collName, `${srcColl.type}->${tgtColl.type}`),
        type: "TABLE_MODIFIED",
        severity: "destructive",
        tableOrCollection: collName,
        before: srcColl,
        after: tgtColl,
        details: `Unsupported MongoDB type transition on ${collName}: ${srcColl.type} -> ${tgtColl.type}`,
      });
      continue;
    }

    // MongoDB indexes
    const srcIdx = new Map(srcColl.indexes.map((i) => [i.name, i]));
    const tgtIdx = new Map(tgtColl.indexes.map((i) => [i.name, i]));

    for (const [idxName, before] of srcIdx) {
      const after = tgtIdx.get(idxName);
      if (!after) {
        items.push({
          id: buildItemId("MONGO_INDEX_DROPPED", undefined, collName, idxName),
          type: "MONGO_INDEX_DROPPED",
          severity: "warning",
          tableOrCollection: collName,
          objectName: idxName,
          before,
          details: `Index ${idxName} dropped from collection ${collName}`,
        });
      } else if (!mongoIndexesEqual(before, after)) {
        items.push({
          id: buildItemId("MONGO_INDEX_MODIFIED", undefined, collName, idxName),
          type: "MONGO_INDEX_MODIFIED",
          severity: "warning",
          tableOrCollection: collName,
          objectName: idxName,
          before,
          after,
          details: `Index ${idxName} modified on collection ${collName}`,
        });
      }
    }
    for (const [idxName, after] of tgtIdx) {
      if (!srcIdx.has(idxName)) {
        items.push({
          id: buildItemId("MONGO_INDEX_ADDED", undefined, collName, idxName),
          type: "MONGO_INDEX_ADDED",
          severity: "safe",
          tableOrCollection: collName,
          objectName: idxName,
          after,
          details: `Index ${idxName} added on collection ${collName}`,
        });
      }
    }

    // Validators
    const beforeVal = {
      validator: srcColl.validator ?? null,
      validationLevel: srcColl.validationLevel ?? null,
      validationAction: srcColl.validationAction ?? null,
    };
    const afterVal = {
      validator: tgtColl.validator ?? null,
      validationLevel: tgtColl.validationLevel ?? null,
      validationAction: tgtColl.validationAction ?? null,
    };

    if (!beforeVal.validator && afterVal.validator) {
      items.push({
        id: buildItemId("VALIDATOR_ADDED", undefined, collName, "validator"),
        type: "VALIDATOR_ADDED",
        severity: "safe",
        tableOrCollection: collName,
        objectName: "validator",
        after: afterVal,
        details: `Schema validator added to collection ${collName}`,
      });
    } else if (beforeVal.validator && !afterVal.validator) {
      items.push({
        id: buildItemId("VALIDATOR_DROPPED", undefined, collName, "validator"),
        type: "VALIDATOR_DROPPED",
        severity: "warning",
        tableOrCollection: collName,
        objectName: "validator",
        before: beforeVal,
        details: `Schema validator dropped from collection ${collName}`,
      });
    } else if (!deepEqual(beforeVal, afterVal)) {
      items.push({
        id: buildItemId("VALIDATOR_MODIFIED", undefined, collName, "validator"),
        type: "VALIDATOR_MODIFIED",
        severity: "warning",
        tableOrCollection: collName,
        objectName: "validator",
        before: beforeVal,
        after: afterVal,
        details: `Schema validator modified on collection ${collName}`,
      });
    }
  }

  for (const [collName, tgtColl] of tgtColls) {
    if (!srcColls.has(collName)) {
      items.push({
        id: buildItemId("COLLECTION_ADDED", undefined, collName),
        type: "COLLECTION_ADDED",
        severity: "safe",
        tableOrCollection: collName,
        after: tgtColl,
        details: `Collection ${collName} added`,
      });
    }
  }

  if (detectRenames) {
    detectMongoCollectionRenames(items, srcColls, tgtColls);
  }

  return items;
}

function detectMongoCollectionRenames(
  items: SchemaDiffItem[],
  srcColls: Map<string, CanonicalCollection>,
  tgtColls: Map<string, CanonicalCollection>,
): void {
  const dropped = items.filter((i) => i.type === "COLLECTION_DROPPED");
  const added = items.filter((i) => i.type === "COLLECTION_ADDED");
  const matchedAdded = new Set<string>();

  for (const dropItem of dropped) {
    const srcColl = srcColls.get(dropItem.tableOrCollection);
    if (!srcColl) continue;
    const srcKeys = new Set(
      srcColl.indexes.filter((i) => i.name !== "_id_").map((i) => mongoIndexKeySignature(i.key)),
    );
    if (srcKeys.size === 0) continue;

    for (const addItem of added) {
      if (matchedAdded.has(addItem.id)) continue;
      const tgtColl = tgtColls.get(addItem.tableOrCollection);
      if (!tgtColl) continue;
      const tgtKeys = new Set(
        tgtColl.indexes.filter((i) => i.name !== "_id_").map((i) => mongoIndexKeySignature(i.key)),
      );
      if (tgtKeys.size > 0 && jaccardSimilarity(srcKeys, tgtKeys) >= 0.6) {
        matchedAdded.add(addItem.id);
        dropItem.renameCandidate = addItem.tableOrCollection;
        addItem.renameCandidate = dropItem.tableOrCollection;
        break;
      }
    }
  }
}

/**
 * Diff two CanonicalSchemaAST trees (`source` -> `target`) and return
 * a structured, severity-classified SchemaDiffResult.
 */
export function diffSchemas(
  source: CanonicalSchemaAST,
  target: CanonicalSchemaAST,
  options: DiffSchemasOptions = {},
): SchemaDiffResult {
  const { sourceLabel = "source", targetLabel = "target", detectRenames = true } = options;

  if (source.dialect && target.dialect && source.dialect !== target.dialect) {
    throw new Error(
      `Cannot diff schemas with mismatched dialects: ${source.dialect} vs ${target.dialect}`,
    );
  }

  const isMongo =
    source.dialect === "mongodb" ||
    target.dialect === "mongodb" ||
    Boolean(source.collections?.length || target.collections?.length);

  const items = isMongo
    ? diffMongoCollections(source, target, detectRenames)
    : diffSqlSchemas(source, target, detectRenames);

  const summary: SchemaDiffSummary = {
    total: items.length,
    safe: 0,
    warning: 0,
    destructive: 0,
  };

  for (const item of items) {
    summary[item.severity]++;
  }

  return {
    hasChanges: items.length > 0,
    sourceLabel,
    targetLabel,
    dialect: target.dialect || source.dialect,
    summary,
    items,
  };
}
