import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  shouldDefaultRedactLiterals,
  buildScaffoldCreatePayload,
} from "../features/workspace/components/ExplainPlanDialog";
import {
  getIndexSelectionKey,
  toggleSelectedIndexKey,
  isDroppableIndexEntry,
  buildScaffoldDropPayload,
} from "../features/database/components/IndexHealthPanel";
import type { AIRecommendedIndex } from "../services/bridge/ai";
import type { IndexHealthEntry } from "../services/bridge/indexHealth";

describe("Performance Copilot pure helpers", () => {
  it("shouldDefaultRedactLiterals returns false only for local ollama", () => {
    assert.equal(shouldDefaultRedactLiterals("ollama"), false);
    assert.equal(shouldDefaultRedactLiterals("openai"), true);
    assert.equal(shouldDefaultRedactLiterals("anthropic"), true);
    assert.equal(shouldDefaultRedactLiterals("gemini"), true);
    assert.equal(shouldDefaultRedactLiterals("groq"), true);
    assert.equal(shouldDefaultRedactLiterals("mistral"), true);
    assert.equal(shouldDefaultRedactLiterals(undefined), true);
  });

  it("buildScaffoldCreatePayload constructs createIndexes migration payload", () => {
    const rec: AIRecommendedIndex = {
      schema: "public",
      tableOrCollection: "orders",
      indexName: "idx_orders_customer_status",
      columns: ["customer_id", "status"],
      unique: false,
      reason: "Eliminates sequential scan on orders",
      ddlPreview: "CREATE INDEX idx_orders_customer_status ON public.orders (customer_id, status);",
    };

    const previewPayload = buildScaffoldCreatePayload("proj-1", rec, true);
    assert.deepEqual(previewPayload, {
      projectId: "proj-1",
      name: "add_idx_orders_customer_status",
      save: false,
      concurrentIndexes: true,
      createIndexes: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_customer_status",
          columns: ["customer_id", "status"],
          unique: false,
        },
      ],
    });

    const savePayload = buildScaffoldCreatePayload("proj-1", rec, false, true);
    assert.equal(savePayload.save, true);
    assert.equal(savePayload.concurrentIndexes, false);
  });

  it("toggleSelectedIndexKey toggles keys immutably", () => {
    const k1 = getIndexSelectionKey({
      schema: "public",
      tableOrCollection: "orders",
      name: "idx_old",
    });
    const k2 = getIndexSelectionKey({
      tableOrCollection: "users",
      name: "idx_dup",
    });

    assert.equal(k1, "public::orders::idx_old");
    assert.equal(k2, "::users::idx_dup");

    const initial: string[] = [];
    const addedOne = toggleSelectedIndexKey(initial, k1);
    assert.deepEqual(initial, []);
    assert.deepEqual(addedOne, [k1]);

    const addedTwo = toggleSelectedIndexKey(addedOne, k2);
    assert.deepEqual(addedTwo, [k1, k2]);

    const removedOne = toggleSelectedIndexKey(addedTwo, k1);
    assert.deepEqual(removedOne, [k2]);
  });

  it("isDroppableIndexEntry allows only non-primary unused or duplicate indexes", () => {
    const base: IndexHealthEntry = {
      name: "idx_test",
      tableOrCollection: "orders",
      columns: ["status"],
      status: "unused",
    };

    assert.equal(isDroppableIndexEntry(base), true);
    assert.equal(isDroppableIndexEntry({ ...base, status: "duplicate" }), true);
    assert.equal(isDroppableIndexEntry({ ...base, status: "healthy" }), false);
    assert.equal(isDroppableIndexEntry({ ...base, status: "unused", primary: true }), false);
  });

  it("buildScaffoldDropPayload constructs dropIndexes migration payload", () => {
    const entries: IndexHealthEntry[] = [
      {
        name: "idx_orders_legacy",
        tableOrCollection: "orders",
        schema: "public",
        columns: ["legacy_col"],
        status: "unused",
      },
      {
        name: "idx_orders_dup",
        tableOrCollection: "orders",
        columns: ["user_id"],
        status: "duplicate",
      },
    ];

    const payload = buildScaffoldDropPayload("proj-42", entries, {
      save: true,
      confirmDestructive: true,
    });

    assert.deepEqual(payload, {
      projectId: "proj-42",
      name: "drop_2_indexes",
      save: true,
      confirmDestructive: true,
      concurrentIndexes: false,
      dropIndexes: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_legacy",
          columns: ["legacy_col"],
        },
        {
          schema: undefined,
          tableOrCollection: "orders",
          indexName: "idx_orders_dup",
          columns: ["user_id"],
        },
      ],
    });
  });
});
