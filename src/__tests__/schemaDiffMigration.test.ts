import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import React from "react";
import ReactDOMServer from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  useSchemaDiffMigration,
} from "../features/database/hooks/useSchemaDiffMigration";
import { getNoChangesStatusCopy } from "../features/database/components/SchemaDiffMigrationDialog";
import {
  migrationService,
  type GeneratedMigrationResult,
  type SchemaDiffItem,
} from "../services/bridge/migration";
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

  it("DatabaseBridge.applyMongoMigration and rollbackMongoMigration forward optional projectId", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const mockBridge = new DatabaseBridge((async (
      method: string,
      params: Record<string, unknown>,
    ) => {
      calls.push({ method, params });
      return { ok: true, data: { success: true } };
    }) as any);

    await mockBridge.applyMongoMigration("db-1", {
      version: "20261129_01",
      dryRun: true,
      projectId: "proj-9",
      ownerId: "owner-1",
    });
    await mockBridge.applyMongoMigration("db-1");
    await mockBridge.rollbackMongoMigration("db-1", "20261129_01", {
      force: true,
      projectRoot: "/repo",
      projectId: "proj-9",
    });

    assert.deepEqual(calls, [
      {
        method: "migration.apply",
        params: {
          dbId: "db-1",
          version: "20261129_01",
          dryRun: true,
          projectId: "proj-9",
          ownerId: "owner-1",
        },
      },
      {
        method: "migration.apply",
        params: { dbId: "db-1" },
      },
      {
        method: "migration.rollback",
        params: {
          dbId: "db-1",
          version: "20261129_01",
          force: true,
          projectRoot: "/repo",
          projectId: "proj-9",
        },
      },
    ]);
  });

  it("getNoChangesStatusCopy distinguishes complete sync from incomplete schema coverage", () => {
    const complete = getNoChangesStatusCopy({
      sourceLabel: "snapshot",
      targetLabel: "live",
      coverageWarnings: [],
    });
    assert.equal(complete.hasCoverageWarnings, false);
    assert.equal(complete.inspectorTitle, "Schemas are in sync");
    assert.equal(
      complete.inspectorDescription,
      "No differences detected between snapshot and live.",
    );
    assert.equal(complete.previewMessage, "No migration needed.");

    const incomplete = getNoChangesStatusCopy({
      sourceLabel: "snapshot",
      targetLabel: "live",
      coverageWarnings: ["Snapshot does not include view definitions; views were skipped."],
    });
    assert.equal(incomplete.hasCoverageWarnings, true);
    assert.equal(incomplete.inspectorTitle, "No differences confirmed in comparable objects");
    assert.match(incomplete.inspectorDescription, /Coverage is incomplete/i);
    assert.doesNotMatch(incomplete.inspectorTitle, /in sync/i);
    assert.doesNotMatch(incomplete.previewMessage, /No migration needed/i);
  });

  it("useSchemaDiffMigration.generatePreview resets confirmDestructive for active preview and ignores stale responses", async () => {
    const internals = (React as any)
      .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    let origUseState: any;
    let origUseRef: any;
    const origGenerateFromDiff = migrationService.generateFromDiff;

    const queryClient = new QueryClient();
    const stateSlots: any[] = [];
    const refSlots: Array<{ current: any }> = [];
    let hookResult!: ReturnType<typeof useSchemaDiffMigration>;

    function Harness() {
      let stateIdx = 0;
      let refIdx = 0;
      if (!origUseState && internals?.H) {
        origUseState = internals.H.useState;
        origUseRef = internals.H.useRef;
      }
      internals.H.useState = (initial: any) => {
        const slot = stateIdx++;
        if (!(slot in stateSlots)) {
          stateSlots[slot] = typeof initial === "function" ? initial() : initial;
        }
        const setState = (updater: any) => {
          stateSlots[slot] = typeof updater === "function" ? updater(stateSlots[slot]) : updater;
        };
        return [stateSlots[slot], setState];
      };
      internals.H.useRef = (initial: any) => {
        const slot = refIdx++;
        if (!(slot in refSlots)) {
          refSlots[slot] = { current: initial };
        }
        return refSlots[slot];
      };
      try {
        hookResult = useSchemaDiffMigration({
          projectId: "proj-1",
          dbId: "db-1",
          open: false,
        });
      } finally {
        if (origUseState && internals?.H) {
          internals.H.useState = origUseState;
          internals.H.useRef = origUseRef;
        }
      }
      return null;
    }

    const render = () => {
      ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(Harness),
        ),
      );
    };

    try {
      const previewA = makeGenerated({ filename: "20261129_a.sql", hasDestructive: true });
      const previewB = makeGenerated({ filename: "20261129_b.sql", hasDestructive: true });
      const previewStale = makeGenerated({ filename: "20261129_stale.sql", hasDestructive: true });

      let nextPreview = previewA;
      migrationService.generateFromDiff = async () => nextPreview;

      render();
      await hookResult.generatePreview();
      render();

      assert.equal(hookResult.generated?.filename, "20261129_a.sql");
      assert.equal(hookResult.confirmDestructive, false);

      // User confirms destructive preview A
      hookResult.setConfirmDestructive(true);
      render();
      assert.equal(hookResult.confirmDestructive, true);

      // Regenerating preview B clears confirmDestructive when preview B is accepted
      nextPreview = previewB;
      await hookResult.generatePreview({ name: "updated_name" });
      render();
      assert.equal(hookResult.generated?.filename, "20261129_b.sql");
      assert.equal(hookResult.confirmDestructive, false);

      // Stale response arriving after a newer active request must NOT reset confirmation
      let resolveStale!: (value: GeneratedMigrationResult) => void;
      let resolveActive!: (value: GeneratedMigrationResult) => void;
      let callCount = 0;
      migrationService.generateFromDiff = () => {
        callCount++;
        if (callCount === 1) {
          return new Promise<GeneratedMigrationResult>((res) => {
            resolveStale = res;
          });
        }
        return new Promise<GeneratedMigrationResult>((res) => {
          resolveActive = res;
        });
      };

      const stalePromise = hookResult.generatePreview({ name: "first" });
      const activePromise = hookResult.generatePreview({ name: "second" });
      resolveActive(previewB);
      await activePromise;
      render();

      hookResult.setConfirmDestructive(true);
      render();
      assert.equal(hookResult.confirmDestructive, true);

      resolveStale(previewStale);
      await stalePromise;
      render();

      assert.equal(hookResult.generated?.filename, "20261129_b.sql");
      assert.equal(hookResult.confirmDestructive, true);
    } finally {
      if (origUseState && internals?.H) {
        internals.H.useState = origUseState;
        internals.H.useRef = origUseRef;
      }
      migrationService.generateFromDiff = origGenerateFromDiff;
    }
  });
});
