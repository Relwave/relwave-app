import { describe, expect, test } from "@jest/globals";
import { generateIndexHealthNote } from "../../src/services/obsidian/diagnosticsExporter";
import { buildNoteContent } from "../../src/services/obsidian/frontmatter";
import type { IndexHealthReport } from "../../src/types/performance";

describe("diagnosticsExporter", () => {
  test("generateIndexHealthNote emits frontmatter, summary metrics, unused & duplicate tables with wikilinks, and Personal Notes", () => {
    const report: IndexHealthReport = {
      dialect: "postgres",
      indexes: [],
      unusedIndexes: [
        {
          schema: "public",
          tableOrCollection: "orders",
          indexName: "idx_orders_legacy",
          columns: ["legacy_code", "region"],
          isUnique: false,
          isPrimary: false,
          scans: 0,
          sizeBytes: 2048,
          status: "unused",
        },
      ],
      duplicateIndexes: [
        {
          schema: "public",
          tableOrCollection: "users",
          indexName: "idx_users_email_dup",
          redundantWith: "users_email_key",
          reason: "Exact duplicate of index 'users_email_key' on (email)",
        },
      ],
      summary: {
        total: 5,
        unusedCount: 1,
        duplicateCount: 1,
        totalSizeBytes: 16384,
      },
    };

    const knownObjects = new Map<string, string>([
      ["public.orders", "orders"],
      ["public.users", "users"],
    ]);

    const note = generateIndexHealthNote(
      "db-1",
      "App DB",
      report,
      knownObjects,
      "2026-12-16T10:00:00.000Z",
    );

    expect(note.objectId).toBe("diagnostics:index-health");
    expect(note.relativePath).toBe("Diagnostics/index-health.md");
    expect(note.frontmatter).toEqual({
      type: "relwave-diagnostics",
      "relwave-db-id": "db-1",
      engine: "PostgreSQL",
      "managed-by": "RelWave",
      "unused-count": 1,
      "duplicate-count": 1,
    });

    expect(note.generatedBody).toContain("| Total Indexes | 5 |");
    expect(note.generatedBody).toContain("| Unused Indexes | 1 |");
    expect(note.generatedBody).toContain("| Duplicate / Redundant Indexes | 1 |");
    expect(note.generatedBody).toContain("16384 bytes");

    expect(note.generatedBody).toContain("## Unused Indexes");
    expect(note.generatedBody).toContain("[[orders]]");
    expect(note.generatedBody).toContain("`idx_orders_legacy`");
    expect(note.generatedBody).toContain("legacy_code, region");

    expect(note.generatedBody).toContain("## Duplicate / Redundant Indexes");
    expect(note.generatedBody).toContain("[[users]]");
    expect(note.generatedBody).toContain("`idx_users_email_dup`");
    expect(note.generatedBody).toContain("`users_email_key`");

    const built = buildNoteContent({
      frontmatter: note.frontmatter,
      title: note.title,
      generatedBody: note.generatedBody,
    });
    expect(built.content).toContain("## Personal Notes");
  });

  test("generateIndexHealthNote handles clean reports with zero unused and zero duplicate indexes", () => {
    const report: IndexHealthReport = {
      dialect: "mongodb",
      indexes: [],
      unusedIndexes: [],
      duplicateIndexes: [],
      summary: {
        total: 2,
        unusedCount: 0,
        duplicateCount: 0,
        totalSizeBytes: 0,
      },
    };

    const note = generateIndexHealthNote(
      "db-mongo",
      "Analytics",
      report,
      new Set(["events"]),
      "2026-12-16T10:00:00.000Z",
    );

    expect(note.frontmatter.engine).toBe("MongoDB");
    expect(note.generatedBody).toContain("_No unused indexes detected._");
    expect(note.generatedBody).toContain("_No duplicate or redundant indexes detected._");
  });
});
