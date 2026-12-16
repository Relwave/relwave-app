import { describe, expect, jest, test } from "@jest/globals";
import { AIError } from "../../src/ai/providers/types";
import {
  buildAiSchemaDocPrompt,
  draftAiSchemaSummary,
  generateAiSchemaSummaryNote,
} from "../../src/services/obsidian/aiDocsExporter";
import { buildNoteContent } from "../../src/services/obsidian/frontmatter";
import type { CanonicalSchemaAST } from "../../src/types/schemaDiff";

const sampleAst: CanonicalSchemaAST = {
  dialect: "postgresql",
  schemas: [
    {
      name: "public",
      enums: [],
      views: [],
      tables: [
        {
          name: "users",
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
        {
          name: "orders",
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
              name: "user_id",
              type: "uuid",
              nullable: false,
              isPrimaryKey: false,
              isForeignKey: true,
              defaultValue: null,
              isUnique: false,
              isSerial: false,
              ordinalPosition: 2,
            },
          ],
          indexes: [],
          foreignKeys: [
            {
              name: "orders_user_id_fkey",
              columns: ["user_id"],
              referencedSchema: "public",
              referencedTable: "users",
              referencedColumns: ["id"],
              onDelete: "CASCADE",
              onUpdate: "NO ACTION",
            },
          ],
          checks: [],
        },
      ],
    },
  ],
};

describe("aiDocsExporter", () => {
  test("buildAiSchemaDocPrompt includes schema/table/column/FK names and zero credentials", () => {
    const { system, user } = buildAiSchemaDocPrompt("App DB", sampleAst);
    expect(system).toContain("Obsidian");
    expect(user).toContain("PostgreSQL");
    expect(user).toContain("public.users");
    expect(user).toContain("public.orders");
    expect(user).toContain("user_id:uuid[FK]");
    expect(user).toContain("user_id->users(id)");
    expect(user).not.toContain("secret");
    expect(user).not.toContain("password");
  });

  test("generateAiSchemaSummaryNote emits frontmatter, AI callout, summary, and Personal Notes", () => {
    const note = generateAiSchemaSummaryNote(
      "db-1",
      "App DB",
      sampleAst,
      "## Domain Overview\n\nTracks [[users]] and [[orders]].",
      "2026-12-16T10:00:00.000Z",
    );

    expect(note.objectId).toBe("ai:schema-summary");
    expect(note.relativePath).toBe("Diagnostics/ai-schema-summary.md");
    expect(note.frontmatter).toEqual({
      type: "relwave-ai-doc",
      "relwave-db-id": "db-1",
      engine: "PostgreSQL",
      "managed-by": "RelWave",
      "ai-generated": true,
    });
    expect(note.generatedBody).toContain("> [!NOTE] AI-Generated Content — Review Recommended");
    expect(note.generatedBody).toContain("Tracks [[users]] and [[orders]].");

    const built = buildNoteContent({
      frontmatter: note.frontmatter,
      title: note.title,
      generatedBody: note.generatedBody,
    });
    expect(built.content).toContain("## Personal Notes");
  });

  test("draftAiSchemaSummary returns note when AI provider succeeds", async () => {
    const mockAiService = {
      resolveProvider: jest.fn(() => ({
        analyzeSchema: jest.fn(async () => ""),
        explainQuery: jest.fn(async () => ""),
        recommendChart: jest.fn(async () => ({
          chartType: "bar" as const,
          xAxis: "x",
          yAxis: "y",
          reasoning: "",
        })),
        testConnection: jest.fn(async () => ""),
        generateText: jest.fn(async () => "## Domain Overview\n\nModels [[users]] and [[orders]]."),
      })),
    };

    const result = await draftAiSchemaSummary(sampleAst, "App DB", mockAiService, {
      dbId: "db-1",
      timestamp: "2026-12-16T10:00:00.000Z",
      settings: { defaultProvider: "openai", openaiApiKey: "sk-test" },
    });

    expect(result.warning).toBeUndefined();
    expect(result.note?.relativePath).toBe("Diagnostics/ai-schema-summary.md");
    expect(result.note?.generatedBody).toContain("Models [[users]] and [[orders]].");
  });

  test("draftAiSchemaSummary returns warning cleanly without throwing when AI provider is unconfigured", async () => {
    const mockAiService = {
      resolveProvider: jest.fn(() => {
        throw new AIError("MISSING_API_KEY", "openai", "OpenAI API key is not configured.");
      }),
    };

    const result = await draftAiSchemaSummary(sampleAst, "App DB", mockAiService, {
      settings: { defaultProvider: "openai" },
    });

    expect(result.note).toBeUndefined();
    expect(result.warning).toContain("OpenAI API key is not configured.");
  });
});
