import { describe, expect, test } from "@jest/globals";
import { diffSchemas } from "../src/services/schemaDiffEngine";
import {
  generateMigrationFromDiff,
  slugifyMigrationName,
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
                col("email", "varchar(255)", { nullable: false, defaultValue: "''" }),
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
    expect(res.upSql).toContain("BEGIN;");
    expect(res.upSql).toContain('CREATE TABLE "__relwave_new_items"');
    expect(res.upSql).toContain(
      'INSERT INTO "__relwave_new_items" ("id", "price") SELECT "id", "price" FROM "items";',
    );
    expect(res.upSql).toContain('DROP TABLE "items";');
    expect(res.upSql).toContain('ALTER TABLE "__relwave_new_items" RENAME TO "items";');
    expect(res.upSql).toContain("PRAGMA foreign_key_check;");
    expect(res.upSql).toContain("COMMIT;");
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
});
