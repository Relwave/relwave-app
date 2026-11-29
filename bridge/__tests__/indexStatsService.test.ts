import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import mysql from "mysql2/promise";
import { DBType } from "../src/types";
import { IndexHealthEntry } from "../src/types/performance";
import { collectIndexHealth, detectDuplicateIndexes } from "../src/services/indexStatsService";
import { listCollections, mongoConnector } from "../src/connectors/mongo";
import { getPool as getPgPool } from "../src/connectors/postgres";
import { runQuery as runDuckDBQuery } from "../src/connectors/duckdb";
import { getClient as getClickHouseClient } from "../src/connectors/clickhouse";

jest.mock("mysql2/promise", () => {
  const actual = jest.requireActual("mysql2/promise");
  return {
    __esModule: true,
    ...actual,
    default: {
      ...actual.default,
      createPool: jest.fn(),
    },
  };
});

jest.mock("../src/connectors/mongo", () => {
  const actual = jest.requireActual("../src/connectors/mongo");
  return {
    ...actual,
    listCollections: jest.fn(),
    mongoConnector: {
      ...actual.mongoConnector,
      listIndexes: jest.fn(),
      getIndexStats: jest.fn(),
    },
  };
});

jest.mock("../src/connectors/postgres", () => ({
  getPool: jest.fn(),
}));

jest.mock("../src/connectors/duckdb", () => ({
  runQuery: jest.fn(),
}));

jest.mock("../src/connectors/clickhouse", () => ({
  getClient: jest.fn(),
}));

describe("indexStatsService", () => {
  describe("detectDuplicateIndexes", () => {
    it("detects exact duplicate and strict-prefix redundant indexes", () => {
      const entries: IndexHealthEntry[] = [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "orders_pkey",
          columns: ["id"],
          isUnique: true,
          isPrimary: true,
          scans: 100,
          sizeBytes: 4096,
          status: "healthy",
        },
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_customer",
          columns: ["customer_id"],
          isUnique: false,
          isPrimary: false,
          scans: 10,
          sizeBytes: 2048,
          status: "healthy",
        },
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_customer_created",
          columns: ["customer_id", "created_at"],
          isUnique: false,
          isPrimary: false,
          scans: 50,
          sizeBytes: 4096,
          status: "healthy",
        },
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_email_unique",
          columns: ["email"],
          isUnique: true,
          isPrimary: false,
          scans: 20,
          sizeBytes: 2048,
          status: "healthy",
        },
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_email_dup",
          columns: ["email"],
          isUnique: false,
          isPrimary: false,
          scans: 0,
          sizeBytes: 2048,
          status: "unused",
        },
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "uniq_orders_tenant_code",
          columns: ["tenant_id"],
          isUnique: true,
          isPrimary: false,
          scans: 5,
          sizeBytes: 1024,
          status: "healthy",
        },
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_tenant_status",
          columns: ["tenant_id", "status"],
          isUnique: false,
          isPrimary: false,
          scans: 5,
          sizeBytes: 2048,
          status: "healthy",
        },
      ];

      const pairs = detectDuplicateIndexes(entries);
      expect(pairs).toHaveLength(2);
      expect(pairs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            indexName: "idx_orders_customer",
            redundantWith: "idx_orders_customer_created",
          }),
          expect.objectContaining({
            indexName: "idx_orders_email_dup",
            redundantWith: "idx_orders_email_unique",
          }),
        ]),
      );
      // Unique prefix index (uniq_orders_tenant_code) must NOT be flagged as redundant
      expect(pairs.some((p) => p.indexName === "uniq_orders_tenant_code")).toBe(false);
    });

    it("never marks a unique partial/non-replaceable index as duplicate of a non-unique index", () => {
      const uniquePartial: IndexHealthEntry = {
        schema: "main",
        tableOrCollection: "users",
        indexName: "uq_partial_email",
        columns: ["email"],
        isUnique: true,
        isPrimary: false,
        scans: null,
        sizeBytes: null,
        status: "healthy",
      };
      const fullNonUnique: IndexHealthEntry = {
        schema: "main",
        tableOrCollection: "users",
        indexName: "idx_full_email",
        columns: ["email"],
        isUnique: false,
        isPrimary: false,
        scans: null,
        sizeBytes: null,
        status: "healthy",
      };
      const meta = new WeakMap<IndexHealthEntry, { canReplace?: boolean }>();
      meta.set(uniquePartial, { canReplace: false });

      expect(detectDuplicateIndexes([uniquePartial, fullNonUnique], meta)).toEqual([]);

      // Adding a full unique index should supersede both the partial unique and full non-unique indexes
      const fullUnique: IndexHealthEntry = {
        schema: "main",
        tableOrCollection: "users",
        indexName: "uq_full_email",
        columns: ["email"],
        isUnique: true,
        isPrimary: false,
        scans: null,
        sizeBytes: null,
        status: "healthy",
      };
      const withFullUnique = detectDuplicateIndexes(
        [uniquePartial, fullNonUnique, fullUnique],
        meta,
      );
      expect(withFullUnique).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            indexName: "uq_partial_email",
            redundantWith: "uq_full_email",
          }),
          expect.objectContaining({
            indexName: "idx_full_email",
            redundantWith: "uq_full_email",
          }),
        ]),
      );
    });

    it("does not collide schema/table pairs containing '::'", () => {
      const entries: IndexHealthEntry[] = [
        {
          schema: "a::b",
          tableOrCollection: "c",
          indexName: "idx_1",
          columns: ["email"],
          isUnique: false,
          isPrimary: false,
          scans: 10,
          sizeBytes: 1024,
          status: "healthy",
        },
        {
          schema: "a",
          tableOrCollection: "b::c",
          indexName: "idx_2",
          columns: ["email", "status"],
          isUnique: false,
          isPrimary: false,
          scans: 10,
          sizeBytes: 1024,
          status: "healthy",
        },
      ];

      expect(detectDuplicateIndexes(entries)).toEqual([]);
    });
  });

  describe("live SQLite collectIndexHealth", () => {
    let tmpDir: string;
    let dbPath: string;

    beforeAll(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "relwave-idx-"));
      dbPath = path.join(tmpDir, "test.db");
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE items (
          id INTEGER PRIMARY KEY,
          sku TEXT NOT NULL,
          category TEXT NOT NULL
        );
        CREATE INDEX idx_items_sku ON items (sku);
        CREATE INDEX idx_items_sku_cat ON items (sku, category);

        CREATE TABLE sqliteEvents (
          id INTEGER PRIMARY KEY,
          email TEXT NOT NULL,
          active INTEGER NOT NULL
        );
        CREATE INDEX idx_a_partial_email ON sqliteEvents (email) WHERE active = 1;
        CREATE INDEX idx_z_full_email ON sqliteEvents (email);

        CREATE TABLE sqliteUniquePartial (
          id INTEGER PRIMARY KEY,
          email TEXT NOT NULL,
          active INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX uq_partial_email ON sqliteUniquePartial (email) WHERE active = 1;
        CREATE INDEX idx_full_non_unique_email ON sqliteUniquePartial (email);
      `);
      db.close();
    });

    afterAll(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("introspects SQLite indexes with scans: null and detects prefix duplicate", async () => {
      const report = await collectIndexHealth({ path: dbPath, readonly: true }, DBType.SQLITE);

      expect(report.dialect).toBe(DBType.SQLITE);
      expect(report.summary.total).toBe(6);
      expect(report.summary.duplicateCount).toBe(2);
      expect(report.indexes.every((i) => i.scans === null)).toBe(true);
      // User table starting with 'sqlite' (without underscore) must be included
      expect(report.indexes.some((i) => i.tableOrCollection === "sqliteEvents")).toBe(true);
      // Partial index idx_a_partial_email must NOT replace full index idx_z_full_email
      expect(report.duplicateIndexes.some((d) => d.indexName === "idx_z_full_email")).toBe(false);
      expect(report.indexes.find((i) => i.indexName === "idx_a_partial_email")?.isPartial).toBe(
        true,
      );
      expect(report.indexes.find((i) => i.indexName === "idx_z_full_email")?.isPartial).toBe(false);
      // Unique partial index uq_partial_email must NOT be flagged as duplicate of non-unique idx_full_non_unique_email
      expect(report.duplicateIndexes.some((d) => d.indexName === "uq_partial_email")).toBe(false);
      expect(report.duplicateIndexes.some((d) => d.indexName === "idx_full_non_unique_email")).toBe(
        false,
      );
      expect(report.duplicateIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            tableOrCollection: "items",
            indexName: "idx_items_sku",
            redundantWith: "idx_items_sku_cat",
          }),
        ]),
      );
    });

    it("distinguishes SQLite index collations while flagging identical-collation duplicates", async () => {
      const collDir = fs.mkdtempSync(path.join(os.tmpdir(), "relwave-idx-coll-"));
      const collDbPath = path.join(collDir, "coll.db");
      const db = new Database(collDbPath);
      db.exec(`
        CREATE TABLE users (
          id INTEGER PRIMARY KEY,
          email TEXT NOT NULL
        );
        CREATE UNIQUE INDEX a_binary ON users (email COLLATE BINARY);
        CREATE UNIQUE INDEX z_nocase ON users (email COLLATE NOCASE);
        CREATE UNIQUE INDEX z_nocase_dup ON users (email COLLATE NOCASE);
      `);
      db.close();

      try {
        const report = await collectIndexHealth(
          { path: collDbPath, readonly: true },
          DBType.SQLITE,
        );
        expect(report.duplicateIndexes).toEqual([
          expect.objectContaining({
            tableOrCollection: "users",
            indexName: "z_nocase_dup",
            redundantWith: "z_nocase",
          }),
        ]);
        expect(report.duplicateIndexes.some((d) => d.indexName === "z_nocase")).toBe(false);
      } finally {
        fs.rmSync(collDir, { recursive: true, force: true });
      }
    });
  });

  describe("MySQL performance_schema fallback", () => {
    it("falls back gracefully to scans: null when performance_schema query fails", async () => {
      const mockConn = {
        query: jest
          .fn()
          .mockResolvedValueOnce([
            [
              {
                schema_name: "app",
                table_name: "users",
                index_name: "PRIMARY",
                non_unique: 0,
                column_name: "id",
                seq_in_index: 1,
              },
              {
                schema_name: "app",
                table_name: "users",
                index_name: "idx_users_email",
                non_unique: 1,
                column_name: "email",
                seq_in_index: 1,
              },
            ],
          ])
          .mockRejectedValueOnce(
            new Error(
              "SELECT command denied to user for table 'table_io_waits_summary_by_index_usage'",
            ),
          ),
        release: jest.fn(),
      };
      const mockPool = {
        getConnection: jest.fn().mockResolvedValue(mockConn),
        end: jest.fn().mockResolvedValue(undefined),
      };
      (mysql.createPool as jest.Mock).mockReturnValue(mockPool);

      const report = await collectIndexHealth(
        { host: "localhost", port: 3306, user: "root", database: "app" },
        DBType.MYSQL,
      );

      expect(report.dialect).toBe(DBType.MYSQL);
      expect(report.summary.total).toBe(2);
      expect(report.indexes.every((i) => i.scans === null)).toBe(true);
      expect(report.summary.unusedCount).toBe(0);
      expect(mockConn.release).toHaveBeenCalled();
      expect(mockPool.end).toHaveBeenCalled();
    });
  });

  describe("MongoDB collectIndexHealth", () => {
    it("flags ops === 0 (excluding _id_) as unused and detects prefix-redundant keys", async () => {
      (listCollections as jest.Mock).mockResolvedValue([{ name: "users" }]);
      (mongoConnector.listIndexes as jest.Mock).mockResolvedValue({
        collection: "users",
        totalSizeBytes: 16384,
        indexes: [
          { name: "_id_", key: { _id: 1 }, sizeBytes: 4096, unique: true, isIdIndex: true },
          { name: "email_1", key: { email: 1 }, sizeBytes: 4096, unique: false, isIdIndex: false },
          {
            name: "email_1_status_1",
            key: { email: 1, status: 1 },
            sizeBytes: 8192,
            unique: false,
            isIdIndex: false,
          },
          { name: "unused_1", key: { age: 1 }, sizeBytes: 2048, unique: false, isIdIndex: false },
        ],
      });
      (mongoConnector.getIndexStats as jest.Mock).mockResolvedValue({
        collection: "users",
        stats: {
          _id_: { name: "_id_", ops: 0, since: "2026-01-01T00:00:00Z" },
          email_1: { name: "email_1", ops: 12, since: "2026-01-01T00:00:00Z" },
          email_1_status_1: { name: "email_1_status_1", ops: 55, since: "2026-01-01T00:00:00Z" },
          unused_1: { name: "unused_1", ops: 0, since: "2026-01-01T00:00:00Z" },
        },
      });

      const report = await collectIndexHealth({ database: "app" }, DBType.MONGODB);

      expect(report.dialect).toBe(DBType.MONGODB);
      expect(report.summary.total).toBe(4);
      expect(report.unusedIndexes.map((i) => i.indexName)).toEqual(["unused_1"]);
      expect(report.duplicateIndexes).toEqual([
        expect.objectContaining({
          tableOrCollection: "users",
          indexName: "email_1",
          redundantWith: "email_1_status_1",
        }),
      ]);
      expect(report.summary.totalSizeBytes).toBe(18432);
    });

    it("skips views, preserves unique indexes with ops === 0, and distinguishes key types", async () => {
      (listCollections as jest.Mock).mockResolvedValue([
        { name: "users", type: "collection" },
        { name: "users_view", type: "view" },
      ]);
      (mongoConnector.listIndexes as jest.Mock).mockResolvedValue({
        collection: "users",
        totalSizeBytes: 8192,
        indexes: [
          {
            name: "uniq_email",
            key: { email: 1 },
            sizeBytes: 4096,
            unique: true,
            isIdIndex: false,
          },
          {
            name: "a_hashed_email",
            key: { email: "hashed" },
            sizeBytes: 2048,
            unique: false,
            isIdIndex: false,
          },
          {
            name: "z_asc_email",
            key: { email: 1 },
            sizeBytes: 2048,
            unique: false,
            isIdIndex: false,
          },
        ],
      });
      (mongoConnector.getIndexStats as jest.Mock).mockResolvedValue({
        collection: "users",
        stats: {
          uniq_email: { name: "uniq_email", ops: 0 },
          a_hashed_email: { name: "a_hashed_email", ops: 5 },
          z_asc_email: { name: "z_asc_email", ops: 5 },
        },
      });

      const report = await collectIndexHealth({ database: "app" }, DBType.MONGODB);

      expect(mongoConnector.listIndexes).toHaveBeenCalledTimes(1);
      expect(mongoConnector.listIndexes).toHaveBeenCalledWith(
        { database: "app" },
        { collection: "users" },
      );
      // Unique index with 0 ops must NOT be flagged unused, while preserving scans: 0
      const uniq = report.indexes.find((i) => i.indexName === "uniq_email");
      expect(uniq?.scans).toBe(0);
      expect(uniq?.status).not.toBe("unused");
      expect(report.unusedIndexes).toEqual([]);
      // z_asc_email is duplicate of uniq_email (both { email: 1 }), NOT a_hashed_email ({ email: "hashed" })
      expect(report.duplicateIndexes).toEqual([
        expect.objectContaining({
          indexName: "z_asc_email",
          redundantWith: "uniq_email",
        }),
      ]);
    });
  });

  describe("PostgreSQL invalid index handling", () => {
    it("keeps invalid indexes in inventory but excludes them from replacement selection", async () => {
      const mockClient = {
        query: jest.fn().mockResolvedValue({
          rows: [
            {
              schema_name: "public",
              table_name: "users",
              index_name: "a_invalid_email",
              scans: 0,
              size_bytes: 1024,
              is_unique: false,
              is_primary: false,
              is_valid: false,
              columns: ["email"],
            },
            {
              schema_name: "public",
              table_name: "users",
              index_name: "z_valid_email",
              scans: 10,
              size_bytes: 2048,
              is_unique: false,
              is_primary: false,
              is_valid: true,
              columns: ["email"],
            },
          ],
        }),
        release: jest.fn(),
      };
      (getPgPool as jest.Mock).mockReturnValue({
        connect: jest.fn().mockResolvedValue(mockClient),
      });

      const report = await collectIndexHealth(
        { host: "localhost", port: 5432, database: "app" },
        DBType.POSTGRES,
      );

      expect(report.indexes).toHaveLength(2);
      expect(report.duplicateIndexes).toEqual([
        expect.objectContaining({
          indexName: "a_invalid_email",
          redundantWith: "z_valid_email",
        }),
      ]);
      expect(report.duplicateIndexes.some((d) => d.indexName === "z_valid_email")).toBe(false);
    });

    it("populates sqlDefinition, predicate, and isPartial for PostgreSQL partial indexes", async () => {
      const mockClient = {
        query: jest.fn().mockResolvedValue({
          rows: [
            {
              schema_name: "public",
              table_name: "users",
              index_name: "idx_a_partial_email",
              scans: 0,
              size_bytes: 1024,
              is_unique: false,
              is_primary: false,
              is_valid: true,
              sql_definition:
                "CREATE INDEX idx_a_partial_email ON public.users USING btree (email) WHERE (active = true)",
              predicate: "(active = true)",
              is_partial: true,
              columns: ["email"],
            },
            {
              schema_name: "public",
              table_name: "users",
              index_name: "idx_z_full_email",
              scans: 10,
              size_bytes: 2048,
              is_unique: false,
              is_primary: false,
              is_valid: true,
              sql_definition: "CREATE INDEX idx_z_full_email ON public.users USING btree (email)",
              predicate: null,
              is_partial: false,
              columns: ["email"],
            },
          ],
        }),
        release: jest.fn(),
      };
      (getPgPool as jest.Mock).mockReturnValue({
        connect: jest.fn().mockResolvedValue(mockClient),
      });

      const report = await collectIndexHealth(
        { host: "localhost", port: 5432, database: "app" },
        DBType.POSTGRES,
      );

      const partialEntry = report.indexes.find((i) => i.indexName === "idx_a_partial_email");
      const fullEntry = report.indexes.find((i) => i.indexName === "idx_z_full_email");
      expect(partialEntry).toMatchObject({
        isPartial: true,
        predicate: "(active = true)",
        sqlDefinition:
          "CREATE INDEX idx_a_partial_email ON public.users USING btree (email) WHERE (active = true)",
      });
      expect(fullEntry).toMatchObject({
        isPartial: false,
        predicate: null,
        sqlDefinition: "CREATE INDEX idx_z_full_email ON public.users USING btree (email)",
      });
      // Partial index must NOT replace full index
      expect(report.duplicateIndexes.some((d) => d.indexName === "idx_z_full_email")).toBe(false);
    });
  });

  describe("MySQL SUB_PART and missing perf_schema row", () => {
    it("distinguishes prefix indexes via SUB_PART and keeps missing perf_schema scans as null", async () => {
      const mockConn = {
        query: jest
          .fn()
          .mockResolvedValueOnce([
            [
              {
                schema_name: "app",
                table_name: "users",
                index_name: "a_email_prefix",
                non_unique: 1,
                column_name: "email",
                seq_in_index: 1,
                sub_part: 10,
              },
              {
                schema_name: "app",
                table_name: "users",
                index_name: "z_email_full",
                non_unique: 1,
                column_name: "email",
                seq_in_index: 1,
                sub_part: null,
              },
            ],
          ])
          .mockResolvedValueOnce([
            [{ table_name: "users", index_name: "a_email_prefix", scans: 0 }],
          ]),
        release: jest.fn(),
      };
      const mockPool = {
        getConnection: jest.fn().mockResolvedValue(mockConn),
        end: jest.fn().mockResolvedValue(undefined),
      };
      (mysql.createPool as jest.Mock).mockReturnValue(mockPool);

      const report = await collectIndexHealth(
        { host: "localhost", port: 3306, user: "root", database: "app" },
        DBType.MYSQL,
      );

      expect(report.duplicateIndexes).toEqual([]);
      const prefixIdx = report.indexes.find((i) => i.indexName === "a_email_prefix");
      const fullIdx = report.indexes.find((i) => i.indexName === "z_email_full");
      expect(prefixIdx?.scans).toBe(0);
      expect(prefixIdx?.status).toBe("unused");
      expect(fullIdx?.scans).toBeNull();
      expect(fullIdx?.status).toBe("healthy");
    });
  });

  describe("DuckDB and ClickHouse index comparisons", () => {
    it("parses DuckDB expressions/trailing-semicolon SQL and disables strict-prefix rule", async () => {
      (runDuckDBQuery as jest.Mock).mockResolvedValue([
        {
          schema_name: "main",
          table_name: "orders",
          index_name: "idx_customer",
          is_unique: false,
          is_primary: false,
          expressions: "[customer_id]",
          sql: "CREATE INDEX idx_customer ON orders (customer_id);",
        },
        {
          schema_name: "main",
          table_name: "orders",
          index_name: "idx_customer_created",
          is_unique: false,
          is_primary: false,
          expressions: null,
          sql: "CREATE INDEX idx_customer_created ON orders (customer_id, created_at);",
        },
        {
          schema_name: "main",
          table_name: "orders",
          index_name: "idx_customer_dup",
          is_unique: false,
          is_primary: false,
          expressions: "[customer_id]",
          sql: "CREATE INDEX idx_customer_dup ON orders (customer_id);",
        },
      ]);

      const report = await collectIndexHealth({ path: ":memory:" }, DBType.DUCKDB);

      expect(report.indexes.find((i) => i.indexName === "idx_customer")?.columns).toEqual([
        "customer_id",
      ]);
      expect(report.indexes.find((i) => i.indexName === "idx_customer_created")?.columns).toEqual([
        "customer_id",
        "created_at",
      ]);
      // Only exact duplicate flagged; idx_customer is NOT flagged as prefix-redundant with idx_customer_created
      expect(report.duplicateIndexes).toEqual([
        expect.objectContaining({
          indexName: "idx_customer_dup",
          redundantWith: "idx_customer",
        }),
      ]);
    });

    it("compares ClickHouse skip-index type_full and granularity", async () => {
      (getClickHouseClient as jest.Mock).mockReturnValue({
        query: jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue([
            {
              database: "default",
              table: "events",
              index_name: "idx_minmax",
              expr: "user_id",
              type_full: "minmax",
              granularity: 1,
            },
            {
              database: "default",
              table: "events",
              index_name: "idx_bloom",
              expr: "user_id",
              type_full: "bloom_filter(0.01)",
              granularity: 1,
            },
            {
              database: "default",
              table: "events",
              index_name: "idx_minmax_dup",
              expr: "user_id",
              type_full: "minmax",
              granularity: 1,
            },
          ]),
        }),
      });

      const report = await collectIndexHealth(
        { host: "localhost", database: "default" },
        DBType.CLICKHOUSE,
      );

      expect(report.duplicateIndexes).toEqual([
        expect.objectContaining({
          indexName: "idx_minmax_dup",
          redundantWith: "idx_minmax",
        }),
      ]);
      expect(report.duplicateIndexes.some((d) => d.indexName === "idx_bloom")).toBe(false);
    });

    it("does not flag unique index as duplicate if NULLS NOT DISTINCT rule differs", () => {
      const u1: IndexHealthEntry = {
        schema: "public",
        tableOrCollection: "accounts",
        indexName: "idx_acc_email_distinct",
        columns: ["email"],
        isUnique: true,
        isPrimary: false,
        scans: null,
        sizeBytes: null,
        status: "healthy",
      };
      const u2: IndexHealthEntry = {
        schema: "public",
        tableOrCollection: "accounts",
        indexName: "idx_acc_email_not_distinct",
        columns: ["email"],
        isUnique: true,
        isPrimary: false,
        scans: null,
        sizeBytes: null,
        status: "healthy",
      };
      const meta = new WeakMap<IndexHealthEntry, any>();
      meta.set(u1, { comparisonKeys: ["email"], nullsNotDistinct: false });
      meta.set(u2, { comparisonKeys: ["email"], nullsNotDistinct: true });

      const pairs = detectDuplicateIndexes([u1, u2], meta);
      expect(pairs).toHaveLength(0);
    });
  });
});
