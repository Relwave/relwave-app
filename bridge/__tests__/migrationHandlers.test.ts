import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import crypto from "crypto";
import fs from "fs";
import path from "path";

jest.mock("../src/utils/config", () => {
  const original = jest.requireActual("../src/utils/config") as any;
  const _path = require("path");
  const _os = require("os");
  const baseDir = _path.join(
    _os.tmpdir(),
    `migration-handlers-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const testProjects = _path.join(baseDir, "projects");
  return {
    ...original,
    CONFIG_FOLDER: baseDir,
    PROJECTS_FOLDER: testProjects,
    PROJECTS_INDEX_FILE: _path.join(testProjects, "index.json"),
    getProjectDir: (id: string) => _path.join(testProjects, id),
  };
});

const mockGetDB = jest.fn<() => Promise<any>>();
jest.mock("../src/services/dbStore", () => ({
  dbStoreInstance: {
    getDB: mockGetDB,
  },
  DBMeta: {},
}));

const mockIntrospectLiveCanonicalAST = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock("../src/services/liveSchemaIntrospector", () => ({
  introspectLiveCanonicalAST: (...args: any[]) => mockIntrospectLiveCanonicalAST(...args),
}));

const mockGetConnector = jest.fn<(...args: any[]) => any>();
jest.mock("../src/services/connectorRegistry", () => ({
  getConnector: (...args: any[]) => mockGetConnector(...args),
}));

import { CONFIG_FOLDER, PROJECTS_FOLDER, PROJECTS_INDEX_FILE } from "../src/utils/config";
import { ProjectStore, projectStoreInstance } from "../src/services/projectStore";
import { MigrationHandlers } from "../src/handlers/migrationHandlers";
import type { CanonicalSchemaAST } from "../src/types/schemaDiff";

function createMockRpc() {
  const responses: Array<{ id: number | string; payload: any }> = [];
  const errors: Array<{ id: number | string; err: any }> = [];
  const notifications: Array<{ method: string; params: any }> = [];
  return {
    responses,
    errors,
    notifications,
    rpc: {
      sendResponse: jest.fn((id: number | string, payload: any) => {
        responses.push({ id, payload });
      }),
      sendError: jest.fn((id: number | string, err: any) => {
        errors.push({ id, err });
      }),
      sendNotification: jest.fn((method: string, params: any) => {
        notifications.push({ method, params });
      }),
    } as any,
  };
}

const silentLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as any;

describe("MigrationHandlers & ProjectStore fixes", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    if (fs.existsSync(CONFIG_FOLDER)) {
      fs.rmSync(CONFIG_FOLDER, { recursive: true, force: true });
    }
    fs.mkdirSync(PROJECTS_FOLDER, { recursive: true });
    // Reset singleton internal sourcePathCache if needed by clearing index
    (projectStoreInstance as any).sourcePathCache.clear();
    (projectStoreInstance as any).cacheLoaded = false;
  });

  afterEach(() => {
    if (fs.existsSync(CONFIG_FOLDER)) {
      fs.rmSync(CONFIG_FOLDER, { recursive: true, force: true });
    }
  });

  test("Inline 2b: ProjectStore.saveSchema stores non-SQLite dialects and repairs stale dialect on same-content return", async () => {
    mockGetDB.mockResolvedValue({ id: "db-duck", type: "duckdb" });
    const store = new ProjectStore(PROJECTS_FOLDER, PROJECTS_INDEX_FILE);
    const project = await store.createProject({
      databaseId: "db-duck",
      name: "DuckProject",
    });

    const schemas = [
      {
        name: "main",
        tables: [
          {
            name: "metrics",
            type: "BASE TABLE",
            columns: [
              {
                name: "id",
                type: "integer",
                nullable: false,
                isPrimaryKey: true,
                isForeignKey: false,
                defaultValue: null,
                isUnique: false,
                isSerial: false,
                ordinalPosition: 1,
              },
            ],
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
        ],
        enums: [],
        views: [],
      },
    ];

    // Saving without explicit dialect derives "duckdb" from project engine instead of "sqlite"
    const saved = await store.saveSchema(project.id, schemas, "hash-1");
    expect(saved.dialect).toBe("duckdb");

    // Simulate an existing snapshot with a stale "sqlite" dialect label
    const schemaPath = path.join(PROJECTS_FOLDER, project.id, "schema", "schema.json");
    const staleFile = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    staleFile.dialect = "sqlite";
    fs.writeFileSync(schemaPath, JSON.stringify(staleFile, null, 2), "utf8");

    // Same-content saveSchema repairs the stale dialect while preserving cachedAt
    const repaired = await store.saveSchema(project.id, schemas, "hash-1", "duckdb");
    expect(repaired.dialect).toBe("duckdb");
    expect(repaired.cachedAt).toBe(staleFile.cachedAt);
    const onDisk = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    expect(onDisk.dialect).toBe("duckdb");
  });

  test("Inline 2b: resolveSchemaDiff repairs stale sqlite dialect on DuckDB snapshot in live-vs-snapshot mode", async () => {
    mockGetDB.mockResolvedValue({ id: "db-duck", type: "duckdb" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-duck",
      name: "DuckLiveDiff",
    });

    const schemas = [
      {
        name: "main",
        tables: [
          {
            name: "metrics",
            type: "BASE TABLE",
            columns: [
              {
                name: "id",
                type: "integer",
                nullable: false,
                isPrimaryKey: true,
                isForeignKey: false,
                defaultValue: null,
                isUnique: false,
                isSerial: false,
                ordinalPosition: 1,
              },
            ],
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
        ],
        enums: [],
        views: [],
      },
    ];
    await projectStoreInstance.saveSchema(project.id, schemas, "h1", "duckdb");
    // Force stale "sqlite" label onto disk
    const schemaPath = path.join(PROJECTS_FOLDER, project.id, "schema", "schema.json");
    const raw = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    raw.dialect = "sqlite";
    fs.writeFileSync(schemaPath, JSON.stringify(raw, null, 2), "utf8");

    const liveAst: CanonicalSchemaAST = {
      dialect: "duckdb",
      schemas: [
        {
          name: "main",
          tables: [
            {
              name: "metrics",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                  comment: null,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
              comment: null,
            },
          ],
          enums: [],
          views: [],
        },
      ],
    };
    mockIntrospectLiveCanonicalAST.mockResolvedValue(liveAst);

    const { rpc, responses, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, {} as any, {} as any);
    await handlers.handleDiffSchema({ projectId: project.id, mode: "live-vs-snapshot" }, 1);

    expect(errors).toEqual([]);
    expect(responses[0].payload.ok).toBe(true);
    expect(responses[0].payload.data.dialect).toBe("duckdb");
    expect(responses[0].payload.data.hasChanges).toBe(false);
    const repairedOnDisk = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    expect(repairedOnDisk.dialect).toBe("duckdb");
  });

  test("Inline 2a: incomplete legacy snapshot omitting views does not emit false VIEW_ADDED, and applyMigration saves views", async () => {
    mockGetDB.mockResolvedValue({ id: "db-pg", type: "postgresql" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-pg",
      name: "PgViews",
    });

    // Older snapshot saved without `views` key on schema
    await projectStoreInstance.saveSchema(
      project.id,
      [
        {
          name: "public",
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
          enums: [],
        },
      ],
      "h-old",
      "postgresql",
    );

    const liveAstWithView: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                  comment: null,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
              comment: null,
            },
          ],
          enums: [],
          views: [{ name: "active_users", definition: "SELECT id FROM public.users" }],
        },
      ],
    };
    mockIntrospectLiveCanonicalAST.mockResolvedValue(liveAstWithView);

    const { rpc, responses, errors } = createMockRpc();
    const dbService = {
      getDatabaseConnection: jest.fn(async () => ({ conn: {}, dbType: "postgresql" })),
      withConnection: jest.fn(),
    } as any;
    const handlers = new MigrationHandlers(rpc, silentLogger, dbService, {} as any);

    await handlers.handleDiffSchema({ projectId: project.id, mode: "live-vs-snapshot" }, 1);
    expect(errors).toEqual([]);
    expect(responses[0].payload.data.items).toEqual([]);
    expect(responses[0].payload.data.hasChanges).toBe(false);
    expect(responses[0].payload.data.coverageWarnings?.length).toBeGreaterThan(0);

    // Apply a migration and verify refreshed snapshot persists `views`
    const migrationsDir = await projectStoreInstance.resolveProjectMigrationsDir(project.id);
    fs.writeFileSync(
      path.join(migrationsDir, "20261128120000_init.sql"),
      "-- +up\nSELECT 1;\n-- +down\nSELECT 1;\n",
      "utf8",
    );
    mockGetConnector.mockReturnValue({
      applyMigration: jest.fn(async () => true),
      listAppliedMigrations: jest.fn(async () => [{ version: "20261128120000" }]),
    });

    await handlers.handleApplyMigration({ dbId: "db-pg", version: "20261128120000" }, 2);
    const updatedSchema = await projectStoreInstance.getSchema(project.id);
    expect(updatedSchema?.schemas[0].views).toEqual([
      { name: "active_users", definition: "SELECT id FROM public.users" },
    ]);
  });

  test("Inline 3: handleGenerateFromDiff rejects save when expectedContentHash mismatches live regeneration", async () => {
    mockGetDB.mockResolvedValue({ id: "db-pg-hash", type: "postgresql" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-pg-hash",
      name: "HashCheck",
    });

    await projectStoreInstance.saveSchema(
      project.id,
      [
        {
          name: "public",
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
          enums: [],
          views: [],
        },
      ],
      "h1",
      "postgresql",
    );

    const previewLiveAst: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "integer",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
                {
                  name: "email",
                  type: "text",
                  nullable: true,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 2,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
          enums: [],
          views: [],
        },
      ],
    };
    mockIntrospectLiveCanonicalAST.mockResolvedValueOnce(previewLiveAst);

    const { rpc, responses, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, {} as any, {} as any);

    await handlers.handleGenerateFromDiff(
      {
        projectId: project.id,
        name: "add_email",
        version: "20261128120000",
        save: false,
      },
      1,
    );
    expect(errors).toEqual([]);
    const previewContent: string = responses[0].payload.data.content;
    const expectedContentHash = crypto
      .createHash("sha256")
      .update(previewContent.replace(/\r\n/g, "\n"))
      .digest("hex");

    // Simulate live DB changing (non-destructive addition of another column) before Save
    const driftedLiveAst: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [
            {
              ...previewLiveAst.schemas[0].tables[0],
              columns: [
                ...previewLiveAst.schemas[0].tables[0].columns,
                {
                  name: "bio",
                  type: "text",
                  nullable: true,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 3,
                },
              ],
            },
          ],
          enums: [],
          views: [],
        },
      ],
    };
    mockIntrospectLiveCanonicalAST.mockResolvedValueOnce(driftedLiveAst);

    await handlers.handleGenerateFromDiff(
      {
        projectId: project.id,
        name: "add_email",
        version: "20261128120000",
        save: true,
        expectedContentHash,
      },
      2,
    );

    expect(errors).toHaveLength(1);
    expect(errors[0].err.code).toBe("STALE_PREVIEW_ERROR");

    const migrationsDir = await projectStoreInstance.resolveProjectMigrationsDir(project.id);
    expect(fs.readdirSync(migrationsDir)).toEqual([]);

    // Matching hash saves successfully
    mockIntrospectLiveCanonicalAST.mockResolvedValueOnce(previewLiveAst);
    await handlers.handleGenerateFromDiff(
      {
        projectId: project.id,
        name: "add_email",
        version: "20261128120000",
        save: true,
        expectedContentHash,
      },
      3,
    );
    expect(responses).toHaveLength(2);
    expect(fs.readdirSync(migrationsDir)).toEqual(["20261128120000_add_email.sql"]);
  });

  test("Inline 4 & 5: saves target requesting project's migrations dir and create files exclusively without overwriting on collision", async () => {
    mockGetDB.mockResolvedValue({ id: "shared-db", type: "postgresql" });
    const projectA = await projectStoreInstance.createProject({
      databaseId: "shared-db",
      name: "ProjectA",
    });
    const projectB = await projectStoreInstance.createProject({
      databaseId: "shared-db",
      name: "ProjectB",
    });

    const { rpc, responses, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, {} as any, {} as any);

    // Save two index scaffolds with the exact same version & name into ProjectB
    await handlers.handleScaffoldIndexMigration(
      {
        projectId: projectB.id,
        name: "idx_copilot",
        version: "20261128120000",
        save: true,
        createIndexes: [
          {
            schema: "public",
            tableOrCollection: "users",
            indexName: "idx_users_email",
            columns: ["email"],
          },
        ],
      },
      1,
    );
    await handlers.handleScaffoldIndexMigration(
      {
        projectId: projectB.id,
        name: "idx_copilot",
        version: "20261128120000",
        save: true,
        createIndexes: [
          {
            schema: "public",
            tableOrCollection: "users",
            indexName: "idx_users_name",
            columns: ["name"],
          },
        ],
      },
      2,
    );

    expect(errors).toEqual([]);
    const dirA = await projectStoreInstance.resolveProjectMigrationsDir(projectA.id);
    const dirB = await projectStoreInstance.resolveProjectMigrationsDir(projectB.id);

    // ProjectA's migrations directory was untouched
    expect(fs.readdirSync(dirA)).toEqual([]);

    // ProjectB has both files with distinct incremented versions and intact original content
    const filesB = fs.readdirSync(dirB).sort();
    expect(filesB).toEqual(["20261128120000_idx_copilot.sql", "20261128120001_idx_copilot.sql"]);
    expect(fs.readFileSync(path.join(dirB, filesB[0]), "utf8")).toContain("idx_users_email");
    expect(fs.readFileSync(path.join(dirB, filesB[1]), "utf8")).toContain("idx_users_name");
    expect(responses[1].payload.data.version).toBe("20261128120001");
  });

  test("V3 Inline 2: explicit views: [] preserves VIEW_ADDED, while omitted views surfaces coverageWarnings in diff and preview", async () => {
    mockGetDB.mockResolvedValue({ id: "db-pg-views2", type: "postgresql" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-pg-views2",
      name: "ViewsCoverage",
    });

    const baseTable = {
      name: "users",
      type: "BASE TABLE",
      columns: [
        {
          name: "id",
          type: "integer",
          nullable: false,
          isPrimaryKey: true,
          isForeignKey: false,
          defaultValue: null,
          isUnique: false,
          isSerial: false,
          ordinalPosition: 1,
          comment: null,
        },
      ],
      indexes: [],
      foreignKeys: [],
      checks: [],
    };

    const liveAstWithView: CanonicalSchemaAST = {
      dialect: "postgresql",
      schemas: [
        {
          name: "public",
          tables: [{ ...baseTable, comment: null }],
          enums: [],
          views: [{ name: "active_users", definition: "SELECT id FROM public.users" }],
        },
      ],
    };
    mockIntrospectLiveCanonicalAST.mockResolvedValue(liveAstWithView);

    // 1. Legacy snapshot without `views` omits VIEW_ADDED and adds coverageWarnings in both diff & preview
    await projectStoreInstance.saveSchema(
      project.id,
      [{ name: "public", tables: [baseTable], enums: [] }],
      "h-legacy",
      "postgresql",
    );

    const { rpc, responses, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, {} as any, {} as any);
    await handlers.handleGenerateFromDiff(
      { projectId: project.id, mode: "live-vs-snapshot", save: false },
      1,
    );
    expect(errors).toEqual([]);
    expect(responses[0].payload.data.diff.hasChanges).toBe(false);
    expect(responses[0].payload.data.diff.coverageWarnings?.length).toBeGreaterThan(0);
    expect(responses[0].payload.data.warnings.length).toBeGreaterThan(0);

    // 2. Snapshot with explicit `views: []` preserves confirmed VIEW_ADDED and has no coverageWarnings
    await projectStoreInstance.saveSchema(
      project.id,
      [{ name: "public", tables: [baseTable], enums: [], views: [] }],
      "h-modern",
      "postgresql",
    );
    await handlers.handleGenerateFromDiff(
      { projectId: project.id, mode: "live-vs-snapshot", save: false },
      2,
    );
    expect(errors).toEqual([]);
    expect(responses[1].payload.data.diff.hasChanges).toBe(true);
    expect(responses[1].payload.data.diff.items.map((i: any) => i.type)).toEqual(["VIEW_ADDED"]);
    expect(responses[1].payload.data.diff.coverageWarnings).toBeUndefined();
  });

  test("V3 Inline 3: refreshProjectSchemaSnapshot returns new hash only after saveSchema succeeds and survives notification errors", async () => {
    mockGetDB.mockResolvedValue({ id: "db-hash-fallback", type: "postgresql" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-hash-fallback",
      name: "RefreshHash",
    });
    await projectStoreInstance.saveSchema(project.id, [], "stored-hash-fallback", "postgresql");

    const migrationsDir = await projectStoreInstance.resolveProjectMigrationsDir(project.id);
    fs.writeFileSync(
      path.join(migrationsDir, "20261129100000_init.sql"),
      "-- +up\nSELECT 1;\n-- +down\nSELECT 1;\n",
      "utf8",
    );

    mockGetConnector.mockReturnValue({
      applyMigration: jest.fn(async () => true),
      listAppliedMigrations: jest.fn(async () => [{ version: "20261129100000" }]),
    });
    mockIntrospectLiveCanonicalAST.mockResolvedValue({
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    });

    const dbService = {
      getDatabaseConnection: jest.fn(async () => ({ conn: {}, dbType: "postgresql" })),
      withConnection: jest.fn(),
    } as any;
    const { rpc, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, dbService, {} as any);

    // 1. saveSchema rejects -> lock must receive stored-hash-fallback, not computed unsaved hash
    const saveSpy = jest
      .spyOn(projectStoreInstance, "saveSchema")
      .mockRejectedValueOnce(new Error("disk full"));
    await handlers.handleApplyMigration(
      { dbId: "db-hash-fallback", projectId: project.id, version: "20261129100000" },
      1,
    );
    expect(errors).toEqual([]);
    const lockAfterSaveFail = JSON.parse(
      fs.readFileSync(path.join(migrationsDir, "migration.lock.json"), "utf8"),
    );
    expect(lockAfterSaveFail.schemaHash).toBe("stored-hash-fallback");
    saveSpy.mockRestore();

    // 2. saveSchema succeeds, sendNotification throws -> lock must still receive the newly saved hash
    (rpc.sendNotification as jest.Mock).mockImplementationOnce(() => {
      throw new Error("notification pipe closed");
    });
    await handlers.handleApplyMigration(
      { dbId: "db-hash-fallback", projectId: project.id, version: "20261129100000" },
      2,
    );
    const lockAfterNotifyFail = JSON.parse(
      fs.readFileSync(path.join(migrationsDir, "migration.lock.json"), "utf8"),
    );
    const expectedNewHash = crypto
      .createHash("sha256")
      .update(JSON.stringify([{ name: "public", tables: [], enums: [], views: [] }]))
      .digest("hex");
    expect(lockAfterNotifyFail.schemaHash).toBe(expectedNewHash);
  });

  test("V3 Inline 4: resolveSchemaDiff does not overwrite a newer snapshot written during live introspection", async () => {
    mockGetDB.mockResolvedValue({ id: "db-race", type: "duckdb" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-race",
      name: "DialectRepairRace",
    });

    await projectStoreInstance.saveSchema(project.id, [], "old-hash", "duckdb");
    const schemaPath = path.join(PROJECTS_FOLDER, project.id, "schema", "schema.json");
    const raw = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    raw.dialect = "sqlite";
    fs.writeFileSync(schemaPath, JSON.stringify(raw, null, 2), "utf8");

    const newerSchemas = [
      {
        name: "main",
        tables: [
          {
            name: "newer_tbl",
            type: "BASE TABLE",
            columns: [],
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
        ],
        enums: [],
        views: [],
      },
    ];

    mockIntrospectLiveCanonicalAST.mockImplementationOnce(async () => {
      // Simulate concurrent snapshot refresh completing before introspection returns
      await new Promise((r) => setTimeout(r, 15));
      await projectStoreInstance.saveSchema(project.id, newerSchemas, "newer-hash", "duckdb");
      return {
        dialect: "duckdb",
        schemas: newerSchemas,
      };
    });

    const { rpc, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, {} as any, {} as any);
    await handlers.handleDiffSchema({ projectId: project.id, mode: "live-vs-snapshot" }, 1);
    expect(errors).toEqual([]);

    const onDisk = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    expect(onDisk.schemaHash).toBe("newer-hash");
    expect(onDisk.schemas).toHaveLength(1);
    expect(onDisk.schemas[0].tables[0].name).toBe("newer_tbl");
  });

  test("V3 Inline 5: SQL list/getSQL/apply/applyMigrations/rollback/delete use resolveProjectMigrationsDir when projectId is supplied", async () => {
    mockGetDB.mockResolvedValue({ id: "shared-db-2", type: "postgresql" });
    const projectA = await projectStoreInstance.createProject({
      databaseId: "shared-db-2",
      name: "ProjA",
    });
    const projectB = await projectStoreInstance.createProject({
      databaseId: "shared-db-2",
      name: "ProjB",
    });

    const dirA = await projectStoreInstance.resolveProjectMigrationsDir(projectA.id);
    const dirB = await projectStoreInstance.resolveProjectMigrationsDir(projectB.id);

    fs.writeFileSync(
      path.join(dirA, "20261129110000_proj_a.sql"),
      "-- +up\nSELECT 'A';\n-- +down\nSELECT 'A_DOWN';\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dirB, "20261129110001_proj_b.sql"),
      "-- +up\nSELECT 'B';\n-- +down\nSELECT 'B_DOWN';\n",
      "utf8",
    );

    const appliedPaths: string[] = [];
    const rolledBackPaths: string[] = [];
    mockGetConnector.mockReturnValue({
      applyMigration: jest.fn(async (_conn: any, filePath: string) => {
        appliedPaths.push(filePath);
        return true;
      }),
      rollbackMigration: jest.fn(async (_conn: any, _ver: string, filePath: string) => {
        rolledBackPaths.push(filePath);
        return true;
      }),
      listAppliedMigrations: jest.fn(async () => []),
    });
    mockIntrospectLiveCanonicalAST.mockResolvedValue({
      dialect: "postgresql",
      schemas: [{ name: "public", tables: [], enums: [], views: [] }],
    });

    const dbService = {
      getDatabaseConnection: jest.fn(async () => ({ conn: {}, dbType: "postgresql" })),
      withConnection: jest.fn(),
    } as any;
    const { rpc, responses, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, dbService, {} as any);

    await handlers.handleListMigrations({ dbId: "shared-db-2", projectId: projectB.id }, 1);
    expect(responses[0].payload.data.localMigrations.map((m: any) => m.version)).toEqual([
      "20261129110001",
    ]);

    await handlers.handleGetMigrationSQL(
      { dbId: "shared-db-2", projectId: projectB.id, version: "20261129110001" },
      2,
    );
    expect(responses[1].payload.data.up).toContain("SELECT 'B';");

    await handlers.handleApplyMigration(
      { dbId: "shared-db-2", projectId: projectB.id, version: "20261129110001" },
      3,
    );
    await handlers.handleApplyMigrations({ dbId: "shared-db-2", projectId: projectB.id }, 4);
    await handlers.handleRollbackMigration(
      { dbId: "shared-db-2", projectId: projectB.id, version: "20261129110001" },
      5,
    );
    await handlers.handleDeleteMigration(
      { dbId: "shared-db-2", projectId: projectB.id, version: "20261129110001" },
      6,
    );

    expect(errors).toEqual([]);
    expect(appliedPaths).toHaveLength(2);
    expect(appliedPaths[0]).toBe(path.join(dirB, "20261129110001_proj_b.sql"));
    expect(appliedPaths[1]).toBe(path.join(dirB, "20261129110001_proj_b.sql"));
    expect(rolledBackPaths).toHaveLength(1);
    expect(rolledBackPaths[0]).toBe(path.join(dirB, "20261129110001_proj_b.sql"));
    expect(fs.readdirSync(dirB).filter((f) => f.endsWith(".sql"))).toEqual([]);
    expect(fs.readdirSync(dirB)).toContain("migration.lock.json");
    expect(fs.readdirSync(dirA)).toContain("20261129110000_proj_a.sql");
  });

  test("rejects destructive migration when confirmDestructive is 'false' or non-boolean true", async () => {
    mockGetDB.mockResolvedValue({ id: "db-destructive", type: "postgresql" });
    const project = await projectStoreInstance.createProject({
      databaseId: "db-destructive",
      name: "DestructiveTest",
    });

    const { rpc, errors } = createMockRpc();
    const handlers = new MigrationHandlers(rpc, silentLogger, {} as any, {} as any);

    await handlers.handleScaffoldIndexMigration(
      {
        projectId: project.id,
        name: "drop_idx",
        version: "20261129120000",
        save: true,
        confirmDestructive: "false" as any,
        dropIndexes: [
          {
            schema: "public",
            tableOrCollection: "users",
            indexName: "idx_old",
            columns: ["email"],
          },
        ],
      },
      1,
    );

    expect(errors).toHaveLength(1);
    expect(errors[0].err.code).toBe("DESTRUCTIVE_CONFIRMATION_REQUIRED");
  });
});
