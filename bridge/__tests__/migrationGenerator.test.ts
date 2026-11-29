import { describe, expect, test } from "@jest/globals";
import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";
import { diffSchemas } from "../src/services/schemaDiffEngine";
import {
  generateIndexMigration,
  generateMigrationFromDiff,
  slugifyMigrationName,
  UnsupportedMigrationError,
} from "../src/services/migrationGenerator";
import { applyMigration, rollbackMigration } from "../src/connectors/sqlite";
import { SQLITE_CREATE_MIGRATION_TABLE } from "../src/queries/sqlite/migrations";
import { MANIFEST_FILENAME_REGEX, validateManifest } from "../src/services/mongoMigrationEngine";
import type { CanonicalColumn, CanonicalSchemaAST, CanonicalTable } from "../src/types/schemaDiff";

function col(
  name: string,
  type: string,
  overrides: Partial<CanonicalColumn> = {},
): CanonicalColumn {
  return {
    name,
    type,
    nullable: true,
    isPrimaryKey: false,
    isForeignKey: false,
    defaultValue: null,
    isUnique: false,
    isSerial: false,
    ordinalPosition: 1,
    ...overrides,
  };
}

function tbl(
  name: string,
  columns: CanonicalColumn[],
  overrides: Partial<CanonicalTable> = {},
): CanonicalTable {
  return {
    name,
    type: "BASE TABLE",
    columns,
    indexes: [],
    foreignKeys: [],
    checks: [],
    ...overrides,
  };
}

describe("migrationGenerator", () => {
  test("slugifyMigrationName sanitizes unsafe characters and falls back to schema_diff", () => {
    expect(slugifyMigrationName(undefined)).toBe("schema_diff");
    expect(slugifyMigrationName("   ")).toBe("schema_diff");
    expect(slugifyMigrationName("Add Users & Orders!")).toBe("Add_Users_Orders");
    expect(slugifyMigrationName("add-user_idx")).toBe("add-user_idx");
  });

  test("PostgreSQL: generates -- +up/-- +down with enums, tables, indexes, FKs, checks, views, and concurrentIndexes", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("users", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("legacy_col", "text"),
            ]),
          ],
          enums: [{ name: "role_type", values: ["user"] }],
          views: [],
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl(
              "users",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("email", "varchar(255)", { nullable: true }),
              ],
              {
                indexes: [{ name: "idx_users_email", columns: ["email"], unique: true }],
                checks: [{ name: "chk_email_nonempty", expression: "email <> ''" }],
              },
            ),
            tbl(
              "orders",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("user_id", "integer", { nullable: false }),
              ],
              {
                foreignKeys: [
                  {
                    name: "fk_orders_user",
                    columns: ["user_id"],
                    referencedSchema: "public",
                    referencedTable: "users",
                    referencedColumns: ["id"],
                    onDelete: "CASCADE",
                    onUpdate: "NO ACTION",
                  },
                ],
              },
            ),
          ],
          enums: [
            { name: "role_type", values: ["user", "admin"] },
            { name: "order_status", values: ["pending", "paid"] },
          ],
          views: [{ name: "active_users", definition: "SELECT id, email FROM public.users" }],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: false });
    const res = generateMigrationFromDiff(diff, source, target, {
      name: "add orders & email",
      version: "20261128120000",
      concurrentIndexes: true,
    });

    expect(res.format).toBe("sql");
    expect(res.filename).toBe("20261128120000_add_orders_email.sql");
    expect(res.hasDestructive).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.content).toContain("-- +up");
    expect(res.content).toContain("-- +down");
    expect(res.upSql).toContain("-- WARNING: Destructive operation:");
    expect(res.upSql).toContain('ALTER TABLE "public"."users" DROP COLUMN "legacy_col";');
    expect(res.upSql).toContain(
      "CREATE TYPE \"public\".\"order_status\" AS ENUM ('pending', 'paid');",
    );
    expect(res.upSql).toContain(
      'ALTER TYPE "public"."role_type" ADD VALUE IF NOT EXISTS \'admin\';',
    );
    expect(res.upSql).toContain(
      'CREATE UNIQUE INDEX CONCURRENTLY "idx_users_email" ON "public"."users" ("email");',
    );
    expect(res.upSql).not.toMatch(/\bBEGIN;/);
    expect(res.upSql).toContain('CREATE TABLE "public"."orders"');
    expect(res.upSql).toContain(
      'CREATE VIEW "public"."active_users" AS SELECT id, email FROM public.users;',
    );
  });

  test("MySQL: uses backticks, MODIFY COLUMN, DROP FOREIGN KEY, and RENAME TABLE on accepted rename", () => {
    const source: CanonicalSchemaAST = {
      dialect: "mysql",
      schemas: [
        {
          name: "app",
          tables: [
            tbl("accounts", [
              col("id", "int", { nullable: false, isPrimaryKey: true }),
              col("username", "varchar(50)", { nullable: false }),
              col("bio", "varchar(100)", { nullable: true }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "mysql",
      schemas: [
        {
          name: "app",
          tables: [
            tbl("members", [
              col("id", "int", { nullable: false, isPrimaryKey: true }),
              col("username", "varchar(50)", { nullable: false }),
              col("bio", "varchar(100)", { nullable: true }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: true });
    const dropTableItem = diff.items.find((i) => i.type === "TABLE_DROPPED")!;
    expect(dropTableItem.renameCandidate).toBe("members");

    const res = generateMigrationFromDiff(diff, source, target, {
      version: "20261128120001",
      acceptRenameIds: [dropTableItem.id],
    });

    expect(res.hasDestructive).toBe(false);
    expect(res.upSql).toContain("RENAME TABLE `app`.`accounts` TO `app`.`members`;");
    expect(res.upSql).not.toContain("DROP TABLE");
    expect(res.downSql).toContain("RENAME TABLE `app`.`members` TO `app`.`accounts`;");
  });

  test("SQLite: emits 12-step table-rebuild pattern for COLUMN_MODIFIED, COLUMN_DROPPED, FK_ADDED, CHECK_ADDED", () => {
    const source: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("items", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("price", "integer", { nullable: true }),
              col("old_flag", "integer", { nullable: true }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl(
              "items",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("price", "real", { nullable: false, defaultValue: "0" }),
              ],
              {
                checks: [{ name: "chk_price", expression: "price >= 0" }],
              },
            ),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: false });
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120002" });

    expect(res.hasDestructive).toBe(true);
    expect(res.upSql).toContain("PRAGMA foreign_keys=OFF;");
    expect(res.upSql).not.toContain("BEGIN;");
    expect(res.upSql).toContain('CREATE TABLE "__relwave_new_items"');
    expect(res.upSql).toContain(
      'INSERT INTO "__relwave_new_items" ("id", "price") SELECT "id", "price" FROM "items";',
    );
    expect(res.upSql).toContain('DROP TABLE "items";');
    expect(res.upSql).toContain('ALTER TABLE "__relwave_new_items" RENAME TO "items";');
    expect(res.upSql).toContain("PRAGMA foreign_key_check;");
    expect(res.upSql).not.toContain("COMMIT;");
    expect(res.upSql).toContain("PRAGMA foreign_keys=ON;");
  });

  test("DuckDB & ClickHouse: generates dialect-appropriate DDL", () => {
    const duckSource: CanonicalSchemaAST = {
      dialect: "duckdb",
      schemas: [
        {
          name: "main",
          tables: [tbl("metrics", [col("id", "integer"), col("val", "integer")])],
          enums: [],
          views: [],
        },
      ],
    };
    const duckTarget: CanonicalSchemaAST = {
      dialect: "duckdb",
      schemas: [
        {
          name: "main",
          tables: [tbl("metrics", [col("id", "integer"), col("val", "bigint")])],
          enums: [],
          views: [],
        },
      ],
    };

    const duckDiff = diffSchemas(duckSource, duckTarget);
    const duckRes = generateMigrationFromDiff(duckDiff, duckSource, duckTarget, {
      version: "20261128120003",
    });
    expect(duckRes.upSql).toContain('ALTER TABLE "main"."metrics" ALTER COLUMN "val" TYPE bigint;');

    const chSource: CanonicalSchemaAST = {
      dialect: "clickhouse",
      schemas: [{ name: "analytics", tables: [], enums: [], views: [] }],
    };
    const chTarget: CanonicalSchemaAST = {
      dialect: "clickhouse",
      schemas: [
        {
          name: "analytics",
          tables: [
            tbl("events", [
              col("id", "UInt64", { nullable: false, isPrimaryKey: true }),
              col("name", "String", { nullable: false }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const chDiff = diffSchemas(chSource, chTarget);
    const chRes = generateMigrationFromDiff(chDiff, chSource, chTarget, {
      version: "20261128120004",
    });
    expect(chRes.upSql).toContain("CREATE TABLE `analytics`.`events`");
    expect(chRes.upSql).toContain("ENGINE = MergeTree() ORDER BY (`id`);");
  });

  test("acceptRenameIds: renames column instead of DROP + ADD", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("users", [col("id", "integer"), col("full_name", "text", { nullable: false })]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("users", [col("id", "integer"), col("display_name", "text", { nullable: false })]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: true });
    const dropCol = diff.items.find((i) => i.type === "COLUMN_DROPPED")!;
    expect(dropCol.renameCandidate).toBe("display_name");

    const res = generateMigrationFromDiff(diff, source, target, {
      version: "20261128120005",
      acceptRenameIds: [dropCol.id],
    });

    expect(res.hasDestructive).toBe(false);
    expect(res.upSql).toContain(
      'ALTER TABLE "public"."users" RENAME COLUMN "full_name" TO "display_name";',
    );
    expect(res.upSql).not.toContain("DROP COLUMN");
    expect(res.downSql).toContain(
      'ALTER TABLE "public"."users" RENAME COLUMN "display_name" TO "full_name";',
    );
  });

  test("MongoDB: generates valid .mql.json manifest with warnings for dropCollection, dropIndex, dropValidator", () => {
    const source: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "legacy_logs",
          type: "collection",
          indexes: [{ name: "_id_", key: { _id: 1 }, unique: true, sparse: false }],
        },
        {
          name: "users",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: true, sparse: false },
            { name: "old_idx", key: { oldField: 1 }, unique: false, sparse: false },
          ],
          validator: { $jsonSchema: { bsonType: "object" } },
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "users",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: true, sparse: false },
            { name: "email_1", key: { email: 1 }, unique: true, sparse: false },
          ],
          validator: null,
        },
        {
          name: "sessions",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: true, sparse: false },
            { name: "token_1", key: { token: 1 }, unique: true, sparse: false },
          ],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: false });
    const res = generateMigrationFromDiff(diff, source, target, {
      name: "mongo sync",
      version: "20261128120006",
    });

    expect(res.format).toBe("mql");
    expect(res.filename).toMatch(MANIFEST_FILENAME_REGEX);
    expect(res.filename).toBe("20261128120006_mongo_sync.mql.json");
    expect(res.hasDestructive).toBe(true);
    expect(res.warnings.some((w) => w.includes("legacy_logs"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("old_idx"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("validator"))).toBe(true);

    expect(res.manifest).toBeDefined();
    expect(res.manifest!.allowIrreversible).toBe(true);
    expect(
      res.manifest!.up.some((s) => s.type === "dropCollection" && s.collection === "legacy_logs"),
    ).toBe(true);
    expect(
      res.manifest!.up.some((s) => s.type === "createCollection" && s.collection === "sessions"),
    ).toBe(true);
    expect(res.manifest!.up.some((s) => s.type === "createIndex" && s.collection === "users")).toBe(
      true,
    );
    expect(res.manifest!.up.some((s) => s.type === "dropIndex" && s.collection === "users")).toBe(
      true,
    );
    expect(
      res.manifest!.up.some((s) => s.type === "setValidator" && s.collection === "users"),
    ).toBe(true);

    const validation = validateManifest(res.manifest);
    expect(validation.valid).toBe(true);
  });

  test("Composite primary key emits single table-level PRIMARY KEY in original column order", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("tenant_users", [
              col("user_id", "integer", { nullable: false, isPrimaryKey: true }),
              col("tenant_id", "integer", { nullable: false, isPrimaryKey: true }),
              col("role", "text", { nullable: false }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120007" });
    expect(res.upSql).toContain('PRIMARY KEY ("user_id", "tenant_id")');
    expect(res.upSql).not.toContain('"user_id" integer NOT NULL PRIMARY KEY');
    expect(res.upSql).not.toContain('"tenant_id" integer NOT NULL PRIMARY KEY');
  });

  test("SQLite rebuild with zero mapped columns preserves defaulted rows and rejects NOT NULL without default", () => {
    const source: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [tbl("items", [col("a", "integer", { nullable: true })])],
          enums: [],
          views: [],
        },
      ],
    };
    const targetWithDefault: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [tbl("items", [col("b", "text", { nullable: false, defaultValue: "'x'" })])],
          enums: [],
          views: [],
        },
      ],
    };

    const diffOk = diffSchemas(source, targetWithDefault, { detectRenames: false });
    const resOk = generateMigrationFromDiff(diffOk, source, targetWithDefault, {
      version: "20261128120008",
    });
    expect(resOk.upSql).toContain(
      'INSERT INTO "__relwave_new_items" ("b") SELECT \'x\' FROM "items";',
    );

    const targetNoDefault: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [tbl("items", [col("b", "text", { nullable: false })])],
          enums: [],
          views: [],
        },
      ],
    };
    const diffBad = diffSchemas(source, targetNoDefault, { detectRenames: false });
    expect(() =>
      generateMigrationFromDiff(diffBad, source, targetNoDefault, { version: "20261128120009" }),
    ).toThrow(UnsupportedMigrationError);
  });

  test("SQLite rebuild preserves unaffected triggers and rejects triggers referencing dropped columns", () => {
    const baseTrigger = {
      name: "trg_items_audit",
      sql: 'CREATE TRIGGER "trg_items_audit" AFTER INSERT ON "items" BEGIN SELECT 1; END',
    };
    const sourceWithTrigger: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            {
              ...tbl("items", [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("old_col", "text"),
              ]),
              triggers: [baseTrigger],
            } as CanonicalTable,
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [tbl("items", [col("id", "integer", { nullable: false, isPrimaryKey: true })])],
          enums: [],
          views: [],
        },
      ],
    };

    const diffOk = diffSchemas(sourceWithTrigger, target, { detectRenames: false });
    const resOk = generateMigrationFromDiff(diffOk, sourceWithTrigger, target, {
      version: "20261128120010",
    });
    expect(resOk.upSql).toContain(baseTrigger.sql);

    const sourceBadTrigger: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            {
              ...tbl("items", [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("old_col", "text"),
              ]),
              triggers: [
                {
                  name: "trg_bad",
                  sql: "CREATE TRIGGER trg_bad AFTER INSERT ON items BEGIN SELECT NEW.old_col; END",
                },
              ],
            } as CanonicalTable,
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const diffBad = diffSchemas(sourceBadTrigger, target, { detectRenames: false });
    expect(() =>
      generateMigrationFromDiff(diffBad, sourceBadTrigger, target, { version: "20261128120011" }),
    ).toThrow(UnsupportedMigrationError);
  });

  test("PostgreSQL COLUMN_MODIFIED primary-key change emits warning instead of No changes detected", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [tbl("items", [col("id", "integer", { nullable: false, isPrimaryKey: false })])],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [tbl("items", [col("id", "integer", { nullable: false, isPrimaryKey: true })])],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120012" });
    expect(res.upSql).not.toBe("-- No changes detected");
    expect(res.upSql).toContain("Unsupported automatic primary-key change");
    expect(res.warnings.some((w) => w.includes("Primary key change"))).toBe(true);
  });

  test("acceptRenameIds generates residual changes on renamed tables and renamed columns", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("old_users", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("email", "text", { nullable: false }),
              col("full_name", "text", { nullable: true, defaultValue: null }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("users", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("email", "text", { nullable: false }),
              col("full_name", "text", { nullable: false, defaultValue: "'anon'" }),
              col("active", "boolean", { nullable: false, defaultValue: "true" }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: true });
    const dropTable = diff.items.find((i) => i.type === "TABLE_DROPPED")!;
    const res = generateMigrationFromDiff(diff, source, target, {
      version: "20261128120013",
      acceptRenameIds: [dropTable.id],
    });
    expect(res.upSql).toContain('ALTER TABLE "public"."old_users" RENAME TO "users";');
    expect(res.upSql).toContain('ALTER TABLE "public"."users" ADD COLUMN "active"');
    expect(res.upSql).toContain(
      'ALTER TABLE "public"."users" ALTER COLUMN "full_name" SET NOT NULL;',
    );
    expect(res.upSql).toContain("SET DEFAULT 'anon';");

    // Column rename with residual default change
    const colSource: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [tbl("t", [col("id", "integer"), col("old_c", "text", { defaultValue: "'a'" })])],
          enums: [],
          views: [],
        },
      ],
    };
    const colTarget: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [tbl("t", [col("id", "integer"), col("new_c", "text", { defaultValue: "'b'" })])],
          enums: [],
          views: [],
        },
      ],
    };
    const colDiff = diffSchemas(colSource, colTarget, { detectRenames: true });
    const dropCol = colDiff.items.find((i) => i.type === "COLUMN_DROPPED")!;
    const colRes = generateMigrationFromDiff(colDiff, colSource, colTarget, {
      version: "20261128120014",
      acceptRenameIds: [dropCol.id],
    });
    expect(colRes.upSql).toContain('RENAME COLUMN "old_c" TO "new_c";');
    expect(colRes.upSql).toContain("ALTER COLUMN \"new_c\" SET DEFAULT 'b';");
  });

  test("Orders SQL statements by dependency and expands SCHEMA_ADDED objects", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        { name: "public", tables: [], enums: [], views: [] },
        {
          name: "reporting",
          enums: [{ name: "status_enum", values: ["open", "closed"] }],
          tables: [
            tbl(
              "child_orders",
              [col("id", "integer", { isPrimaryKey: true }), col("parent_id", "integer")],
              {
                foreignKeys: [
                  {
                    name: "fk_parent",
                    columns: ["parent_id"],
                    referencedSchema: "reporting",
                    referencedTable: "parent_users",
                    referencedColumns: ["id"],
                    onDelete: "CASCADE",
                    onUpdate: "NO ACTION",
                  },
                ],
              },
            ),
            tbl("parent_users", [col("id", "integer", { isPrimaryKey: true })]),
          ],
          views: [{ name: "v_orders", definition: "SELECT id FROM reporting.child_orders" }],
        },
      ],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120015" });
    const schemaIdx = res.upSql!.indexOf('CREATE SCHEMA IF NOT EXISTS "reporting";');
    const enumIdx = res.upSql!.indexOf('CREATE TYPE "reporting"."status_enum"');
    const parentIdx = res.upSql!.indexOf('CREATE TABLE "reporting"."parent_users"');
    const childIdx = res.upSql!.indexOf('CREATE TABLE "reporting"."child_orders"');
    const viewIdx = res.upSql!.indexOf('CREATE VIEW "reporting"."v_orders"');

    expect(schemaIdx).toBeGreaterThanOrEqual(0);
    expect(enumIdx).toBeGreaterThan(schemaIdx);
    expect(parentIdx).toBeGreaterThan(enumIdx);
    expect(childIdx).toBeGreaterThan(parentIdx);
    expect(viewIdx).toBeGreaterThan(childIdx);
  });

  test("PostgreSQL ENUM_MODIFIED preserves label order with BEFORE/AFTER and warns on reordering", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [],
          enums: [
            { name: "prio", values: ["low", "high"] },
            { name: "reord", values: ["b", "a"] },
          ],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [],
          enums: [
            { name: "prio", values: ["first", "low", "medium", "high"] },
            { name: "reord", values: ["a", "b"] },
          ],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120016" });
    expect(res.upSql).toContain(
      "ALTER TYPE \"public\".\"prio\" ADD VALUE IF NOT EXISTS 'first' BEFORE 'low';",
    );
    expect(res.upSql).toContain(
      "ALTER TYPE \"public\".\"prio\" ADD VALUE IF NOT EXISTS 'medium' AFTER 'low';",
    );
    expect(res.warnings.some((w) => w.includes("cannot reorder existing enum values"))).toBe(true);
  });

  test("ClickHouse index changes and MongoDB view creation throw UnsupportedMigrationError", () => {
    expect(() =>
      generateIndexMigration({
        dialect: "clickhouse",
        createIndexes: [{ tableOrCollection: "events", indexName: "idx_e", columns: ["id"] }],
      }),
    ).toThrow(UnsupportedMigrationError);

    const mongoSource: CanonicalSchemaAST = { dialect: "mongodb", schemas: [], collections: [] };
    const mongoTarget: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [{ name: "active_view", type: "view", indexes: [] }],
    };
    const mongoDiff = diffSchemas(mongoSource, mongoTarget);
    expect(() =>
      generateMigrationFromDiff(mongoDiff, mongoSource, mongoTarget, {
        version: "20261128120017",
      }),
    ).toThrow(UnsupportedMigrationError);
  });

  test("MongoDB rollback reverses operation groups without reversing MONGO_INDEX_MODIFIED internal steps", () => {
    const source: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "users",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: true, sparse: false },
            { name: "email_idx", key: { email: 1 }, unique: false, sparse: false },
          ],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "users",
          type: "collection",
          indexes: [
            { name: "_id_", key: { _id: 1 }, unique: true, sparse: false },
            { name: "email_idx", key: { email: -1 }, unique: true, sparse: false },
          ],
        },
      ],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120018" });
    const down = res.manifest!.down!;
    expect(down).toHaveLength(2);
    expect(down[0].type).toBe("dropIndex");
    expect(down[1].type).toBe("createIndex");
  });

  test("generateIndexMigration requires authoritative metadata for drop rollback", () => {
    const sqlNoMeta = generateIndexMigration({
      dialect: "postgresql",
      version: "20261128120019",
      dropIndexes: [
        { schema: "public", tableOrCollection: "users", indexName: "idx_u", columns: ["email"] },
      ],
    });
    expect(sqlNoMeta.downSql).toContain("MANUAL ROLLBACK REQUIRED");
    expect(sqlNoMeta.warnings.some((w) => w.includes("manual recreation"))).toBe(true);

    const sqlWithMeta = generateIndexMigration({
      dialect: "postgresql",
      version: "20261128120020",
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "users",
          indexName: "idx_u",
          columns: ["email"],
          unique: true,
        },
      ],
    });
    expect(sqlWithMeta.downSql).toContain(
      'CREATE UNIQUE INDEX "idx_u" ON "public"."users" ("email");',
    );

    const mongoNoMeta = generateIndexMigration({
      dialect: "mongodb",
      version: "20261128120021",
      dropIndexes: [{ tableOrCollection: "users", indexName: "idx_u", columns: ["email"] }],
    });
    expect(mongoNoMeta.manifest!.allowIrreversible).toBe(true);
    expect(mongoNoMeta.manifest!.down).toEqual([]);

    const mongoWithMeta = generateIndexMigration({
      dialect: "mongodb",
      version: "20261128120022",
      dropIndexes: [
        {
          tableOrCollection: "users",
          indexName: "idx_u",
          key: { email: -1 },
          unique: true,
        },
      ],
    });
    expect(mongoWithMeta.manifest!.allowIrreversible).toBeUndefined();
    expect(mongoWithMeta.manifest!.down).toEqual([
      {
        type: "createIndex",
        collection: "users",
        key: { email: -1 },
        options: { name: "idx_u", unique: true },
      },
    ]);
  });

  test("Inline 11: Composite primary key uses table.primaryKeyColumns order over name-sorted columns", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              ...tbl("memberships", [
                // Sorted alphabetically (tenant_id before user_id) as normalizeColumns produces
                col("tenant_id", "integer", { nullable: false, isPrimaryKey: true }),
                col("user_id", "integer", { nullable: false, isPrimaryKey: true }),
              ]),
              primaryKeyColumns: ["user_id", "tenant_id"],
            } as CanonicalTable,
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120030" });
    expect(res.upSql).toContain('PRIMARY KEY ("user_id", "tenant_id")');
    expect(res.upSql).not.toContain('PRIMARY KEY ("tenant_id", "user_id")');
    expect(res.upSql).not.toContain('"user_id" integer NOT NULL PRIMARY KEY');
  });

  test("Inline 12: SQLite trigger check detects quoted special-char dropped columns and rejects unverifiable triggers", () => {
    const target: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [tbl("items", [col("id", "integer", { nullable: false, isPrimaryKey: true })])],
          enums: [],
          views: [],
        },
      ],
    };

    for (const trigSql of [
      'CREATE TRIGGER trg_q AFTER INSERT ON items BEGIN SELECT NEW."qty$"; END',
      "CREATE TRIGGER trg_bt AFTER INSERT ON items BEGIN SELECT NEW.`qty$`; END",
      "CREATE TRIGGER trg_br AFTER INSERT ON items BEGIN SELECT NEW.[qty$]; END",
      'CREATE TRIGGER trg_upd AFTER UPDATE OF "qty$" ON items BEGIN SELECT 1; END',
      'CREATE TRIGGER trg_unclosed AFTER INSERT ON items BEGIN SELECT "unclosed; END',
      "CREATE TRIGGER trg_incomplete AFTER INSERT ON items",
    ]) {
      const src: CanonicalSchemaAST = {
        dialect: "sqlite",
        schemas: [
          {
            name: "main",
            tables: [
              {
                ...tbl("items", [
                  col("id", "integer", { nullable: false, isPrimaryKey: true }),
                  col("qty$", "integer"),
                ]),
                triggers: [{ name: "trg_test", sql: trigSql }],
              } as CanonicalTable,
            ],
            enums: [],
            views: [],
          },
        ],
      };
      const diff = diffSchemas(src, target, { detectRenames: false });
      expect(() =>
        generateMigrationFromDiff(diff, src, target, { version: "20261128120031" }),
      ).toThrow(UnsupportedMigrationError);
    }

    // String literal mentioning the dropped column name is not a column identifier reference
    const srcSafeStringLit: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            {
              ...tbl("items", [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("qty$", "integer"),
              ]),
              triggers: [
                {
                  name: "trg_safe",
                  sql: "CREATE TRIGGER trg_safe AFTER INSERT ON items BEGIN SELECT 'qty$'; END",
                },
              ],
            } as CanonicalTable,
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const diffSafe = diffSchemas(srcSafeStringLit, target, { detectRenames: false });
    const resSafe = generateMigrationFromDiff(diffSafe, srcSafeStringLit, target, {
      version: "20261128120032",
    });
    expect(resSafe.upSql).toContain("CREATE TRIGGER trg_safe");
  });

  test("Inline 13 & V3 Inline 1: SQLite rebuild directive toggles foreign_keys, ordinary migrations keep ON DELETE CASCADE active, and state asserts apply + rollback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "relwave-sqlite-fk-"));
    try {
      const dbPath = path.join(tmpDir, "test.db");
      const db = new Database(dbPath);
      db.exec(SQLITE_CREATE_MIGRATION_TABLE);
      db.exec(`
        CREATE TABLE parents (id INTEGER PRIMARY KEY);
        CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parents(id));
        INSERT INTO parents (id) VALUES (1);
        INSERT INTO children (id, parent_id) VALUES (10, 1);

        CREATE TABLE cascade_parents (id INTEGER PRIMARY KEY);
        CREATE TABLE cascade_children (
          id INTEGER PRIMARY KEY,
          parent_id INTEGER REFERENCES cascade_parents(id) ON DELETE CASCADE
        );
        INSERT INTO cascade_parents (id) VALUES (1);
        INSERT INTO cascade_children (id, parent_id) VALUES (20, 1);
      `);
      db.close();

      // Ordinary migration (without -- @relwave-sqlite-rebuild) keeps PRAGMA foreign_keys = ON,
      // so ON DELETE CASCADE executes normally even if parent 1 is deleted and reinserted.
      // Even a string literal containing the marker text must not disable foreign_keys.
      const cascadeMigPath = path.join(tmpDir, "20261128120032_cascade_ordinary.sql");
      fs.writeFileSync(
        cascadeMigPath,
        [
          "-- 20261128120032_cascade_ordinary.sql",
          "",
          "-- +up",
          "SELECT '-- @relwave-sqlite-rebuild';",
          "DELETE FROM cascade_parents WHERE id = 1;",
          "INSERT INTO cascade_parents (id) VALUES (1);",
          "",
          "-- +down",
          "SELECT 1;",
          "",
        ].join("\n"),
        "utf8",
      );
      await expect(applyMigration({ path: dbPath }, cascadeMigPath)).resolves.toBe(true);
      const afterCascadeDb = new Database(dbPath);
      const cascadeChildCount = (
        afterCascadeDb.prepare("SELECT COUNT(*) AS c FROM cascade_children").get() as { c: number }
      ).c;
      afterCascadeDb.close();
      expect(cascadeChildCount).toBe(0);

      // A rebuild migration that creates a dangling FK violation should be rolled back by PRAGMA foreign_key_check
      const badMigPath = path.join(tmpDir, "20261128120033_bad_fk.sql");
      fs.writeFileSync(
        badMigPath,
        `-- 20261128120033_bad_fk.sql\n\n-- +up\n-- @relwave-sqlite-rebuild\nDELETE FROM parents WHERE id = 1;\n\n-- +down\nINSERT INTO parents (id) VALUES (1);\n`,
        "utf8",
      );

      await expect(applyMigration({ path: dbPath }, badMigPath)).rejects.toThrow(
        /foreign_key_check/i,
      );

      // Verify transaction rolled back: parent row 1 is still intact and bad migration not recorded
      const verifyAfterFail = new Database(dbPath);
      const parentsCount = (
        verifyAfterFail.prepare("SELECT COUNT(*) AS c FROM parents").get() as { c: number }
      ).c;
      const migCount = (
        verifyAfterFail
          .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '20261128120033'")
          .get() as { c: number }
      ).c;
      verifyAfterFail.close();
      expect(parentsCount).toBe(1);
      expect(migCount).toBe(0);

      // A valid rebuild migration that preserves FK integrity commits cleanly and rolls back cleanly
      const goodMigPath = path.join(tmpDir, "20261128120034_valid_rebuild.sql");
      fs.writeFileSync(
        goodMigPath,
        [
          "-- 20261128120034_valid_rebuild.sql",
          "",
          "-- +up",
          "-- @relwave-sqlite-rebuild",
          'CREATE TABLE "__relwave_new_parents" ("id" integer PRIMARY KEY, "label" text);',
          'INSERT INTO "__relwave_new_parents" ("id") SELECT "id" FROM "parents";',
          'DROP TABLE "parents";',
          'ALTER TABLE "__relwave_new_parents" RENAME TO "parents";',
          "",
          "-- +down",
          "-- @relwave-sqlite-rebuild",
          'CREATE TABLE "__relwave_new_parents" ("id" integer PRIMARY KEY);',
          'INSERT INTO "__relwave_new_parents" ("id") SELECT "id" FROM "parents";',
          'DROP TABLE "parents";',
          'ALTER TABLE "__relwave_new_parents" RENAME TO "parents";',
          "",
        ].join("\n"),
        "utf8",
      );

      await expect(applyMigration({ path: dbPath }, goodMigPath)).resolves.toBe(true);
      const afterApplyDb = new Database(dbPath);
      const colsAfterApply = afterApplyDb.prepare("PRAGMA table_info(parents)").all() as Array<{
        name: string;
      }>;
      const migAfterApply = afterApplyDb
        .prepare("SELECT version FROM schema_migrations WHERE version = '20261128120034'")
        .get() as { version: string } | undefined;
      const childAfterApply = afterApplyDb
        .prepare("SELECT parent_id FROM children WHERE id = 10")
        .get() as { parent_id: number } | undefined;
      afterApplyDb.close();
      expect(colsAfterApply.some((c) => c.name === "label")).toBe(true);
      expect(migAfterApply?.version).toBe("20261128120034");
      expect(childAfterApply?.parent_id).toBe(1);

      await expect(
        rollbackMigration({ path: dbPath }, "20261128120034", goodMigPath),
      ).resolves.toBe(true);
      const afterRollbackDb = new Database(dbPath);
      const colsAfterRollback = afterRollbackDb
        .prepare("PRAGMA table_info(parents)")
        .all() as Array<{
        name: string;
      }>;
      const migAfterRollback = afterRollbackDb
        .prepare("SELECT version FROM schema_migrations WHERE version = '20261128120034'")
        .get() as { version: string } | undefined;
      const childAfterRollback = afterRollbackDb
        .prepare("SELECT parent_id FROM children WHERE id = 10")
        .get() as { parent_id: number } | undefined;
      afterRollbackDb.close();
      expect(colsAfterRollback.some((c) => c.name === "label")).toBe(false);
      expect(migAfterRollback).toBeUndefined();
      expect(childAfterRollback?.parent_id).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Inline 14: FK_MODIFIED drops old FK before dropping old target and adds new FK after creating new target", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("old_parent", [col("id", "integer", { nullable: false, isPrimaryKey: true })]),
            tbl(
              "child",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("parent_id", "integer"),
              ],
              {
                foreignKeys: [
                  {
                    name: "fk_parent",
                    columns: ["parent_id"],
                    referencedSchema: "public",
                    referencedTable: "old_parent",
                    referencedColumns: ["id"],
                    onDelete: "NO ACTION",
                    onUpdate: "NO ACTION",
                  },
                ],
              },
            ),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("new_parent", [col("id", "integer", { nullable: false, isPrimaryKey: true })]),
            tbl(
              "child",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("parent_id", "integer"),
              ],
              {
                foreignKeys: [
                  {
                    name: "fk_parent",
                    columns: ["parent_id"],
                    referencedSchema: "public",
                    referencedTable: "new_parent",
                    referencedColumns: ["id"],
                    onDelete: "NO ACTION",
                    onUpdate: "NO ACTION",
                  },
                ],
              },
            ),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: false });
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120035" });

    const up = res.upSql!;
    const dropFkIdx = up.indexOf(
      'ALTER TABLE "public"."child" DROP CONSTRAINT IF EXISTS "fk_parent";',
    );
    const dropOldIdx = up.indexOf('DROP TABLE IF EXISTS "public"."old_parent";');
    const createNewIdx = up.indexOf('CREATE TABLE "public"."new_parent"');
    const addFkIdx = up.indexOf(
      'ALTER TABLE "public"."child" ADD CONSTRAINT "fk_parent" FOREIGN KEY ("parent_id") REFERENCES "public"."new_parent"',
    );
    expect(dropFkIdx).toBeGreaterThanOrEqual(0);
    expect(dropOldIdx).toBeGreaterThan(dropFkIdx);
    expect(createNewIdx).toBeGreaterThan(dropOldIdx);
    expect(addFkIdx).toBeGreaterThan(createNewIdx);

    const down = res.downSql!;
    const downDropFkIdx = down.indexOf(
      'ALTER TABLE "public"."child" DROP CONSTRAINT IF EXISTS "fk_parent";',
    );
    const downDropNewIdx = down.indexOf('DROP TABLE IF EXISTS "public"."new_parent";');
    const downCreateOldIdx = down.indexOf('CREATE TABLE "public"."old_parent"');
    const downAddFkIdx = down.indexOf(
      'ALTER TABLE "public"."child" ADD CONSTRAINT "fk_parent" FOREIGN KEY ("parent_id") REFERENCES "public"."old_parent"',
    );
    expect(downDropFkIdx).toBeGreaterThanOrEqual(0);
    expect(downDropNewIdx).toBeGreaterThan(downDropFkIdx);
    expect(downCreateOldIdx).toBeGreaterThan(downDropNewIdx);
    expect(downAddFkIdx).toBeGreaterThan(downCreateOldIdx);
  });

  test("Inline 15 & 18: Colon-containing schema/table names do not collide or split incorrectly", () => {
    // Inline 15: schema "a" table "b:c" vs schema "a:b" table "c"
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        { name: "a", tables: [], enums: [], views: [] },
        { name: "a:b", tables: [], enums: [], views: [] },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "a",
          tables: [tbl("b:c", [col("id", "integer", { isPrimaryKey: true })])],
          enums: [],
          views: [],
        },
        {
          name: "a:b",
          tables: [tbl("c", [col("id", "integer", { isPrimaryKey: true })])],
          enums: [],
          views: [],
        },
      ],
    };

    const diffAdd = diffSchemas(source, target);
    const resAdd = generateMigrationFromDiff(diffAdd, source, target, {
      version: "20261128120036",
    });
    expect(resAdd.upSql).toContain('CREATE TABLE "a"."b:c"');
    expect(resAdd.upSql).toContain('CREATE TABLE "a:b"."c"');

    const diffDrop = diffSchemas(target, source);
    const resDrop = generateMigrationFromDiff(diffDrop, target, source, {
      version: "20261128120037",
    });
    expect(resDrop.upSql).toContain('DROP TABLE IF EXISTS "a"."b:c";');
    expect(resDrop.upSql).toContain('DROP TABLE IF EXISTS "a:b"."c";');

    // Inline 18: SQLite table named "sales:daily" routes through rebuild instead of MODIFY COLUMN
    const sqSrc: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("sales:daily", [
              col("id", "integer", { isPrimaryKey: true }),
              col("amt", "integer"),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const sqTgt: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("sales:daily", [col("id", "integer", { isPrimaryKey: true }), col("amt", "real")]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const sqDiff = diffSchemas(sqSrc, sqTgt);
    const sqRes = generateMigrationFromDiff(sqDiff, sqSrc, sqTgt, { version: "20261128120038" });
    expect(sqRes.upSql).toContain('CREATE TABLE "__relwave_new_sales:daily"');
    expect(sqRes.upSql).not.toContain("MODIFY COLUMN");
  });

  test("Inline 16: Cyclic FK TABLE_DROPPED drops cyclic FKs before DROP TABLE and recreates tables before FKs on rollback", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("a", [col("id", "integer", { isPrimaryKey: true }), col("b_id", "integer")], {
              foreignKeys: [
                {
                  name: "fk_a_b",
                  columns: ["b_id"],
                  referencedSchema: "public",
                  referencedTable: "b",
                  referencedColumns: ["id"],
                  onDelete: "NO ACTION",
                  onUpdate: "NO ACTION",
                },
              ],
            }),
            tbl("b", [col("id", "integer", { isPrimaryKey: true }), col("a_id", "integer")], {
              foreignKeys: [
                {
                  name: "fk_b_a",
                  columns: ["a_id"],
                  referencedSchema: "public",
                  referencedTable: "a",
                  referencedColumns: ["id"],
                  onDelete: "NO ACTION",
                  onUpdate: "NO ACTION",
                },
              ],
            }),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    };

    const diff = diffSchemas(source, target);
    const res = generateMigrationFromDiff(diff, source, target, { version: "20261128120039" });
    const up = res.upSql!;
    const dropFkA = up.indexOf('ALTER TABLE "public"."a" DROP CONSTRAINT IF EXISTS "fk_a_b";');
    const dropFkB = up.indexOf('ALTER TABLE "public"."b" DROP CONSTRAINT IF EXISTS "fk_b_a";');
    const dropTableA = up.indexOf('DROP TABLE IF EXISTS "public"."a";');
    const dropTableB = up.indexOf('DROP TABLE IF EXISTS "public"."b";');
    expect(dropFkA).toBeGreaterThanOrEqual(0);
    expect(dropFkB).toBeGreaterThanOrEqual(0);
    expect(dropTableA).toBeGreaterThan(dropFkA);
    expect(dropTableA).toBeGreaterThan(dropFkB);
    expect(dropTableB).toBeGreaterThan(dropFkA);
    expect(dropTableB).toBeGreaterThan(dropFkB);

    const down = res.downSql!;
    const createA = down.indexOf('CREATE TABLE "public"."a"');
    const createB = down.indexOf('CREATE TABLE "public"."b"');
    const addFkA = down.indexOf('ALTER TABLE "public"."a" ADD CONSTRAINT "fk_a_b"');
    const addFkB = down.indexOf('ALTER TABLE "public"."b" ADD CONSTRAINT "fk_b_a"');
    expect(createA).toBeGreaterThanOrEqual(0);
    expect(createB).toBeGreaterThanOrEqual(0);
    expect(addFkA).toBeGreaterThan(createA);
    expect(addFkA).toBeGreaterThan(createB);
    expect(addFkB).toBeGreaterThan(createA);
    expect(addFkB).toBeGreaterThan(createB);
  });

  test("Inline 17: Accepted table rename residual columns referencing new ENUM_ADDED run after CREATE TYPE", () => {
    const source: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("old_orders", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("total", "integer", { nullable: false }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("orders", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("total", "integer", { nullable: false }),
              col("status", '"public"."order_status"', { nullable: false }),
            ]),
          ],
          enums: [{ name: "order_status", values: ["open", "closed"] }],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: true });
    const dropTable = diff.items.find((i) => i.type === "TABLE_DROPPED")!;
    const res = generateMigrationFromDiff(diff, source, target, {
      version: "20261128120040",
      acceptRenameIds: [dropTable.id],
    });

    const createTypeIdx = res.upSql!.indexOf('CREATE TYPE "public"."order_status" AS ENUM');
    const renameIdx = res.upSql!.indexOf('ALTER TABLE "public"."old_orders" RENAME TO "orders";');
    const addColIdx = res.upSql!.indexOf('ALTER TABLE "public"."orders" ADD COLUMN "status"');
    expect(createTypeIdx).toBeGreaterThanOrEqual(0);
    expect(renameIdx).toBeGreaterThan(createTypeIdx);
    expect(addColIdx).toBeGreaterThan(renameIdx);
  });

  test("Inline 19: SQLite column rename with residual default change routes through table rebuild", () => {
    const source: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("cfg", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("old_c", "text", { nullable: false, defaultValue: "'a'" }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const target: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("cfg", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("new_c", "text", { nullable: false, defaultValue: "'b'" }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };

    const diff = diffSchemas(source, target, { detectRenames: true });
    const dropCol = diff.items.find((i) => i.type === "COLUMN_DROPPED")!;
    expect(dropCol.renameCandidate).toBe("new_c");

    const res = generateMigrationFromDiff(diff, source, target, {
      version: "20261128120041",
      acceptRenameIds: [dropCol.id],
    });
    expect(res.upSql).toContain('CREATE TABLE "__relwave_new_cfg"');
    expect(res.upSql).toContain("DEFAULT 'b'");
    expect(res.upSql).toContain(
      'INSERT INTO "__relwave_new_cfg" ("id", "new_c") SELECT "id", "old_c" FROM "cfg";',
    );
    expect(res.upSql).not.toContain("MODIFY COLUMN");

    // Pure SQLite column rename without residual change still uses direct RENAME COLUMN
    const pureTarget: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("cfg", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("new_c", "text", { nullable: false, defaultValue: "'a'" }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const pureDiff = diffSchemas(source, pureTarget, { detectRenames: true });
    const pureDrop = pureDiff.items.find((i) => i.type === "COLUMN_DROPPED")!;
    const pureRes = generateMigrationFromDiff(pureDiff, source, pureTarget, {
      version: "20261128120042",
      acceptRenameIds: [pureDrop.id],
    });
    expect(pureRes.upSql).toContain('ALTER TABLE "cfg" RENAME COLUMN "old_c" TO "new_c";');
    expect(pureRes.upSql).not.toContain("__relwave_new_cfg");
  });

  test("Inline 20: MongoDB TABLE_MODIFIED view/collection transition throws UnsupportedMigrationError", () => {
    const source: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [{ name: "reports", type: "view", indexes: [] }],
    };
    const target: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [{ name: "reports", type: "collection", indexes: [] }],
    };
    const diff = diffSchemas(source, target);
    expect(() =>
      generateMigrationFromDiff(diff, source, target, { version: "20261128120043" }),
    ).toThrow(UnsupportedMigrationError);
  });

  test("Inline 21: Preserves supported PostgreSQL index methods on rollback, requires manual rollback for unsupported, and avoids double CREATE VIEW prefix", () => {
    const supported = generateIndexMigration({
      dialect: "postgresql",
      version: "20261128120044",
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "tokens",
          indexName: "idx_tok_hash",
          sqlDefinition: {
            name: "idx_tok_hash",
            columns: ["token"],
            unique: false,
            indexType: "hash",
          },
        },
        {
          schema: "public",
          tableOrCollection: "docs",
          indexName: "idx_docs_gin",
          sqlDefinition: {
            name: "idx_docs_gin",
            columns: ["payload"],
            unique: false,
            indexType: "gin",
          },
        },
        {
          schema: "public",
          tableOrCollection: "events",
          indexName: "idx_events_btree",
          sqlDefinition: {
            name: "idx_events_btree",
            columns: ["created_at"],
            unique: false,
            indexType: "btree",
          },
        },
      ],
    });
    expect(supported.downSql).toContain(
      'CREATE INDEX "idx_tok_hash" ON "public"."tokens" USING hash ("token");',
    );
    expect(supported.downSql).toContain(
      'CREATE INDEX "idx_docs_gin" ON "public"."docs" USING gin ("payload");',
    );
    expect(supported.downSql).toContain(
      'CREATE INDEX "idx_events_btree" ON "public"."events" ("created_at");',
    );

    const unsupported = generateIndexMigration({
      dialect: "postgresql",
      version: "20261128120045",
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "embeddings",
          indexName: "idx_vec",
          sqlDefinition: {
            name: "idx_vec",
            columns: ["vec"],
            unique: false,
            indexType: "ivfflat",
          },
        },
      ],
    });
    expect(unsupported.downSql).toContain("MANUAL ROLLBACK REQUIRED");
    expect(unsupported.warnings.some((w) => w.includes("manual recreation"))).toBe(true);

    // View definition containing full CREATE VIEW ... AS DDL is not double-prefixed
    const viewSource: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [{ name: "main", tables: [], enums: [], views: [] }],
    };
    const viewTarget: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [],
          enums: [],
          views: [{ name: "v_items", definition: 'CREATE VIEW "v_items" AS SELECT 1 AS x;' }],
        },
      ],
    };
    const viewDiff = diffSchemas(viewSource, viewTarget);
    const viewRes = generateMigrationFromDiff(viewDiff, viewSource, viewTarget, {
      version: "20261128120046",
    });
    expect(viewRes.upSql).toBe('CREATE VIEW "v_items" AS SELECT 1 AS x;');
  });

  test("V3 Inline 1, 9, 10, 11, 12, 17, 20: rebuild marker, view columns, single-quoted trigger idents, dropped table unsupported index, supporting unique index ordering, PK diff error, and partial index drop rollback", () => {
    // V3 Inline 1: generated SQLite rebuild emits -- @relwave-sqlite-rebuild in both upSql and downSql
    const sqSrc: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("items", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("qty", "integer"),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const sqTgt: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("items", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("qty", "real"),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const sqDiff = diffSchemas(sqSrc, sqTgt);
    const sqRes = generateMigrationFromDiff(sqDiff, sqSrc, sqTgt, { version: "20261129000001" });
    expect(sqRes.upSql).toContain("-- @relwave-sqlite-rebuild");
    expect(sqRes.downSql).toContain("-- @relwave-sqlite-rebuild");

    // V3 Inline 9: retain explicit view column lists in forward and rollback SQL
    const viewSrc: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [],
          enums: [],
          views: [
            { name: "v_old", definition: "CREATE VIEW v_old(display_id) AS SELECT id FROM items" },
          ],
        },
      ],
    };
    const viewTgt: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [],
          enums: [],
          views: [
            {
              name: "v_new",
              definition: "CREATE VIEW v_new(display_id, label) AS SELECT id, name FROM items;",
            },
            {
              name: "v_cols_prop",
              columns: ["a", "b"],
              definition: "SELECT 1, 2",
            } as any,
          ],
        },
      ],
    };
    const viewDiff = diffSchemas(viewSrc, viewTgt);
    const viewRes = generateMigrationFromDiff(viewDiff, viewSrc, viewTgt, {
      version: "20261129000002",
    });
    expect(viewRes.upSql).toContain(
      'CREATE VIEW "v_new" (display_id, label) AS SELECT id, name FROM items;',
    );
    expect(viewRes.upSql).toContain('CREATE VIEW "v_cols_prop" ("a", "b") AS SELECT 1, 2;');
    expect(viewRes.downSql).toContain('CREATE VIEW "v_old" (display_id) AS SELECT id FROM items;');

    // V3 Inline 10: single-quoted qualified identifiers in SQLite triggers (NEW.'qty$', OLD.'qty$', tbl.'qty$')
    const dropQtyTarget: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [tbl("items", [col("id", "integer", { nullable: false, isPrimaryKey: true })])],
          enums: [],
          views: [],
        },
      ],
    };
    for (const trigSql of [
      "CREATE TRIGGER trg_new_sq AFTER INSERT ON items BEGIN SELECT NEW.'qty$'; END",
      "CREATE TRIGGER trg_old_sq AFTER DELETE ON items BEGIN SELECT OLD.'qty$'; END",
      "CREATE TRIGGER trg_tbl_sq AFTER INSERT ON items BEGIN SELECT items.'qty$'; END",
    ]) {
      const trigSrc: CanonicalSchemaAST = {
        dialect: "sqlite",
        schemas: [
          {
            name: "main",
            tables: [
              {
                ...tbl("items", [
                  col("id", "integer", { nullable: false, isPrimaryKey: true }),
                  col("qty$", "integer"),
                ]),
                triggers: [{ name: "trg_sq", sql: trigSql }],
              } as CanonicalTable,
            ],
            enums: [],
            views: [],
          },
        ],
      };
      const trigDiff = diffSchemas(trigSrc, dropQtyTarget, { detectRenames: false });
      expect(() =>
        generateMigrationFromDiff(trigDiff, trigSrc, dropQtyTarget, { version: "20261129000003" }),
      ).toThrow(UnsupportedMigrationError);
    }

    // V3 Inline 11: TABLE_DROPPED with PostgreSQL ivfflat index emits manual rollback warning & succeeds forward DROP TABLE
    const pgDropSrc: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl(
              "embeddings",
              [col("id", "integer", { isPrimaryKey: true }), col("vec", "vector")],
              {
                indexes: [
                  { name: "idx_vec", columns: ["vec"], unique: false, indexType: "ivfflat" },
                ],
              },
            ),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const pgEmptyTgt: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    };
    const pgDropDiff = diffSchemas(pgDropSrc, pgEmptyTgt);
    const pgDropRes = generateMigrationFromDiff(pgDropDiff, pgDropSrc, pgEmptyTgt, {
      version: "20261129000004",
    });
    expect(pgDropRes.upSql).toContain('DROP TABLE IF EXISTS "public"."embeddings";');
    expect(pgDropRes.downSql).toContain("MANUAL ROLLBACK REQUIRED");
    expect(pgDropRes.warnings.some((w) => w.includes("manual recreation"))).toBe(true);

    // Forward INDEX_ADDED with ivfflat still throws UnsupportedMigrationError
    const pgAddIdxDiff = diffSchemas(pgEmptyTgt, pgDropSrc);
    expect(() =>
      generateMigrationFromDiff(pgAddIdxDiff, pgEmptyTgt, pgDropSrc, {
        version: "20261129000005",
      }),
    ).toThrow(UnsupportedMigrationError);

    // V3 Inline 12: supporting non-partial unique INDEX_ADDED before referencing TABLE_ADDED FK (PostgreSQL & SQLite)
    const pgFkSrc: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl("parent", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("code", "text", { nullable: false }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const pgFkTgt: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            tbl(
              "parent",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("code", "text", { nullable: false }),
              ],
              {
                indexes: [{ name: "idx_parent_code", columns: ["code"], unique: true }],
              },
            ),
            tbl(
              "child",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("parent_code", "text", { nullable: false }),
              ],
              {
                foreignKeys: [
                  {
                    name: "fk_child_parent_code",
                    columns: ["parent_code"],
                    referencedSchema: "public",
                    referencedTable: "parent",
                    referencedColumns: ["code"],
                    onDelete: "NO ACTION",
                    onUpdate: "NO ACTION",
                  },
                ],
              },
            ),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const pgFkDiff = diffSchemas(pgFkSrc, pgFkTgt);
    const pgFkRes = generateMigrationFromDiff(pgFkDiff, pgFkSrc, pgFkTgt, {
      version: "20261129000006",
    });
    const upIdxPos = pgFkRes.upSql!.indexOf('CREATE UNIQUE INDEX "idx_parent_code"');
    const upFkPos = pgFkRes.upSql!.indexOf('ADD CONSTRAINT "fk_child_parent_code"');
    expect(upIdxPos).toBeGreaterThanOrEqual(0);
    expect(upFkPos).toBeGreaterThan(upIdxPos);
    const downDropFkPos = pgFkRes.downSql!.indexOf(
      'DROP CONSTRAINT IF EXISTS "fk_child_parent_code"',
    );
    const downDropIdxPos = pgFkRes.downSql!.indexOf(
      'DROP INDEX IF EXISTS "public"."idx_parent_code"',
    );
    expect(downDropFkPos).toBeGreaterThanOrEqual(0);
    expect(downDropIdxPos).toBeGreaterThan(downDropFkPos);

    // SQLite: supporting unique INDEX_ADDED on existing parent runs before CREATE TABLE child
    const sqFkSrc: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl("parent", [
              col("id", "integer", { nullable: false, isPrimaryKey: true }),
              col("code", "text", { nullable: false }),
            ]),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const sqFkTgt: CanonicalSchemaAST = {
      dialect: "sqlite",
      schemas: [
        {
          name: "main",
          tables: [
            tbl(
              "parent",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("code", "text", { nullable: false }),
              ],
              {
                indexes: [{ name: "idx_parent_code", columns: ["code"], unique: true }],
              },
            ),
            tbl(
              "child",
              [
                col("id", "integer", { nullable: false, isPrimaryKey: true }),
                col("parent_code", "text", { nullable: false }),
              ],
              {
                foreignKeys: [
                  {
                    name: "fk_child_parent_code",
                    columns: ["parent_code"],
                    referencedSchema: "main",
                    referencedTable: "parent",
                    referencedColumns: ["code"],
                    onDelete: "NO ACTION",
                    onUpdate: "NO ACTION",
                  },
                ],
              },
            ),
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const sqFkDiff = diffSchemas(sqFkSrc, sqFkTgt);
    const sqFkRes = generateMigrationFromDiff(sqFkDiff, sqFkSrc, sqFkTgt, {
      version: "20261129000007",
    });
    const sqUpIdxPos = sqFkRes.upSql!.indexOf('CREATE UNIQUE INDEX "idx_parent_code"');
    const sqUpTblPos = sqFkRes.upSql!.indexOf('CREATE TABLE "child"');
    expect(sqUpIdxPos).toBeGreaterThanOrEqual(0);
    expect(sqUpTblPos).toBeGreaterThan(sqUpIdxPos);
    const sqDownDropTblPos = sqFkRes.downSql!.indexOf('DROP TABLE IF EXISTS "child";');
    const sqDownDropIdxPos = sqFkRes.downSql!.indexOf('DROP INDEX IF EXISTS "idx_parent_code";');
    expect(sqDownDropTblPos).toBeGreaterThanOrEqual(0);
    expect(sqDownDropIdxPos).toBeGreaterThan(sqDownDropTblPos);

    // V3 Inline 17: TABLE_MODIFIED with primaryKeyColumns or diffSchemas PK reorder throws UnsupportedMigrationError
    const pkDiff = {
      hasChanges: true,
      sourceLabel: "src",
      targetLabel: "tgt",
      dialect: "postgresql" as const,
      summary: { total: 1, safe: 0, warning: 1, destructive: 0 },
      items: [
        {
          id: "TABLE_MODIFIED:public:memberships",
          type: "TABLE_MODIFIED" as const,
          severity: "warning" as const,
          schema: "public",
          tableOrCollection: "memberships",
          before: { primaryKeyColumns: ["tenant_id", "user_id"] },
          after: { primaryKeyColumns: ["user_id", "tenant_id"] },
          details: "Primary key order changed",
        },
      ],
    };
    expect(() =>
      generateMigrationFromDiff(pkDiff, pgEmptyTgt, pgEmptyTgt, { version: "20261129000008" }),
    ).toThrow(UnsupportedMigrationError);

    const pkReorderSrc: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              ...tbl("memberships", [
                col("tenant_id", "integer", { nullable: false, isPrimaryKey: true }),
                col("user_id", "integer", { nullable: false, isPrimaryKey: true }),
              ]),
              primaryKeyColumns: ["tenant_id", "user_id"],
            } as CanonicalTable,
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const pkReorderTgt: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              ...tbl("memberships", [
                col("tenant_id", "integer", { nullable: false, isPrimaryKey: true }),
                col("user_id", "integer", { nullable: false, isPrimaryKey: true }),
              ]),
              primaryKeyColumns: ["user_id", "tenant_id"],
            } as CanonicalTable,
          ],
          enums: [],
          views: [],
        },
      ],
    };
    const pkReorderDiff = diffSchemas(pkReorderSrc, pkReorderTgt);
    expect(() =>
      generateMigrationFromDiff(pkReorderDiff, pkReorderSrc, pkReorderTgt, {
        version: "20261129000011",
      }),
    ).toThrow(UnsupportedMigrationError);

    // V3 Inline 20 bridge: generateIndexMigration dropIndexes predicate and isPartial handling
    const withPred = generateIndexMigration({
      dialect: "postgresql",
      version: "20261129000009",
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "users",
          indexName: "idx_active_email",
          columns: ["email"],
          unique: true,
          isPartial: true,
          predicate: "active = true",
        },
      ],
    });
    expect(withPred.downSql).toContain(
      'CREATE UNIQUE INDEX "idx_active_email" ON "public"."users" ("email") WHERE active = true;',
    );

    const missingPred = generateIndexMigration({
      dialect: "postgresql",
      version: "20261129000010",
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "users",
          indexName: "idx_active_email",
          columns: ["email"],
          unique: true,
          isPartial: true,
        },
      ],
    });
    expect(missingPred.downSql).toContain("MANUAL ROLLBACK REQUIRED");
    expect(missingPred.warnings.some((w) => w.includes("partial predicate unavailable"))).toBe(
      true,
    );
  });
});
