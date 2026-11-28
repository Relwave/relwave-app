import {
  buildPerformanceCopilotPrompt,
  parsePerformanceCopilotResponse,
  redactExplainPlanLiterals,
  redactQueryLiterals,
} from "../src/ai/prompts/performance-copilot";
import { hashPerformanceAnalysis } from "../src/services/aiCacheService";
import { generateIndexMigration } from "../src/services/migrationGenerator";
import type { AIPerformanceAnalysisInput } from "../src/types/ai";
import type { IndexHealthReport, NormalizedExplainPlan } from "../src/types/performance";

describe("redactQueryLiterals", () => {
  it("redacts single-quoted SQL string literals including escaped quotes", () => {
    const sql =
      "SELECT * FROM users WHERE email = 'alice@example.com' AND note = 'it''s fine' AND alt = 'foo\\'bar'";
    expect(redactQueryLiterals(sql)).toBe(
      "SELECT * FROM users WHERE email = '?' AND note = '?' AND alt = '?'",
    );
  });

  it("redacts standalone numeric literals while preserving identifiers with digits", () => {
    const sql =
      'SELECT col1, user_2, "table3" FROM orders_2025 WHERE amount > 99.95 AND status_id = 42 LIMIT 10';
    expect(redactQueryLiterals(sql)).toBe(
      'SELECT col1, user_2, "table3" FROM orders_2025 WHERE amount > ? AND status_id = ? LIMIT ?',
    );
  });

  it("redacts double-quoted MQL JSON string values while keeping keys intact", () => {
    const mql = 'db.users.find({"email": "a@b.com", "age": 30, "roles": ["admin", "user"]})';
    expect(redactQueryLiterals(mql)).toBe(
      'db.users.find({"email": "?", "age": ?, "roles": ["?", "?"]})',
    );
  });

  it("redacts PostgreSQL untagged and tagged dollar-quoted literals (including non-ASCII tags) while preserving parameters", () => {
    const sql =
      "SELECT $1, $col, café1 FROM users WHERE email = $$alice@example.com$$ AND bio = $tag$hello 123 'world'$tag$ AND secret = $é$bob@example.com$é$";
    expect(redactQueryLiterals(sql)).toBe(
      "SELECT $1, $col, café1 FROM users WHERE email = '?' AND bio = '?' AND secret = '?'",
    );
  });

  it("redacts non-ASCII PostgreSQL dollar-quoted literals in explain plan filters and bottlenecks", () => {
    const plan: NormalizedExplainPlan = {
      dialect: "postgresql",
      query: "SELECT * FROM users WHERE email = $é$alice@example.com$é$",
      analyzed: true,
      bottlenecks: [
        {
          type: "FULL_SCAN",
          target: "users",
          details: "Filter email = $é$alice@example.com$é$ matched 1 row",
          severity: "warning",
        },
      ],
      planTree: {
        nodeType: "Seq Scan",
        relation: "users",
        filter: "(email = $é$alice@example.com$é$)",
        children: [],
      },
      rawPlan: {},
    };

    const redacted = redactExplainPlanLiterals(plan);
    expect(redacted.planTree.filter).toBe("(email = '?')");
    expect(redacted.bottlenecks[0].details).toBe("Filter email = '?' matched ? row");
  });

  it("redacts planTree filters recursively and bottleneck details", () => {
    const plan: NormalizedExplainPlan = {
      dialect: "postgresql",
      query: "SELECT * FROM users WHERE email = 'alice@example.com'",
      analyzed: true,
      bottlenecks: [
        {
          type: "FULL_SCAN",
          target: "users",
          details: "Filter email = 'alice@example.com' matched 1 row",
          severity: "warning",
        },
      ],
      planTree: {
        nodeType: "Nested Loop",
        filter: "(status = 'active')",
        children: [
          {
            nodeType: "Seq Scan",
            relation: "users",
            filter: "(email = 'alice@example.com' AND age > 21)",
            children: [],
          },
        ],
      },
      rawPlan: {},
    };

    const redacted = redactExplainPlanLiterals(plan);
    expect(redacted.planTree.filter).toBe("(status = '?')");
    expect(redacted.planTree.children[0].filter).toBe("(email = '?' AND age > ?)");
    expect(redacted.bottlenecks[0].details).toBe("Filter email = '?' matched ? row");
    // Original plan must not be mutated
    expect(plan.planTree.children[0].filter).toBe("(email = 'alice@example.com' AND age > 21)");
  });
});

describe("hashPerformanceAnalysis", () => {
  it("includes executionTimeMs and planningTimeMs in cache key", () => {
    const baseInput: AIPerformanceAnalysisInput = {
      dialect: "postgresql",
      query: "SELECT * FROM orders WHERE customer_id = ?",
      plan: {
        dialect: "postgresql",
        query: "SELECT * FROM orders WHERE customer_id = ?",
        analyzed: true,
        executionTimeMs: 10,
        planningTimeMs: 1,
        bottlenecks: [],
        planTree: { nodeType: "Seq Scan", relation: "orders", children: [] },
        rawPlan: {},
      },
    };

    const hashA = hashPerformanceAnalysis(baseInput, "ds1");
    const hashSame = hashPerformanceAnalysis({ ...baseInput }, "ds1");
    const hashDiffExec = hashPerformanceAnalysis(
      { ...baseInput, plan: { ...baseInput.plan, executionTimeMs: 10000 } },
      "ds1",
    );
    const hashDiffPlan = hashPerformanceAnalysis(
      { ...baseInput, plan: { ...baseInput.plan, planningTimeMs: 25 } },
      "ds1",
    );

    expect(hashA).toBe(hashSame);
    expect(hashA).not.toBe(hashDiffExec);
    expect(hashA).not.toBe(hashDiffPlan);
  });
});

describe("buildPerformanceCopilotPrompt & parsePerformanceCopilotResponse", () => {
  const samplePlan: NormalizedExplainPlan = {
    dialect: "postgresql",
    query: "SELECT * FROM orders WHERE customer_id = 42",
    analyzed: true,
    totalCost: 1250.5,
    rowsExamined: 50000,
    rowsReturned: 12,
    executionTimeMs: 48.2,
    bottlenecks: [
      {
        type: "FULL_SCAN",
        target: "orders",
        details: "Sequential scan on orders examining 50,000 rows",
        severity: "critical",
      },
    ],
    planTree: {
      nodeType: "Seq Scan",
      relation: "orders",
      cost: 1250.5,
      rows: 50000,
      actualRows: 12,
      filter: "(customer_id = 42)",
      children: [],
    },
    rawPlan: {},
  };

  const sampleHealth: IndexHealthReport = {
    dialect: "postgresql",
    indexes: [],
    unusedIndexes: [
      {
        schema: "public",
        tableOrCollection: "orders",
        indexName: "idx_orders_legacy",
        columns: ["legacy_code"],
        isUnique: false,
        isPrimary: false,
        scans: 0,
        sizeBytes: 1048576,
        status: "unused",
      },
    ],
    duplicateIndexes: [
      {
        schema: "public",
        tableOrCollection: "orders",
        indexName: "idx_orders_status_dup",
        redundantWith: "idx_orders_status_created",
        reason: "Leading column prefix covered",
      },
    ],
    summary: {
      total: 4,
      unusedCount: 1,
      duplicateCount: 1,
      totalSizeBytes: 4194304,
    },
  };

  it("builds a prompt with plan metrics, bottlenecks, tree, and index health", () => {
    const input: AIPerformanceAnalysisInput = {
      dialect: "postgresql",
      query: "SELECT * FROM orders WHERE customer_id = ?",
      plan: samplePlan,
      indexHealth: sampleHealth,
    };

    const { system, user } = buildPerformanceCopilotPrompt(input);
    expect(system).toContain("Performance & Index Copilot");
    expect(user).toContain("postgresql");
    expect(user).toContain("totalCost: 1250.5");
    expect(user).toContain("FULL_SCAN");
    expect(user).toContain("Seq Scan on orders");
    expect(user).toContain("idx_orders_legacy");
    expect(user).toContain("idx_orders_status_dup");
  });

  it("parses bare JSON responses", () => {
    const raw = JSON.stringify({
      summary: "Add an index on orders(customer_id).",
      estimatedImpact: "high",
      rewrittenQuery: "SELECT id, total FROM orders WHERE customer_id = ?",
      recommendedIndexes: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_customer_id",
          columns: ["customer_id"],
          unique: false,
          reason: "Eliminates sequential scan",
          ddlPreview: "CREATE INDEX idx_orders_customer_id ON public.orders (customer_id);",
        },
      ],
      dropCandidates: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_legacy",
          reason: "Zero scans",
        },
      ],
      warnings: ["Verify write throughput impact"],
    });

    const parsed = parsePerformanceCopilotResponse(raw);
    expect(parsed.estimatedImpact).toBe("high");
    expect(parsed.rewrittenQuery).toBe("SELECT id, total FROM orders WHERE customer_id = ?");
    expect(parsed.recommendedIndexes).toHaveLength(1);
    expect(parsed.recommendedIndexes[0].indexName).toBe("idx_orders_customer_id");
    expect(parsed.dropCandidates).toHaveLength(1);
    expect(parsed.warnings).toEqual(["Verify write throughput impact"]);
  });

  it("parses ```json fenced responses", () => {
    const raw = [
      "Here is the analysis:",
      "```json",
      JSON.stringify({
        summary: "Fenced JSON summary",
        estimatedImpact: "LOW",
        recommendedIndexes: [],
        dropCandidates: [],
        warnings: [],
      }),
      "```",
    ].join("\n");

    const parsed = parsePerformanceCopilotResponse(raw);
    expect(parsed.summary).toBe("Fenced JSON summary");
    expect(parsed.estimatedImpact).toBe("low");
  });

  it("falls back gracefully on non-JSON responses", () => {
    const raw = "Consider adding a composite index on (customer_id, created_at).";
    const parsed = parsePerformanceCopilotResponse(raw);
    expect(parsed).toEqual({
      summary: raw,
      estimatedImpact: "medium",
      recommendedIndexes: [],
      dropCandidates: [],
      warnings: [],
    });
  });
});

describe("generateIndexMigration", () => {
  it("generates PostgreSQL index migration with CONCURRENTLY and marks drops destructive", () => {
    const res = generateIndexMigration({
      dialect: "postgresql",
      name: "orders_perf",
      version: "20261128120000",
      concurrentIndexes: true,
      createIndexes: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_customer_id",
          columns: ["customer_id", "created_at"],
          unique: false,
        },
      ],
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_legacy",
          columns: ["legacy_code"],
          unique: false,
        },
      ],
    });

    expect(res.format).toBe("sql");
    expect(res.filename).toBe("20261128120000_orders_perf.sql");
    expect(res.hasDestructive).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.upSql).toContain(
      'CREATE INDEX CONCURRENTLY "idx_orders_customer_id" ON "public"."orders" ("customer_id", "created_at");',
    );
    expect(res.upSql).toContain('DROP INDEX CONCURRENTLY IF EXISTS "public"."idx_orders_legacy";');
    expect(res.downSql).toContain(
      'CREATE INDEX CONCURRENTLY "idx_orders_legacy" ON "public"."orders" ("legacy_code");',
    );
    expect(res.downSql).toContain(
      'DROP INDEX CONCURRENTLY IF EXISTS "public"."idx_orders_customer_id";',
    );
  });

  it("generates MySQL index migration with backticks and ON table drop syntax", () => {
    const res = generateIndexMigration({
      dialect: "mysql",
      name: "mysql_idx",
      version: "20261128120001",
      createIndexes: [
        {
          schema: "app",
          tableOrCollection: "users",
          indexName: "uq_users_email",
          columns: ["email"],
          unique: true,
        },
      ],
      dropIndexes: [
        {
          schema: "app",
          tableOrCollection: "users",
          indexName: "idx_users_old",
        },
      ],
    });

    expect(res.format).toBe("sql");
    expect(res.hasDestructive).toBe(true);
    expect(res.upSql).toContain("CREATE UNIQUE INDEX `uq_users_email` ON `app`.`users` (`email`);");
    expect(res.upSql).toContain("DROP INDEX `idx_users_old` ON `app`.`users`;");
    expect(res.downSql).toContain("DROP INDEX `uq_users_email` ON `app`.`users`;");
  });

  it("generates SQLite index migration without schema qualification", () => {
    const res = generateIndexMigration({
      dialect: "sqlite",
      name: "sqlite_idx",
      version: "20261128120002",
      createIndexes: [
        {
          schema: "main",
          tableOrCollection: "items",
          indexName: "idx_items_sku",
          columns: ["sku"],
        },
      ],
    });

    expect(res.format).toBe("sql");
    expect(res.hasDestructive).toBe(false);
    expect(res.upSql).toContain('CREATE INDEX "idx_items_sku" ON "items" ("sku");');
    expect(res.downSql).toContain('DROP INDEX IF EXISTS "idx_items_sku";');
  });

  it("generates MongoDB .mql.json manifest for createIndex and dropIndex", () => {
    const res = generateIndexMigration({
      dialect: "mongodb",
      name: "mongo_idx",
      version: "20261128120003",
      createIndexes: [
        {
          tableOrCollection: "orders",
          indexName: "idx_orders_customer",
          columns: ["customerId", "createdAt"],
          unique: false,
        },
      ],
      dropIndexes: [
        {
          tableOrCollection: "orders",
          indexName: "idx_orders_unused",
        },
      ],
    });

    expect(res.format).toBe("mql");
    expect(res.filename).toBe("20261128120003_mongo_idx.mql.json");
    expect(res.hasDestructive).toBe(true);
    expect(res.manifest?.allowIrreversible).toBe(true);
    expect(res.manifest?.up).toEqual([
      {
        type: "createIndex",
        collection: "orders",
        key: { customerId: 1, createdAt: 1 },
        options: { name: "idx_orders_customer", unique: false },
      },
      {
        type: "dropIndex",
        collection: "orders",
        indexName: "idx_orders_unused",
      },
    ]);
    expect(res.manifest?.down).toEqual([
      {
        type: "dropIndex",
        collection: "orders",
        indexName: "idx_orders_customer",
      },
    ]);
  });
});
