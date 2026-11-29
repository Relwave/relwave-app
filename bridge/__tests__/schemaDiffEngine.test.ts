import { describe, expect, test } from "@jest/globals";
import { diffSchemas, isTypeNarrowing } from "../src/services/schemaDiffEngine";
import {
  normalizeLiveSqlSchemas,
  normalizeSchemaFile,
} from "../src/services/schemaSnapshotNormalizer";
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

  test("checks integer digit count, omitted scale, and negative scale for numeric/decimal narrowing", () => {
    expect(isTypeNarrowing("numeric(10, 2)", "numeric(10, 4)")).toBe(true);
    expect(isTypeNarrowing("decimal(10, 2)", "decimal(8, 4)")).toBe(true);
    expect(isTypeNarrowing("numeric(10, 4)", "numeric(10, 2)")).toBe(true);
    expect(isTypeNarrowing("numeric(10)", "numeric(10, 2)")).toBe(true);
    expect(isTypeNarrowing("numeric(10)", "numeric(8)")).toBe(true);
    expect(isTypeNarrowing("numeric(10, -2)", "numeric(10, 0)")).toBe(true);
    expect(isTypeNarrowing("numeric(10, 0)", "numeric(10, -2)")).toBe(true);

    expect(isTypeNarrowing("numeric(10, 2)", "numeric(12, 2)")).toBe(false);
    expect(isTypeNarrowing("numeric(10, 2)", "numeric(12, 4)")).toBe(false);
    expect(isTypeNarrowing("numeric(10)", "numeric(10, 0)")).toBe(false);
    expect(isTypeNarrowing("numeric(10)", "numeric(12, 2)")).toBe(false);
    expect(isTypeNarrowing("numeric(10, -2)", "numeric(12, 0)")).toBe(false);
  });

  test("classifies numeric(10) -> numeric(10, 2) as destructive and numeric(10, 2) -> numeric(12, 4) as warning", () => {
    const source = makePgAst([
      {
        name: "ledger",
        type: "BASE TABLE",
        columns: [
          {
            name: "amount",
            type: "numeric(10)",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
          {
            name: "rate",
            type: "numeric(10, 2)",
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
    ]);

    const target = makePgAst([
      {
        name: "ledger",
        type: "BASE TABLE",
        columns: [
          {
            name: "amount",
            type: "numeric(10, 2)",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
          {
            name: "rate",
            type: "numeric(12, 4)",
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
    ]);

    const res = diffSchemas(source, target);
    const byCol = new Map(res.items.map((i) => [i.objectName, i]));
    expect(byCol.get("amount")?.severity).toBe("destructive");
    expect(byCol.get("rate")?.severity).toBe("warning");
  });

  test("classifies nullable -> NOT NULL as destructive even when a default is set", () => {
    const source = makePgAst([
      {
        name: "users",
        type: "BASE TABLE",
        columns: [
          {
            name: "score",
            type: "integer",
            nullable: true,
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
        columns: [
          {
            name: "score",
            type: "integer",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: "0",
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
    expect(res.items).toHaveLength(1);
    expect(res.items[0].severity).toBe("destructive");
    expect(res.items[0].details).toContain("backfill");
  });

  test("generates collision-free diff IDs when names contain colons", () => {
    const source = makePgAst([
      {
        name: "a",
        type: "BASE TABLE",
        columns: [
          {
            name: "b:c",
            type: "text",
            nullable: true,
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
      {
        name: "a:b",
        type: "BASE TABLE",
        columns: [
          {
            name: "c",
            type: "text",
            nullable: true,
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
      { name: "a", type: "BASE TABLE", columns: [], indexes: [], foreignKeys: [], checks: [] },
      { name: "a:b", type: "BASE TABLE", columns: [], indexes: [], foreignKeys: [], checks: [] },
    ]);

    const res = diffSchemas(source, target, { detectRenames: false });
    expect(res.items).toHaveLength(2);
    expect(res.items[0].id).not.toBe(res.items[1].id);
  });

  test("detects MongoDB compound index key reordering and collection/view type changes", () => {
    const source: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "events",
          type: "collection",
          indexes: [{ name: "idx_ab", key: { a: 1, b: 1 }, unique: false, sparse: false }],
          validator: null,
        },
        {
          name: "reports",
          type: "view",
          indexes: [],
          validator: null,
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "events",
          type: "collection",
          indexes: [{ name: "idx_ab", key: { b: 1, a: 1 }, unique: false, sparse: false }],
          validator: null,
        },
        {
          name: "reports",
          type: "collection",
          indexes: [],
          validator: null,
        },
      ],
    };

    const res = diffSchemas(source, target);
    expect(res.hasChanges).toBe(true);
    const idxChange = res.items.find((i) => i.tableOrCollection === "events");
    expect(idxChange?.type).toBe("MONGO_INDEX_MODIFIED");
    const typeChange = res.items.find((i) => i.tableOrCollection === "reports");
    expect(typeChange).toBeDefined();
    expect(typeChange?.severity).toBe("destructive");
    expect(typeChange?.details).toContain("view -> collection");
  });

  test("equates quoted and unquoted simple identifiers in diff without mutating AST SQL", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "age",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: '"abs"(-1)',
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [{ name: "chk_age", expression: '("age" > 0)' }],
            },
          ],
          enums: [],
          views: [{ name: "v_users", definition: 'SELECT "age" FROM "users"' }],
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "age",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: "abs(-1)",
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [{ name: "chk_age", expression: "(age > 0)" }],
            },
          ],
          enums: [],
          views: [{ name: "v_users", definition: "SELECT age FROM users" }],
        },
      ],
    };

    const res = diffSchemas(source, target);
    expect(res.hasChanges).toBe(false);
    expect(source.schemas[0].views[0].definition).toBe('SELECT "age" FROM "users"');
    expect(source.schemas[0].tables[0].checks[0].expression).toBe('("age" > 0)');
    expect(source.schemas[0].tables[0].columns[0].defaultValue).toBe('"abs"(-1)');
  });

  test("treats unconstrained PostgreSQL numeric/decimal -> sized numeric as destructive narrowing", () => {
    expect(isTypeNarrowing("numeric", "numeric(10, 2)")).toBe(true);
    expect(isTypeNarrowing("decimal", "numeric(10, 2)")).toBe(true);
    expect(isTypeNarrowing("numeric", "numeric(10)")).toBe(true);
    expect(isTypeNarrowing("numeric(10, 2)", "numeric")).toBe(false);
    expect(isTypeNarrowing("numeric", "decimal")).toBe(false);

    const source = makePgAst([
      {
        name: "ledger",
        type: "BASE TABLE",
        columns: [
          {
            name: "amount",
            type: "numeric",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
          {
            name: "rate",
            type: "numeric(10, 2)",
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
    ]);
    const target = makePgAst([
      {
        name: "ledger",
        type: "BASE TABLE",
        columns: [
          {
            name: "amount",
            type: "numeric(10, 2)",
            nullable: false,
            isPrimaryKey: false,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 1,
          },
          {
            name: "rate",
            type: "numeric(12, 4)",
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
    ]);

    const res = diffSchemas(source, target);
    const byCol = new Map(res.items.map((i) => [i.objectName, i]));
    expect(byCol.get("amount")?.severity).toBe("destructive");
    expect(byCol.get("rate")?.severity).toBe("warning");
  });

  test("reports TABLE_MODIFIED when ordered primaryKeyColumns change on a retained table", () => {
    const cols = [
      {
        name: "tenant_id",
        type: "integer",
        nullable: false,
        isPrimaryKey: true,
        isForeignKey: false,
        defaultValue: null,
        isUnique: false,
        isSerial: false,
        ordinalPosition: 1,
      },
      {
        name: "user_id",
        type: "integer",
        nullable: false,
        isPrimaryKey: true,
        isForeignKey: false,
        defaultValue: null,
        isUnique: false,
        isSerial: false,
        ordinalPosition: 2,
      },
    ];
    const source = makePgAst([
      {
        name: "memberships",
        type: "BASE TABLE",
        columns: cols,
        primaryKeyColumns: ["tenant_id", "user_id"],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);
    const target = makePgAst([
      {
        name: "memberships",
        type: "BASE TABLE",
        columns: cols,
        primaryKeyColumns: ["user_id", "tenant_id"],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);

    const res = diffSchemas(source, target);
    expect(res.hasChanges).toBe(true);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      type: "TABLE_MODIFIED",
      severity: "destructive",
      tableOrCollection: "memberships",
      objectName: "primaryKey",
      before: ["tenant_id", "user_id"],
      after: ["user_id", "tenant_id"],
    });
  });

  test("reports VIEW_MODIFIED when explicit view columns change even if body is identical", () => {
    const source: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [],
          enums: [],
          views: [{ name: "v", definition: "SELECT 1", columns: ["x"] }],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [],
          enums: [],
          views: [{ name: "v", definition: "SELECT 1", columns: ["y"] }],
        },
      ],
    };

    const res = diffSchemas(source, target);
    expect(res.hasChanges).toBe(true);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      type: "VIEW_MODIFIED",
      objectName: "v",
      before: { name: "v", definition: "SELECT 1", columns: ["x"] },
      after: { name: "v", definition: "SELECT 1", columns: ["y"] },
    });
  });

  test("compares PK sets when either side lacks ordered primaryKeyColumns and detects genuine changes", () => {
    const legacySnapshotCols = [
      {
        name: "a",
        type: "integer",
        nullable: false,
        isPrimaryKey: true,
        isForeignKey: false,
        defaultValue: null,
        isUnique: false,
        isSerial: false,
        ordinalPosition: 1,
      },
      {
        name: "b",
        type: "integer",
        nullable: false,
        isPrimaryKey: true,
        isForeignKey: false,
        defaultValue: null,
        isUnique: false,
        isSerial: false,
        ordinalPosition: 2,
      },
    ];
    const legacySource = makePgAst([
      {
        name: "pairs",
        type: "BASE TABLE",
        columns: legacySnapshotCols,
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);
    const liveTarget = makePgAst([
      {
        name: "pairs",
        type: "BASE TABLE",
        columns: legacySnapshotCols,
        primaryKeyColumns: ["b", "a"],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);

    const noDiffForward = diffSchemas(legacySource, liveTarget);
    expect(noDiffForward.hasChanges).toBe(false);
    expect(noDiffForward.items).toEqual([]);

    const noDiffReverse = diffSchemas(liveTarget, legacySource);
    expect(noDiffReverse.hasChanges).toBe(false);
    expect(noDiffReverse.items).toEqual([]);

    // Genuine PK removal still detected when legacy snapshot lacks primaryKeyColumns
    const removedPkTarget = makePgAst([
      {
        name: "pairs",
        type: "BASE TABLE",
        columns: [legacySnapshotCols[0], { ...legacySnapshotCols[1], isPrimaryKey: false }],
        primaryKeyColumns: ["a"],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);
    const removedRes = diffSchemas(legacySource, removedPkTarget);
    expect(removedRes.hasChanges).toBe(true);
    const removedPkItem = removedRes.items.find(
      (i) => i.type === "TABLE_MODIFIED" && i.objectName === "primaryKey",
    );
    expect(removedPkItem).toMatchObject({
      type: "TABLE_MODIFIED",
      severity: "destructive",
      objectName: "primaryKey",
      before: ["a", "b"],
      after: ["a"],
    });

    // Genuine PK column swap (different column set) still detected
    const addedColTarget = makePgAst([
      {
        name: "pairs",
        type: "BASE TABLE",
        columns: [
          ...legacySnapshotCols,
          {
            name: "c",
            type: "integer",
            nullable: false,
            isPrimaryKey: true,
            isForeignKey: false,
            defaultValue: null,
            isUnique: false,
            isSerial: false,
            ordinalPosition: 3,
          },
        ],
        primaryKeyColumns: ["b", "a", "c"],
        indexes: [],
        foreignKeys: [],
        checks: [],
      },
    ]);
    const addedRes = diffSchemas(legacySource, addedColTarget);
    const addedPkItem = addedRes.items.find(
      (i) => i.type === "TABLE_MODIFIED" && i.objectName === "primaryKey",
    );
    expect(addedPkItem).toMatchObject({
      type: "TABLE_MODIFIED",
      severity: "destructive",
      objectName: "primaryKey",
      before: ["a", "b"],
      after: ["b", "a", "c"],
    });

    // End-to-end: normalizeSchemaFile (column-flag-only snapshot) vs normalizeLiveSqlSchemas (explicit PK order)
    const normalizedLegacy = normalizeSchemaFile({
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "pairs",
              type: "BASE TABLE",
              columns: [
                {
                  name: "a",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
                {
                  name: "b",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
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
          ],
          enums: [],
          views: [],
        },
      ],
    });
    const normalizedLive = normalizeLiveSqlSchemas(
      {
        schemas: [
          {
            name: "public",
            tables: [
              {
                name: "pairs",
                type: "BASE TABLE",
                columns: [
                  {
                    name: "a",
                    type: "int4",
                    not_nullable: true,
                    is_primary_key: true,
                    ordinal_position: 1,
                  },
                  {
                    name: "b",
                    type: "int4",
                    not_nullable: true,
                    is_primary_key: true,
                    ordinal_position: 2,
                  },
                ],
                primaryKeys: [{ column_name: "b" }, { column_name: "a" }],
              },
            ],
          },
        ],
      },
      "postgresql",
    );
    expect(normalizedLegacy.schemas[0].tables[0].primaryKeyColumns).toBeUndefined();
    expect(normalizedLive.schemas[0].tables[0].primaryKeyColumns).toEqual(["b", "a"]);
    expect(diffSchemas(normalizedLegacy, normalizedLive).hasChanges).toBe(false);
  });

  test("rejects mixed-engine schema pairs", () => {
    const pg = makePgAst([]);
    const mysql: CanonicalSchemaAST = { dialect: "mysql", schemas: [] };
    expect(() => diffSchemas(pg, mysql)).toThrow(/mismatched dialects/i);
  });
});
