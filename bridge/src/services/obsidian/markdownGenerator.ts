import type {
  CanonicalCheck,
  CanonicalCollection,
  CanonicalDialect,
  CanonicalForeignKey,
  CanonicalIndex,
  CanonicalMongoIndex,
  CanonicalSchema,
  CanonicalSchemaAST,
  CanonicalTable,
  CanonicalView,
} from "../../types/schemaDiff";
import type { MongoListRelationshipsResult, MongoRelationship } from "../../types/mongo";
import { sha256 } from "./frontmatter";
import { sanitizeFileSegment } from "./pathGuard";
import type { ObsidianGeneratedNote, ObsidianManifest } from "./types";

export interface GenerateObsidianNotesInput {
  dbId: string;
  dbName: string;
  ast: CanonicalSchemaAST;
  mongoRelationships?: MongoListRelationshipsResult;
  includeViews?: boolean;
  includeIndexes?: boolean;
  includeDiagrams?: boolean;
  queryLinks?: Array<{ title: string; relativePath: string }>;
  migrationLinks?: Array<{ title: string; relativePath: string }>;
  diagnosticsLinks?: Array<{ title: string; relativePath: string }>;
  selectedObjects?: string[];
  existingManifest?: ObsidianManifest | null;
}

const DIALECT_LABELS: Record<CanonicalDialect, string> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  sqlite: "SQLite",
  duckdb: "DuckDB",
  clickhouse: "ClickHouse",
  mongodb: "MongoDB",
};

export function getEngineLabel(dialect: CanonicalDialect): string {
  return DIALECT_LABELS[dialect] || dialect;
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function buildSqlNoteStem(
  schemaName: string,
  objectName: string,
  multiSchema: boolean,
): string {
  return multiSchema
    ? sanitizeFileSegment(`${schemaName}.${objectName}`)
    : sanitizeFileSegment(objectName);
}

function allocateUniqueStem(baseStem: string, objectId: string, usedLower: Set<string>): string {
  if (!usedLower.has(baseStem.toLowerCase())) {
    usedLower.add(baseStem.toLowerCase());
    return baseStem;
  }

  const shortHash = sha256(objectId).slice(0, 6);
  let candidate = `${baseStem}-${shortHash}`;
  let counter = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${baseStem}-${shortHash}-${counter}`;
    counter++;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

function extractExistingStemMaps(existingManifest?: ObsidianManifest | null): {
  collectionStems: Map<string, string>;
  tableStems: Map<string, string>;
  viewStems: Map<string, string>;
} {
  const collectionStems = new Map<string, string>();
  const tableStems = new Map<string, string>();
  const viewStems = new Map<string, string>();

  if (!existingManifest?.entries) {
    return { collectionStems, tableStems, viewStems };
  }

  for (const entry of Object.values(existingManifest.entries)) {
    if (entry.objectId.startsWith("collection:")) {
      const match = entry.relativePath.match(/^Collections\/(.+)\.md$/);
      if (match) {
        collectionStems.set(entry.objectId.slice("collection:".length), match[1]);
      }
    } else if (entry.objectId.startsWith("table:")) {
      const match = entry.relativePath.match(/^Tables\/(.+)\.md$/);
      if (match) {
        tableStems.set(entry.objectId.slice("table:".length), match[1]);
      }
    } else if (entry.objectId.startsWith("view:")) {
      const match = entry.relativePath.match(/^Views\/(.+)\.md$/);
      if (match) {
        viewStems.set(entry.objectId.slice("view:".length), match[1]);
      }
    }
  }

  return { collectionStems, tableStems, viewStems };
}

export function buildSchemaStemMaps(
  ast: CanonicalSchemaAST,
  existingManifest?: ObsidianManifest | null,
): {
  collectionNoteMap: Map<string, string>;
  tableNoteMap: Map<string, string>;
  viewNoteMap: Map<string, string>;
} {
  const collectionNoteMap = new Map<string, string>();
  const tableNoteMap = new Map<string, string>();
  const viewNoteMap = new Map<string, string>();
  const existing = extractExistingStemMaps(existingManifest);

  if (ast.dialect === "mongodb") {
    const usedCollectionStems = new Set<string>();
    const collections = ast.collections || [];
    for (const col of collections) {
      const existingStem = existing.collectionStems.get(col.name);
      if (existingStem && !usedCollectionStems.has(existingStem.toLowerCase())) {
        usedCollectionStems.add(existingStem.toLowerCase());
        collectionNoteMap.set(col.name, existingStem);
      }
    }
    for (const col of collections) {
      if (collectionNoteMap.has(col.name)) continue;
      const baseStem = sanitizeFileSegment(col.name);
      const uniqueStem = allocateUniqueStem(
        baseStem,
        `collection:${col.name}`,
        usedCollectionStems,
      );
      collectionNoteMap.set(col.name, uniqueStem);
    }
    return { collectionNoteMap, tableNoteMap, viewNoteMap };
  }

  const schemas = ast.schemas || [];
  const multiSchema = schemas.length > 1;
  const usedTableStems = new Set<string>();
  const usedViewStems = new Set<string>();

  // Reserve existing stems first so adding new schemas does not move existing notes
  for (const schema of schemas) {
    for (const table of schema.tables) {
      const key = `${schema.name}.${table.name}`;
      const existingStem = existing.tableStems.get(key);
      if (existingStem && !usedTableStems.has(existingStem.toLowerCase())) {
        usedTableStems.add(existingStem.toLowerCase());
        tableNoteMap.set(key, existingStem);
      }
    }
    for (const view of schema.views) {
      const key = `${schema.name}.${view.name}`;
      const existingStem = existing.viewStems.get(key);
      if (existingStem && !usedViewStems.has(existingStem.toLowerCase())) {
        usedViewStems.add(existingStem.toLowerCase());
        viewNoteMap.set(key, existingStem);
      }
    }
  }

  for (const schema of schemas) {
    for (const table of schema.tables) {
      const key = `${schema.name}.${table.name}`;
      if (tableNoteMap.has(key)) continue;
      const baseStem = buildSqlNoteStem(schema.name, table.name, multiSchema);
      const uniqueStem = allocateUniqueStem(baseStem, `table:${key}`, usedTableStems);
      tableNoteMap.set(key, uniqueStem);
    }
    for (const view of schema.views) {
      const key = `${schema.name}.${view.name}`;
      if (viewNoteMap.has(key)) continue;
      const baseStem = buildSqlNoteStem(schema.name, view.name, multiSchema);
      const uniqueStem = allocateUniqueStem(baseStem, `view:${key}`, usedViewStems);
      viewNoteMap.set(key, uniqueStem);
    }
  }

  return { collectionNoteMap, tableNoteMap, viewNoteMap };
}

function matchesSelection(
  selectedSet: Set<string> | null,
  objectName: string,
  schemaName?: string,
): boolean {
  if (!selectedSet) return true;
  if (selectedSet.has(objectName)) return true;
  if (schemaName && selectedSet.has(`${schemaName}.${objectName}`)) return true;
  return false;
}

interface IncomingSqlFk {
  sourceSchema: string;
  sourceTable: string;
  sourceNoteStem: string;
  fk: CanonicalForeignKey;
}

function formatSqlColumnsTable(
  table: CanonicalTable,
  schemaName: string,
  tableNoteMap: Map<string, string>,
): string {
  const fkByColumn = new Map<string, CanonicalForeignKey>();
  for (const fk of table.foreignKeys) {
    for (const col of fk.columns) {
      fkByColumn.set(col, fk);
    }
  }

  const lines: string[] = [
    "## Columns",
    "",
    "| Column | Type | Nullable | Key | Default |",
    "|---|---|---|---|---|",
  ];

  const sortedCols = [...table.columns].sort((a, b) => a.ordinalPosition - b.ordinalPosition);
  for (const col of sortedCols) {
    const badges: string[] = [];
    if (col.isPrimaryKey) badges.push("PK");
    const fk = fkByColumn.get(col.name);
    if (col.isForeignKey || fk) {
      if (fk) {
        const refSchema = fk.referencedSchema || schemaName;
        const targetStem =
          tableNoteMap.get(`${refSchema}.${fk.referencedTable}`) ||
          sanitizeFileSegment(fk.referencedTable);
        badges.push(`FK → [[${targetStem}]]`);
      } else {
        badges.push("FK");
      }
    }
    if (col.isUnique && !col.isPrimaryKey) badges.push("Unique");
    if (col.isSerial) badges.push("Serial");

    const keyText = badges.length > 0 ? badges.join(", ") : "—";
    const defaultText =
      col.defaultValue !== null && col.defaultValue !== "" ? `\`${col.defaultValue}\`` : "—";

    lines.push(
      `| ${escapeTableCell(col.name)} | ${escapeTableCell(col.type)} | ${col.nullable ? "Yes" : "No"} | ${escapeTableCell(keyText)} | ${escapeTableCell(defaultText)} |`,
    );
  }

  return lines.join("\n");
}

function formatSqlRelationshipsSection(
  table: CanonicalTable,
  schemaName: string,
  tableNoteMap: Map<string, string>,
  incomingFks: IncomingSqlFk[],
): string | null {
  if (table.foreignKeys.length === 0 && incomingFks.length === 0) {
    return null;
  }

  const lines: string[] = ["## Relationships", ""];
  for (const fk of table.foreignKeys) {
    const refSchema = fk.referencedSchema || schemaName;
    const targetStem =
      tableNoteMap.get(`${refSchema}.${fk.referencedTable}`) ||
      sanitizeFileSegment(fk.referencedTable);
    const srcCols = fk.columns.join(", ");
    const dstCols = fk.referencedColumns.join(", ");
    const rules: string[] = [];
    if (fk.onDelete && fk.onDelete.toUpperCase() !== "NO ACTION") {
      rules.push(`ON DELETE ${fk.onDelete}`);
    }
    if (fk.onUpdate && fk.onUpdate.toUpperCase() !== "NO ACTION") {
      rules.push(`ON UPDATE ${fk.onUpdate}`);
    }
    const ruleSuffix = rules.length > 0 ? ` (${rules.join(", ")})` : "";
    lines.push(
      `- Belongs to [[${targetStem}]] (\`${table.name}.${srcCols} → ${fk.referencedTable}.${dstCols}\`)${ruleSuffix}`,
    );
  }

  for (const inc of incomingFks) {
    const srcCols = inc.fk.columns.join(", ");
    const dstCols = inc.fk.referencedColumns.join(", ");
    lines.push(
      `- Referenced by [[${inc.sourceNoteStem}]] (\`${inc.sourceTable}.${srcCols} → ${table.name}.${dstCols}\`)`,
    );
  }

  return lines.join("\n");
}

function formatSqlIndexesSection(indexes: CanonicalIndex[]): string | null {
  if (indexes.length === 0) return null;
  const lines: string[] = [
    "## Indexes",
    "",
    "| Name | Columns | Unique | Type |",
    "|---|---|---|---|",
  ];
  for (const idx of indexes) {
    const cols = idx.columns.join(", ");
    const kind = idx.partial
      ? `${idx.indexType || "btree"} (WHERE ${idx.partial})`
      : idx.indexType || "—";
    lines.push(
      `| ${escapeTableCell(idx.name)} | ${escapeTableCell(cols)} | ${idx.unique ? "Yes" : "No"} | ${escapeTableCell(kind)} |`,
    );
  }
  return lines.join("\n");
}

function formatSqlChecksSection(checks: CanonicalCheck[]): string | null {
  if (checks.length === 0) return null;
  const lines: string[] = ["## Check Constraints", ""];
  for (const chk of checks) {
    lines.push(`- **${chk.name}**: \`${chk.expression}\``);
  }
  return lines.join("\n");
}

function generateSqlTableNote(
  dbId: string,
  engineLabel: string,
  schema: CanonicalSchema,
  table: CanonicalTable,
  noteStem: string,
  tableNoteMap: Map<string, string>,
  incomingFks: IncomingSqlFk[],
  includeIndexes: boolean,
): ObsidianGeneratedNote {
  const sections: string[] = [];
  if (table.comment) {
    sections.push(`> ${table.comment}`);
  }
  sections.push(formatSqlColumnsTable(table, schema.name, tableNoteMap));

  const relSection = formatSqlRelationshipsSection(table, schema.name, tableNoteMap, incomingFks);
  if (relSection) sections.push(relSection);

  if (includeIndexes) {
    const idxSection = formatSqlIndexesSection(table.indexes);
    if (idxSection) sections.push(idxSection);
  }

  const chkSection = formatSqlChecksSection(table.checks);
  if (chkSection) sections.push(chkSection);

  return {
    objectId: `table:${schema.name}.${table.name}`,
    relativePath: `Tables/${noteStem}.md`,
    title: noteStem,
    frontmatter: {
      type: "relwave-table",
      "relwave-db-id": dbId,
      "relwave-object-id": `${schema.name}.${table.name}`,
      schema: schema.name,
      engine: engineLabel,
      "managed-by": "RelWave",
    },
    generatedBody: sections.join("\n\n"),
  };
}

function generateSqlViewNote(
  dbId: string,
  engineLabel: string,
  schema: CanonicalSchema,
  view: CanonicalView,
  noteStem: string,
): ObsidianGeneratedNote {
  const sections: string[] = [];
  if (view.columns && view.columns.length > 0) {
    sections.push(`## Columns\n\n${view.columns.map((c) => `- \`${c}\``).join("\n")}`);
  }
  const sqlBody = view.definition?.trim() || "-- View definition unavailable";
  sections.push(`## Definition\n\n\`\`\`sql\n${sqlBody}\n\`\`\``);

  return {
    objectId: `view:${schema.name}.${view.name}`,
    relativePath: `Views/${noteStem}.md`,
    title: noteStem,
    frontmatter: {
      type: "relwave-view",
      "relwave-db-id": dbId,
      "relwave-object-id": `${schema.name}.${view.name}`,
      schema: schema.name,
      engine: engineLabel,
      "managed-by": "RelWave",
    },
    generatedBody: sections.join("\n\n"),
  };
}

export type NormalizedMongoRel = {
  id: string;
  sourceCollection: string;
  sourceField: string;
  targetCollection: string;
  targetField: string;
  cardinality: string;
  statusLabel: string;
};

export function collectMongoRelationships(
  result?: MongoListRelationshipsResult,
): NormalizedMongoRel[] {
  if (!result) return [];
  const rejected = new Set(result.rejectedIds || []);
  const byId = new Map<string, NormalizedMongoRel>();

  const addRel = (r: MongoRelationship, statusLabel: string) => {
    if (rejected.has(r.id)) return;
    byId.set(r.id, {
      id: r.id,
      sourceCollection: r.sourceCollection,
      sourceField: r.sourceField,
      targetCollection: r.targetCollection,
      targetField: r.targetField,
      cardinality: r.cardinality,
      statusLabel,
    });
  };

  for (const r of result.inferred || []) {
    if (rejected.has(r.id) || r.status === "rejected") continue;
    const pct = Math.round((r.confidence ?? 0) * 100);
    byId.set(r.id, {
      id: r.id,
      sourceCollection: r.sourceCollection,
      sourceField: r.sourceField,
      targetCollection: r.targetCollection,
      targetField: r.targetField,
      cardinality: r.cardinality,
      statusLabel: `${r.status}, ${pct}% confidence`,
    });
  }

  for (const r of result.confirmed || []) {
    addRel(r, "confirmed");
  }
  for (const r of result.manual || []) {
    addRel(r, "manual");
  }

  return Array.from(byId.values());
}

function formatMongoIndexesSection(indexes: CanonicalMongoIndex[]): string | null {
  if (indexes.length === 0) return null;
  const lines: string[] = [
    "## Indexes",
    "",
    "| Name | Key | Unique | Sparse | Options |",
    "|---|---|---|---|---|",
  ];
  for (const idx of indexes) {
    const opts: string[] = [];
    if (idx.expireAfterSeconds !== undefined) {
      opts.push(`TTL ${idx.expireAfterSeconds}s`);
    }
    if (idx.partialFilterExpression) {
      opts.push(`partial: ${JSON.stringify(idx.partialFilterExpression)}`);
    }
    lines.push(
      `| ${escapeTableCell(idx.name)} | \`${escapeTableCell(JSON.stringify(idx.key))}\` | ${idx.unique ? "Yes" : "No"} | ${idx.sparse ? "Yes" : "No"} | ${escapeTableCell(opts.join(", ") || "—")} |`,
    );
  }
  return lines.join("\n");
}

function generateMongoCollectionNote(
  dbId: string,
  collection: CanonicalCollection,
  collectionNoteMap: Map<string, string>,
  relationships: NormalizedMongoRel[],
  includeIndexes: boolean,
): ObsidianGeneratedNote {
  const noteStem = collectionNoteMap.get(collection.name) || sanitizeFileSegment(collection.name);
  const sections: string[] = [`- **Type:** \`${collection.type}\``];

  const outgoing = relationships.filter((r) => r.sourceCollection === collection.name);
  const incoming = relationships.filter((r) => r.targetCollection === collection.name);

  if (outgoing.length > 0 || incoming.length > 0) {
    const relLines: string[] = ["## Relationships", ""];
    for (const rel of outgoing) {
      const targetStem =
        collectionNoteMap.get(rel.targetCollection) || sanitizeFileSegment(rel.targetCollection);
      relLines.push(
        `- References [[${targetStem}]] (\`${rel.sourceField} → ${rel.targetField}\`, ${rel.cardinality}, ${rel.statusLabel})`,
      );
    }
    for (const rel of incoming) {
      const sourceStem =
        collectionNoteMap.get(rel.sourceCollection) || sanitizeFileSegment(rel.sourceCollection);
      relLines.push(
        `- Referenced by [[${sourceStem}]] (\`${rel.sourceCollection}.${rel.sourceField} → ${rel.targetField}\`, ${rel.cardinality}, ${rel.statusLabel})`,
      );
    }
    sections.push(relLines.join("\n"));
  }

  if (includeIndexes) {
    const idxSection = formatMongoIndexesSection(collection.indexes);
    if (idxSection) sections.push(idxSection);
  }

  if (collection.validator) {
    const meta: string[] = [];
    if (collection.validationLevel) meta.push(`Level: \`${collection.validationLevel}\``);
    if (collection.validationAction) meta.push(`Action: \`${collection.validationAction}\``);
    const metaLine = meta.length > 0 ? `${meta.join(" · ")}\n\n` : "";
    sections.push(
      `## Validation\n\n${metaLine}\`\`\`json\n${JSON.stringify(collection.validator, null, 2)}\n\`\`\``,
    );
  }

  return {
    objectId: `collection:${collection.name}`,
    relativePath: `Collections/${noteStem}.md`,
    title: noteStem,
    frontmatter: {
      type: "relwave-collection",
      "relwave-db-id": dbId,
      "relwave-object-id": collection.name,
      "collection-type": collection.type,
      engine: "MongoDB",
      "managed-by": "RelWave",
    },
    generatedBody: sections.join("\n\n"),
  };
}

function appendOverviewExtras(
  overviewLines: string[],
  includeDiagrams?: boolean,
  queryLinks?: Array<{ title: string; relativePath: string }>,
  migrationLinks?: Array<{ title: string; relativePath: string }>,
  diagnosticsLinks?: Array<{ title: string; relativePath: string }>,
): void {
  if (includeDiagrams) {
    overviewLines.push(
      "",
      "## Diagrams",
      "",
      "- [[Diagrams/schema-mermaid|ER Diagram (Mermaid)]]",
      "- [[Diagrams/schema.canvas|ER Canvas]]",
    );
  }
  if (queryLinks && queryLinks.length > 0) {
    overviewLines.push("", "## Saved Queries", "");
    for (const q of queryLinks) {
      const target = q.relativePath.replace(/\.md$/i, "");
      overviewLines.push(`- [[${target}|${q.title}]]`);
    }
  }
  if (migrationLinks && migrationLinks.length > 0) {
    overviewLines.push("", "## Migration Runbooks", "");
    for (const m of migrationLinks) {
      const target = m.relativePath.replace(/\.md$/i, "");
      overviewLines.push(`- [[${target}|${m.title}]]`);
    }
  }
  if (diagnosticsLinks && diagnosticsLinks.length > 0) {
    overviewLines.push("", "## Diagnostics & AI Documentation", "");
    for (const d of diagnosticsLinks) {
      const target = d.relativePath.replace(/\.md$/i, "");
      overviewLines.push(`- [[${target}|${d.title}]]`);
    }
  }
}

/**
 * Pure Markdown generator converting a CanonicalSchemaAST (and optional MongoDB relationships)
 * into Obsidian notes. Never reads or emits credentials, hosts, or connection URIs.
 */
export function generateObsidianNotes(input: GenerateObsidianNotesInput): ObsidianGeneratedNote[] {
  const includeViews = input.includeViews !== false;
  const includeIndexes = input.includeIndexes !== false;
  const selectedSet =
    input.selectedObjects && input.selectedObjects.length > 0
      ? new Set(input.selectedObjects)
      : null;
  const engineLabel = getEngineLabel(input.ast.dialect);
  const notes: ObsidianGeneratedNote[] = [];

  if (input.ast.dialect === "mongodb") {
    const collections = input.ast.collections || [];
    const { collectionNoteMap } = buildSchemaStemMaps(input.ast, input.existingManifest);

    const relationships = collectMongoRelationships(input.mongoRelationships);

    const overviewLines: string[] = [
      `- **Engine:** ${engineLabel}`,
      `- **Collections:** ${collections.length}`,
      "",
      "## Collections",
      "",
    ];

    if (collections.length === 0) {
      overviewLines.push("_No collections found._");
    } else {
      for (const col of collections) {
        const stem = collectionNoteMap.get(col.name)!;
        overviewLines.push(`- [[${stem}]] (${col.type}, ${col.indexes.length} indexes)`);
      }
    }

    appendOverviewExtras(
      overviewLines,
      input.includeDiagrams,
      input.queryLinks,
      input.migrationLinks,
      input.diagnosticsLinks,
    );

    notes.push({
      objectId: "__overview__",
      relativePath: "Overview.md",
      title: input.dbName,
      frontmatter: {
        type: "relwave-overview",
        "relwave-db-id": input.dbId,
        engine: engineLabel,
        "managed-by": "RelWave",
      },
      generatedBody: overviewLines.join("\n"),
    });

    for (const col of collections) {
      if (!matchesSelection(selectedSet, col.name)) continue;
      notes.push(
        generateMongoCollectionNote(
          input.dbId,
          col,
          collectionNoteMap,
          relationships,
          includeIndexes,
        ),
      );
    }

    return notes;
  }

  // SQL dialects
  const schemas = input.ast.schemas || [];
  const { tableNoteMap, viewNoteMap } = buildSchemaStemMaps(input.ast, input.existingManifest);
  const incomingByTarget = new Map<string, IncomingSqlFk[]>();

  let totalTables = 0;
  let totalViews = 0;

  for (const schema of schemas) {
    totalTables += schema.tables.length;
    totalViews += schema.views.length;
  }

  for (const schema of schemas) {
    for (const table of schema.tables) {
      const sourceStem = tableNoteMap.get(`${schema.name}.${table.name}`)!;
      for (const fk of table.foreignKeys) {
        const targetSchema = fk.referencedSchema || schema.name;
        const targetKey = `${targetSchema}.${fk.referencedTable}`;
        const list = incomingByTarget.get(targetKey) || [];
        list.push({
          sourceSchema: schema.name,
          sourceTable: table.name,
          sourceNoteStem: sourceStem,
          fk,
        });
        incomingByTarget.set(targetKey, list);
      }
    }
  }

  const overviewLines: string[] = [
    `- **Engine:** ${engineLabel}`,
    `- **Schemas:** ${schemas.length}`,
    `- **Tables:** ${totalTables}`,
    ...(includeViews ? [`- **Views:** ${totalViews}`] : []),
  ];

  for (const schema of schemas) {
    overviewLines.push("", `## Schema: ${schema.name}`, "");
    if (schema.tables.length === 0 && (!includeViews || schema.views.length === 0)) {
      overviewLines.push("_Empty schema._");
      continue;
    }
    for (const table of schema.tables) {
      const stem = tableNoteMap.get(`${schema.name}.${table.name}`)!;
      overviewLines.push(`- [[${stem}]] (${table.columns.length} columns)`);
    }
    if (includeViews) {
      for (const view of schema.views) {
        const stem = viewNoteMap.get(`${schema.name}.${view.name}`)!;
        overviewLines.push(`- [[${stem}]] (view)`);
      }
    }
  }

  appendOverviewExtras(
    overviewLines,
    input.includeDiagrams,
    input.queryLinks,
    input.migrationLinks,
    input.diagnosticsLinks,
  );

  notes.push({
    objectId: "__overview__",
    relativePath: "Overview.md",
    title: input.dbName,
    frontmatter: {
      type: "relwave-overview",
      "relwave-db-id": input.dbId,
      engine: engineLabel,
      "managed-by": "RelWave",
    },
    generatedBody: overviewLines.join("\n"),
  });

  for (const schema of schemas) {
    for (const table of schema.tables) {
      if (!matchesSelection(selectedSet, table.name, schema.name)) continue;
      const stem = tableNoteMap.get(`${schema.name}.${table.name}`)!;
      const incoming = incomingByTarget.get(`${schema.name}.${table.name}`) || [];
      notes.push(
        generateSqlTableNote(
          input.dbId,
          engineLabel,
          schema,
          table,
          stem,
          tableNoteMap,
          incoming,
          includeIndexes,
        ),
      );
    }

    if (includeViews) {
      for (const view of schema.views) {
        if (!matchesSelection(selectedSet, view.name, schema.name)) continue;
        const stem = viewNoteMap.get(`${schema.name}.${view.name}`)!;
        notes.push(generateSqlViewNote(input.dbId, engineLabel, schema, view, stem));
      }
    }
  }

  return notes;
}
