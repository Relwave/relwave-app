import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  canSaveGeneratedMigration,
  computeMigrationContentHash,
  doPreviewInputsMatch,
  filterDiffItems,
  groupDiffItemsByTarget,
  hasRequiredRefs,
  normalizePreviewInputs,
  reducePendingStageFile,
  toggleRenameCandidateId,
} from "../features/database/hooks/useSchemaDiffMigration";
import type { GeneratedMigrationResult, SchemaDiffItem } from "../services/bridge/migration";
import { DatabaseBridge } from "../services/bridge/databaseBridge";

const SAMPLE_ITEMS: SchemaDiffItem[] = [
  {
    id: "item-1",
    type: "COLUMN_ADDED",
    severity: "safe",
    schema: "public",
    tableOrCollection: "users",
    objectName: "bio",
    details: "Added nullable column bio (text)",
  },
  {
    id: "item-2",
    type: "COLUMN_MODIFIED",
    severity: "warning",
    schema: "public",
    tableOrCollection: "users",
    objectName: "email",
    details: "Changed varchar(100) -> varchar(255)",
  },
  {
    id: "item-3",
    type: "COLUMN_DROPPED",
    severity: "destructive",
    schema: "public",
    tableOrCollection: "orders",
    objectName: "legacy_ref",
    details: "Dropped column legacy_ref",
    renameCandidate: "external_ref",
  },
];

function makeGenerated(
  overrides: Partial<GeneratedMigrationResult> = {},
): GeneratedMigrationResult {
  return {
    filename: "20261128_test.sql",
    format: "sql",
    content: "-- +goose Up\nALTER TABLE users ADD COLUMN bio text;",
    upSql: "ALTER TABLE users ADD COLUMN bio text;",
    downSql: "ALTER TABLE users DROP COLUMN bio;",
    warnings: [],
    hasDestructive: false,
    diff: {
      hasChanges: true,
      sourceLabel: "snapshot",
      targetLabel: "live",
      dialect: "postgresql",
      summary: { total: 1, safe: 1, warning: 0, destructive: 0 },
      items: [SAMPLE_ITEMS[0]],
    },
    ...overrides,
  };
}

describe("schemaDiffMigration pure helpers", () => {
  it("filters diff items by severity", () => {
    assert.equal(filterDiffItems(SAMPLE_ITEMS, "all").length, 3);
    assert.deepEqual(
      filterDiffItems(SAMPLE_ITEMS, "safe").map((i) => i.id),
      ["item-1"],
    );
    assert.deepEqual(
      filterDiffItems(SAMPLE_ITEMS, "warning").map((i) => i.id),
      ["item-2"],
    );
    assert.deepEqual(
      filterDiffItems(SAMPLE_ITEMS, "destructive").map((i) => i.id),
      ["item-3"],
    );
  });

  it("groups diff items by schema and table/collection", () => {
    const grouped = groupDiffItemsByTarget(SAMPLE_ITEMS);
    assert.equal(grouped.length, 2);
    assert.equal(grouped[0].target, "public.users");
    assert.equal(grouped[0].items.length, 2);
    assert.equal(grouped[1].target, "public.orders");
    assert.equal(grouped[1].items.length, 1);

    const mongoGrouped = groupDiffItemsByTarget([
      {
        id: "m-1",
        type: "MONGO_INDEX_ADDED",
        severity: "safe",
        tableOrCollection: "sessions",
        objectName: "ttl_idx",
        details: "Added TTL index",
      },
    ]);
    assert.equal(mongoGrouped[0].target, "sessions");
  });

  it("toggles rename candidate IDs idempotently", () => {
    const step1 = toggleRenameCandidateId([], "item-3");
    assert.deepEqual(step1, ["item-3"]);

    const step2 = toggleRenameCandidateId(step1, "item-4");
    assert.deepEqual(step2, ["item-3", "item-4"]);

    const step3 = toggleRenameCandidateId(step2, "item-3");
    assert.deepEqual(step3, ["item-4"]);
  });

  it("gates saving when destructive changes are unconfirmed, empty, or saving", () => {
    assert.equal(
      canSaveGeneratedMigration({
        generated: null,
        confirmDestructive: true,
        isSaving: false,
      }),
      false,
    );

    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated({
          diff: {
            hasChanges: false,
            sourceLabel: "snapshot",
            targetLabel: "live",
            dialect: "postgresql",
            summary: { total: 0, safe: 0, warning: 0, destructive: 0 },
            items: [],
          },
        }),
        confirmDestructive: true,
        isSaving: false,
      }),
      false,
    );

    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated({ hasDestructive: true }),
        confirmDestructive: false,
        isSaving: false,
      }),
      false,
    );

    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated({ hasDestructive: true }),
        confirmDestructive: true,
        isSaving: false,
      }),
      true,
    );

    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated({ hasDestructive: false }),
        confirmDestructive: false,
        isSaving: true,
      }),
      false,
    );

    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated({ hasDestructive: false }),
        confirmDestructive: false,
        isSaving: false,
      }),
      true,
    );
  });

  it("validates required Git refs per diff mode", () => {
    assert.equal(hasRequiredRefs("live-vs-snapshot", "", ""), true);
    assert.equal(hasRequiredRefs("live-vs-ref", "", ""), false);
    assert.equal(hasRequiredRefs("live-vs-ref", "", "main"), true);
    assert.equal(hasRequiredRefs("ref-vs-ref", "main", ""), false);
    assert.equal(hasRequiredRefs("ref-vs-ref", "", "feature"), false);
    assert.equal(hasRequiredRefs("ref-vs-ref", "main", "feature"), true);
  });

  it("matches preview input snapshots canonically and rejects mismatched or pending saves", () => {
    const base = normalizePreviewInputs({
      projectId: "proj-1",
      mode: "ref-vs-ref",
      sourceRef: " main ",
      targetRef: "feature",
      migrationName: " add_bio ",
      acceptRenameIds: ["b", "a"],
      concurrentIndexes: false,
    });

    const reordered = normalizePreviewInputs({
      projectId: "proj-1",
      mode: "ref-vs-ref",
      sourceRef: "main",
      targetRef: " feature ",
      migrationName: "add_bio",
      acceptRenameIds: ["a", "b"],
      concurrentIndexes: false,
    });

    const changedTarget = normalizePreviewInputs({
      projectId: "proj-1",
      mode: "ref-vs-ref",
      sourceRef: "main",
      targetRef: "HEAD~1",
      migrationName: "add_bio",
      acceptRenameIds: ["a", "b"],
      concurrentIndexes: false,
    });

    const changedMigrationName = normalizePreviewInputs({
      projectId: "proj-1",
      mode: "ref-vs-ref",
      sourceRef: "main",
      targetRef: "feature",
      migrationName: "add_bio_v2",
      acceptRenameIds: ["a", "b"],
      concurrentIndexes: false,
    });

    assert.equal(doPreviewInputsMatch(null, base), false);
    assert.equal(doPreviewInputsMatch(base, reordered), true);
    assert.equal(doPreviewInputsMatch(base, changedTarget), false);
    assert.equal(doPreviewInputsMatch(base, changedMigrationName), false);

    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated(),
        confirmDestructive: false,
        isSaving: false,
        isScanning: true,
        previewMatchesInputs: true,
      }),
      false,
    );
    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated(),
        confirmDestructive: false,
        isSaving: false,
        isGeneratingPreview: true,
        previewMatchesInputs: true,
      }),
      false,
    );
    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated(),
        confirmDestructive: false,
        isSaving: false,
        hasRequiredRefs: false,
        previewMatchesInputs: true,
      }),
      false,
    );
    assert.equal(
      canSaveGeneratedMigration({
        generated: makeGenerated(),
        confirmDestructive: false,
        isSaving: false,
        previewMatchesInputs: false,
      }),
      false,
    );
  });

  it("computes SHA-256 hex digest with CRLF normalized to LF", async () => {
    const lfSql = "-- +goose Up\nALTER TABLE users ADD COLUMN bio text;\n";
    const crlfSql = "-- +goose Up\r\nALTER TABLE users ADD COLUMN bio text;\r\n";

    const expected = createHash("sha256").update(lfSql, "utf8").digest("hex");
    const lfHash = await computeMigrationContentHash(lfSql);
    const crlfHash = await computeMigrationContentHash(crlfSql);

    assert.equal(lfHash, expected);
    assert.equal(crlfHash, expected);
    assert.match(lfHash, /^[0-9a-f]{64}$/);
    assert.notEqual(await computeMigrationContentHash(`${lfSql}SELECT 1;`), expected);
  });

  it("preserves pendingStageFile recovery state across scans/option changes and clears only on stage/dismiss/close", () => {
    const pending = {
      filepath: "migrations/20261128_add_bio.sql",
      filename: "20261128_add_bio.sql",
    };

    const failedState = reducePendingStageFile(null, { type: "stage_failed", file: pending });
    assert.deepEqual(failedState, pending);

    // Re-scan, preview updates, and mode/ref/rename/concurrent option changes preserve recovery state
    assert.deepEqual(reducePendingStageFile(failedState, { type: "scan_started" }), pending);
    assert.deepEqual(reducePendingStageFile(failedState, { type: "preview_updated" }), pending);
    assert.deepEqual(reducePendingStageFile(failedState, { type: "options_changed" }), pending);

    // Cleared only after successful staging, explicit dismissal, or dialog close
    assert.equal(reducePendingStageFile(failedState, { type: "stage_succeeded" }), null);
    assert.equal(reducePendingStageFile(failedState, { type: "dismissed" }), null);
    assert.equal(reducePendingStageFile(failedState, { type: "dialog_closed" }), null);
  });

  it("defaults omitted migrationName to empty string in normalizePreviewInputs", () => {
    const omitted = normalizePreviewInputs({
      projectId: "proj-1",
      mode: "live-vs-snapshot",
      sourceRef: "",
      targetRef: "",
      acceptRenameIds: [],
      concurrentIndexes: false,
    });
    const whitespace = normalizePreviewInputs({
      projectId: "proj-1",
      mode: "live-vs-snapshot",
      sourceRef: "",
      targetRef: "",
      migrationName: "   ",
      acceptRenameIds: [],
      concurrentIndexes: false,
    });
    assert.equal(omitted.migrationName, "");
    assert.equal(doPreviewInputsMatch(omitted, whitespace), true);
  });

  it("DatabaseBridge.listMigrations forwards optional projectRoot and projectId", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const mockBridge = new DatabaseBridge((async (
      method: string,
      params: Record<string, unknown>,
    ) => {
      calls.push({ method, params });
      return { ok: true, data: { appliedMigrations: [], localMigrations: [] } };
    }) as any);

    await mockBridge.listMigrations("db-1", undefined, "proj-42");
    await mockBridge.listMigrations("db-1", "/repo", "proj-42");
    await mockBridge.listMigrations("db-1");

    assert.deepEqual(calls, [
      { method: "migration.list", params: { dbId: "db-1", projectId: "proj-42" } },
      {
        method: "migration.list",
        params: { dbId: "db-1", projectRoot: "/repo", projectId: "proj-42" },
      },
      { method: "migration.list", params: { dbId: "db-1" } },
    ]);
  });
});
