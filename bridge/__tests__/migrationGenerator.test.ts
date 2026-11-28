import { describe, expect, test } from "@jest/globals";
import { diffSchemas } from "../src/services/schemaDiffEngine";
import {
  generateIndexMigration,
  generateMigrationFromDiff,
  slugifyMigrationName,
  UnsupportedMigrationError,
} from "../src/services/migrationGenerator";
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
});
