import { describe, expect, test } from "@jest/globals";
import { diffSchemas } from "../../src/services/schemaDiffEngine";
import { generateMigrationFromDiff } from "../../src/services/migrationGenerator";
import { buildNoteContent } from "../../src/services/obsidian/frontmatter";
import {
  generateMigrationRunbookNote,
  summarizeSchemaDiff,
} from "../../src/services/obsidian/migrationExporter";
import type { CanonicalSchemaAST } from "../../src/types/schemaDiff";

function makePgAst(options: {
  includeLegacy?: boolean;
  includeEmail?: boolean;
  includeSessions?: boolean;
}): CanonicalSchemaAST {
  const usersCols = [
    {
      name: "id",
      type: "uuid",
      nullable: false,
      isPrimaryKey: true,
      isForeignKey: false,
      defaultValue: null,
      isUnique: true,
      isSerial: false,
      ordinalPosition: 1,
    },
  ];
  if (options.includeEmail) {
    usersCols.push({
      name: "email",
      type: "text",
      nullable: true,
      isPrimaryKey: false,
      isForeignKey: false,
      defaultValue: null,
      isUnique: false,
      isSerial: false,
      ordinalPosition: 2,
    });
  }

  const tables = [
    {
      name: "users",
      type: "BASE TABLE",
      columns: usersCols,
      indexes: [],
      foreignKeys: [],
      checks: [],
    },
  ];

  if (options.includeLegacy) {
    tables.push({
      name: "legacy_logs",
      type: "BASE TABLE",
      columns: [
        {
          name: "id",
          type: "integer",
          nullable: false,
          isPrimaryKey: true,
          isForeignKey: false,
          defaultValue: null,
          isUnique: true,
          isSerial: false,
          ordinalPosition: 1,
        },
      ],
      indexes: [],
      foreignKeys: [],
      checks: [],
    });
  }

  if (options.includeSessions) {
    tables.push({
      name: "sessions",
      type: "BASE TABLE",
      columns: [
        {
          name: "id",
          type: "uuid",
          nullable: false,
          isPrimaryKey: true,
          isForeignKey: false,
          defaultValue: null,
          isUnique: true,
          isSerial: false,
          ordinalPosition: 1,
        },
      ],
      indexes: [],
      foreignKeys: [],
      checks: [],
    });
  }

  return {
    dialect: "postgresql",
    schemas: [
      {
        name: "public",
        enums: [],
        views: [],
        tables,
      },
    ],
  };
}

describe("migrationExporter", () => {
  test("generates SQL migration runbook note with frontmatter, grouped severity, wikilinks, and up/down SQL", () => {
    const sourceAst = makePgAst({ includeLegacy: true });
    const targetAst = makePgAst({ includeEmail: true, includeSessions: true });
    const diff = diffSchemas(sourceAst, targetAst, {
      detectRenames: true,
      sourceLabel: "v1",
      targetLabel: "v2",
    });
    const migrationResult = generateMigrationFromDiff(diff, sourceAst, targetAst, {
      version: "20261215193000",
    });
    const knownObjects = new Map<string, string>([
      ["public.users", "users"],
      ["public.sessions", "sessions"],
    ]);

    const note = generateMigrationRunbookNote(
      "db-1",
      "App DB",
      diff,
      migrationResult,
      knownObjects,
      "2026-12-15T19:30:00.000Z",
    );

    expect(note.relativePath).toBe("Migrations/2026-12-15T19-30-00Z-schema-diff.md");
    expect(note.frontmatter).toMatchObject({
      type: "relwave-migration",
      "relwave-db-id": "db-1",
      engine: "PostgreSQL",
      "managed-by": "RelWave",
      "has-destructive": true,
    });
    expect(note.generatedBody).toContain("### Destructive");
    expect(note.generatedBody).toContain("### Safe");
    expect(note.generatedBody).toContain("[[users]]");
    expect(note.generatedBody).toContain("[[sessions]]");
    expect(note.generatedBody).toContain("`public.legacy_logs`");
    expect(note.generatedBody).toContain("### Up");
    expect(note.generatedBody).toContain("### Down");
    expect(note.generatedBody).toContain("```sql");

    const rendered = buildNoteContent({
      frontmatter: note.frontmatter,
      title: note.title,
      generatedBody: note.generatedBody,
    });
    expect(rendered.content).toContain("type: relwave-migration");
    expect(rendered.content).toContain("## Personal Notes");
  });

  test("generates MongoDB MQL manifest runbook note", () => {
    const sourceAst: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [],
    };
    const targetAst: CanonicalSchemaAST = {
      dialect: "mongodb",
      schemas: [],
      collections: [
        {
          name: "events",
          type: "collection",
          indexes: [],
        },
      ],
    };
    const diff = diffSchemas(sourceAst, targetAst, { detectRenames: true });
    const migrationResult = generateMigrationFromDiff(diff, sourceAst, targetAst, {
      version: "20261215193000",
    });

    const note = generateMigrationRunbookNote(
      "mongo-1",
      "Analytics",
      diff,
      migrationResult,
      new Set(["events"]),
      "2026-12-15",
    );

    expect(note.relativePath).toBe("Migrations/2026-12-15-schema-diff.md");
    expect(note.frontmatter.engine).toBe("MongoDB");
    expect(note.generatedBody).toContain("[[events]]");
    expect(note.generatedBody).toContain("### MQL Manifest");
    expect(note.generatedBody).toContain("```json");
  });

  test("renders fallback notice when migrationResult is null", () => {
    const sourceAst = makePgAst({});
    const targetAst = makePgAst({ includeSessions: true });
    const diff = diffSchemas(sourceAst, targetAst);

    const note = generateMigrationRunbookNote(
      "db-1",
      "App DB",
      diff,
      null,
      new Set(["public.sessions"]),
      "2026-12-15",
      "Unsupported dialect operation",
    );

    expect(note.generatedBody).toContain(
      "Automatic script generation was unavailable: Unsupported dialect operation",
    );
  });

  test("summarizeSchemaDiff counts renames without double-counting add/drop", () => {
    const sourceAst: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
          views: [],
          tables: [
            {
              name: "old_users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "uuid",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: true,
                  isSerial: false,
                  ordinalPosition: 1,
                },
                {
                  name: "email",
                  type: "text",
                  nullable: false,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: true,
                  isSerial: false,
                  ordinalPosition: 2,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
        },
      ],
    };
    const targetAst: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
          views: [],
          tables: [
            {
              name: "accounts",
              type: "BASE TABLE",
              columns: sourceAst.schemas[0].tables[0].columns,
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
        },
      ],
    };

    const diff = diffSchemas(sourceAst, targetAst, { detectRenames: true });
    const summary = summarizeSchemaDiff(diff);
    expect(summary.renamed).toBe(1);
    expect(summary.added).toBe(0);
    expect(summary.removed).toBe(0);
  });
});
