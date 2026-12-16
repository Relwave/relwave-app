import type { MongoListRelationshipsResult } from "../../types/mongo";
import type { CanonicalSchemaAST } from "../../types/schemaDiff";
import type { ERDiagramFile, ERNode } from "../projectStore";
import {
  buildSchemaStemMaps,
  buildSqlNoteStem,
  collectMongoRelationships,
  getEngineLabel,
} from "./markdownGenerator";
import { sanitizeFileSegment } from "./pathGuard";
import type { ObsidianGeneratedNote, ObsidianGeneratedRawFile, ObsidianManifest } from "./types";

export interface ObsidianCanvasNode {
  id: string;
  type: "text";
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

export interface ObsidianCanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: "top" | "right" | "bottom" | "left";
  toSide?: "top" | "right" | "bottom" | "left";
  label?: string;
}

export interface ObsidianCanvasDocument {
  nodes: ObsidianCanvasNode[];
  edges: ObsidianCanvasEdge[];
}

const DEFAULT_NODE_WIDTH = 320;
const GRID_COLS = 3;
const GRID_H_GAP = 80;
const GRID_V_GAP = 80;
const GRID_ROW_HEIGHT = 260;

function sanitizeMermaidIdent(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_");
  if (!cleaned) return "entity";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function sanitizeMermaidType(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "unknown";
}

function escapeMermaidLabel(raw: string): string {
  return raw.replace(/"/g, "'").replace(/\r?\n/g, " ");
}

function mapMongoCardinalityToMermaid(cardinality: string): string {
  switch (cardinality) {
    case "one-to-one":
    case "1:1":
      return "||--||";
    case "one-to-many":
    case "1:N":
      return "||--o{";
    case "many-to-one":
    case "N:1":
      return "}o--||";
    case "many-to-many":
    case "N:M":
      return "}o--o{";
    default:
      return "}o--||";
  }
}

/**
 * Pure Markdown generator producing `Diagrams/schema-mermaid.md` with a valid
 * Mermaid `erDiagram` block for SQL schemas or MongoDB collections + relationships.
 */
export function generateMermaidErDiagram(
  dbId: string,
  dbName: string,
  ast: CanonicalSchemaAST,
  mongoRelationships?: MongoListRelationshipsResult,
): ObsidianGeneratedNote {
  const engineLabel = getEngineLabel(ast.dialect);
  const lines: string[] = ["```mermaid", "erDiagram"];

  if (ast.dialect === "mongodb") {
    const collections = ast.collections || [];
    const entityByCollection = new Map<string, string>();

    if (collections.length === 0) {
      lines.push("  %% No collections found");
    } else {
      for (const col of collections) {
        const entity = sanitizeMermaidIdent(col.name);
        entityByCollection.set(col.name, entity);
        lines.push(`  ${entity} {`);
        lines.push("    objectId _id PK");
        lines.push("  }");
      }

      const rels = collectMongoRelationships(mongoRelationships);
      for (const rel of rels) {
        const src = entityByCollection.get(rel.sourceCollection);
        const dst = entityByCollection.get(rel.targetCollection);
        if (!src || !dst) continue;
        const connector = mapMongoCardinalityToMermaid(rel.cardinality);
        const label = escapeMermaidLabel(`${rel.sourceField} -> ${rel.targetField}`);
        lines.push(`  ${src} ${connector} ${dst} : "${label}"`);
      }
    }
  } else {
    const schemas = ast.schemas || [];
    const multiSchema = schemas.length > 1;
    const entityByTableKey = new Map<string, string>();
    let tableCount = 0;

    for (const schema of schemas) {
      for (const table of schema.tables) {
        tableCount++;
        const rawEntity = multiSchema ? `${schema.name}_${table.name}` : table.name;
        const entity = sanitizeMermaidIdent(rawEntity);
        entityByTableKey.set(`${schema.name}.${table.name}`, entity);

        lines.push(`  ${entity} {`);
        const sortedCols = [...table.columns].sort((a, b) => a.ordinalPosition - b.ordinalPosition);
        for (const col of sortedCols) {
          const markers: string[] = [];
          if (col.isPrimaryKey) markers.push("PK");
          if (col.isForeignKey) markers.push("FK");
          if (col.isUnique && !col.isPrimaryKey) markers.push("UK");
          const markerSuffix = markers.length > 0 ? ` ${markers.join(",")}` : "";
          lines.push(
            `    ${sanitizeMermaidType(col.type)} ${sanitizeMermaidIdent(col.name)}${markerSuffix}`,
          );
        }
        lines.push("  }");
      }
    }

    if (tableCount === 0) {
      lines.push("  %% No tables found");
    } else {
      for (const schema of schemas) {
        for (const table of schema.tables) {
          const srcEntity = entityByTableKey.get(`${schema.name}.${table.name}`);
          if (!srcEntity) continue;
          for (const fk of table.foreignKeys) {
            const targetSchema = fk.referencedSchema || schema.name;
            const dstEntity = entityByTableKey.get(`${targetSchema}.${fk.referencedTable}`);
            if (!dstEntity) continue;
            const label = escapeMermaidLabel(
              `${fk.columns.join(", ")} -> ${fk.referencedColumns.join(", ")}`,
            );
            lines.push(`  ${srcEntity} }o--|| ${dstEntity} : "${label}"`);
          }
        }
      }
    }
  }

  lines.push("```");

  return {
    objectId: "__diagram_mermaid__",
    relativePath: "Diagrams/schema-mermaid.md",
    title: `${dbName} — ER Diagram`,
    frontmatter: {
      type: "relwave-diagram",
      "relwave-db-id": dbId,
      engine: engineLabel,
      "diagram-format": "mermaid",
      "managed-by": "RelWave",
    },
    generatedBody: lines.join("\n"),
  };
}

function buildErNodeLookup(erDiagram?: ERDiagramFile | null): Map<string, ERNode> {
  const map = new Map<string, ERNode>();
  if (!erDiagram?.nodes) return map;
  for (const node of erDiagram.nodes) {
    map.set(node.tableId, node);
    map.set(node.tableId.toLowerCase(), node);
  }
  return map;
}

function resolveSavedPosition(
  erNodeMap: Map<string, ERNode>,
  keys: string[],
  index: number,
  defaultHeight: number,
): { x: number; y: number; width: number; height: number } {
  for (const key of keys) {
    const saved = erNodeMap.get(key) ?? erNodeMap.get(key.toLowerCase());
    if (saved) {
      return {
        x: Math.round(saved.x),
        y: Math.round(saved.y),
        width: Math.round(saved.width ?? DEFAULT_NODE_WIDTH),
        height: Math.round(saved.height ?? defaultHeight),
      };
    }
  }

  const col = index % GRID_COLS;
  const row = Math.floor(index / GRID_COLS);
  return {
    x: col * (DEFAULT_NODE_WIDTH + GRID_H_GAP),
    y: row * (GRID_ROW_HEIGHT + GRID_V_GAP),
    width: DEFAULT_NODE_WIDTH,
    height: defaultHeight,
  };
}

/**
 * Pure JSON Canvas generator producing `Diagrams/schema.canvas` conforming to
 * Obsidian's JSON Canvas format (`{ nodes, edges }`), using saved ERNode coordinates
 * when available and a deterministic grid fallback otherwise.
 */
export function generateObsidianCanvas(
  ast: CanonicalSchemaAST,
  erDiagram?: ERDiagramFile | null,
  mongoRelationships?: MongoListRelationshipsResult,
  existingManifest?: ObsidianManifest | null,
): ObsidianGeneratedRawFile {
  const erNodeMap = buildErNodeLookup(erDiagram);
  const nodes: ObsidianCanvasNode[] = [];
  const edges: ObsidianCanvasEdge[] = [];

  if (ast.dialect === "mongodb") {
    const { collectionNoteMap } = buildSchemaStemMaps(ast, existingManifest);
    const collections = ast.collections || [];
    const nodeIdByCollection = new Map<string, string>();

    collections.forEach((col, index) => {
      const stem = collectionNoteMap.get(col.name) ?? sanitizeFileSegment(col.name);
      const nodeId = `node-${stem}`;
      nodeIdByCollection.set(col.name, nodeId);

      const textLines = [`### [[${stem}]]`, "", `- **Type:** \`${col.type}\``];
      if (col.indexes.length > 0) {
        textLines.push(`- **Indexes:** ${col.indexes.map((i) => `\`${i.name}\``).join(", ")}`);
      }

      const defaultHeight = Math.max(140, 80 + textLines.length * 22);
      const pos = resolveSavedPosition(erNodeMap, [col.name], index, defaultHeight);

      nodes.push({
        id: nodeId,
        type: "text",
        x: pos.x,
        y: pos.y,
        width: pos.width,
        height: pos.height,
        text: textLines.join("\n"),
      });
    });

    const rels = collectMongoRelationships(mongoRelationships);
    for (const rel of rels) {
      const fromNode = nodeIdByCollection.get(rel.sourceCollection);
      const toNode = nodeIdByCollection.get(rel.targetCollection);
      if (!fromNode || !toNode) continue;
      edges.push({
        id: `edge-${edges.length + 1}`,
        fromNode,
        toNode,
        fromSide: "right",
        toSide: "left",
        label: `${rel.sourceField} -> ${rel.targetField} (${rel.cardinality})`,
      });
    }
  } else {
    const { tableNoteMap } = buildSchemaStemMaps(ast, existingManifest);
    const schemas = ast.schemas || [];
    const multiSchema = schemas.length > 1;
    const nodeIdByTableKey = new Map<string, string>();
    let index = 0;

    for (const schema of schemas) {
      for (const table of schema.tables) {
        const tableKey = `${schema.name}.${table.name}`;
        const stem =
          tableNoteMap.get(tableKey) ?? buildSqlNoteStem(schema.name, table.name, multiSchema);
        const nodeId = `node-${stem}`;
        nodeIdByTableKey.set(tableKey, nodeId);

        const sortedCols = [...table.columns].sort((a, b) => a.ordinalPosition - b.ordinalPosition);
        const textLines = [multiSchema ? `### [[${stem}|${tableKey}]]` : `### [[${stem}]]`, ""];
        for (const col of sortedCols) {
          const badges: string[] = [];
          if (col.isPrimaryKey) badges.push("PK");
          if (col.isForeignKey) badges.push("FK");
          const suffix = badges.length > 0 ? ` (${badges.join(", ")})` : "";
          textLines.push(`- **${col.name}** \`${col.type}\`${suffix}`);
        }

        const defaultHeight = Math.max(160, 84 + sortedCols.length * 22);
        const pos = resolveSavedPosition(erNodeMap, [tableKey, table.name], index, defaultHeight);
        index++;

        nodes.push({
          id: nodeId,
          type: "text",
          x: pos.x,
          y: pos.y,
          width: pos.width,
          height: pos.height,
          text: textLines.join("\n"),
        });
      }
    }

    for (const schema of schemas) {
      for (const table of schema.tables) {
        const fromNode = nodeIdByTableKey.get(`${schema.name}.${table.name}`);
        if (!fromNode) continue;
        for (const fk of table.foreignKeys) {
          const targetSchema = fk.referencedSchema || schema.name;
          const toNode = nodeIdByTableKey.get(`${targetSchema}.${fk.referencedTable}`);
          if (!toNode) continue;
          edges.push({
            id: `edge-${edges.length + 1}`,
            fromNode,
            toNode,
            fromSide: "right",
            toSide: "left",
            label: `${fk.columns.join(", ")} -> ${fk.referencedColumns.join(", ")}`,
          });
        }
      }
    }
  }

  const doc: ObsidianCanvasDocument = { nodes, edges };
  return {
    objectId: "__diagram_canvas__",
    relativePath: "Diagrams/schema.canvas",
    content: `${JSON.stringify(doc, null, 2)}\n`,
  };
}
