import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeSelectivityRatio,
  countPlanNodes,
  getWorstSeverity,
} from "../features/workspace/components/ExplainPlanDialog";
import {
  buildScaffoldDropPayload,
  filterIndexHealthEntries,
  formatIndexBytes,
} from "../features/database/components/IndexHealthPanel";
import type { ExplainBottleneck, ExplainPlanNode } from "../services/bridge/query";
import {
  normalizeIndexHealthEntry,
  normalizeIndexHealthReport,
  type IndexHealthEntry,
} from "../services/bridge/indexHealth";
import { indexHealthKeys } from "../features/database/hooks/useIndexHealth";

describe("ExplainPlanDialog pure helpers", () => {
  it("computeSelectivityRatio computes ratio and handles invalid/edge inputs", () => {
    assert.equal(computeSelectivityRatio(1000, 250), 0.25);
    assert.equal(computeSelectivityRatio(500, 0), 0);
    assert.equal(computeSelectivityRatio(0, 10), null);
    assert.equal(computeSelectivityRatio(-5, 10), null);
    assert.equal(computeSelectivityRatio(100, -1), null);
    assert.equal(computeSelectivityRatio(undefined, 10), null);
    assert.equal(computeSelectivityRatio(100, undefined), null);
    assert.equal(computeSelectivityRatio(Number.NaN, 10), null);
  });

  it("countPlanNodes recursively counts tree nodes", () => {
    assert.equal(countPlanNodes(null), 0);
    assert.equal(countPlanNodes(undefined), 0);

    const leaf: ExplainPlanNode = { nodeType: "Seq Scan", relation: "users", children: [] };
    assert.equal(countPlanNodes(leaf), 1);

    const tree: ExplainPlanNode = {
      nodeType: "Hash Join",
      children: [
        {
          nodeType: "Seq Scan",
          relation: "orders",
          children: [],
        },
        {
          nodeType: "Hash",
          children: [
            {
              nodeType: "Index Scan",
              relation: "users",
              indexName: "idx_users_id",
              children: [],
            },
          ],
        },
      ],
    };
    assert.equal(countPlanNodes(tree), 4);
  });

  it("getWorstSeverity returns highest severity across bottlenecks", () => {
    assert.equal(getWorstSeverity([]), "none");

    const warningsOnly: ExplainBottleneck[] = [
      { type: "HIGH_COST", details: "Cost exceeds threshold", severity: "warning" },
    ];
    assert.equal(getWorstSeverity(warningsOnly), "warning");

    const mixed: ExplainBottleneck[] = [
      { type: "HIGH_COST", details: "Cost exceeds threshold", severity: "warning" },
      {
        type: "FULL_SCAN",
        target: "orders",
        details: "Sequential scan on 1M rows",
        severity: "critical",
      },
    ];
    assert.equal(getWorstSeverity(mixed), "critical");
  });
});

describe("IndexHealthPanel pure helpers", () => {
  const SAMPLE_INDEXES: IndexHealthEntry[] = [
    {
      name: "users_pkey",
      tableOrCollection: "users",
      schema: "public",
      columns: ["id"],
      primary: true,
      unique: true,
      scans: 45200,
      sizeBytes: 1048576,
      status: "healthy",
    },
    {
      name: "idx_orders_legacy_status",
      tableOrCollection: "orders",
      schema: "public",
      columns: ["legacy_status"],
      scans: 0,
      sizeBytes: 524288,
      status: "unused",
      reason: "0 scans since stats reset",
    },
    {
      name: "idx_orders_user_dup",
      tableOrCollection: "orders",
      schema: "analytics",
      columns: ["user_id", "created_at"],
      scans: 12,
      sizeBytes: 262144,
      status: "duplicate",
      redundantWith: "idx_orders_user_created",
    },
  ];

  it("filterIndexHealthEntries filters by status pill", () => {
    assert.equal(filterIndexHealthEntries(SAMPLE_INDEXES, "all", "").length, 3);
    assert.deepEqual(
      filterIndexHealthEntries(SAMPLE_INDEXES, "unused", "").map((e) => e.name),
      ["idx_orders_legacy_status"],
    );
    assert.deepEqual(
      filterIndexHealthEntries(SAMPLE_INDEXES, "duplicate", "").map((e) => e.name),
      ["idx_orders_user_dup"],
    );
    assert.deepEqual(
      filterIndexHealthEntries(SAMPLE_INDEXES, "healthy", "").map((e) => e.name),
      ["users_pkey"],
    );
  });

  it("filterIndexHealthEntries filters by search term across name, table, schema, and columns", () => {
    assert.deepEqual(
      filterIndexHealthEntries(SAMPLE_INDEXES, "all", "LEGACY_STATUS").map((e) => e.name),
      ["idx_orders_legacy_status"],
    );
    assert.deepEqual(
      filterIndexHealthEntries(SAMPLE_INDEXES, "all", "analytics").map((e) => e.name),
      ["idx_orders_user_dup"],
    );
    assert.deepEqual(
      filterIndexHealthEntries(SAMPLE_INDEXES, "all", "created_at").map((e) => e.name),
      ["idx_orders_user_dup"],
    );
    assert.equal(filterIndexHealthEntries(SAMPLE_INDEXES, "unused", "analytics").length, 0);
  });

  it("formatIndexBytes formats byte values into readable units", () => {
    assert.equal(formatIndexBytes(undefined), "—");
    assert.equal(formatIndexBytes(-10), "—");
    assert.equal(formatIndexBytes(Number.NaN), "—");
    assert.equal(formatIndexBytes(0), "0 B");
    assert.equal(formatIndexBytes(512), "512 B");
    assert.equal(formatIndexBytes(1536), "1.5 KB");
    assert.equal(formatIndexBytes(1048576), "1.0 MB");
    assert.equal(formatIndexBytes(2 * 1024 * 1024 * 1024), "2.0 GB");
  });

  it("normalizeIndexHealthEntry and normalizeIndexHealthReport map bridge fields and preserve isOffline", () => {
    const mapped = normalizeIndexHealthEntry({
      schema: "public",
      tableOrCollection: "orders",
      indexName: "idx_orders_dup",
      columns: ["user_id"],
      isUnique: true,
      isPrimary: false,
      scans: null,
      sizeBytes: 4096,
      status: "duplicate",
      duplicateOf: "idx_orders_user_created",
    });

    assert.equal(mapped.name, "idx_orders_dup");
    assert.equal(mapped.unique, true);
    assert.equal(mapped.primary, false);
    assert.equal(mapped.scans, undefined);
    assert.equal(mapped.sizeBytes, 4096);
    assert.equal(mapped.redundantWith, "idx_orders_user_created");

    const partial = normalizeIndexHealthEntry({
      schema: "public",
      tableOrCollection: "orders",
      indexName: "idx_orders_active",
      columns: ["created_at"],
      indexType: "gin",
      status: "unused",
      sqlDefinition:
        "CREATE INDEX idx_orders_active ON public.orders USING gin (created_at) WHERE (active = true)",
      predicate: "(active = true)",
      isPartial: true,
    });
    assert.equal(partial.indexType, "gin");
    assert.equal(
      partial.sqlDefinition,
      "CREATE INDEX idx_orders_active ON public.orders USING gin (created_at) WHERE (active = true)",
    );
    assert.equal(partial.predicate, "(active = true)");
    assert.equal(partial.isPartial, true);

    const partialWithoutPredicate = normalizeIndexHealthEntry({
      schema: "public",
      tableOrCollection: "orders",
      indexName: "idx_orders_partial_unknown",
      columns: ["created_at"],
      status: "unused",
      predicate: null,
      isPartial: true,
    });
    assert.equal(partialWithoutPredicate.predicate, null);
    assert.equal(partialWithoutPredicate.isPartial, true);

    const report = normalizeIndexHealthReport({
      ok: true,
      isOffline: true,
      data: {
        dialect: "postgresql",
        indexes: [
          {
            tableOrCollection: "orders",
            indexName: "orders_pkey",
            columns: ["id"],
            isUnique: true,
            isPrimary: true,
            scans: 10,
            sizeBytes: 8192,
            status: "healthy",
          },
        ],
        unusedIndexes: [],
        duplicateIndexes: [],
        summary: { total: 1, unusedCount: 0, duplicateCount: 0, totalSizeBytes: 8192 },
      },
    });

    assert.equal(report.isOffline, true);
    assert.equal(report.indexes[0].name, "orders_pkey");
    assert.equal(report.indexes[0].primary, true);
    assert.equal(report.summary.total, 1);
  });

  it("indexHealthKeys.detail keeps all-tables scope distinct from table named 'all'", () => {
    assert.notDeepEqual(indexHealthKeys.detail("db-1"), indexHealthKeys.detail("db-1", "all"));
    assert.deepEqual(indexHealthKeys.detail("db-1"), ["indexHealth", "db-1", null]);
    assert.deepEqual(indexHealthKeys.detail("db-1", "all"), ["indexHealth", "db-1", "all"]);
  });

  it("buildScaffoldDropPayload propagates unique flag and metadata for each selected index", () => {
    const entries: IndexHealthEntry[] = [
      {
        name: "idx_users_email_uq",
        tableOrCollection: "users",
        schema: "public",
        columns: ["email"],
        unique: true,
        status: "duplicate",
      },
      {
        name: "idx_orders_legacy",
        tableOrCollection: "orders",
        schema: "public",
        columns: ["legacy_id"],
        unique: false,
        status: "unused",
      },
      {
        name: "idx_logs_created",
        tableOrCollection: "logs",
        columns: ["created_at"],
        status: "unused",
      },
    ];

    const payload = buildScaffoldDropPayload("proj-1", entries, {
      save: true,
      confirmDestructive: true,
      concurrentIndexes: true,
      name: "drop_redundant",
    });

    assert.equal(payload.projectId, "proj-1");
    assert.equal(payload.save, true);
    assert.equal(payload.confirmDestructive, true);
    assert.equal(payload.concurrentIndexes, true);
    assert.equal(payload.name, "drop_redundant");
    assert.deepEqual(payload.dropIndexes, [
      {
        schema: "public",
        tableOrCollection: "users",
        indexName: "idx_users_email_uq",
        columns: ["email"],
        unique: true,
      },
      {
        schema: "public",
        tableOrCollection: "orders",
        indexName: "idx_orders_legacy",
        columns: ["legacy_id"],
        unique: false,
      },
      {
        schema: undefined,
        tableOrCollection: "logs",
        indexName: "idx_logs_created",
        columns: ["created_at"],
      },
    ]);
  });

  it("buildScaffoldDropPayload forwards partial-index metadata and indexType when defined", () => {
    const entries: IndexHealthEntry[] = [
      {
        name: "idx_orders_active",
        tableOrCollection: "orders",
        schema: "public",
        columns: ["created_at"],
        unique: false,
        indexType: "gin",
        status: "unused",
        sqlDefinition:
          "CREATE INDEX idx_orders_active ON public.orders USING gin (created_at) WHERE (active = true)",
        predicate: "(active = true)",
        isPartial: true,
      },
      {
        name: "idx_orders_partial_null_pred",
        tableOrCollection: "orders",
        schema: "public",
        columns: ["updated_at"],
        indexType: "hash",
        status: "unused",
        predicate: null,
        isPartial: true,
      },
    ];

    const payload = buildScaffoldDropPayload("proj-1", entries);
    assert.deepEqual(payload.dropIndexes, [
      {
        schema: "public",
        tableOrCollection: "orders",
        indexName: "idx_orders_active",
        columns: ["created_at"],
        unique: false,
        indexType: "gin",
        sqlDefinition:
          "CREATE INDEX idx_orders_active ON public.orders USING gin (created_at) WHERE (active = true)",
        predicate: "(active = true)",
        isPartial: true,
      },
      {
        schema: "public",
        tableOrCollection: "orders",
        indexName: "idx_orders_partial_null_pred",
        columns: ["updated_at"],
        indexType: "hash",
        predicate: null,
        isPartial: true,
      },
    ]);
  });
});
