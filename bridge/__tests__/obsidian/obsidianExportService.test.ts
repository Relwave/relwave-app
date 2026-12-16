import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import {
  buildDbExportFolderName,
  ObsidianExportService,
} from "../../src/services/obsidian/obsidianExportService";
import { buildNoteContent } from "../../src/services/obsidian/frontmatter";
import type { CanonicalSchemaAST } from "../../src/types/schemaDiff";

jest.mock("../../src/services/liveSchemaIntrospector", () => ({
  introspectLiveCanonicalAST: jest.fn(),
}));

jest.mock("../../src/services/indexStatsService", () => ({
  collectIndexHealth: jest.fn(),
}));

import { introspectLiveCanonicalAST } from "../../src/services/liveSchemaIntrospector";
import { collectIndexHealth } from "../../src/services/indexStatsService";
import { AIError } from "../../src/ai/providers/types";

const mockedIntrospect = introspectLiveCanonicalAST as jest.MockedFunction<
  typeof introspectLiveCanonicalAST
>;
const mockedCollectIndexHealth = collectIndexHealth as jest.MockedFunction<
  typeof collectIndexHealth
>;

function makeAst(extraColumn?: string): CanonicalSchemaAST {
  const columns = [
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
  if (extraColumn) {
    columns.push({
      name: extraColumn,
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

  return {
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
            columns,
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
        ],
      },
    ],
  };
}

describe("ObsidianExportService", () => {
  let vaultDir: string;
  let mockDbService: any;
  let mockQueryExecutor: any;
  let mockMongoEngine: any;
  let service: ObsidianExportService;

  beforeEach(() => {
    vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "relwave-obsidian-export-"));
    mockDbService = {
      getDatabase: jest.fn(async (dbId: string) => ({
        id: dbId,
        name: "App DB",
        database: "app_db",
        type: "postgres",
        host: "secret.internal",
        port: 5432,
        user: "admin",
      })),
    };
    mockQueryExecutor = {};
    mockMongoEngine = {
      listRelationships: jest.fn(async () => ({
        inferred: [],
        confirmed: [],
        rejectedIds: [],
        manual: [],
      })),
    };

    const mockProjectStore = {
      getProjectByDatabaseId: jest.fn(async () => ({
        id: "proj-1",
        version: 1,
        databaseId: "db-1",
        name: "App Project",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      })),
      getQueries: jest.fn(async () => ({
        version: 1,
        projectId: "proj-1",
        queries: [
          {
            id: "q-1",
            name: "All Users",
            description: "Fetch every user",
            sql: "SELECT id FROM users;",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      })),
      getERDiagram: jest.fn(async () => ({
        version: 1,
        projectId: "proj-1",
        updatedAt: "2026-01-01T00:00:00.000Z",
        nodes: [{ tableId: "public.users", x: 50, y: 75, width: 300, height: 180 }],
      })),
    };

    service = new ObsidianExportService({
      dbService: mockDbService,
      queryExecutor: mockQueryExecutor,
      mongoRelationshipEngine: mockMongoEngine,
      projectStore: mockProjectStore,
    });

    mockedIntrospect.mockReset();
    mockedIntrospect.mockResolvedValue(makeAst());
  });

  afterEach(() => {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  });

  test("previewExport -> runExport -> idempotent skip -> user note preservation -> conflict handling", async () => {
    // 1. Initial preview: Overview + users + query + mermaid + canvas = 5 files
    const preview1 = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(preview1.summary).toEqual({
      create: 5,
      update: 0,
      skip: 0,
      conflict: 0,
      total: 5,
    });

    // 2. Run initial export
    const export1 = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(export1.written).toHaveLength(5);
    expect(export1.conflicts).toHaveLength(0);

    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    expect(export1.exportRoot).toBe(`RelWave/${dbFolder}`);

    const usersPath = path.join(vaultDir, "RelWave", dbFolder, "Tables", "users.md");
    const overviewPath = path.join(vaultDir, "RelWave", dbFolder, "Overview.md");
    const queryPath = path.join(vaultDir, "RelWave", dbFolder, "Queries", "All-Users.md");
    const mermaidPath = path.join(vaultDir, "RelWave", dbFolder, "Diagrams", "schema-mermaid.md");
    const canvasPath = path.join(vaultDir, "RelWave", dbFolder, "Diagrams", "schema.canvas");
    expect(fs.existsSync(usersPath)).toBe(true);
    expect(fs.existsSync(overviewPath)).toBe(true);
    expect(fs.existsSync(queryPath)).toBe(true);
    expect(fs.existsSync(mermaidPath)).toBe(true);
    expect(fs.existsSync(canvasPath)).toBe(true);

    const canvasJson = JSON.parse(fs.readFileSync(canvasPath, "utf8"));
    expect(canvasJson.nodes[0]).toMatchObject({ x: 50, y: 75, width: 300, height: 180 });

    // Ensure no credentials leaked
    const overviewContent = fs.readFileSync(overviewPath, "utf8");
    expect(overviewContent).not.toContain("secret.internal");
    expect(overviewContent).not.toContain("admin");
    expect(overviewContent).toContain("[[Diagrams/schema-mermaid|ER Diagram (Mermaid)]]");
    expect(overviewContent).toContain("[[Queries/All-Users|All Users]]");

    // 3. Idempotent re-preview: all 5 files (including .canvas) should be "skip"
    const preview2 = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(preview2.summary.skip).toBe(5);
    expect(preview2.summary.create).toBe(0);

    // 4. Add user-authored notes outside markers, then evolve schema
    const usersContent = fs.readFileSync(usersPath, "utf8");
    fs.writeFileSync(
      usersPath,
      `${usersContent}\nMy custom architecture note that must survive.\n`,
      "utf8",
    );

    mockedIntrospect.mockResolvedValue(makeAst("email"));

    const export2 = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(export2.written).toContain(`RelWave/${dbFolder}/Tables/users.md`);

    const updatedUsers = fs.readFileSync(usersPath, "utf8");
    expect(updatedUsers).toContain("| email | text |");
    expect(updatedUsers).toContain("My custom architecture note that must survive.");

    // 5. Manually edit inside generated block -> conflict detected
    const tampered = updatedUsers.replace("| email | text |", "| email | varchar(255) |");
    fs.writeFileSync(usersPath, tampered, "utf8");
    mockedIntrospect.mockResolvedValue(makeAst("username"));

    const previewConflict = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    const usersPreview = previewConflict.items.find((i) => i.relativePath === "Tables/users.md");
    expect(usersPreview?.action).toBe("conflict");

    const exportConflict = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(exportConflict.conflicts).toContain(`RelWave/${dbFolder}/Tables/users.md`);

    // 6. Overwrite conflicts explicitly
    const exportOverwrite = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      overwriteConflicts: true,
    });
    expect(exportOverwrite.conflicts).toHaveLength(0);
    expect(exportOverwrite.written).toContain(`RelWave/${dbFolder}/Tables/users.md`);

    const overwrittenUsers = fs.readFileSync(usersPath, "utf8");
    expect(overwrittenUsers).toContain("| username | text |");
    expect(overwrittenUsers).toContain("My custom architecture note that must survive.");

    // 7. getStatus works without calling introspectLiveCanonicalAST
    mockedIntrospect.mockClear();
    const status = await service.getStatus("db-1", vaultDir);
    expect(mockedIntrospect).not.toHaveBeenCalled();
    expect(status.vaultExists).toBe(true);
    expect(status.manifestExists).toBe(true);
    expect(status.trackedFiles).toBeGreaterThanOrEqual(5);
    expect(status.dialect).toBe("postgresql");
  });

  test("respects includeQueries=false and includeDiagrams=false", async () => {
    const preview = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });
    expect(preview.items.map((i) => i.relativePath)).toEqual(["Overview.md", "Tables/users.md"]);
  });

  test("tracks schemaDiff, generates migration runbooks, persists v2 snapshot, and preserves removed-table notes", async () => {
    const v1Ast: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
          views: [],
          tables: [
            ...makeAst().schemas[0].tables,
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
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
        },
      ],
    };

    mockedIntrospect.mockResolvedValue(v1Ast);
    await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const manifestPath = path.join(vaultDir, "RelWave", dbFolder, ".relwave-manifest.json");
    const v1Manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(v1Manifest.lastSchemaSnapshot).toEqual(v1Ast);

    // Add user-authored notes to orders.md before orders is dropped in v2
    const ordersPath = path.join(vaultDir, "RelWave", dbFolder, "Tables", "orders.md");
    const ordersContent = fs.readFileSync(ordersPath, "utf8");
    fs.writeFileSync(
      ordersPath,
      `${ordersContent}\nHistorical order ledger notes must never be auto-deleted.\n`,
      "utf8",
    );

    // Evolve schema to v2: drop orders, add email column on users, add sessions table
    const v2Ast: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          enums: [],
          views: [],
          tables: [
            ...makeAst("email").schemas[0].tables,
            {
              name: "sessions",
              type: "BASE TABLE",
              columns: [
                {
                  name: "session_id",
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
                  name: "token",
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
    mockedIntrospect.mockResolvedValue(v2Ast);

    // includeMigrations=false suppresses runbook generation while still surfacing diff & removedObjects
    const previewNoMig = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeMigrations: false,
    });
    expect(previewNoMig.schemaDiff?.total).toBeGreaterThan(0);
    expect(previewNoMig.removedObjects).toEqual(["table:public.orders"]);
    expect(previewNoMig.items.some((i) => i.relativePath.startsWith("Migrations/"))).toBe(false);

    // Default previewExport includes migration runbook
    const previewV2 = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });
    expect(previewV2.schemaDiff).toMatchObject({
      destructive: 1,
      added: 2,
      removed: 1,
    });
    expect(previewV2.removedObjects).toEqual(["table:public.orders"]);
    const migPreview = previewV2.items.find((i) => i.relativePath.startsWith("Migrations/"));
    expect(migPreview).toBeDefined();
    expect(migPreview?.relativePath).toMatch(/^Migrations\/.*-schema-diff\.md$/);

    // runExport writes migration runbook, updates Overview.md, persists v2 snapshot, and preserves orders.md
    const exportV2 = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });
    expect(exportV2.schemaDiff?.total).toBeGreaterThan(0);
    expect(exportV2.removedObjects).toEqual(["table:public.orders"]);
    const migWritten = exportV2.written.find((p) => p.includes("/Migrations/"));
    expect(migWritten).toBeDefined();

    const overviewContent = fs.readFileSync(
      path.join(vaultDir, "RelWave", dbFolder, "Overview.md"),
      "utf8",
    );
    expect(overviewContent).toContain("## Migration Runbooks");
    expect(overviewContent).toContain("[[Migrations/");

    expect(fs.existsSync(ordersPath)).toBe(true);
    expect(fs.readFileSync(ordersPath, "utf8")).toContain(
      "Historical order ledger notes must never be auto-deleted.",
    );

    const v2Manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(v2Manifest.lastSchemaSnapshot).toEqual(v2Ast);
  });

  test("includeDiagnostics and includeAiDocs generate notes, link them in Overview.md, and surface non-fatal warnings when AI is unconfigured", async () => {
    mockedIntrospect.mockResolvedValue(makeAst());
    mockDbService.withConnection = jest.fn(async (_dbId: string, op: any) =>
      op({ fake: true }, { id: "db-1" }, "postgres"),
    );
    mockedCollectIndexHealth.mockResolvedValue({
      dialect: "postgres",
      indexes: [],
      unusedIndexes: [
        {
          schema: "public",
          tableOrCollection: "users",
          indexName: "idx_users_unused",
          columns: ["id"],
          isUnique: false,
          isPrimary: false,
          scans: 0,
          sizeBytes: 4096,
          status: "unused",
        },
      ],
      duplicateIndexes: [],
      summary: {
        total: 2,
        unusedCount: 1,
        duplicateCount: 0,
        totalSizeBytes: 8192,
      },
    });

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
        generateText: jest.fn(async () => "## Domain Overview\n\nSummarizes [[users]]."),
      })),
    };

    const serviceWithAi = new ObsidianExportService({
      dbService: mockDbService,
      queryExecutor: mockQueryExecutor,
      mongoRelationshipEngine: mockMongoEngine,
      projectStore: {
        getProjectByDatabaseId: jest.fn(async () => null),
        getQueries: jest.fn(async () => null),
        getERDiagram: jest.fn(async () => null),
      },
      aiService: mockAiService,
      aiSettings: { defaultProvider: "openai", openaiApiKey: "sk-test" },
    });

    const preview = await serviceWithAi.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeDiagnostics: true,
      includeAiDocs: true,
    });

    expect(preview.warnings).toBeUndefined();
    expect(preview.items.some((i) => i.relativePath === "Diagnostics/index-health.md")).toBe(true);
    expect(preview.items.some((i) => i.relativePath === "Diagnostics/ai-schema-summary.md")).toBe(
      true,
    );

    const exported = await serviceWithAi.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeDiagnostics: true,
      includeAiDocs: true,
      approvedAiMarkdown: preview.aiDraftMarkdown,
    });

    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    expect(exported.warnings).toBeUndefined();
    expect(exported.written).toContain(`RelWave/${dbFolder}/Diagnostics/index-health.md`);
    expect(exported.written).toContain(`RelWave/${dbFolder}/Diagnostics/ai-schema-summary.md`);

    const overview = fs.readFileSync(
      path.join(vaultDir, "RelWave", dbFolder, "Overview.md"),
      "utf8",
    );
    expect(overview).toContain("## Diagnostics & AI Documentation");
    expect(overview).toContain("[[Diagnostics/index-health|Index Health]]");
    expect(overview).toContain("[[Diagnostics/ai-schema-summary|AI Schema Summary]]");

    // Graceful unconfigured-AI fallback returns warning without failing export
    const unconfiguredService = new ObsidianExportService({
      dbService: mockDbService,
      queryExecutor: mockQueryExecutor,
      mongoRelationshipEngine: mockMongoEngine,
      projectStore: {
        getProjectByDatabaseId: jest.fn(async () => null),
        getQueries: jest.fn(async () => null),
        getERDiagram: jest.fn(async () => null),
      },
      aiService: {
        resolveProvider: jest.fn(() => {
          throw new AIError("MISSING_API_KEY", "openai", "OpenAI API key is not configured.");
        }),
      },
      aiSettings: { defaultProvider: "openai" },
    });

    const warnPreview = await unconfiguredService.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeAiDocs: true,
    });
    expect(warnPreview.warnings).toEqual([
      "AI schema summary skipped: OpenAI API key is not configured.",
    ]);
    expect(
      warnPreview.items.some((i) => i.relativePath === "Diagnostics/ai-schema-summary.md"),
    ).toBe(false);

    const warnExport = await unconfiguredService.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeAiDocs: true,
    });
    expect(warnExport.warnings).toBeUndefined();
    expect(warnExport.written).not.toContain(
      `RelWave/${buildDbExportFolderName("db-1", "App DB")}/Diagnostics/ai-schema-summary.md`,
    );
  });

  test("rejects mismatched manifest.dbId when export directory already belongs to another database", async () => {
    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const exportDir = path.join(vaultDir, "RelWave", dbFolder);
    fs.mkdirSync(exportDir, { recursive: true });
    fs.writeFileSync(
      path.join(exportDir, ".relwave-manifest.json"),
      JSON.stringify({
        version: 1,
        dbId: "other-db-999",
        dbName: "App DB",
        dialect: "postgresql",
        lastExportedAt: "2026-01-01T00:00:00.000Z",
        entries: {},
      }),
      "utf8",
    );

    await expect(service.previewExport({ dbId: "db-1", vaultPath: vaultDir })).rejects.toThrow(
      /belongs to a different database/i,
    );
    await expect(service.runExport({ dbId: "db-1", vaultPath: vaultDir })).rejects.toThrow(
      /belongs to a different database/i,
    );
  });

  test("treats existing files without a manifest baseline as conflicts for both markdown notes and canvas files", async () => {
    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const exportDir = path.join(vaultDir, "RelWave", dbFolder);
    fs.mkdirSync(path.join(exportDir, "Tables"), { recursive: true });
    fs.mkdirSync(path.join(exportDir, "Diagrams"), { recursive: true });

    // Pre-existing marked markdown note with different generated content and no manifest
    const staleUsers = buildNoteContent({
      frontmatter: {
        type: "relwave-table",
        "relwave-db-id": "db-1",
        "relwave-object-id": "public.users",
        schema: "public",
        engine: "PostgreSQL",
        "managed-by": "RelWave",
      },
      title: "users",
      generatedBody: "## Columns\n\n| legacy_col | int |",
    });
    fs.writeFileSync(path.join(exportDir, "Tables", "users.md"), staleUsers.content, "utf8");
    fs.writeFileSync(
      path.join(exportDir, "Diagrams", "schema.canvas"),
      JSON.stringify({ nodes: [{ id: "custom-user-node" }], edges: [] }),
      "utf8",
    );

    const preview = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: true,
    });

    const usersItem = preview.items.find((i) => i.relativePath === "Tables/users.md");
    const canvasItem = preview.items.find((i) => i.relativePath === "Diagrams/schema.canvas");
    expect(usersItem?.action).toBe("conflict");
    expect(usersItem?.reason).toMatch(/manifest baseline/i);
    expect(canvasItem?.action).toBe("conflict");
    expect(canvasItem?.reason).toMatch(/manifest baseline/i);

    const exported = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: true,
    });
    expect(exported.conflicts).toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(exported.conflicts).toContain(`RelWave/${dbFolder}/Diagrams/schema.canvas`);

    // Explicit overwriteConflicts=true resolves both
    const overwritten = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: true,
      overwriteConflicts: true,
    });
    expect(overwritten.conflicts).toHaveLength(0);
    expect(overwritten.written).toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(overwritten.written).toContain(`RelWave/${dbFolder}/Diagrams/schema.canvas`);
  });

  test("detects concurrent disk edits between preparePlan and runExport without clobbering", async () => {
    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    const usersPath = path.join(vaultDir, "RelWave", dbFolder, "Tables", "users.md");
    mockedIntrospect.mockResolvedValue(makeAst("email"));

    // Simulate a concurrent edit happening after preparePlan reads users.md but before runExport writes it
    const originalPreparePlan = (service as any).preparePlan.bind(service);
    jest.spyOn(service as any, "preparePlan").mockImplementationOnce(async (opts: any) => {
      const plan = await originalPreparePlan(opts);
      const current = fs.readFileSync(usersPath, "utf8");
      fs.writeFileSync(usersPath, `${current}\nConcurrent user edit!\n`, "utf8");
      return plan;
    });

    const exported = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    expect(exported.conflicts).toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(exported.written).not.toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(fs.readFileSync(usersPath, "utf8")).toContain("Concurrent user edit!");
  });

  test("supports AI draft preview (aiDraftMarkdown) and writing reviewed approvedAiMarkdown without regenerating", async () => {
    const generateTextMock = jest.fn(async () => "## Domain Overview\n\nInitial AI draft.");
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
        generateText: generateTextMock,
      })),
    };

    const serviceWithAi = new ObsidianExportService({
      dbService: mockDbService,
      queryExecutor: mockQueryExecutor,
      mongoRelationshipEngine: mockMongoEngine,
      projectStore: {
        getProjectByDatabaseId: jest.fn(async () => null),
        getQueries: jest.fn(async () => null),
        getERDiagram: jest.fn(async () => null),
      },
      aiService: mockAiService,
      aiSettings: { defaultProvider: "openai", openaiApiKey: "sk-test" },
    });

    const preview = await serviceWithAi.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeAiDocs: true,
    });
    expect(preview.aiDraftMarkdown).toBe("## Domain Overview\n\nInitial AI draft.");
    expect(generateTextMock).toHaveBeenCalledTimes(1);

    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const exported = await serviceWithAi.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeAiDocs: true,
      approvedAiMarkdown: "## Domain Overview\n\nHuman-reviewed and approved summary.",
    });

    // Must not call generateText again when approvedAiMarkdown is provided
    expect(generateTextMock).toHaveBeenCalledTimes(1);
    const aiPath = path.join(vaultDir, "RelWave", dbFolder, "Diagnostics", "ai-schema-summary.md");
    const writtenContent = fs.readFileSync(aiPath, "utf8");
    expect(writtenContent).toContain("Human-reviewed and approved summary.");
    expect(writtenContent).not.toContain("Initial AI draft.");
    expect(exported.written).toContain(`RelWave/${dbFolder}/Diagnostics/ai-schema-summary.md`);
  });

  test("runExport never generates unreviewed AI text when approvedAiMarkdown is omitted or empty", async () => {
    const generateTextMock = jest.fn(async () => "## Domain Overview\n\nUnreviewed AI draft.");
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
        generateText: generateTextMock,
      })),
    };

    const serviceWithAi = new ObsidianExportService({
      dbService: mockDbService,
      queryExecutor: mockQueryExecutor,
      mongoRelationshipEngine: mockMongoEngine,
      projectStore: {
        getProjectByDatabaseId: jest.fn(async () => null),
        getQueries: jest.fn(async () => null),
        getERDiagram: jest.fn(async () => null),
      },
      aiService: mockAiService,
      aiSettings: { defaultProvider: "openai", openaiApiKey: "sk-test" },
    });

    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const aiPath = path.join(vaultDir, "RelWave", dbFolder, "Diagnostics", "ai-schema-summary.md");

    const exportedOmitted = await serviceWithAi.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeAiDocs: true,
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(fs.existsSync(aiPath)).toBe(false);
    expect(exportedOmitted.written).not.toContain(
      `RelWave/${dbFolder}/Diagnostics/ai-schema-summary.md`,
    );

    const exportedWhitespace = await serviceWithAi.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeAiDocs: true,
      approvedAiMarkdown: "   \n  ",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(fs.existsSync(aiPath)).toBe(false);
    expect(exportedWhitespace.written).not.toContain(
      `RelWave/${dbFolder}/Diagnostics/ai-schema-summary.md`,
    );
  });

  test("does not reuse a manifest baseline when an entry at the same path has a different objectId", async () => {
    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const exportDir = path.join(vaultDir, "RelWave", dbFolder);

    // Initial export creates Tables/users.md with objectId "table:public.users"
    await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    // Now simulate a different object ("table:auth.users") mapping to the same relativePath
    mockedIntrospect.mockResolvedValue({
      dialect: "postgresql",
      schemas: [
        {
          name: "auth",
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
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
        },
      ],
    });

    const preview = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    const usersItem = preview.items.find((i) => i.relativePath === "Tables/users.md");
    expect(usersItem?.action).toBe("conflict");
    expect(usersItem?.reason).toMatch(/manifest baseline/i);

    const exported = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });
    expect(exported.conflicts).toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(fs.existsSync(path.join(exportDir, "Tables", "users.md"))).toBe(true);
  });

  test("refreshes manifest baseline cleanly when disk already has identical planned content during runExport", async () => {
    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    const usersPath = path.join(vaultDir, "RelWave", dbFolder, "Tables", "users.md");
    const manifestPath = path.join(vaultDir, "RelWave", dbFolder, ".relwave-manifest.json");
    mockedIntrospect.mockResolvedValue(makeAst("email"));

    // Simulate an interrupted prior run: preparePlan sees old users.md, then disk already has the new planned content
    const originalPreparePlan = (service as any).preparePlan.bind(service);
    jest
      .spyOn(service as any, "preparePlan")
      .mockImplementationOnce(async (opts: any, mode: any) => {
        const plan = await originalPreparePlan(opts, mode);
        const usersPlanned = plan.planned.find((p: any) => p.relativePath === "Tables/users.md");
        expect(usersPlanned?.contentToWrite).toBeDefined();
        fs.writeFileSync(usersPath, usersPlanned.contentToWrite, "utf8");
        return plan;
      });

    const exported = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });

    expect(exported.conflicts).not.toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(exported.skipped).toContain(`RelWave/${dbFolder}/Tables/users.md`);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const secondRun = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });
    expect(secondRun.conflicts).toHaveLength(0);
    expect(secondRun.skipped).toContain(`RelWave/${dbFolder}/Tables/users.md`);
    expect(manifest.entries["Tables/users.md"].generatedHash).toBeDefined();
  });

  test("keeps existing public.users at Tables/users.md when analytics.users is added in a second export", async () => {
    const dbFolder = buildDbExportFolderName("db-1", "App DB");
    const exportDir = path.join(vaultDir, "RelWave", dbFolder);
    const publicUsersPath = path.join(exportDir, "Tables", "users.md");

    // 1. Initial single-schema export places public.users at Tables/users.md
    await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
    });
    expect(fs.existsSync(publicUsersPath)).toBe(true);

    // Add personal notes to public.users
    const initialContent = fs.readFileSync(publicUsersPath, "utf8");
    fs.writeFileSync(
      publicUsersPath,
      `${initialContent}\nCritical public.users personal note.\n`,
      "utf8",
    );

    // 2. Second export adds a second schema (analytics) with its own users table
    mockedIntrospect.mockResolvedValue({
      dialect: "postgresql",
      schemas: [
        ...makeAst().schemas!,
        {
          name: "analytics",
          enums: [],
          views: [],
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "user_id",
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
            },
          ],
        },
      ],
    });

    const secondExport = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      includeQueries: false,
      includeDiagrams: false,
      includeMigrations: false,
    });

    const analyticsUsersPath = path.join(exportDir, "Tables", "analytics.users.md");
    expect(fs.existsSync(publicUsersPath)).toBe(true);
    expect(fs.existsSync(analyticsUsersPath)).toBe(true);
    expect(fs.existsSync(path.join(exportDir, "Tables", "public.users.md"))).toBe(false);

    expect(fs.readFileSync(publicUsersPath, "utf8")).toContain(
      "Critical public.users personal note.",
    );
    expect(fs.readFileSync(analyticsUsersPath, "utf8")).toContain("| user_id | uuid |");
    expect(secondExport.written).toContain(`RelWave/${dbFolder}/Tables/analytics.users.md`);
  });
});
