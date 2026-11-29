import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import mysql from "mysql2/promise";
import { DBType } from "../src/types";
import * as postgresConnector from "../src/connectors/postgres";
import * as duckdbConnector from "../src/connectors/duckdb";
import * as clickhouseConnector from "../src/connectors/clickhouse";
import * as mongoConnector from "../src/connectors/mongo";
import {
  collectExplainPlan,
  isReadOnlySelectSql,
  normalizeDuckdbExplain,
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
      expect(isReadOnlySelectSql("SELECT replace(name, 'a', 'b') FROM users")).toBe(true);
      expect(isReadOnlySelectSql("SELECT replace ('abc', 'a', 'x')")).toBe(true);
      expect(isReadOnlySelectSql("SELECT $$a;b$$")).toBe(true);
      expect(isReadOnlySelectSql("SELECT $tag$a;b;DROP TABLE x$tag$")).toBe(true);
      expect(isReadOnlySelectSql("SELECT $é$a;b$é$")).toBe(true);
      expect(isReadOnlySelectSql("SELECT $e\u0301$a;b$e\u0301$")).toBe(true);
      expect(isReadOnlySelectSql("SELECT $é\u0301$a;b$é\u0301$")).toBe(true);
    });

    it("blocks mutating statements and multi-statement chains", () => {
      expect(isReadOnlySelectSql("SELECT $$a;b$$; DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("SELECT $e\u0301$a;b$e\u0301$; DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("SELECT col$$a; DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("SELECT col\u0301$$a; DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("INSERT INTO users VALUES (1)")).toBe(false);
      expect(isReadOnlySelectSql("UPDATE users SET name = 'x'")).toBe(false);
      expect(isReadOnlySelectSql("DELETE FROM users")).toBe(false);
      expect(isReadOnlySelectSql("DROP TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("ALTER TABLE users ADD COLUMN a INT")).toBe(false);
      expect(isReadOnlySelectSql("TRUNCATE TABLE users")).toBe(false);
      expect(isReadOnlySelectSql("CREATE TABLE t (id INT)")).toBe(false);
      expect(isReadOnlySelectSql("REPLACE INTO t VALUES (1)")).toBe(false);
      expect(isReadOnlySelectSql("WITH d AS (REPLACE INTO t VALUES (1)) SELECT * FROM d")).toBe(
        false,
      );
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

    it("rejects multi-statement SQL even when analyze is false", async () => {
      await expect(
        collectExplainPlan({ path: ":memory:" }, DBType.SQLITE, {
          sql: "SELECT 1; DELETE FROM users",
          analyze: false,
        }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("allows semicolons inside PostgreSQL dollar-quoted strings even when analyze is false", async () => {
      const mockClient = {
        query: jest.fn(async () => ({
          rows: [{ "QUERY PLAN": [{ Plan: { "Node Type": "Result" } }] }],
        })),
        release: jest.fn(),
      };
      jest.spyOn(postgresConnector, "getPool").mockReturnValue({
        connect: jest.fn(async () => mockClient),
      } as any);

      const res = await collectExplainPlan({} as any, DBType.POSTGRES, {
        sql: "SELECT $$a;b$$, $é$c;d$é$",
        analyze: false,
      });
      expect(res.dialect).toBe(DBType.POSTGRES);
      jest.restoreAllMocks();
    });

    it("rejects non-string sql with VALIDATION_ERROR instead of TypeError", async () => {
      await expect(
        collectExplainPlan({ path: ":memory:" }, DBType.SQLITE, {
          sql: 42 as unknown as string,
          analyze: false,
        }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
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

    it("multiplies PostgreSQL measured scan counts by Actual Loops in rowsExamined", () => {
      const rawPg = [
        {
          "QUERY PLAN": [
            {
              Plan: {
                "Node Type": "Nested Loop",
                "Actual Rows": 50,
                "Actual Loops": 1,
                Plans: [
                  {
                    "Node Type": "Index Scan",
                    "Relation Name": "items",
                    "Plan Rows": 5,
                    "Actual Rows": 10,
                    "Rows Removed by Filter": 2,
                    "Actual Loops": 100,
                  },
                ],
              },
            },
          ],
        },
      ];

      const res = normalizePostgresExplain(rawPg, "SELECT * FROM items", true);
      expect(res.rowsExamined).toBe(1200);
    });

    it("parses MySQL EXPLAIN ANALYZE estimated and actual rows separately", () => {
      const textPlan =
        "-> Nested loop inner join  (cost=76470.00 rows=76470) (actual time=0.042..155.829 rows=227103 loops=1)\n" +
        "    -> Table scan on t1  (cost=1.25 rows=10) (actual time=0.025..0.038 rows=10 loops=1)";

      const res = normalizeMysqlExplain(textPlan, "SELECT * FROM t1 JOIN t2", true, DBType.MYSQL);
      expect(res.analyzed).toBe(true);
      expect(res.planTree.rows).toBe(76470);
      expect(res.planTree.actualRows).toBe(227103);
      expect(res.rowsReturned).toBe(227103);
      expect(res.executionTimeMs).toBe(155.829);
    });

    it("reads MariaDB plan-only table.rows and ANALYZE FORMAT=JSON r_* fields", () => {
      const mariaPlanOnly = [
        {
          EXPLAIN: JSON.stringify({
            query_block: {
              select_id: 1,
              nested_loop: [
                {
                  table: {
                    table_name: "orders",
                    access_type: "ALL",
                    rows: 4200,
                  },
                },
              ],
            },
          }),
        },
      ];

      const planOnlyRes = normalizeMysqlExplain(
        mariaPlanOnly,
        "SELECT * FROM orders",
        false,
        DBType.MARIADB,
      );
      expect(planOnlyRes.rowsExamined).toBe(4200);
      expect(planOnlyRes.bottlenecks.some((b) => b.type === "FULL_SCAN")).toBe(true);

      const mariaAnalyzed = [
        {
          EXPLAIN: JSON.stringify({
            query_block: {
              select_id: 1,
              r_total_time_ms: 12.5,
              table: {
                table_name: "orders",
                access_type: "ref",
                key: "idx_status",
                rows: 100,
                r_loops: 2,
                r_rows: 45,
                r_total_time_ms: 8.2,
              },
            },
          }),
        },
      ];

      const analyzedRes = normalizeMysqlExplain(
        mariaAnalyzed,
        "SELECT * FROM orders WHERE status = 'open'",
        true,
        DBType.MARIADB,
      );
      expect(analyzedRes.executionTimeMs).toBe(12.5);
      expect(analyzedRes.planTree.rows).toBe(100);
      expect(analyzedRes.planTree.actualRows).toBe(90);
      expect(analyzedRes.planTree.actualTimeMs).toBe(8.2);
      expect(analyzedRes.rowsExamined).toBe(90);
      expect(analyzedRes.rowsReturned).toBe(90);

      // With r_filtered present, separate unfiltered rows read (rowsExamined) from filtered output (rowsReturned)
      const mariaFiltered = [
        {
          EXPLAIN: JSON.stringify({
            query_block: {
              select_id: 1,
              r_total_time_ms: 4.5,
              table: {
                table_name: "orders",
                access_type: "ALL",
                rows: 1000,
                r_loops: 1,
                r_rows: 1000,
                r_filtered: 1,
                r_total_time_ms: 4.2,
              },
            },
          }),
        },
      ];
      const filteredRes = normalizeMysqlExplain(
        mariaFiltered,
        "SELECT * FROM orders WHERE status = 'rare'",
        true,
        DBType.MARIADB,
      );
      expect(filteredRes.rowsExamined).toBe(1000);
      expect(filteredRes.rowsReturned).toBe(10);
      expect(filteredRes.planTree.actualRows).toBe(10);

      // Grouping query keeps unfiltered rowsExamined and preserves undefined rowsReturned fallback
      const mariaGrouped = [
        {
          EXPLAIN: JSON.stringify({
            query_block: {
              select_id: 1,
              grouping_operation: {
                using_temporary_table: true,
                table: {
                  table_name: "orders",
                  access_type: "ALL",
                  rows: 1000,
                  r_loops: 1,
                  r_rows: 1000,
                  r_filtered: 10,
                },
              },
            },
          }),
        },
      ];
      const groupedRes = normalizeMysqlExplain(
        mariaGrouped,
        "SELECT status, COUNT(*) FROM orders GROUP BY status",
        true,
        DBType.MARIADB,
      );
      expect(groupedRes.rowsExamined).toBe(1000);
      expect(groupedRes.rowsReturned).toBeUndefined();

      // Unexecuted inner scan (r_loops: 0, r_rows: null) counts as 0 rows read instead of estimated rows,
      // and multi-table nested_loop leaves rowsReturned unset while preserving per-scan actualRows.
      const mariaLeftJoin = [
        {
          EXPLAIN: JSON.stringify({
            query_block: {
              select_id: 1,
              nested_loop: [
                {
                  table: {
                    table_name: "users",
                    access_type: "ALL",
                    rows: 50,
                    r_loops: 1,
                    r_rows: 10,
                  },
                },
                {
                  table: {
                    table_name: "orders",
                    access_type: "ref",
                    rows: 500,
                    r_loops: 0,
                    r_rows: null,
                  },
                },
              ],
            },
          }),
        },
      ];
      const leftJoinRes = normalizeMysqlExplain(
        mariaLeftJoin,
        "SELECT * FROM users LEFT JOIN orders ON users.id = orders.user_id",
        true,
        DBType.MARIADB,
      );
      expect(leftJoinRes.rowsExamined).toBe(10);
      expect(leftJoinRes.rowsReturned).toBeUndefined();
      expect(leftJoinRes.planTree.children).toHaveLength(2);
      expect(leftJoinRes.planTree.children[0].actualRows).toBe(10);
      expect(leftJoinRes.planTree.children[1].actualRows).toBe(0);
    });

    it("decodes DuckDB 1.5.6 profiler JSON separately from plan-only JSON", () => {
      const duckPlanOnly = [
        {
          explain_key: "physical_plan",
          explain_value: JSON.stringify([
            {
              name: "PROJECTION",
              extra_info: { "Estimated Cardinality": "23" },
              children: [
                {
                  name: "SEQ_SCAN",
                  extra_info: { Table: "users", Filters: "age=30", "Estimated Cardinality": "23" },
                  children: [],
                },
              ],
            },
          ]),
        },
      ];

      const planOnlyRes = normalizeDuckdbExplain(
        duckPlanOnly,
        "SELECT * FROM users WHERE age = 30",
        false,
      );
      expect(planOnlyRes.planTree.nodeType).toBe("PROJECTION");
      expect(planOnlyRes.planTree.children[0].nodeType).toBe("SEQ_SCAN");
      expect(planOnlyRes.planTree.children[0].relation).toBe("users");
      expect(planOnlyRes.planTree.children[0].filter).toBe("age=30");
      expect(planOnlyRes.bottlenecks).toEqual([
        expect.objectContaining({ type: "FULL_SCAN", target: "users" }),
      ]);

      const duckAnalyzed = [
        {
          explain_key: "analyzed_plan",
          explain_value: JSON.stringify({
            cumulative_rows_scanned: 1000,
            latency: 0.0025,
            result_set_size: 0,
            rows_returned: 0,
            children: [
              {
                operator_name: "EXPLAIN_ANALYZE",
                operator_cardinality: 0,
                operator_rows_scanned: 0,
                operator_timing: 0.000001,
                children: [
                  {
                    operator_name: "PROJECTION",
                    operator_cardinality: 20,
                    operator_rows_scanned: 0,
                    operator_timing: 0.000002,
                    result_set_size: 480,
                    extra_info: { "Estimated Cardinality": "23" },
                    children: [
                      {
                        operator_name: "SEQ_SCAN",
                        operator_type: "TABLE_SCAN",
                        operator_cardinality: 20,
                        operator_rows_scanned: 1000,
                        operator_timing: 0.00025,
                        result_set_size: 480,
                        extra_info: {
                          Table: "memory.main.users",
                          Filters: "age=30",
                          "Estimated Cardinality": "23",
                        },
                        children: [],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        },
      ];

      const analyzedRes = normalizeDuckdbExplain(
        duckAnalyzed,
        "SELECT * FROM users WHERE age = 30",
        true,
      );
      expect(analyzedRes.analyzed).toBe(true);
      expect(analyzedRes.executionTimeMs).toBeCloseTo(2.5, 4);
      expect(analyzedRes.rowsExamined).toBe(1000);
      expect(analyzedRes.rowsReturned).toBe(20);
      expect(analyzedRes.planTree.nodeType).toBe("PROJECTION");
      expect(analyzedRes.planTree.actualRows).toBe(20);
      const scanNode = analyzedRes.planTree.children[0];
      expect(scanNode.nodeType).toBe("SEQ_SCAN");
      expect(scanNode.relation).toBe("memory.main.users");
      expect(scanNode.actualRows).toBe(20);
      expect(scanNode.actualTimeMs).toBeCloseTo(0.25, 4);
      expect(analyzedRes.bottlenecks).toEqual([
        expect.objectContaining({ type: "FULL_SCAN", target: "memory.main.users" }),
      ]);

      // Preserves cumulative_rows_scanned: 0
      const duckZeroCumulative = normalizeDuckdbExplain(
        [
          {
            explain_key: "analyzed_plan",
            explain_value: JSON.stringify({
              cumulative_rows_scanned: 0,
              latency: 0.001,
              children: [
                {
                  operator_name: "SEQ_SCAN",
                  operator_cardinality: 0,
                  operator_rows_scanned: 0,
                  children: [],
                },
              ],
            }),
          },
        ],
        "SELECT * FROM empty_table",
        true,
      );
      expect(duckZeroCumulative.rowsExamined).toBe(0);

      // Preserves operator-sum 0 when operators supply operator_rows_scanned: 0
      const duckZeroOpSum = normalizeDuckdbExplain(
        [
          {
            explain_key: "analyzed_plan",
            explain_value: JSON.stringify({
              latency: 0.001,
              children: [
                {
                  operator_name: "SEQ_SCAN",
                  operator_cardinality: 0,
                  operator_rows_scanned: 0,
                  children: [],
                },
              ],
            }),
          },
        ],
        "SELECT * FROM empty_table",
        true,
      );
      expect(duckZeroOpSum.rowsExamined).toBe(0);

      // Leaves rowsExamined undefined when neither cumulative_rows_scanned nor operator_rows_scanned is present
      const duckMissingScanCount = normalizeDuckdbExplain(
        [
          {
            explain_key: "analyzed_plan",
            explain_value: JSON.stringify({
              latency: 0.001,
              children: [
                {
                  operator_name: "RESULT_COLLECTOR",
                  operator_cardinality: 1,
                  children: [],
                },
              ],
            }),
          },
        ],
        "SELECT 1",
        true,
      );
      expect(duckMissingScanCount.rowsExamined).toBeUndefined();
    });

    it("recognizes runtime stats inside MongoDB aggregation $cursor.executionStats", () => {
      const aggExplain = {
        stages: [
          {
            $cursor: {
              queryPlanner: { winningPlan: { stage: "COLLSCAN" } },
              executionStats: {
                nReturned: 500,
                executionTimeMillis: 24,
                totalDocsExamined: 1200,
                executionStages: { stage: "COLLSCAN", nReturned: 500 },
              },
            },
          },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ],
      };

      const res = normalizeMongoExplain(aggExplain, "db.orders.aggregate([...])", true);
      expect(res.analyzed).toBe(true);
      expect(res.executionTimeMs).toBe(24);
      expect(res.rowsExamined).toBe(1200);
      expect(res.rowsReturned).toBeUndefined();
    });
  });

  describe("collectExplainPlan dialect dispatch", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("uses BEGIN READ ONLY for PostgreSQL analyze: true", async () => {
      const queries: string[] = [];
      const mockClient = {
        query: jest.fn(async (sql: string) => {
          queries.push(sql);
          if (sql.startsWith("EXPLAIN")) {
            return { rows: [{ "QUERY PLAN": [{ Plan: { "Node Type": "Result" } }] }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      jest.spyOn(postgresConnector, "getPool").mockReturnValue({
        connect: jest.fn(async () => mockClient),
      } as any);

      const res = await collectExplainPlan({} as any, DBType.POSTGRES, {
        sql: "SELECT 1;",
        analyze: true,
      });

      expect(queries[0]).toBe("BEGIN READ ONLY");
      expect(queries[1]).toContain("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1");
      expect(queries[2]).toBe("ROLLBACK");
      expect(res.analyzed).toBe(true);
    });

    it("uses queryPlanner for MongoDB plan-only and executionStats for analyze: true", async () => {
      const spy = jest.spyOn(mongoConnector, "explainMql").mockResolvedValue({
        queryPlanner: { winningPlan: { stage: "COLLSCAN" } },
      } as any);

      const planOnly = await collectExplainPlan({} as any, DBType.MONGODB, {
        collection: "users",
        filter: {},
        analyze: false,
      });
      expect(spy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ verbosity: "queryPlanner" }),
      );
      expect(planOnly.analyzed).toBe(false);

      await collectExplainPlan({} as any, DBType.MONGODB, {
        collection: "users",
        filter: {},
        analyze: true,
      });
      expect(spy).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ verbosity: "executionStats" }),
      );
    });

    it("uses ANALYZE FORMAT=JSON for MariaDB when analyze: true", async () => {
      const executed: string[] = [];
      const mockConn = {
        query: jest.fn(async (q: string) => {
          executed.push(q);
          return [[{ EXPLAIN: JSON.stringify({ query_block: { select_id: 1 } }) }]];
        }),
        release: jest.fn(),
      };
      jest.spyOn(mysql, "createPool").mockReturnValue({
        getConnection: jest.fn(async () => mockConn),
        end: jest.fn(async () => {}),
      } as any);

      await collectExplainPlan({} as any, DBType.MARIADB, { sql: "SELECT 1", analyze: true });
      expect(executed[0]).toBe("ANALYZE FORMAT=JSON SELECT 1");

      await collectExplainPlan({} as any, DBType.MARIADB, { sql: "SELECT 1", analyze: false });
      expect(executed[1]).toBe("EXPLAIN FORMAT=JSON SELECT 1");
    });

    it("uses EXPLAIN ANALYZE for DuckDB analyze: true and keeps plan-only as analyzed: false", async () => {
      const spy = jest
        .spyOn(duckdbConnector, "runQuery")
        .mockResolvedValue([{ explain_value: "SEQ_SCAN" }] as any);

      const planOnly = await collectExplainPlan({ path: ":memory:" } as any, DBType.DUCKDB, {
        sql: "SELECT 1",
        analyze: false,
      });
      expect(spy).toHaveBeenCalledWith(expect.anything(), "EXPLAIN (FORMAT JSON) SELECT 1");
      expect(planOnly.analyzed).toBe(false);

      const analyzed = await collectExplainPlan({ path: ":memory:" } as any, DBType.DUCKDB, {
        sql: "SELECT 1",
        analyze: true,
      });
      expect(spy).toHaveBeenLastCalledWith(
        expect.anything(),
        "EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1",
      );
      expect(analyzed.analyzed).toBe(true);
    });

    it("marks ClickHouse EXPLAIN PLAN as analyzed: false even when analyze: true", async () => {
      jest.spyOn(clickhouseConnector, "getClient").mockReturnValue({
        query: jest.fn(async () => ({
          json: async () => [{ explain: "Expression" }],
        })),
      } as any);

      const res = await collectExplainPlan({} as any, DBType.CLICKHOUSE, {
        sql: "SELECT 1",
        analyze: true,
      });
      expect(res.analyzed).toBe(false);
    });
  });
});
