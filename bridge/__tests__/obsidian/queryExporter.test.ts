import { describe, expect, test } from "@jest/globals";
import { buildNoteContent, GENERATED_END, GENERATED_START } from "../../src/services/obsidian/frontmatter";
import { generateQueryNotes } from "../../src/services/obsidian/queryExporter";
import type { SavedQuery } from "../../src/services/projectStore";

describe("queryExporter", () => {
  test("generates SQL query note with frontmatter, description, fenced sql, referenced wikilinks, and Personal Notes", () => {
    const queries: SavedQuery[] = [
      {
        id: "q-1",
        name: "Active Orders Report",
        description: "Lists recent orders joined with user emails.",
        sql: `
          -- Join users and orders
          SELECT o.id, u.email
          FROM "public"."orders" o
          JOIN users u ON u.id = o.user_id
          WHERE u.status = 'active' AND o.note != 'FROM fake_table'
        `,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const known = new Map<string, string>([
      ["public.users", "users"],
      ["public.orders", "orders"],
      ["public.fake_table", "fake_table"],
    ]);

    const notes = generateQueryNotes("db-1", "App DB", "postgresql", queries, known);
    expect(notes).toHaveLength(1);

    const note = notes[0];
    expect(note.objectId).toBe("query:q-1");
    expect(note.relativePath).toBe("Queries/Active-Orders-Report.md");
    expect(note.frontmatter).toEqual({
      type: "relwave-query",
      "relwave-db-id": "db-1",
      "relwave-query-id": "q-1",
      database: "App DB",
      engine: "PostgreSQL",
      "managed-by": "RelWave",
    });
    expect(note.generatedBody).toContain("## Description\n\nLists recent orders joined with user emails.");
    expect(note.generatedBody).toContain("```sql");
    expect(note.generatedBody).toContain("## Referenced Objects");
    expect(note.generatedBody).toContain("- [[orders]]");
    expect(note.generatedBody).toContain("- [[users]]");
    expect(note.generatedBody).not.toContain("[[fake_table]]");

    const built = buildNoteContent({
      frontmatter: note.frontmatter,
      title: note.title,
      generatedBody: note.generatedBody,
    });
    const endIdx = built.content.indexOf(GENERATED_END);
    const notesIdx = built.content.indexOf("## Personal Notes");
    expect(built.content).toContain(GENERATED_START);
    expect(endIdx).toBeGreaterThan(-1);
    expect(notesIdx).toBeGreaterThan(endIdx);
  });

  test("generates MongoDB query note with javascript fence and collection wikilinks", () => {
    const queries: SavedQuery[] = [
      {
        id: "q-mongo-1",
        name: "Find Paid Invoices",
        sql: `db.invoices.find({ status: "paid" });\ndb.getCollection("customers").countDocuments({});`,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const notes = generateQueryNotes("db-m", "Billing", "mongodb", queries, [
      "invoices",
      "customers",
      "logs",
    ]);
    expect(notes).toHaveLength(1);
    expect(notes[0].frontmatter.engine).toBe("MongoDB");
    expect(notes[0].generatedBody).toContain("```javascript");
    expect(notes[0].generatedBody).toContain("- [[customers]]");
    expect(notes[0].generatedBody).toContain("- [[invoices]]");
    expect(notes[0].generatedBody).not.toContain("[[logs]]");
    expect(notes[0].generatedBody).not.toContain("## Description");
  });

  test("handles duplicate query names deterministically", () => {
    const queries: SavedQuery[] = [
      {
        id: "q-a",
        name: "Daily Summary",
        sql: "SELECT 1;",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "q-b",
        name: "Daily Summary",
        sql: "SELECT 2;",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "q-c",
        name: "daily summary",
        sql: "SELECT 3;",
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
      },
    ];

    const first = generateQueryNotes("db-1", "App DB", "sqlite", queries, []);
    const second = generateQueryNotes("db-1", "App DB", "sqlite", queries, []);

    expect(first.map((n) => n.relativePath)).toEqual([
      "Queries/Daily-Summary.md",
      "Queries/Daily-Summary-2.md",
      "Queries/daily-summary-3.md",
    ]);
    expect(first).toEqual(second);
  });
});
