import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { DBType } from "../src/types";
import {
  collectExplainPlan,
  isReadOnlySelectSql,
  normalizeMongoExplain,
  normalizeMysqlExplain,
  normalizePostgresExplain,
} from "../src/services/explainCollector";

describe("explainCollector", () => {
  describe("isReadOnlySelectSql", () => {
    it("allows SELECT, WITH, and VALUES with leading comments/whitespace", () => {
      expect(isReadOnlySelectSql("  SELECT * FROM users")).toBe(true);
      expect(isReadOnlySelectSql("-- comment\nSELECT id FROM users;")).toBe(true);
      expect(isReadOnlySelectSql("/* block */ WITH cte AS (SELECT 1) SELECT * FROM cte")).toBe(
        true,
      );
      expect(isReadOnlySelectSql("VALUES (1, 'a;b')")).toBe(true);
      expect(isReadOnlySelectSql("SELECT ';' AS semi")).toBe(true);
    });

    it("blocks mutating statements and multi-statement chains", () => {
      expect(isReadOnlySelectSql("INSERT INTO users VALUES (1)")).toBe(false);
      expect(isReadOnlySelectSql("UPDATE users SET name = 'x'")).toBe(false);
      expect(isReadOnlySelectSql("DELETE FROM users")).toBe(false);
      expect(isReadOnlySelectSql("DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("ALTER TABLE users ADD COLUMN a INT")).toBe(false);
      expect(isReadOnlySelectSql("TRUNCATE TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("CREATE TABLE t (id INT)")).toBe(false);
      expect(isReadOnlySelectSql("REPLACE INTO t VALUES (1)")).toBe(false);
      expect(isReadOnlySelectSql("MERGE INTO t USING s ON t.id = s.id")).toBe(false);
      expect(isReadOnlySelectSql("GRANT SELECT ON t TO u")).toBe(false);
      expect(isReadOnlySelectSql("REVOKE SELECT ON t FROM u")).toBe(false);
      expect(isReadOnlySelectSql("SELECT 1; DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d")).toBe(
        false,
      );
    });
  });

  describe("collectExplainPlan safety guard", () => {
    it("rejects analyze: true on mutating SQL with VALIDATION_ERROR", async () => {
      const mutatingQueries = [
        "INSERT INTO users (name) VALUES ('alice')",
        "UPDATE users SET name = 'bob'",
        "DELETE FROM users WHERE id = 1",
        "SELECT 1; DELETE FROM users",
      ];

      for (const sql of mutatingQueries) {
        await expect(
          collectExplainPlan({ path: ":memory:" }, DBType.SQLITE, { sql, analyze: true }),
        ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      }
    });
  });

  describe("live SQLite EXPLAIN QUERY PLAN", () => {
    let tmpDir: string;
    let dbPath: string;

    beforeAll(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "relwave-explain-"));
      dbPath = path.join(tmpDir, "test.db");
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE users (
          id INTEGER PRIMARY KEY,
          email TEXT NOT NULL,
          age INTEGER NOT NULL
        );
        CREATE INDEX idx_users_email ON users (email);
        INSERT INTO users (email, age) VALUES ('a@example.com', 30), ('b@example.com', 25);
      `);
      db.close();
    });

    afterAll(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("detects FULL_SCAN on unindexed column", async () => {
      const plan = await collectExplainPlan({ path: dbPath, readonly: true }, DBType.SQLITE, {
        sql: "SELECT * FROM users WHERE age = 30",
      });

      expect(plan.dialect).toBe(DBType.SQLITE);
      expect(plan.bottlenecks.some((b) => b.type === "FULL_SCAN" && b.target === "users")).toBe(
        true,
      );
    });

    it("detects SEARCH USING INDEX on indexed column without FULL_SCAN", async () => {
      const plan = await collectExplainPlan({ path: dbPath, readonly: true }, DBType.SQLITE, {
        sql: "SELECT id, email FROM users WHERE email = 'a@example.com'",
      });

      expect(plan.bottlenecks.some((b) => b.type === "FULL_SCAN")).toBe(false);
      const serialized = JSON.stringify(plan.planTree);
      expect(serialized).toContain("idx_users_email");
    });
  });

  describe("plan normalizers", () => {
    it("normalizes PostgreSQL EXPLAIN (ANALYZE, FORMAT JSON)", () => {
      const rawPg = [
        {
          "QUERY PLAN": [
            {
              Plan: {
                "Node Type": "Sort",
                "Total Cost": 15000.5,
                "Plan Rows": 2500,
                "Actual Rows": 2000,
                "Actual Total Time": 12.4,
                "Sort Method": "external merge",
                "Sort Space Type": "Disk",
                Plans: [
                  {
                    "Node Type": "Seq Scan",
                    "Relation Name": "orders",
                    "Total Cost": 1200.0,
                    "Plan Rows": 2500,
                    "Actual Rows": 2000,
                    "Rows Removed by Filter": 50000,
                    Filter: "(status = 'pending')",
                  },
                ],
              },
              "Planning Time": 0.45,
              "Execution Time": 14.2,
            },
          ],
        },
      ];

      const res = normalizePostgresExplain(rawPg, "SELECT * FROM orders", true);
      expect(res.dialect).toBe(DBType.POSTGRES);
      expect(res.analyzed).toBe(true);
      expect(res.executionTimeMs).toBe(14.2);
      expect(res.planningTimeMs).toBe(0.45);
      expect(res.totalCost).toBe(15000.5);
      expect(res.bottlenecks.map((b) => b.type)).toEqual(
        expect.arrayContaining(["FULL_SCAN", "FILESORT", "HIGH_COST", "LOW_SELECTIVITY"]),
      );
    });

    it("normalizes MySQL EXPLAIN FORMAT=JSON", () => {
      const rawMysql = [
        {
          EXPLAIN: JSON.stringify({
            query_block: {
              select_id: 1,
              cost_info: { query_cost: "450.25" },
              ordering_operation: {
                using_filesort: true,
                using_temporary_table: true,
                table: {
                  table_name: "events",
                  access_type: "ALL",
                  rows_examined_per_scan: 5000,
                  cost_info: { read_cost: "400", eval_cost: "50.25" },
                  attached_condition: "(events.type = 'click')",
                },
              },
            },
          }),
        },
      ];

      const res = normalizeMysqlExplain(
        rawMysql,
        "SELECT * FROM events ORDER BY created_at",
        false,
      );
      expect(res.dialect).toBe(DBType.MYSQL);
      expect(res.totalCost).toBe(450.25);
      expect(res.rowsExamined).toBe(5000);
      expect(res.bottlenecks.map((b) => b.type)).toEqual(
        expect.arrayContaining(["FULL_SCAN", "FILESORT", "TEMP_TABLE"]),
      );
    });

    it("normalizes MongoDB executionStats with COLLSCAN, SORT, and IXSCAN", () => {
      const rawMongo = {
        queryPlanner: { winningPlan: { stage: "SORT" } },
        executionStats: {
          executionSuccess: true,
          nReturned: 5,
          executionTimeMillis: 18,
          totalKeysExamined: 0,
          totalDocsExamined: 2500,
          executionStages: {
            stage: "SORT",
            nReturned: 5,
            inputStage: {
              stage: "COLLSCAN",
              nReturned: 5,
              filter: { status: "active" },
            },
          },
        },
      };

      const res = normalizeMongoExplain(rawMongo, "db.users.find({status:'active'})", true);
      expect(res.dialect).toBe(DBType.MONGODB);
      expect(res.executionTimeMs).toBe(18);
      expect(res.rowsExamined).toBe(2500);
      expect(res.rowsReturned).toBe(5);
      expect(res.bottlenecks.map((b) => b.type)).toEqual(
        expect.arrayContaining(["FULL_SCAN", "FILESORT", "LOW_SELECTIVITY"]),
      );

      const ixExplain = normalizeMongoExplain(
        {
          executionStats: {
            nReturned: 10,
            executionTimeMillis: 1,
            totalDocsExamined: 10,
            executionStages: {
              stage: "FETCH",
              nReturned: 10,
              inputStage: { stage: "IXSCAN", indexName: "email_1", nReturned: 10 },
            },
          },
        },
        "db.users.find({email:'a@b.com'})",
        true,
      );
      expect(ixExplain.bottlenecks).toHaveLength(0);
      expect(ixExplain.planTree.children[0].indexName).toBe("email_1");
    });
  });
});
