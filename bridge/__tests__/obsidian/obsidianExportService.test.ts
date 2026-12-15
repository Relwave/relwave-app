import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { ObsidianExportService } from "../../src/services/obsidian/obsidianExportService";
import type { CanonicalSchemaAST } from "../../src/types/schemaDiff";

jest.mock("../../src/services/liveSchemaIntrospector", () => ({
  introspectLiveCanonicalAST: jest.fn(),
}));

import { introspectLiveCanonicalAST } from "../../src/services/liveSchemaIntrospector";

const mockedIntrospect = introspectLiveCanonicalAST as jest.MockedFunction<
  typeof introspectLiveCanonicalAST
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

    const usersPath = path.join(vaultDir, "RelWave", "App-DB", "Tables", "users.md");
    const overviewPath = path.join(vaultDir, "RelWave", "App-DB", "Overview.md");
    const queryPath = path.join(vaultDir, "RelWave", "App-DB", "Queries", "All-Users.md");
    const mermaidPath = path.join(vaultDir, "RelWave", "App-DB", "Diagrams", "schema-mermaid.md");
    const canvasPath = path.join(vaultDir, "RelWave", "App-DB", "Diagrams", "schema.canvas");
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
    expect(export2.written).toContain("RelWave/App-DB/Tables/users.md");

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
    expect(exportConflict.conflicts).toContain("RelWave/App-DB/Tables/users.md");

    // 6. Overwrite conflicts explicitly
    const exportOverwrite = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
      overwriteConflicts: true,
    });
    expect(exportOverwrite.conflicts).toHaveLength(0);
    expect(exportOverwrite.written).toContain("RelWave/App-DB/Tables/users.md");

    const overwrittenUsers = fs.readFileSync(usersPath, "utf8");
    expect(overwrittenUsers).toContain("| username | text |");
    expect(overwrittenUsers).toContain("My custom architecture note that must survive.");

    // 7. getStatus works without calling introspectLiveCanonicalAST
    mockedIntrospect.mockClear();
    const status = await service.getStatus("db-1", vaultDir);
    expect(mockedIntrospect).not.toHaveBeenCalled();
    expect(status.vaultExists).toBe(true);
    expect(status.manifestExists).toBe(true);
    expect(status.trackedFiles).toBe(5);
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
});
