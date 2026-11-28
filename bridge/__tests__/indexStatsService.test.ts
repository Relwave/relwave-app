import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import mysql from "mysql2/promise";
import { DBType } from "../src/types";
import { IndexHealthEntry } from "../src/types/performance";
import { collectIndexHealth, detectDuplicateIndexes } from "../src/services/indexStatsService";
import { listCollections, mongoConnector } from "../src/connectors/mongo";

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
      `);
      db.close();
    });

    afterAll(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("introspects SQLite indexes with scans: null and detects prefix duplicate", async () => {
      const report = await collectIndexHealth({ path: dbPath, readonly: true }, DBType.SQLITE);

      expect(report.dialect).toBe(DBType.SQLITE);
      expect(report.summary.total).toBe(2);
      expect(report.summary.duplicateCount).toBe(1);
      expect(report.indexes.every((i) => i.scans === null)).toBe(true);
      expect(report.duplicateIndexes[0]).toMatchObject({
        tableOrCollection: "items",
        indexName: "idx_items_sku",
        redundantWith: "idx_items_sku_cat",
      });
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
  });
});
