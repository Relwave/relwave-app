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

    service = new ObsidianExportService({
      dbService: mockDbService,
      queryExecutor: mockQueryExecutor,
      mongoRelationshipEngine: mockMongoEngine,
    });

    mockedIntrospect.mockReset();
    mockedIntrospect.mockResolvedValue(makeAst());
  });

  afterEach(() => {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  });

  test("previewExport -> runExport -> idempotent skip -> user note preservation -> conflict handling", async () => {
    // 1. Initial preview: all files should be "create"
    const preview1 = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(preview1.summary).toEqual({
      create: 2,
      update: 0,
      skip: 0,
      conflict: 0,
      total: 2,
    });

    // 2. Run initial export
    const export1 = await service.runExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(export1.written).toHaveLength(2);
    expect(export1.conflicts).toHaveLength(0);

    const usersPath = path.join(vaultDir, "RelWave", "App-DB", "Tables", "users.md");
    const overviewPath = path.join(vaultDir, "RelWave", "App-DB", "Overview.md");
    expect(fs.existsSync(usersPath)).toBe(true);
    expect(fs.existsSync(overviewPath)).toBe(true);

    // Ensure no credentials leaked
    const overviewContent = fs.readFileSync(overviewPath, "utf8");
    expect(overviewContent).not.toContain("secret.internal");
    expect(overviewContent).not.toContain("admin");

    // 3. Idempotent re-preview: all files should be "skip"
    const preview2 = await service.previewExport({
      dbId: "db-1",
      vaultPath: vaultDir,
    });
    expect(preview2.summary.skip).toBe(2);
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
    expect(status.trackedFiles).toBe(2);
    expect(status.dialect).toBe("postgresql");
  });
});
