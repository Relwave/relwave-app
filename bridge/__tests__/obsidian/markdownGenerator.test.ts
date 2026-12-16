import { describe, expect, test } from "@jest/globals";
import { generateObsidianNotes } from "../../src/services/obsidian/markdownGenerator";
import type { CanonicalSchemaAST } from "../../src/types/schemaDiff";
import type { MongoListRelationshipsResult } from "../../src/types/mongo";

describe("markdownGenerator", () => {
  test("generates Overview, Tables with FK wikilinks/indexes/checks, and Views for single-schema SQL", () => {
    const ast: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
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
                  defaultValue: "gen_random_uuid()",
                  isUnique: true,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [
                {
                  name: "users_pkey",
                  columns: ["id"],
                  unique: true,
                  indexType: "btree",
                },
              ],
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
              checks: [
                {
                  name: "orders_positive_id",
                  expression: "id IS NOT NULL",
                },
              ],
            },
          ],
          views: [
            {
              name: "active_users",
              definition: "SELECT id FROM users",
              columns: ["id"],
            },
          ],
        },
      ],
    };

    const notes = generateObsidianNotes({
      dbId: "pg-1",
      dbName: "prod-app",
      ast,
    });

    const byPath = new Map(notes.map((n) => [n.relativePath, n]));
    expect(byPath.has("Overview.md")).toBe(true);
    expect(byPath.has("Tables/users.md")).toBe(true);
    expect(byPath.has("Tables/orders.md")).toBe(true);
    expect(byPath.has("Views/active_users.md")).toBe(true);

    const overview = byPath.get("Overview.md")!;
    expect(overview.generatedBody).toContain("PostgreSQL");
    expect(overview.generatedBody).toContain("[[users]]");
    expect(overview.generatedBody).toContain("[[orders]]");
    expect(overview.generatedBody).toContain("[[active_users]]");
    expect(overview.generatedBody).not.toMatch(/postgres:\/\//i);

    const usersNote = byPath.get("Tables/users.md")!;
    expect(usersNote.generatedBody).toContain("Referenced by [[orders]]");
    expect(usersNote.generatedBody).toContain("users_pkey");

    const ordersNote = byPath.get("Tables/orders.md")!;
    expect(ordersNote.generatedBody).toContain("FK → [[users]]");
    expect(ordersNote.generatedBody).toContain("Belongs to [[users]]");
    expect(ordersNote.generatedBody).toContain("ON DELETE CASCADE");
    expect(ordersNote.generatedBody).toContain("orders_positive_id");

    const viewNote = byPath.get("Views/active_users.md")!;
    expect(viewNote.generatedBody).toContain("SELECT id FROM users");
  });

  test("disambiguates table filenames and wikilinks across multiple schemas", () => {
    const ast: CanonicalSchemaAST = {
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
                  type: "int4",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: true,
                  isSerial: true,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
        },
        {
          name: "analytics",
          enums: [],
          views: [],
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "user_id",
                  type: "int4",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: true,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [
                {
                  name: "fk_public_users",
                  columns: ["user_id"],
                  referencedSchema: "public",
                  referencedTable: "users",
                  referencedColumns: ["id"],
                  onDelete: "NO ACTION",
                  onUpdate: "NO ACTION",
                },
              ],
              checks: [],
            },
          ],
        },
      ],
    };

    const notes = generateObsidianNotes({
      dbId: "pg-multi",
      dbName: "warehouse",
      ast,
    });

    const paths = notes.map((n) => n.relativePath);
    expect(paths).toContain("Tables/public.users.md");
    expect(paths).toContain("Tables/analytics.users.md");

    const analyticsUsers = notes.find((n) => n.relativePath === "Tables/analytics.users.md")!;
    expect(analyticsUsers.generatedBody).toContain("Belongs to [[public.users]]");
  });

  test("generates MongoDB Collection notes with indexes, validators, and inferred relationships", () => {
    const ast: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "users",
          type: "collection",
          indexes: [
            {
              name: "email_unique",
              key: { email: 1 },
              unique: true,
              sparse: false,
            },
          ],
          validator: { $jsonSchema: { bsonType: "object", required: ["email"] } },
          validationLevel: "strict",
          validationAction: "error",
        },
        {
          name: "orders",
          type: "collection",
          indexes: [],
        },
      ],
    };

    const mongoRelationships: MongoListRelationshipsResult = {
      inferred: [
        {
          id: "orders.userId->users._id",
          sourceCollection: "orders",
          sourceField: "userId",
          targetCollection: "users",
          targetField: "_id",
          cardinality: "many-to-one",
          confidence: 0.92,
          status: "inferred",
          inferredAt: "2026-12-15T00:00:00.000Z",
          evidence: {
            sourceCollection: "orders",
            sourceField: "userId",
            targetCollection: "users",
            targetField: "_id",
            sampleCount: 100,
            hitCount: 95,
            hitRatio: 0.95,
            hasNamePatternMatch: true,
            isBsonTypeMatch: true,
            multipleSourcesPerTarget: true,
            isArrayReference: false,
            hasUniqueIndexOnSource: false,
            sampleMatches: [],
          },
        },
        {
          id: "orders.ignored->users._id",
          sourceCollection: "orders",
          sourceField: "ignored",
          targetCollection: "users",
          targetField: "_id",
          cardinality: "many-to-one",
          confidence: 0.7,
          status: "rejected",
          inferredAt: "2026-12-15T00:00:00.000Z",
          evidence: {
            sourceCollection: "orders",
            sourceField: "ignored",
            targetCollection: "users",
            targetField: "_id",
            sampleCount: 10,
            hitCount: 7,
            hitRatio: 0.7,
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
      rejectedIds: ["orders.ignored->users._id"],
      manual: [],
    };

    const notes = generateObsidianNotes({
      dbId: "mongo-1",
      dbName: "shop",
      ast,
      mongoRelationships,
    });

    const byPath = new Map(notes.map((n) => [n.relativePath, n]));
    expect(byPath.has("Overview.md")).toBe(true);
    expect(byPath.has("Collections/users.md")).toBe(true);
    expect(byPath.has("Collections/orders.md")).toBe(true);

    const ordersNote = byPath.get("Collections/orders.md")!;
    expect(ordersNote.generatedBody).toContain("References [[users]]");
    expect(ordersNote.generatedBody).toContain("92% confidence");
    expect(ordersNote.generatedBody).not.toContain("ignored");

    const usersNote = byPath.get("Collections/users.md")!;
    expect(usersNote.generatedBody).toContain("Referenced by [[orders]]");
    expect(usersNote.generatedBody).toContain("email_unique");
    expect(usersNote.generatedBody).toContain("$jsonSchema");
  });

  test("respects includeViews=false, includeIndexes=false, and selectedObjects", () => {
    const ast: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          enums: [],
          tables: [
            {
              name: "users",
              type: "table",
              columns: [
                {
                  name: "id",
                  type: "INTEGER",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: true,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [{ name: "idx_users_id", columns: ["id"], unique: true }],
              foreignKeys: [],
              checks: [],
            },
            {
              name: "logs",
              type: "table",
              columns: [],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
          views: [{ name: "v_users", definition: "SELECT * FROM users" }],
        },
      ],
    };

    const notes = generateObsidianNotes({
      dbId: "sqlite-1",
      dbName: "local",
      ast,
      includeViews: false,
      includeIndexes: false,
      selectedObjects: ["users"],
    });

    const paths = notes.map((n) => n.relativePath);
    expect(paths).toEqual(["Overview.md", "Tables/users.md"]);
    const usersNote = notes.find((n) => n.relativePath === "Tables/users.md")!;
    expect(usersNote.generatedBody).not.toContain("idx_users_id");
  });

  test("deduplicates colliding sanitized relativePaths across tables, views, and collections", () => {
    const sqlAst: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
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
          views: [
            { name: "v 1", definition: "SELECT 1" },
            { name: "v-1", definition: "SELECT 2" },
          ],
        },
      ],
    };

    const sqlNotes = generateObsidianNotes({ dbId: "pg-col", dbName: "col", ast: sqlAst });
    const tablePaths = sqlNotes
      .filter((n) => n.relativePath.startsWith("Tables/"))
      .map((n) => n.relativePath);
    const viewPaths = sqlNotes
      .filter((n) => n.relativePath.startsWith("Views/"))
      .map((n) => n.relativePath);

    expect(tablePaths).toHaveLength(2);
    expect(new Set(tablePaths).size).toBe(2);
    expect(tablePaths[0]).toBe("Tables/a-b.md");
    expect(tablePaths[1]).toMatch(/^Tables\/a-b-[a-f0-9]{6}\.md$/);

    expect(viewPaths).toHaveLength(2);
    expect(new Set(viewPaths).size).toBe(2);
    expect(viewPaths[0]).toBe("Views/v-1.md");
    expect(viewPaths[1]).toMatch(/^Views\/v-1-[a-f0-9]{6}\.md$/);

    const mongoAst: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        { name: "c 1", type: "collection", indexes: [] },
        { name: "c-1", type: "collection", indexes: [] },
      ],
    };
    const mongoNotes = generateObsidianNotes({ dbId: "m-col", dbName: "col", ast: mongoAst });
    const colPaths = mongoNotes
      .filter((n) => n.relativePath.startsWith("Collections/"))
      .map((n) => n.relativePath);
    expect(colPaths).toHaveLength(2);
    expect(new Set(colPaths).size).toBe(2);
    expect(colPaths[0]).toBe("Collections/c-1.md");
    expect(colPaths[1]).toMatch(/^Collections\/c-1-[a-f0-9]{6}\.md$/);
  });
});
