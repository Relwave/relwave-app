import { describe, expect, test } from "@jest/globals";
import {
  generateMermaidErDiagram,
  generateObsidianCanvas,
} from "../../src/services/obsidian/diagramExporter";
import type { ERDiagramFile } from "../../src/services/projectStore";
import type { MongoListRelationshipsResult } from "../../src/types/mongo";
import type { CanonicalSchemaAST } from "../../src/types/schemaDiff";

function makeSqlAst(): CanonicalSchemaAST {
  return {
    dialect: "postgresql",
    schemas: [
      {
        name: "public",
        enums: [],
        views: [],
        tables: [
          {
            name: "users",
            type: "BASE TABLE",
            columns: [
              {
                name: "id",
                type: "uuid",
                nullable: false,
                isPrimaryKey: true,
                isForeignKey: false,
                defaultValue: null,
                isUnique: true,
                isSerial: false,
                ordinalPosition: 1,
              },
              {
                name: "email",
                type: "character varying(255)",
                nullable: false,
                isPrimaryKey: false,
                isForeignKey: false,
                defaultValue: null,
                isUnique: true,
                isSerial: false,
                ordinalPosition: 2,
              },
            ],
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
          {
            name: "orders",
            type: "BASE TABLE",
            columns: [
              {
                name: "id",
                type: "uuid",
                nullable: false,
                isPrimaryKey: true,
                isForeignKey: false,
                defaultValue: null,
                isUnique: true,
                isSerial: false,
                ordinalPosition: 1,
              },
              {
                name: "user_id",
                type: "uuid",
                nullable: false,
                isPrimaryKey: false,
                isForeignKey: true,
                defaultValue: null,
                isUnique: false,
                isSerial: false,
                ordinalPosition: 2,
              },
            ],
            indexes: [],
            foreignKeys: [
              {
                name: "orders_user_id_fkey",
                columns: ["user_id"],
                referencedSchema: "public",
                referencedTable: "users",
                referencedColumns: ["id"],
                onDelete: "CASCADE",
                onUpdate: "NO ACTION",
              },
            ],
            checks: [],
          },
        ],
      },
    ],
  };
}

describe("diagramExporter", () => {
  test("generateMermaidErDiagram emits valid SQL erDiagram with PK/FK/UK and relationships", () => {
    const note = generateMermaidErDiagram("db-1", "App DB", makeSqlAst());

    expect(note.objectId).toBe("__diagram_mermaid__");
    expect(note.relativePath).toBe("Diagrams/schema-mermaid.md");
    expect(note.frontmatter).toEqual({
      type: "relwave-diagram",
      "relwave-db-id": "db-1",
      engine: "PostgreSQL",
      "diagram-format": "mermaid",
      "managed-by": "RelWave",
    });
    expect(note.generatedBody).toContain("```mermaid\nerDiagram");
    expect(note.generatedBody).toContain("uuid id PK");
    expect(note.generatedBody).toContain("character_varying_255 email UK");
    expect(note.generatedBody).toContain("uuid user_id FK");
    expect(note.generatedBody).toContain('orders }o--|| users : "user_id -> id"');
  });

  test("generateObsidianCanvas uses saved ERNode coordinates and deterministic grid fallback", () => {
    const erDiagram: ERDiagramFile = {
      version: 1,
      projectId: "proj-1",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nodes: [
        {
          tableId: "public.users",
          x: 120,
          y: 240,
          width: 340,
          height: 200,
        },
      ],
    };

    const raw = generateObsidianCanvas(makeSqlAst(), erDiagram);
    expect(raw.objectId).toBe("__diagram_canvas__");
    expect(raw.relativePath).toBe("Diagrams/schema.canvas");

    const parsed = JSON.parse(raw.content);
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges).toHaveLength(1);

    const usersNode = parsed.nodes.find((n: any) => n.text.includes("[[users]]"));
    const ordersNode = parsed.nodes.find((n: any) => n.text.includes("[[orders]]"));
    expect(usersNode).toMatchObject({
      type: "text",
      x: 120,
      y: 240,
      width: 340,
      height: 200,
    });
    expect(ordersNode).toMatchObject({
      type: "text",
      x: 400, // grid col 1 * (320 + 80)
      y: 0,
      width: 320,
    });

    expect(parsed.edges[0]).toMatchObject({
      fromNode: ordersNode.id,
      toNode: usersNode.id,
      label: "user_id -> id",
    });
  });

  test("supports MongoDB collections and inferred/confirmed relationships for Mermaid and Canvas", () => {
    const mongoAst: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        { name: "users", type: "collection", indexes: [] },
        {
          name: "orders",
          type: "collection",
          indexes: [{ name: "user_idx", key: { userId: 1 }, unique: false, sparse: false }],
        },
      ],
    };

    const mongoRels: MongoListRelationshipsResult = {
      inferred: [
        {
          id: "rel-1",
          sourceCollection: "orders",
          sourceField: "userId",
          targetCollection: "users",
          targetField: "_id",
          cardinality: "many-to-one",
          confidence: 0.95,
          status: "inferred",
          inferredAt: "2026-01-01T00:00:00.000Z",
          evidence: {
            sourceCollection: "orders",
            sourceField: "userId",
            targetCollection: "users",
            targetField: "_id",
            sampleCount: 10,
            hitCount: 10,
            hitRatio: 1,
            hasNamePatternMatch: true,
            isBsonTypeMatch: true,
            multipleSourcesPerTarget: true,
            isArrayReference: false,
            hasUniqueIndexOnSource: false,
            sampleMatches: [],
          },
        },
        {
          id: "rel-rejected",
          sourceCollection: "orders",
          sourceField: "badId",
          targetCollection: "users",
          targetField: "_id",
          cardinality: "many-to-one",
          confidence: 0.2,
          status: "rejected",
          inferredAt: "2026-01-01T00:00:00.000Z",
          evidence: {
            sourceCollection: "orders",
            sourceField: "badId",
            targetCollection: "users",
            targetField: "_id",
            sampleCount: 10,
            hitCount: 1,
            hitRatio: 0.1,
            hasNamePatternMatch: false,
            isBsonTypeMatch: true,
            multipleSourcesPerTarget: false,
            isArrayReference: false,
            hasUniqueIndexOnSource: false,
            sampleMatches: [],
          },
        },
      ],
      confirmed: [],
      rejectedIds: ["rel-rejected"],
      manual: [],
    };

    const mermaid = generateMermaidErDiagram("db-m", "Shop", mongoAst, mongoRels);
    expect(mermaid.generatedBody).toContain('orders }o--|| users : "userId -> _id"');
    expect(mermaid.generatedBody).not.toContain("badId");

    const canvas = generateObsidianCanvas(mongoAst, null, mongoRels);
    const parsed = JSON.parse(canvas.content);
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges).toHaveLength(1);
    expect(parsed.edges[0].label).toBe("userId -> _id (many-to-one)");
  });

  test("generateObsidianCanvas uses allocated unique stems and node IDs for colliding names", () => {
    const collidingSqlAst: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
          views: [],
          tables: [
            {
              name: "a b",
              type: "BASE TABLE",
              columns: [],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
            {
              name: "a-b",
              type: "BASE TABLE",
              columns: [],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
        },
      ],
    };

    const sqlCanvas = JSON.parse(generateObsidianCanvas(collidingSqlAst).content);
    expect(sqlCanvas.nodes).toHaveLength(2);
    const sqlIds = new Set(sqlCanvas.nodes.map((n: any) => n.id));
    expect(sqlIds.size).toBe(2);
    expect(sqlCanvas.nodes[0].text).toContain("[[a-b]]");
    expect(sqlCanvas.nodes[1].text).toMatch(/\[\[a-b-[a-f0-9]{6}\]\]/);

    const collidingMongoAst: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        { name: "a b", type: "collection", indexes: [] },
        { name: "a-b", type: "collection", indexes: [] },
      ],
    };

    const mongoCanvas = JSON.parse(generateObsidianCanvas(collidingMongoAst).content);
    expect(mongoCanvas.nodes).toHaveLength(2);
    const mongoIds = new Set(mongoCanvas.nodes.map((n: any) => n.id));
    expect(mongoIds.size).toBe(2);
    expect(mongoCanvas.nodes[0].text).toContain("[[a-b]]");
    expect(mongoCanvas.nodes[1].text).toMatch(/\[\[a-b-[a-f0-9]{6}\]\]/);
  });
});
