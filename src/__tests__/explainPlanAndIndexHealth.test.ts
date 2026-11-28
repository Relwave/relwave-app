import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeSelectivityRatio,
  countPlanNodes,
  getWorstSeverity,
} from "../features/workspace/components/ExplainPlanDialog";
import {
  filterIndexHealthEntries,
  formatIndexBytes,
} from "../features/database/components/IndexHealthPanel";
import type { ExplainBottleneck, ExplainPlanNode } from "../services/bridge/query";
import type { IndexHealthEntry } from "../services/bridge/indexHealth";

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
});
