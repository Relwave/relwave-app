// ----------------------------
// services/projectStore.ts
// ----------------------------

import path from "path";
import fs from "fs/promises";
import fsSync from "fs";
import { v4 as uuidv4 } from "uuid";
import {
  PROJECTS_FOLDER,
  PROJECTS_INDEX_FILE,
  getProjectDir,
  ensureDir,
  CONFIG_FOLDER,
} from "../utils/config";
import { dbStoreInstance, DBMeta } from "./dbStore";
import type { MongoRelationshipsFile } from "../types/mongo";

// ==========================================
// Types
// ==========================================

export type ProjectMetadata = {
  version: number;
  id: string;
  databaseId: string | null;
  status?: "active" | "unlinked";
  name: string;
  description?: string;
  engine?: string;
  defaultSchema?: string;
  /** For imported (cloned) projects — the absolute path to the original repo */
  sourcePath?: string;
  createdAt: string;
  updatedAt: string;
};

export type SavedQuery = {
  id: string;
  name: string;
  sql: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
};

export type QueriesFile = {
  version: number;
  projectId: string;
  queries: SavedQuery[];
};

export type ERNode = {
  tableId: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  collapsed?: boolean;
};

export type ERDiagramFile = {
  version: number;
  projectId: string;
  nodes: ERNode[];
  zoom?: number;
  panX?: number;
  panY?: number;
  updatedAt: string;
};

export type AnnotationsFile = {
  version: number;
  projectId: string;
  snapshot: Record<string, unknown>;
  updatedAt: string;
};

export type SchemaFile = {
  version: number; // bumped to 2
  projectId: string;
  databaseId: string;
  dialect:
    "postgresql" | "mysql" | "mariadb" | "sqlite" | "duckdb" | "clickhouse" | "mongodb" | "unknown";
  schemas: SchemaSnapshot[];
  cachedAt: string;
  relwaveVersion: string;
  schemaHash: string; // SHA-256 of entire schema content
};

function deriveSchemaDialect(rawEngineOrDialect?: string | null): SchemaFile["dialect"] {
  const value = (rawEngineOrDialect || "").trim().toLowerCase();
  switch (value) {
    case "postgres":
    case "postgresql":
    case "pg":
      return "postgresql";
    case "mysql":
      return "mysql";
    case "mariadb":
      return "mariadb";
    case "sqlite":
    case "sqlite3":
      return "sqlite";
    case "duckdb":
      return "duckdb";
    case "clickhouse":
      return "clickhouse";
    case "mongo":
    case "mongodb":
      return "mongodb";
    default:
      return "unknown";
  }
}

export type SchemaSnapshot = {
  name: string;
  tables: TableSnapshot[];
  enums?: EnumSnapshot[];
  views?: ViewSnapshot[];
};

export type TableSnapshot = {
  name: string;
  type: string;
  columns: ColumnSnapshot[];
  indexes: IndexSnapshot[];
  foreignKeys: ForeignKeySnapshot[];
  checks: CheckConstraint[];
  comment?: string | null;
};

export type ColumnSnapshot = {
  name: string;
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  defaultValue: string | null;
  isUnique: boolean;
  isSerial: boolean;
  ordinalPosition: number;
  foreignKey?: {
    schema: string;
    table: string;
    column: string;
    onDelete?: "CASCADE" | "SET NULL" | "RESTRICT" | "NO ACTION";
    onUpdate?: "CASCADE" | "SET NULL" | "RESTRICT" | "NO ACTION";
  };
  checkConstraint?: string;
  comment?: string | null;
};

export type IndexSnapshot = {
  name: string;
  columns: string[];
  unique: boolean;
  partial?: string | null;
};

export type ForeignKeySnapshot = {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
  onDelete: "CASCADE" | "SET NULL" | "RESTRICT" | "NO ACTION" | "SET DEFAULT";
  onUpdate: "CASCADE" | "SET NULL" | "RESTRICT" | "NO ACTION" | "SET DEFAULT";
};

export type CheckConstraint = {
  name: string;
  expression: string;
};

export type EnumSnapshot = {
  name: string;
  values: string[];
};

export type ViewSnapshot = {
  name: string;
  definition: string;
};

export type ProjectSummary = Pick<
  ProjectMetadata,
  | "id"
  | "name"
  | "description"
  | "engine"
  | "databaseId"
  | "sourcePath"
  | "createdAt"
  | "updatedAt"
  | "status"
>;

/**
 * Local (git-ignored) configuration for a project.
 * Contains per-developer settings that should NOT be committed.
 */
export type LocalConfig = {
  /** Local database connection ID (machine-specific, never committed) */
  databaseId?: string;

  /** Override connection URL (developer-specific) */
  connectionUrl?: string;

  /** Environment label (dev / staging / prod) */
  environment?: string;

  /** Any developer-specific notes */
  notes?: string;

  /** Local overrides for project metadata (imported projects only).
   *  These take precedence over the tracked relwave.json values
   *  so that renaming/re-describing an imported project never
   *  modifies the committed file. */
  overrides?: {
    name?: string;
    description?: string;
    defaultSchema?: string;
  };
};

type ProjectIndex = {
  version: number;
  projects: ProjectSummary[];
};

const PROJECT_FILES = {
  metadata: "relwave.json",
  localConfig: "relwave.local.json",
  readme: "README.md",
  schema: path.join("schema", "schema.json"),
  relationships: path.join("schema", "relationships.json"),
  erDiagram: path.join("diagrams", "er.json"),
  annotations: path.join("diagrams", "annotations.json"),
  queries: path.join("queries", "queries.json"),
} as const;

export class ProjectStore {
  private projectsFolder: string;
  private indexFile: string;

  /**
   * Sync cache: projectId → sourcePath.  Populated from the index on
   * first load so that `projectDir()` can resolve imported projects
   * without an async lookup.
   */
  private sourcePathCache = new Map<string, string>();
  private cacheLoaded = false;
  /** In-flight cache load promise — prevents redundant concurrent reads */
  private cacheLoadPromise: Promise<void> | null = null;
  /** In-process mutex serializing index mutations and legacy migration directory moves */
  private indexLock: Promise<void> = Promise.resolve();
  /** Per-project mutex serializing schema.json read-modify-write operations */
  private schemaLocks = new Map<string, Promise<void>>();

  constructor(projectsFolder: string = PROJECTS_FOLDER, indexFile: string = PROJECTS_INDEX_FILE) {
    this.projectsFolder = projectsFolder;
    this.indexFile = indexFile;
  }

  private withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.indexLock.then(fn, fn);
    this.indexLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private withSchemaLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.schemaLocks.get(projectId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.schemaLocks.set(projectId, tail);
    tail.finally(() => {
      if (this.schemaLocks.get(projectId) === tail) {
        this.schemaLocks.delete(projectId);
      }
    });
    return run;
  }

  private async moveDirectorySafely(fallbackDir: string, targetDir: string): Promise<void> {
    const targetParent = path.dirname(targetDir);
    await fs.mkdir(targetParent, { recursive: true });
    try {
      await fs.rename(fallbackDir, targetDir);
      return;
    } catch (err: any) {
      if (err?.code !== "EXDEV") {
        throw err;
      }
    }

    const stagingDir = path.join(targetParent, `.migrations-tmp-${process.pid}-${uuidv4()}`);
    try {
      await fs.cp(fallbackDir, stagingDir, { recursive: true, errorOnExist: true, force: false });
      await fs.rename(stagingDir, targetDir);
    } catch (exdevErr) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw exdevErr;
    }

    try {
      await fs.rm(fallbackDir, { recursive: true, force: true });
    } catch (rmErr) {
      console.error("Failed to remove legacy migrations dir after copy:", rmErr);
    }
  }

  /**
   * Ensure the sourcePathCache is populated from the index.
   * Safe to call multiple times — only reads once.
   * Uses a promise lock so concurrent callers share the same load.
   */
  private async ensureSourcePathCache(): Promise<void> {
    if (this.cacheLoaded) return;
    if (this.cacheLoadPromise) return this.cacheLoadPromise;

    this.cacheLoadPromise = this.loadSourcePathCache();
    try {
      await this.cacheLoadPromise;
    } finally {
      this.cacheLoadPromise = null;
    }
  }

  private async loadSourcePathCache(): Promise<void> {
    const index = await this.loadIndex();
    for (const p of index.projects) {
      if (p.sourcePath) {
        this.sourcePathCache.set(p.id, p.sourcePath);
      }
    }
    this.cacheLoaded = true;
  }

  /**
   * Resolve the working directory for a project.
   * For imported projects this is the original cloned repo (sourcePath);
   * for regular projects it falls back to the internal ~/.relwave/projects/<id> dir.
   */
  private projectDir(projectId: string): string {
    const sp = this.sourcePathCache.get(projectId);
    return sp || getProjectDir(projectId);
  }

  /**
   * Async version that guarantees the cache is loaded first.
   * Use this when accuracy is critical (e.g. project.getDir handler).
   */
  async resolveProjectDir(projectId: string): Promise<string> {
    await this.ensureSourcePathCache();
    return this.projectDir(projectId);
  }

  private projectFile(projectId: string, file: string): string {
    return path.join(this.projectDir(projectId), file);
  }

  /**
   * Ensure the project directory and sub-folders exist
   */
  private async ensureProjectDirs(projectId: string): Promise<void> {
    const base = this.projectDir(projectId);
    ensureDir(base);
    ensureDir(path.join(base, "schema"));
    ensureDir(path.join(base, "diagrams"));
    ensureDir(path.join(base, "queries"));
  }

  /**
   * Read and parse a JSON file, returns null if missing
   */
  private async readJSON<T>(filePath: string): Promise<T | null> {
    try {
      if (!fsSync.existsSync(filePath)) return null;
      const raw = await fs.readFile(filePath, "utf-8");
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  /**
   * Write JSON atomically (write to tmp then rename)
   */
  private async writeJSON(filePath: string, data: unknown): Promise<void> {
    const dir = path.dirname(filePath);
    ensureDir(dir);
    const tmp = `${filePath}.${process.pid}.${uuidv4()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
    await fs.rename(tmp, filePath);
  }

  private async loadIndex(): Promise<ProjectIndex> {
    const data = await this.readJSON<ProjectIndex>(this.indexFile);
    return data ?? { version: 1, projects: [] };
  }

  private async saveIndex(index: ProjectIndex): Promise<void> {
    ensureDir(this.projectsFolder);
    await this.writeJSON(this.indexFile, index);
  }

  /**
   * List all projects (lightweight, from index).
   * Also hydrates the sourcePathCache.
   */
  async listProjects(): Promise<ProjectSummary[]> {
    const index = await this.loadIndex();
    // Hydrate the cache on every list call so newly imported projects
    // are resolved correctly even before the next full reload.
    for (const p of index.projects) {
      if (p.sourcePath) {
        this.sourcePathCache.set(p.id, p.sourcePath);
      }
    }
    this.cacheLoaded = true;
    return index.projects;
  }

  /**
   * Get full project metadata.
   * For imported projects the databaseId is merged from the local
   * (git-ignored) config so that the tracked relwave.json is never
   * modified with machine-specific connection IDs.
   */
  async getProject(projectId: string): Promise<ProjectMetadata | null> {
    // Ensure the source path cache is loaded before resolving project files.
    await this.ensureSourcePathCache();
    const meta = await this.readJSON<ProjectMetadata>(
      this.projectFile(projectId, PROJECT_FILES.metadata),
    );
    if (!meta) return null;

    // Merge local config overrides (git-ignored → takes precedence)
    const local = await this.getLocalConfig(projectId);
    if (local?.databaseId) {
      meta.databaseId = local.databaseId;
    }
    if (local?.overrides) {
      if (local.overrides.name !== undefined) meta.name = local.overrides.name;
      if (local.overrides.description !== undefined) meta.description = local.overrides.description;
      if (local.overrides.defaultSchema !== undefined)
        meta.defaultSchema = local.overrides.defaultSchema;
    }

    return meta;
  }

  /**
   * Find a project linked to a specific database ID.
   * Returns the first matching project or null.
   */
  async getProjectByDatabaseId(databaseId: string): Promise<ProjectMetadata | null> {
    const index = await this.loadIndex();
    const entry = index.projects.find((p) => p.databaseId === databaseId);
    if (!entry) return null;
    return this.getProject(entry.id);
  }

  /**
   * Create a new project linked to a database connection
   */
  async createProject(params: {
    databaseId: string;
    name: string;
    description?: string;
    defaultSchema?: string;
  }): Promise<ProjectMetadata> {
    // Resolve engine from the linked database
    let engine: string | undefined;
    try {
      const db: DBMeta | undefined = await dbStoreInstance.getDB(params.databaseId);
      engine = db?.type;
    } catch {
      // db may not exist yet — that's OK
    }

    const id = uuidv4();
    const now = new Date().toISOString();

    const meta: ProjectMetadata = {
      version: 1,
      id,
      databaseId: params.databaseId,
      name: params.name,
      description: params.description,
      engine,
      defaultSchema: params.defaultSchema,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };

    // Create project directory structure
    await this.ensureProjectDirs(id);

    // Write metadata
    await this.writeJSON(this.projectFile(id, PROJECT_FILES.metadata), meta);

    // Initialise empty sub-files
    const emptySchema: SchemaFile = {
      version: 2,
      projectId: id,
      databaseId: params.databaseId,
      dialect: deriveSchemaDialect(engine),
      schemas: [],
      cachedAt: now,
      relwaveVersion: "1.0.0", // Hardcoded for now
      schemaHash: "",
    };
    const emptyER: ERDiagramFile = {
      version: 1,
      projectId: id,
      nodes: [],
      updatedAt: now,
    };
    const emptyQueries: QueriesFile = {
      version: 1,
      projectId: id,
      queries: [],
    };

    await Promise.all([
      this.writeJSON(this.projectFile(id, PROJECT_FILES.schema), emptySchema),
      this.writeJSON(this.projectFile(id, PROJECT_FILES.erDiagram), emptyER),
      this.writeJSON(this.projectFile(id, PROJECT_FILES.queries), emptyQueries),
    ]);

    // Create git-safe scaffolding
    await this.ensureGitignore(id);
    // Create empty local config (will be gitignored)
    const emptyLocal: LocalConfig = {};
    await this.writeJSON(this.projectFile(id, PROJECT_FILES.localConfig), emptyLocal);

    // Generate README with setup instructions
    await this.ensureReadme(id, {
      name: params.name,
      description: params.description,
      engine,
    });

    // Update global index
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      index.projects.push({
        id,
        name: meta.name,
        description: meta.description,
        engine,
        databaseId: meta.databaseId,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      await this.saveIndex(index);
    });

    return meta;
  }

  /**
   * Update project metadata (name, description, defaultSchema)
   */
  async updateProject(
    projectId: string,
    updates: Partial<Pick<ProjectMetadata, "name" | "description" | "defaultSchema">>,
  ): Promise<ProjectMetadata | null> {
    const meta = await this.getProject(projectId);
    if (!meta) return null;

    const now = new Date().toISOString();

    // Whitelist only allowed fields from updates to avoid overwriting
    // sensitive metadata (e.g., id, databaseId, version, timestamps).
    const { name, description, defaultSchema } = updates;
    const safeUpdates: Partial<Pick<ProjectMetadata, "name" | "description" | "defaultSchema">> =
      {};
    if (name !== undefined) {
      safeUpdates.name = name;
    }
    if (description !== undefined) {
      safeUpdates.description = description;
    }
    if (defaultSchema !== undefined) {
      safeUpdates.defaultSchema = defaultSchema;
    }

    await this.ensureSourcePathCache();
    const isImported = this.sourcePathCache.has(projectId);

    if (isImported) {
      // ---- Imported project: store overrides in local config ----
      // This keeps the tracked relwave.json pristine so forks/clones
      // never produce unnecessary diffs.
      const local = (await this.getLocalConfig(projectId)) ?? {};
      local.overrides = { ...(local.overrides ?? {}), ...safeUpdates };
      await this.saveLocalConfig(projectId, local);
    } else {
      // ---- Regular project: update relwave.json directly ----
      const updated: ProjectMetadata = {
        ...meta,
        ...safeUpdates,
        updatedAt: now,
      };
      await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.metadata), updated);
    }

    // Sync the index entry (always — index is internal)
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      const entry = index.projects.find((p) => p.id === projectId);
      if (entry) {
        if (updates.name !== undefined) entry.name = updates.name;
        if (updates.description !== undefined) entry.description = updates.description;
        entry.updatedAt = now;
        await this.saveIndex(index);
      }
    });

    return {
      ...meta,
      ...safeUpdates,
      updatedAt: now,
    };
  }

  /**
   * Link (or re-link) a database to a project.
   *
   * For **imported** projects the databaseId is written to the
   * git-ignored local config (relwave.local.json) so the tracked
   * relwave.json stays unmodified — no unnecessary commits.
   *
   * For **regular** (internal) projects it updates relwave.json
   * directly (the whole dir is internal, not shared via git).
   */
  async linkDatabase(projectId: string, databaseId: string): Promise<ProjectMetadata | null> {
    const meta = await this.getProject(projectId);
    if (!meta) return null;

    const now = new Date().toISOString();

    // Resolve engine from the linked database
    let engine: string | undefined;
    try {
      const db: DBMeta | undefined = await dbStoreInstance.getDB(databaseId);
      engine = db?.type;
    } catch {
      // db may not exist yet
    }

    await this.ensureSourcePathCache();
    const isImported = this.sourcePathCache.has(projectId);

    if (isImported) {
      // ---- Imported project: write to local config only ----
      const local = (await this.getLocalConfig(projectId)) ?? {};
      local.databaseId = databaseId;
      await this.saveLocalConfig(projectId, local);
    } else {
      // ---- Regular project: update relwave.json ----
      const updated: ProjectMetadata = {
        ...meta,
        databaseId,
        engine: engine ?? meta.engine,
        updatedAt: now,
      };
      await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.metadata), updated);

      // Sync schema file's databaseId and dialect reference (only relabel empty snapshots)
      await this.withSchemaLock(projectId, async () => {
        const schemaFile = await this.getSchema(projectId);
        if (schemaFile) {
          schemaFile.databaseId = databaseId;
          const derivedDialect = deriveSchemaDialect(engine);
          if (
            derivedDialect !== "unknown" &&
            (!Array.isArray(schemaFile.schemas) || schemaFile.schemas.length === 0)
          ) {
            schemaFile.dialect = derivedDialect;
          }
          await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.schema), schemaFile);
        }
      });
    }

    // Sync the index entry (always — index is internal)
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      const entry = index.projects.find((p) => p.id === projectId);
      if (entry) {
        entry.databaseId = databaseId;
        if (engine) entry.engine = engine;
        entry.updatedAt = now;
        await this.saveIndex(index);
      }
    });

    // Return the effective metadata (with merged databaseId)
    return {
      ...meta,
      databaseId,
      engine: engine ?? meta.engine,
      updatedAt: now,
    };
  }

  /**
   * Unlink a database connection from a project (leaving the project orphaned but intact)
   */
  async unlinkDatabase(databaseId: string): Promise<void> {
    const meta = await this.getProjectByDatabaseId(databaseId);
    if (!meta) return;

    const now = new Date().toISOString();

    await this.ensureSourcePathCache();
    const isImported = this.sourcePathCache.has(meta.id);

    if (isImported) {
      // ---- Imported project: write to local config only ----
      const local = (await this.getLocalConfig(meta.id)) ?? {};
      local.databaseId = undefined;
      await this.saveLocalConfig(meta.id, local);
    } else {
      // ---- Regular project: update relwave.json ----
      const updated: ProjectMetadata = {
        ...meta,
        databaseId: null,
        status: "unlinked",
        updatedAt: now,
      };
      await this.writeJSON(this.projectFile(meta.id, PROJECT_FILES.metadata), updated);
    }

    // Sync the index entry
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      const entry = index.projects.find((p) => p.id === meta.id);
      if (entry) {
        entry.databaseId = null;
        entry.status = "unlinked";
        entry.updatedAt = now;
        await this.saveIndex(index);
      }
    });
  }

  /**
   * Relink an unlinked project to a new connection.
   * Throws an error if the new connection is already linked to another project.
   */
  async relinkDatabase(projectId: string, databaseId: string): Promise<ProjectMetadata> {
    // 1. Verify connection is not already linked to another project
    const existingLinkedProject = await this.getProjectByDatabaseId(databaseId);
    if (existingLinkedProject && existingLinkedProject.id !== projectId) {
      throw new Error(
        `DATABASE_ALREADY_HAS_PROJECT: This connection is already linked to project "${existingLinkedProject.name}"`,
      );
    }

    // 2. Link database
    const updated = await this.linkDatabase(projectId, databaseId);
    if (!updated) {
      throw new Error(`Project ${projectId} not found`);
    }

    const now = new Date().toISOString();

    // 3. Mark project as active again
    await this.ensureSourcePathCache();
    const isImported = this.sourcePathCache.has(projectId);

    if (!isImported) {
      const finalUpdated: ProjectMetadata = {
        ...updated,
        status: "active",
        updatedAt: now,
      };
      await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.metadata), finalUpdated);
    }

    // Sync the index entry
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      const entry = index.projects.find((p) => p.id === projectId);
      if (entry) {
        entry.status = "active";
        entry.updatedAt = now;
        await this.saveIndex(index);
      }
    });

    return { ...updated, status: "active", updatedAt: now };
  }

  /**
   * Delete a project.
   * For regular projects the internal directory is removed.
   * For imported projects the source directory is NOT deleted
   * (the user owns it) — only the index entry is removed.
   */
  /**
   * Resolve the migrations directory for a specific project.
   * Moves legacy AppData migrations only when this is the sole project linked to its database.
   */
  async resolveProjectMigrationsDir(projectId: string): Promise<string> {
    const projectDir = await this.resolveProjectDir(projectId);
    const targetDir = path.join(projectDir, "migrations");

    await this.withIndexLock(async () => {
      if (!fsSync.existsSync(targetDir)) {
        const project = await this.getProject(projectId);
        if (project?.databaseId) {
          const { CONFIG_FOLDER } = await import("../utils/config");
          const fallbackDir = path.join(CONFIG_FOLDER, "migrations", project.databaseId);
          if (fsSync.existsSync(fallbackDir)) {
            const index = await this.loadIndex();
            const linkedProjects = index.projects.filter(
              (p) => p.databaseId === project.databaseId,
            );
            if (linkedProjects.length <= 1) {
              await this.moveDirectorySafely(fallbackDir, targetDir);
            }
          }
        }
      }

      if (!fsSync.existsSync(targetDir)) {
        await fs.mkdir(targetDir, { recursive: true }).catch(() => {});
      }
    });

    return targetDir;
  }

  /**
   * Resolve the migrations directory for a database.
   * Moves legacy migrations from AppData to the project directory if they exist.
   */
  async resolveMigrationsDir(dbId: string): Promise<string> {
    const { CONFIG_FOLDER } = await import("../utils/config");
    const fallbackDir = path.join(CONFIG_FOLDER, "migrations", dbId);

    return this.withIndexLock(async () => {
      let targetDir = fallbackDir;
      const project = await this.getProjectByDatabaseId(dbId);
      if (project) {
        targetDir = path.join(this.projectDir(project.id), "migrations");
      }

      // Migrate existing directory
      if (targetDir !== fallbackDir && fsSync.existsSync(fallbackDir)) {
        if (!fsSync.existsSync(targetDir)) {
          await this.moveDirectorySafely(fallbackDir, targetDir);
        }
      }

      if (!fsSync.existsSync(targetDir)) {
        await fs.mkdir(targetDir, { recursive: true }).catch(() => {});
      }

      return targetDir;
    });
  }

  async analyzeImportedProject(
    projectId: string,
  ): Promise<{ hasLock: boolean; hashMatch: boolean; migrationsCount: number }> {
    const schemaFile = await this.getSchema(projectId);
    const schemaHash = (schemaFile as any)?.schemaHash || "";

    // Read lock file
    let hasLock = false;
    let hashMatch = false;
    let migrationsCount = 0;

    try {
      const project = await this.getProject(projectId);
      if (project?.databaseId) {
        const { readMigrationLock } = await import("./migrationLock");
        const lock = await readMigrationLock(project.databaseId);
        if (lock) {
          hasLock = true;
          hashMatch = lock.schemaHash === schemaHash;
          migrationsCount = lock.appliedMigrations.length;
        }
      }
    } catch {
      // Ignore if lock file logic fails
    }

    return { hasLock, hashMatch, migrationsCount };
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.ensureSourcePathCache();
    const isImported = this.sourcePathCache.has(projectId);

    if (!isImported) {
      // Regular project — safe to remove the internal dir
      const dir = this.projectDir(projectId);
      if (fsSync.existsSync(dir)) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }

    // Remove from index + cache
    this.sourcePathCache.delete(projectId);
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      index.projects = index.projects.filter((p) => p.id !== projectId);
      await this.saveIndex(index);
    });
  }

  /**
   * Used by the connection deletion flow when user opts to "Delete project as well".
   * Finds the project linked to the databaseId, deletes its folder, and removes from the store.
   */
  async deleteProjectByDatabaseId(databaseId: string): Promise<void> {
    const project = await this.getProjectByDatabaseId(databaseId);
    if (!project) throw new Error("No linked project found");

    await this.ensureSourcePathCache();
    const isImported = this.sourcePathCache.has(project.id);

    if (!isImported) {
      // Transaction-like filesystem deletion first
      const dir = this.projectDir(project.id);
      if (fsSync.existsSync(dir)) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }

    // Remove from index + cache
    this.sourcePathCache.delete(project.id);
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      index.projects = index.projects.filter((p) => p.id !== project.id);
      await this.saveIndex(index);
    });
  }

  async getSchema(projectId: string): Promise<SchemaFile | null> {
    const file = await this.readJSON<any>(this.projectFile(projectId, PROJECT_FILES.schema));
    if (!file) return null;
    return this.migrateSchemaFile(file);
  }

  private migrateSchemaFile(raw: any): SchemaFile {
    if (raw.version >= 2) return raw as SchemaFile;

    // Upgrade v1 to v2
    return {
      version: 2,
      projectId: raw.projectId,
      databaseId: raw.databaseId,
      dialect: "postgresql", // assume postgresql for legacy files
      cachedAt: raw.cachedAt || new Date().toISOString(),
      relwaveVersion: "1.0.0",
      schemaHash: "", // will be recomputed on next refresh
      schemas: (raw.schemas || []).map((s: any) => ({
        name: s.name,
        tables: (s.tables || []).map((t: any) => ({
          name: t.name,
          type: t.type || "BASE TABLE",
          comment: null,
          columns: (t.columns || []).map((c: any, index: number) => {
            const isSerial = c.defaultValue ? c.defaultValue.includes("nextval") : false;
            return {
              ...c,
              isSerial,
              ordinalPosition: index + 1,
            };
          }),
          indexes: [],
          foreignKeys: [],
          checks: [],
        })),
        enums: Array.isArray(s.enums) ? s.enums : [],
        ...(Array.isArray(s.views) ? { views: s.views } : {}),
      })),
    };
  }

  /**
   * Conditionally repairs only the `dialect` field on `schema.json` when the
   * on-disk snapshot's `schemaHash` and `cachedAt` still match the snapshot
   * read by the caller, avoiding overwriting a newer snapshot written concurrently.
   */
  async repairSchemaDialect(
    projectId: string,
    expectedSchemaHash: string,
    expectedCachedAt: string,
    targetDialect: string,
  ): Promise<boolean> {
    const normalizedDialect = deriveSchemaDialect(targetDialect);
    if (normalizedDialect === "unknown") return false;

    return this.withSchemaLock(projectId, async () => {
      const current = await this.getSchema(projectId);
      if (!current) return false;
      if (current.schemaHash !== expectedSchemaHash || current.cachedAt !== expectedCachedAt) {
        return false;
      }
      if (current.dialect === normalizedDialect) {
        return false;
      }
      const repaired: SchemaFile = {
        ...current,
        dialect: normalizedDialect,
      };
      await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.schema), repaired);
      return true;
    });
  }

  async saveSchema(
    projectId: string,
    schemas: SchemaSnapshot[],
    schemaHash?: string,
    dialect?: string,
  ): Promise<SchemaFile> {
    const meta = await this.getProject(projectId);
    if (!meta) throw new Error(`Project ${projectId} not found`);

    let targetDialect = deriveSchemaDialect(dialect);
    if (targetDialect === "unknown") {
      targetDialect = deriveSchemaDialect(meta.engine);
    }
    if (targetDialect === "unknown" && meta.databaseId) {
      try {
        const db: DBMeta | undefined = await dbStoreInstance.getDB(meta.databaseId);
        targetDialect = deriveSchemaDialect(db?.type);
      } catch {
        // db may not exist yet
      }
    }

    return this.withSchemaLock(projectId, async () => {
      // Read existing file and skip write if schema data is identical
      // (avoids cachedAt churn that creates phantom git changes)
      const existing = await this.getSchema(projectId);
      if (existing && existing.version === 2) {
        const oldData = JSON.stringify(existing.schemas);
        const newData = JSON.stringify(schemas);
        // If schemaHash is provided, also check if it matches
        if (oldData === newData && (!schemaHash || existing.schemaHash === schemaHash)) {
          if (targetDialect !== "unknown" && existing.dialect !== targetDialect) {
            const repaired: SchemaFile = {
              ...existing,
              dialect: targetDialect,
            };
            await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.schema), repaired);
            return repaired;
          }
          return existing; // nothing changed — keep old cachedAt
        }
      }

      const now = new Date().toISOString();
      const resolvedDialect: SchemaFile["dialect"] =
        targetDialect !== "unknown"
          ? targetDialect
          : existing?.dialect && existing.dialect !== "unknown"
            ? existing.dialect
            : "unknown";
      const file: SchemaFile = {
        version: 2,
        projectId,
        databaseId: meta.databaseId || "",
        dialect: resolvedDialect,
        schemas,
        cachedAt: now,
        relwaveVersion: "1.0.0",
        schemaHash: schemaHash || "",
      };

      await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.schema), file);

      return file;
    });
  }

  async getERDiagram(projectId: string): Promise<ERDiagramFile | null> {
    return this.readJSON<ERDiagramFile>(this.projectFile(projectId, PROJECT_FILES.erDiagram));
  }

  async saveERDiagram(
    projectId: string,
    data: Pick<ERDiagramFile, "nodes" | "zoom" | "panX" | "panY">,
  ): Promise<ERDiagramFile> {
    const now = new Date().toISOString();
    const file: ERDiagramFile = {
      version: 1,
      projectId,
      nodes: data.nodes,
      zoom: data.zoom,
      panX: data.panX,
      panY: data.panY,
      updatedAt: now,
    };

    await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.erDiagram), file);

    return file;
  }

  // ==========================================
  // MongoDB Relationships (M7 Phase 1)
  // ==========================================

  async getMongoRelationships(projectId?: string, dbId?: string): Promise<MongoRelationshipsFile> {
    let resolvedProjectId = projectId;
    if (!resolvedProjectId && dbId) {
      const project = await this.getProjectByDatabaseId(dbId);
      if (project?.id) {
        resolvedProjectId = project.id;
      }
    }

    let filePath: string;
    if (resolvedProjectId) {
      filePath = this.projectFile(resolvedProjectId, PROJECT_FILES.relationships);
    } else if (dbId) {
      filePath = path.join(CONFIG_FOLDER, "relationships", `${dbId}.json`);
    } else {
      return {
        version: 1,
        projectId: undefined,
        databaseId: "",
        inferred: [],
        confirmed: [],
        rejectedIds: [],
        manual: [],
        insufficientEvidence: [],
        updatedAt: new Date().toISOString(),
      };
    }

    const data = await this.readJSON<MongoRelationshipsFile>(filePath);
    if (!data) {
      return {
        version: 1,
        projectId: resolvedProjectId || undefined,
        databaseId: dbId || "",
        inferred: [],
        confirmed: [],
        rejectedIds: [],
        manual: [],
        insufficientEvidence: [],
        updatedAt: new Date().toISOString(),
      };
    }

    return {
      version: data.version ?? 1,
      projectId: data.projectId ?? (resolvedProjectId || undefined),
      databaseId: data.databaseId ?? (dbId || ""),
      inferred: Array.isArray(data.inferred) ? data.inferred : [],
      confirmed: Array.isArray(data.confirmed) ? data.confirmed : [],
      rejectedIds: Array.isArray(data.rejectedIds) ? data.rejectedIds : [],
      manual: Array.isArray(data.manual) ? data.manual : [],
      insufficientEvidence: Array.isArray(data.insufficientEvidence)
        ? data.insufficientEvidence
        : [],
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    };
  }

  async saveMongoRelationships(
    file: MongoRelationshipsFile,
    projectId?: string,
    dbId?: string,
  ): Promise<void> {
    let resolvedProjectId = projectId ?? file.projectId;
    const resolvedDbId = dbId ?? file.databaseId;

    if (!resolvedProjectId && resolvedDbId) {
      const project = await this.getProjectByDatabaseId(resolvedDbId);
      if (project?.id) {
        resolvedProjectId = project.id;
      }
    }

    let filePath: string;
    if (resolvedProjectId) {
      filePath = this.projectFile(resolvedProjectId, PROJECT_FILES.relationships);
    } else if (resolvedDbId) {
      filePath = path.join(CONFIG_FOLDER, "relationships", `${resolvedDbId}.json`);
    } else {
      throw new Error("Cannot save relationships: missing both projectId and dbId");
    }

    const fileToSave: MongoRelationshipsFile = {
      ...file,
      projectId: resolvedProjectId || undefined,
      databaseId: resolvedDbId,
      insufficientEvidence: Array.isArray(file.insufficientEvidence)
        ? file.insufficientEvidence
        : [],
      updatedAt: new Date().toISOString(),
    };

    await this.writeJSON(filePath, fileToSave);
  }

  async getAnnotations(projectId: string): Promise<AnnotationsFile | null> {
    return this.readJSON<AnnotationsFile>(this.projectFile(projectId, PROJECT_FILES.annotations));
  }

  async saveAnnotations(
    projectId: string,
    snapshot: Record<string, unknown>,
  ): Promise<AnnotationsFile> {
    const now = new Date().toISOString();
    const file: AnnotationsFile = {
      version: 1,
      projectId,
      snapshot,
      updatedAt: now,
    };

    await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.annotations), file);

    return file;
  }

  async getQueries(projectId: string): Promise<QueriesFile | null> {
    return this.readJSON<QueriesFile>(this.projectFile(projectId, PROJECT_FILES.queries));
  }

  async addQuery(
    projectId: string,
    params: { name: string; sql: string; description?: string },
  ): Promise<SavedQuery> {
    const file = (await this.getQueries(projectId)) ?? {
      version: 1,
      projectId,
      queries: [],
    };

    const now = new Date().toISOString();
    const query: SavedQuery = {
      id: uuidv4(),
      name: params.name,
      sql: params.sql,
      description: params.description,
      createdAt: now,
      updatedAt: now,
    };

    file.queries.push(query);

    await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.queries), file);

    return query;
  }

  async updateQuery(
    projectId: string,
    queryId: string,
    updates: Partial<Pick<SavedQuery, "name" | "sql" | "description">>,
  ): Promise<SavedQuery | null> {
    const file = await this.getQueries(projectId);
    if (!file) return null;

    const idx = file.queries.findIndex((q) => q.id === queryId);
    if (idx === -1) return null;

    const now = new Date().toISOString();
    file.queries[idx] = {
      ...file.queries[idx],
      ...updates,
      updatedAt: now,
    };

    await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.queries), file);

    return file.queries[idx];
  }

  async deleteQuery(projectId: string, queryId: string): Promise<void> {
    const file = await this.getQueries(projectId);
    if (!file) return;

    file.queries = file.queries.filter((q) => q.id !== queryId);

    await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.queries), file);
  }

  /**
   * Returns the full project bundle — useful for export / git commit
   */
  async exportProject(projectId: string): Promise<{
    metadata: ProjectMetadata;
    schema: SchemaFile | null;
    erDiagram: ERDiagramFile | null;
    annotations: AnnotationsFile | null;
    queries: QueriesFile | null;
  } | null> {
    const metadata = await this.getProject(projectId);
    if (!metadata) return null;

    const [schema, erDiagram, annotations, queries] = await Promise.all([
      this.getSchema(projectId),
      this.getERDiagram(projectId),
      this.getAnnotations(projectId),
      this.getQueries(projectId),
    ]);

    return { metadata, schema, erDiagram, annotations, queries };
  }

  // ==========================================
  // Local Config (git-ignored)
  // ==========================================

  /**
   * Read the local (git-ignored) config for a project
   */
  async getLocalConfig(projectId: string): Promise<LocalConfig | null> {
    return this.readJSON<LocalConfig>(this.projectFile(projectId, PROJECT_FILES.localConfig));
  }

  /**
   * Write/update the local config
   */
  async saveLocalConfig(projectId: string, config: LocalConfig): Promise<LocalConfig> {
    await this.writeJSON(this.projectFile(projectId, PROJECT_FILES.localConfig), config);
    return config;
  }

  // ==========================================
  // .gitignore management
  // ==========================================

  /**
   * Ensure a .gitignore file exists in the project directory
   * with rules to exclude local credentials and caches.
   */
  async ensureGitignore(projectId: string): Promise<boolean> {
    const dir = this.projectDir(projectId);
    const giPath = path.join(dir, ".gitignore");

    const rules = [
      "# RelWave — auto-generated",
      "# Local config (connection credentials, environment overrides)",
      "relwave.local.json",
      "",
      "# Environment variables (database credentials)",
      ".env",
      ".env.*",
      "",
      "# OS / Editor",
      ".DS_Store",
      "Thumbs.db",
      "",
    ].join("\n");

    if (fsSync.existsSync(giPath)) {
      const existing = await fs.readFile(giPath, "utf-8");
      if (existing.includes("relwave.local.json")) {
        return false; // already has our rules
      }
      // Append to existing
      await fs.writeFile(giPath, existing + "\n\n" + rules, "utf-8");
      return true;
    }

    await fs.writeFile(giPath, rules, "utf-8");
    return true;
  }

  // ==========================================
  // README generation
  // ==========================================

  /**
   * Generate a README.md with connection instructions and .env reference.
   * Only writes if a README.md doesn't already exist (idempotent).
   */
  async ensureReadme(
    projectId: string,
    meta: { name: string; description?: string; engine?: string },
  ): Promise<boolean> {
    const readmePath = this.projectFile(projectId, PROJECT_FILES.readme);
    if (fsSync.existsSync(readmePath)) return false;

    const engineLabel = this.engineDisplayName(meta.engine);
    const envExample = this.envExampleBlock(meta.engine);

    const lines = [`# ${meta.name}`, ""];

    if (meta.description) {
      lines.push(meta.description, "");
    }

    lines.push(
      `> Managed with [RelWave](https://github.com/Relwave/relwave-app) — a git-native database management app.`,
      "",
      "---",
      "",
      "## Getting Started",
      "",
      "### 1. Clone and open in RelWave",
      "",
      "```bash",
      "git clone <repo-url>",
      "```",
      "",
      "Open **RelWave → Import Project** and select the cloned folder.",
      "",
      `### 2. Configure your local database connection`,
      "",
      `Each developer connects to their **own** ${engineLabel} instance.`,
      "Connection credentials are stored in `relwave.local.json` (git-ignored),",
      "so they never leak into version control.",
      "",
      "You can either:",
      "",
      "- Enter connection details in the **RelWave UI** when importing the project, or",
      "- Create a `.env` file in the project root (also git-ignored by default).",
      "",
      "### 3. `.env` file reference",
      "",
      "Create a `.env` file in the project root with your database credentials:",
      "",
      "```env",
      ...envExample,
      "```",
      "",
      "RelWave will auto-detect these variables when you import the project.",
      "",
      "#### Supported variable names",
      "",
      "| Variable | Aliases |",
      "|----------|---------|",
      "| `DB_HOST` | `DATABASE_HOST`, `PGHOST`, `MYSQL_HOST` |",
      "| `DB_PORT` | `DATABASE_PORT`, `PGPORT`, `MYSQL_PORT` |",
      "| `DB_USER` | `DATABASE_USER`, `PGUSER`, `MYSQL_USER`, `DB_USERNAME` |",
      "| `DB_PASSWORD` | `DATABASE_PASSWORD`, `PGPASSWORD`, `MYSQL_PASSWORD` |",
      "| `DB_NAME` | `DB_DATABASE`, `DATABASE_NAME`, `PGDATABASE`, `MYSQL_DATABASE` |",
      "| `DB_TYPE` | `DATABASE_TYPE`, `DB_ENGINE` |",
      "| `DB_SSL` | `DATABASE_SSL` |",
      "",
      "---",
      "",
      "## Project Structure",
      "",
      "```",
      "├── relwave.json            # Project metadata (committed)",
      "├── relwave.local.json      # Local connection config (git-ignored)",
      "├── .gitignore",
      "├── .env                    # Optional — local DB credentials (git-ignored)",
      "├── README.md",
      "├── schema/",
      "│   └── schema.json         # Cached database schema snapshot",
      "├── diagrams/",
      "│   ├── er.json             # ER diagram layout",
      "│   └── annotations.json    # ER diagram annotations (tldraw)",
      "└── queries/",
      "    └── queries.json         # Saved SQL queries",
      "```",
      "",
      "---",
      "",
      "## Collaboration",
      "",
      "- **`relwave.json`** is committed — it contains the project name, description,",
      "  and default schema. The `projectId` is stable across all forks.",
      "- **`relwave.local.json`** is git-ignored — each developer stores their own",
      "  `databaseId` and connection preferences here. No credentials are ever committed.",
      "- **Schema / ER / Queries** are committed so all collaborators share the same",
      "  database documentation and saved queries.",
      "",
    );

    await fs.writeFile(readmePath, lines.join("\n"), "utf-8");
    return true;
  }

  /**
   * Return a user-friendly engine name for README text.
   */
  private engineDisplayName(engine?: string): string {
    switch (engine?.toLowerCase()) {
      case "postgresql":
      case "postgres":
        return "PostgreSQL";
      case "mysql":
        return "MySQL";
      case "mariadb":
        return "MariaDB";
      default:
        return "database";
    }
  }

  /**
   * Return engine-appropriate .env example lines.
   */
  private envExampleBlock(engine?: string): string[] {
    const e = engine?.toLowerCase();
    if (e === "mysql") {
      return [
        "MYSQL_HOST=localhost",
        "MYSQL_PORT=3306",
        "MYSQL_USER=root",
        "MYSQL_PASSWORD=your_password",
        "MYSQL_DATABASE=your_database",
      ];
    }
    if (e === "mariadb") {
      return [
        "DB_HOST=localhost",
        "DB_PORT=3307",
        "DB_USER=root",
        "DB_PASSWORD=your_password",
        "DB_NAME=your_database",
        "DB_TYPE=mariadb",
      ];
    }
    // Default to PostgreSQL-style
    if (!e || e === "postgresql" || e === "postgres") {
      return [
        "PGHOST=localhost",
        "PGPORT=5432",
        "PGUSER=postgres",
        "PGPASSWORD=your_password",
        "PGDATABASE=your_database",
      ];
    }
    // Generic fallback
    return [
      "DB_HOST=localhost",
      "DB_PORT=5432",
      "DB_USER=your_user",
      "DB_PASSWORD=your_password",
      "DB_NAME=your_database",
      "DB_TYPE=" + (engine || "postgresql"),
    ];
  }

  // ==========================================
  // Import Project (from cloned repo)
  // ==========================================

  /**
   * Parse a .env file into a key-value map.
   * Supports standard KEY=VALUE, KEY="VALUE", KEY='VALUE', comments, and blank lines.
   */
  static parseEnvFile(content: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let value = line.slice(eqIdx + 1).trim();
      // Strip surrounding quotes
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      result[key] = value;
    }
    return result;
  }

  /**
   * Extract database connection parameters from a parsed .env map.
   * Recognises common variable names used in the ecosystem.
   */
  static extractDbParamsFromEnv(env: Record<string, string>): {
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    database?: string;
    type?: string;
    ssl?: boolean;
    name?: string;
    url?: string;
  } | null {
    const get = (...keys: string[]): string | undefined => {
      for (const k of keys) {
        if (env[k]) return env[k];
      }
      return undefined;
    };

    const host = get("DB_HOST", "DATABASE_HOST", "PGHOST", "MYSQL_HOST");
    const portStr = get("DB_PORT", "DATABASE_PORT", "PGPORT", "MYSQL_PORT");
    const user = get(
      "DB_USER",
      "DATABASE_USER",
      "PGUSER",
      "MYSQL_USER",
      "DB_USERNAME",
      "DATABASE_USERNAME",
    );
    const password = get("DB_PASSWORD", "DATABASE_PASSWORD", "PGPASSWORD", "MYSQL_PASSWORD");
    const database = get("DB_NAME", "DB_DATABASE", "DATABASE_NAME", "PGDATABASE", "MYSQL_DATABASE");
    const type = get("DB_TYPE", "DATABASE_TYPE", "DB_ENGINE", "DATABASE_ENGINE");
    const sslStr = get("DB_SSL", "DATABASE_SSL");
    const name = get("DB_CONNECTION_NAME", "DATABASE_CONNECTION_NAME");
    const url = get("DATABASE_URL", "DB_URL");

    // Must have at least host, database, or url to be useful
    if (!host && !database && !url) return null;

    const port = portStr ? parseInt(portStr, 10) : undefined;
    const ssl = sslStr ? !["false", "0", "no"].includes(sslStr.toLowerCase()) : undefined;

    return {
      host,
      port: port && !isNaN(port) ? port : undefined,
      user,
      password,
      database,
      type: type?.toLowerCase(),
      ssl,
      name,
      url,
    };
  }

  /**
   * Scan a cloned repo directory for import.
   * Returns project metadata and .env info WITHOUT creating anything.
   * Use this to preview what will be imported and determine if DB creds are needed.
   */
  async scanImportSource(sourcePath: string): Promise<{
    metadata: {
      name: string;
      description?: string;
      engine?: string;
      defaultSchema?: string;
    };
    envFound: boolean;
    parsedEnv: {
      host?: string;
      port?: number;
      user?: string;
      password?: string;
      database?: string;
      type?: string;
      ssl?: boolean;
      name?: string;
      url?: string;
    } | null;
  }> {
    const sourceMetaPath = path.join(sourcePath, PROJECT_FILES.metadata);
    if (!fsSync.existsSync(sourceMetaPath)) {
      throw new Error(
        `Not a valid RelWave project: ${PROJECT_FILES.metadata} not found in ${sourcePath}`,
      );
    }

    const sourceMeta = await this.readJSON<ProjectMetadata>(sourceMetaPath);
    if (!sourceMeta || !sourceMeta.name) {
      throw new Error(`Invalid ${PROJECT_FILES.metadata}: missing required fields`);
    }

    let envFound = false;
    let parsedEnv: ReturnType<typeof ProjectStore.extractDbParamsFromEnv> = null;

    const envPath = path.join(sourcePath, ".env");
    if (fsSync.existsSync(envPath)) {
      envFound = true;
      try {
        const envContent = await fs.readFile(envPath, "utf-8");
        const envMap = ProjectStore.parseEnvFile(envContent);
        parsedEnv = ProjectStore.extractDbParamsFromEnv(envMap);
      } catch {
        // .env exists but couldn't be read/parsed
      }
    }

    return {
      metadata: {
        name: sourceMeta.name,
        description: sourceMeta.description,
        engine: sourceMeta.engine,
        defaultSchema: sourceMeta.defaultSchema,
      },
      envFound,
      parsedEnv,
    };
  }

  /**
   * Import a project from a cloned repository directory.
   *
   * **Read-only on tracked files** – the import never modifies
   * `relwave.json` or sub-resource files (schema, ER, queries).
   * This means forking/cloning a project does *not* produce
   * unnecessary diffs that would pollute collaboration history.
   *
   * Machine-specific data (`databaseId`) is stored in the
   * git-ignored `relwave.local.json` so each developer can
   * connect to their own database instance.
   *
   * The original `projectId` from `relwave.json` is preserved so
   * it stays consistent across all forks.
   *
   * @param sourcePath   Absolute path to the cloned repo containing relwave.json
   * @param databaseId   A valid database connection ID to link to the project.
   *                     The caller must create the DB connection first (either
   *                     from .env auto-detection or user-provided credentials).
   *
   * @returns The effective ProjectMetadata (with local databaseId merged).
   */
  async importProject(params: {
    sourcePath: string;
    databaseId: string;
  }): Promise<ProjectMetadata> {
    const { sourcePath, databaseId } = params;

    if (!databaseId) {
      throw new Error("databaseId is required — create a database connection first");
    }

    // ---- 1. Validate source directory has a relwave.json ----
    const sourceMetaPath = path.join(sourcePath, PROJECT_FILES.metadata);
    if (!fsSync.existsSync(sourceMetaPath)) {
      throw new Error(
        `Not a valid RelWave project: ${PROJECT_FILES.metadata} not found in ${sourcePath}`,
      );
    }

    const sourceMeta = await this.readJSON<ProjectMetadata>(sourceMetaPath);
    if (!sourceMeta || !sourceMeta.name) {
      throw new Error(`Invalid ${PROJECT_FILES.metadata}: missing required fields`);
    }

    const id = sourceMeta.id;
    return this.withIndexLock(async () => {
      // ---- 2. Check for duplicate project ID ----
      const index = await this.loadIndex();
      if (index.projects.some((p) => p.id === id)) {
        throw new Error(`Project "${sourceMeta.name}" is already imported (id: ${id})`);
      }

      // ---- 3. Resolve engine from the linked database ----
      let engine: string | undefined;
      try {
        const db: DBMeta | undefined = await dbStoreInstance.getDB(databaseId);
        engine = db?.type;
      } catch {
        // db may not exist yet
      }

      // ---- 4. Register the sourcePath so projectDir() resolves correctly ----
      this.sourcePathCache.set(id, sourcePath);

      // Ensure subdirectories exist in the source dir (they should,
      // but be defensive)
      for (const sub of ["schema", "diagrams", "queries"]) {
        ensureDir(path.join(sourcePath, sub));
      }

      // ---- 5. DO NOT modify relwave.json or sub-resource files ----
      //      relwave.json keeps the original projectId & databaseId
      //      so forks/clones never produce unnecessary diffs.

      // ---- 6. Ensure .gitignore exists in source dir ----
      await this.ensureGitignore(id);

      // ---- 7. Write databaseId to local config (git-ignored) ----
      const localConfig: LocalConfig = { databaseId };
      const localPath = path.join(sourcePath, PROJECT_FILES.localConfig);
      const existingLocal = fsSync.existsSync(localPath)
        ? await this.readJSON<LocalConfig>(localPath)
        : null;
      await this.writeJSON(localPath, { ...existingLocal, ...localConfig });

      // ---- 8. Add to the global index ----
      const now = new Date().toISOString();
      index.projects.push({
        id,
        name: sourceMeta.name,
        description: sourceMeta.description,
        engine: engine ?? sourceMeta.engine,
        databaseId,
        sourcePath,
        createdAt: sourceMeta.createdAt ?? now,
        updatedAt: now,
      });
      await this.saveIndex(index);

      // ---- 9. Return effective metadata (with local databaseId) ----
      return {
        ...sourceMeta,
        engine: engine ?? sourceMeta.engine,
        databaseId,
        sourcePath,
      };
    });
  }
}

// Singleton instance
export const projectStoreInstance = new ProjectStore();
