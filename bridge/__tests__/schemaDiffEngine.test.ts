import { describe, expect, test } from "@jest/globals";
import { diffSchemas } from "../src/services/schemaDiffEngine";
import type { CanonicalSchemaAST } from "../src/types/schemaDiff";

function makePgAst(tables: CanonicalSchemaAST["schemas"][0]["tables"]): CanonicalSchemaAST {
  return {
    dialect: "postgresql",
    schemas: [
      {
        name: "public",
        tables,
        enums: [],
        views: [],
      },
    ],
  };
}

describe("schemaDiffEngine", () => {
  test("returns hasChanges=false for identical schemas", () => {
    const ast = makePgAst([
      {
        name: "users",
        type: "BASE TABLE",
        columns: [
          {
            name: "id",
            type: "integer",
            nullable: false,
            isPrimaryKey: true,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: true,
            ordinalPosition: 1,
          },
        ],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);

    const res = diffSchemas(ast, ast, { sourceLabel: "snap", targetLabel: "live" });
    expect(res.hasChanges).toBe(false);
    expect(res.summary).toEqual({ total: 0, safe: 0, warning: 0, destructive: 0 });
    expect(res.items).toEqual([]);
  });

  test("classifies additions, warnings, and destructive changes accurately", () => {
    const source = makePgAst([
      {
        name: "users",
        type: "BASE TABLE",
        columns: [
          {
            name: "id",
            type: "bigint",
            nullable: false,
            isPrimaryKey: true,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
          {
            name: "bio",
            type: "text",
            nullable: true,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 2,
          },
          {
            name: "legacy",
            type: "integer",
            nullable: true,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 3,
          },
        ],
        indexes: [{ name: "idx_bio", columns: ["bio"], unique: false }],
        foreignKeys: [],
        checks: [],
      },
    ]);

    const target = makePgAst([
      {
        name: "users",
        type: "BASE TABLE",
        columns: [
          {
            name: "id",
            type: "integer", // narrowed bigint -> integer => destructive
            nullable: false,
            isPrimaryKey: true,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
          {
            name: "bio",
            type: "text",
            nullable: false, // nullable -> NOT NULL without default => destructive
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 2,
          },
          {
            name: "created_at",
            type: "timestamp with time zone",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: "now()",
            isUnique: false,
            isSerial: false,
            ordinalPosition: 3,
          },
        ],
        indexes: [], // idx_bio dropped => warning
        foreignKeys: [],
        checks: [],
      },
    ]);

    const res = diffSchemas(source, target);
    expect(res.hasChanges).toBe(true);
    expect(res.summary).toEqual({ total: 5, safe: 1, warning: 1, destructive: 3 });

    const byType = new Map(res.items.map((i) => [`${i.type}:${i.objectName || ""}`, i]));
    expect(byType.get("COLUMN_MODIFIED:id")?.severity).toBe("destructive");
    expect(byType.get("COLUMN_MODIFIED:bio")?.severity).toBe("destructive");
    expect(byType.get("COLUMN_DROPPED:legacy")?.severity).toBe("destructive");
    expect(byType.get("COLUMN_ADDED:created_at")?.severity).toBe("safe");
    expect(byType.get("INDEX_DROPPED:idx_bio")?.severity).toBe("warning");
  });

  test("detects table and column rename candidates", () => {
    const source = makePgAst([
      {
        name: "old_users",
        type: "BASE TABLE",
        columns: [
          {
            name: "id",
            type: "integer",
            nullable: false,
            isPrimaryKey: true,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: true,
            ordinalPosition: 1,
          },
          {
            name: "full_name",
            type: "varchar(100)",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 2,
          },
        ],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
      {
        name: "items",
        type: "BASE TABLE",
        columns: [
          {
            name: "title",
            type: "varchar(200)",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
        ],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);

    const target = makePgAst([
      {
        name: "users",
        type: "BASE TABLE",
        columns: source.schemas[0].tables[0].columns,
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
      {
        name: "items",
        type: "BASE TABLE",
        columns: [
          {
            name: "label",
            type: "varchar(200)",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
        ],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);

    const res = diffSchemas(source, target);
    const droppedTable = res.items.find((i) => i.type === "TABLE_DROPPED");
    const addedTable = res.items.find((i) => i.type === "TABLE_ADDED");
    expect(droppedTable?.renameCandidate).toBe("users");
    expect(addedTable?.renameCandidate).toBe("old_users");

    const droppedCol = res.items.find((i) => i.type === "COLUMN_DROPPED");
    const addedCol = res.items.find((i) => i.type === "COLUMN_ADDED");
    expect(droppedCol?.renameCandidate).toBe("label");
    expect(addedCol?.renameCandidate).toBe("title");
  });

  test("diffs MongoDB collections, indexes, and validators", () => {
    const source: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "orders",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: false, sparse: false },
            { name: "user_1", key: { userId: 1 }, unique: false, sparse: false },
          ],
          validator: { $jsonSchema: { bsonType: "object" } },
        },
        {
          name: "temp_logs",
          type: "collection",
          indexes: [{ name: "_id_", key: { _id: 1 }, unique: false, sparse: false }],
          validator: null,
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "orders",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: false, sparse: false },
            { name: "user_1", key: { userId: 1 }, unique: true, sparse: false },
            { name: "status_1", key: { status: 1 }, unique: false, sparse: true },
          ],
          validator: { $jsonSchema: { bsonType: "object", required: ["userId"] } },
        },
        {
          name: "invoices",
          type: "collection",
          indexes: [{ name: "_id_", key: { _id: 1 }, unique: false, sparse: false }],
          validator: null,
        },
      ],
    };

    const res = diffSchemas(source, target);
    expect(res.hasChanges).toBe(true);
    expect(res.items.map((i) => i.type).sort()).toEqual([
      "COLLECTION_ADDED",
      "COLLECTION_DROPPED",
      "MONGO_INDEX_ADDED",
      "MONGO_INDEX_MODIFIED",
      "VALIDATOR_MODIFIED",
    ]);
  });
});
