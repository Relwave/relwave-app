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
});
