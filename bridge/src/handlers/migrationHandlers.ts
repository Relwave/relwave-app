import { Rpc, DBType } from "../types";
import { DatabaseService } from "../services/databaseService";
import { QueryExecutor } from "../services/queryExecutor";
import { getConnector } from "../services/connectorRegistry";
import { Logger } from "pino";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import { projectStoreInstance, type SchemaSnapshot } from "../services/projectStore";
import {
  mongoMigrationEngine,
  resolveMongoMigrationsDir,
  validateSafeFilePath,
} from "../services/mongoMigrationEngine";
import { selectDb, MongoApiError } from "../connectors/mongo";
import { gitServiceInstance } from "../services/gitService";
import { normalizeSchemaFile, normalizeDialect } from "../services/schemaSnapshotNormalizer";
import { diffSchemas } from "../services/schemaDiffEngine";
import { introspectLiveCanonicalAST } from "../services/liveSchemaIntrospector";
import {
  generateMigrationFromDiff,
  generateIndexMigration,
  type GeneratedMigrationResult,
} from "../services/migrationGenerator";
import type { CanonicalSchemaAST, SchemaDiffResult } from "../types/schemaDiff";

function incrementMigrationVersion(version: string): string {
  const m = version.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const next = new Date(
      Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s) + 1),
    );
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}${pad(next.getUTCHours())}${pad(next.getUTCMinutes())}${pad(next.getUTCSeconds())}`;
  }
  if (/^\d+$/.test(version)) {
    return (BigInt(version) + 1n).toString();
  }
  return `${version}_1`;
}

type SchemaDiffResultWithCoverage = SchemaDiffResult & {
  coverageWarnings?: string[];
};

function filterIncompleteViewDiffs(
  diff: SchemaDiffResult,
  rawSourceSchemas?: Array<{ name?: string; views?: unknown }>,
  rawTargetSchemas?: Array<{ name?: string; views?: unknown }>,
): SchemaDiffResultWithCoverage {
  const sourceMissingViews = new Set<string>();
  for (const s of rawSourceSchemas || []) {
    if (s && typeof s.name === "string" && !Array.isArray(s.views)) {
      sourceMissingViews.add(s.name);
    }
  }
  const targetMissingViews = new Set<string>();
  for (const s of rawTargetSchemas || []) {
    if (s && typeof s.name === "string" && !Array.isArray(s.views)) {
      targetMissingViews.add(s.name);
    }
  }
  if (sourceMissingViews.size === 0 && targetMissingViews.size === 0) {
    return diff;
  }

  const coverageWarnings: string[] = [];
  if (sourceMissingViews.size > 0) {
    coverageWarnings.push(
      `Source schema snapshot omitted view definitions for schema(s): ${[...sourceMissingViews].sort().join(", ")}; unverified view additions could not be compared.`,
    );
  }
  if (targetMissingViews.size > 0) {
    coverageWarnings.push(
      `Target schema snapshot omitted view definitions for schema(s): ${[...targetMissingViews].sort().join(", ")}; unverified view drops could not be compared.`,
    );
  }

  const items = diff.items.filter((item) => {
    const schemaName = item.schema || "";
    if (item.type === "VIEW_ADDED" && sourceMissingViews.has(schemaName)) {
      return false;
    }
    if (item.type === "VIEW_DROPPED" && targetMissingViews.has(schemaName)) {
      return false;
    }
    return true;
  });

  if (items.length === diff.items.length) {
    return {
      ...diff,
      coverageWarnings,
    };
  }

  const summary = { total: items.length, safe: 0, warning: 0, destructive: 0 };
  for (const item of items) {
    summary[item.severity]++;
  }
  return {
    ...diff,
    hasChanges: items.length > 0,
    summary,
    items,
    coverageWarnings,
  };
}

class RpcInputError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class MigrationHandlers {
  constructor(
    private rpc: Rpc,
    private logger: Logger,
    private dbService: DatabaseService,
    private queryExecutor: QueryExecutor,
  ) {}

  private sendMigrationError(id: number | string, e: any, contextMsg: string): void {
    this.logger?.error({ e }, contextMsg);
    if (e instanceof MongoApiError || e instanceof RpcInputError) {
      this.rpc.sendError(id, { code: e.code, message: e.message });
    } else {
      this.rpc.sendError(id, {
        code: e?.code || "IO_ERROR",
        message: String(e?.message || e),
      });
    }
  }

  private async resolveProjectRoot(
    dbId: string,
    customRoot?: string,
    projectId?: string,
  ): Promise<string> {
    if (customRoot) return customRoot;
    // Prefer explicit projectId so shared-database projects get the right directory
    if (projectId) {
      return projectStoreInstance.resolveProjectDir(projectId);
    }
    const project = await projectStoreInstance.getProjectByDatabaseId(dbId);
    if (project) {
      return projectStoreInstance.resolveProjectDir(project.id);
    }
    const { CONFIG_FOLDER } = await import("../utils/config");
    return path.join(CONFIG_FOLDER, "projects", dbId);
  }

  private async resolveSqlMigrationsDir(dbId?: string, projectId?: string): Promise<string> {
    if (projectId) {
      // When both projectId and dbId are supplied, verify they match to prevent
      // executing project A's migrations against database B.
      if (dbId) {
        const project = await projectStoreInstance.getProject(projectId);
        if (project && project.databaseId && project.databaseId !== dbId) {
          throw new RpcInputError(
            "PROJECT_DB_MISMATCH",
            `Project '${projectId}' is linked to database '${project.databaseId}', not '${dbId}'.`,
          );
        }
      }
      return projectStoreInstance.resolveProjectMigrationsDir(projectId);
    }
    if (dbId) {
      return projectStoreInstance.resolveMigrationsDir(dbId);
    }
    throw new RpcInputError("BAD_REQUEST", "Missing dbId or projectId");
  }

  private async refreshProjectSchemaSnapshot(
    projectId: string,
    dbId: string,
    conn: unknown,
    dbType: DBType,
    contextLabel: string,
  ): Promise<string> {
    let schemaHash = "";
    try {
      let liveSchemas: SchemaSnapshot[] = [];
      if (typeof this.dbService.withConnection === "function") {
        const liveAst = await introspectLiveCanonicalAST(this.dbService, this.queryExecutor, dbId);
        liveSchemas = liveAst.schemas as SchemaSnapshot[];
      } else {
        const dbSchema = (await this.queryExecutor.listSchemas(conn, dbType)) as any;
        if (
          dbSchema?.hasIncompleteMetadata ||
          dbSchema?.schemas?.some((s: any) => s?.isMetadataIncomplete)
        ) {
          this.logger?.warn(
            { dbId, projectId },
            "Skipping schema snapshot refresh due to incomplete metadata from failed getSchemaMetadataBatch",
          );
          return "";
        }
        liveSchemas = dbSchema?.schemas || [];
      }
      const computedHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(liveSchemas))
        .digest("hex");
      await projectStoreInstance.saveSchema(projectId, liveSchemas, computedHash, dbType);
      schemaHash = computedHash;
      try {
        this.rpc?.sendNotification?.("project.schema_changed", {
          projectId,
          newHash: schemaHash,
        });
      } catch (notifyErr) {
        this.logger?.warn(
          { err: notifyErr },
          `Failed to send project.schema_changed notification after ${contextLabel}`,
        );
      }
    } catch (schemaErr) {
      this.logger?.warn(
        { err: schemaErr },
        `Failed to auto-refresh project schema after ${contextLabel}`,
      );
    }
    return schemaHash;
  }

  private writeMigrationFileExclusive(
    migrationsDir: string,
    initialGenerated: GeneratedMigrationResult,
    regenerateWithVersion: (version: string) => GeneratedMigrationResult,
  ): { filepath: string; generated: GeneratedMigrationResult } {
    if (!fs.existsSync(migrationsDir)) {
      fs.mkdirSync(migrationsDir, { recursive: true });
    }

    let candidate = initialGenerated;
    for (let attempt = 0; attempt < 100; attempt++) {
      const existingFiles = fs.readdirSync(migrationsDir);
      if (existingFiles.some((f) => f.startsWith(`${candidate.version}_`))) {
        candidate = regenerateWithVersion(incrementMigrationVersion(candidate.version));
        continue;
      }

      const filepath = path.join(migrationsDir, candidate.filename);
      validateSafeFilePath(filepath, migrationsDir);

      try {
        fs.writeFileSync(filepath, candidate.content, { encoding: "utf8", flag: "wx" });
        return { filepath, generated: candidate };
      } catch (err: any) {
        if (err?.code === "EEXIST") {
          candidate = regenerateWithVersion(incrementMigrationVersion(candidate.version));
          continue;
        }
        throw err;
      }
    }

    throw new RpcInputError(
      "CONFLICT",
      "Could not allocate a unique migration version after multiple collisions.",
    );
  }

  async handleListMigrations(params: any, id: number | string) {
    try {
      const { projectId, projectRoot: customRoot } = params || {};
      let { dbId } = params || {};
      if (!dbId && projectId) {
        const project = await projectStoreInstance.getProject(projectId);
        if (!project?.databaseId) {
          return this.rpc.sendError(id, {
            code: "BAD_REQUEST",
            message: "Project has no linked database",
          });
        }
        dbId = project.databaseId;
      }
      if (!dbId) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId",
        });
      }

      const { conn, dbType } = await this.dbService.getDatabaseConnection(dbId);
      if (dbType === "mongodb") {
        const db = selectDb(conn);
        const projectRoot = await this.resolveProjectRoot(dbId, customRoot, projectId);
        const data = await mongoMigrationEngine.listMigrations(db, projectRoot);
        return this.rpc.sendResponse(id, { ok: true, data });
      }

      // SQL fallback
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);
      const { loadLocalMigrations } = await import("../utils/baselineMigration");
      const localMigrations = await loadLocalMigrations(migrationsDir);
      const connector = getConnector(dbType) as any;
      const appliedMigrations = await connector.listAppliedMigrations(conn);
      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          appliedMigrations,
          localMigrations,
        },
      });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.list failed");
    }
  }

  async handleValidateMigration(params: any, id: number | string) {
    try {
      const { dbId, manifest } = params || {};
      if (!manifest) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing manifest",
        });
      }

      if (dbId) {
        const { dbType } = await this.dbService.getDatabaseConnection(dbId);
        if (dbType === "mongodb") {
          const data = mongoMigrationEngine.validateManifest(manifest);
          return this.rpc.sendResponse(id, { ok: true, data });
        }
      }

      const data = mongoMigrationEngine.validateManifest(manifest);
      this.rpc.sendResponse(id, { ok: true, data });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.validate failed");
    }
  }

  async handleGetMigrationStatus(params: any, id: number | string) {
    try {
      const { dbId, migrationId } = params || {};
      if (!dbId) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId",
        });
      }

      const { conn, dbType } = await this.dbService.getDatabaseConnection(dbId);
      if (dbType === "mongodb") {
        const db = selectDb(conn);
        const data = await mongoMigrationEngine.getMigrationStatus(db, migrationId);
        return this.rpc.sendResponse(id, { ok: true, data });
      }

      return this.rpc.sendError(id, {
        code: "BAD_REQUEST",
        message: "migration.getStatus is currently supported only for MongoDB",
      });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.getStatus failed");
    }
  }

  async handleGenerateCreateMigration(params: any, id: number | string) {
    try {
      const { dbId, projectId, schemaName, tableName, columns, foreignKeys = [] } = params || {};

      if (!dbId || !schemaName || !tableName || !columns) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing required parameters",
        });
      }

      const { dbType } = await this.dbService.getDatabaseConnection(dbId);
      if (dbType === "mongodb" || dbType === "redis") {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: `Migrations are not supported for ${dbType === "redis" ? "Redis" : "MongoDB"} databases`,
        });
      }
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      // Generate migration file
      const { generateCreateTableMigration, writeMigrationFile } =
        await import("../utils/migrationGenerator");
      const migration = generateCreateTableMigration({
        schemaName,
        tableName,
        columns,
        foreignKeys,
        dbType,
      });

      const filepath = writeMigrationFile(migrationsDir, migration);

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          version: migration.version,
          filename: migration.filename,
          filepath,
        },
      });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.generateCreate failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  async handleGenerateAlterMigration(params: any, id: number | string) {
    try {
      const { dbId, projectId, schemaName, tableName, operations } = params || {};

      if (!dbId || !schemaName || !tableName || !operations) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing required parameters",
        });
      }

      const { dbType } = await this.dbService.getDatabaseConnection(dbId);
      if (dbType === "mongodb" || dbType === "redis") {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: `Migrations are not supported for ${dbType === "redis" ? "Redis" : "MongoDB"} databases`,
        });
      }
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      // Generate migration file
      const { generateAlterTableMigration, writeMigrationFile } =
        await import("../utils/migrationGenerator");
      const migration = generateAlterTableMigration({
        schemaName,
        tableName,
        operations,
        dbType,
      });

      const filepath = writeMigrationFile(migrationsDir, migration);

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          version: migration.version,
          filename: migration.filename,
          filepath,
        },
      });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.generateAlter failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  async handleGenerateDropMigration(params: any, id: number | string) {
    try {
      const {
        dbId,
        projectId,
        schemaName,
        tableName,
        mode = "RESTRICT",
        columns: passedColumns,
        foreignKeys: passedForeignKeys,
      } = params || {};

      if (!dbId || !schemaName || !tableName) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing required parameters",
        });
      }

      const { conn, dbType } = await this.dbService.getDatabaseConnection(dbId);
      if (dbType === "mongodb" || dbType === "redis") {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: `Migrations are not supported for ${dbType === "redis" ? "Redis" : "MongoDB"} databases`,
        });
      }
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      let columns = passedColumns;
      let foreignKeys = passedForeignKeys;

      // 1. Introspect columns and foreign keys from live database before dropping
      if (!columns || !Array.isArray(columns) || columns.length === 0) {
        try {
          const connector = getConnector(dbType) as any;
          if (typeof connector.getTableDetails === "function") {
            const tableDetails = await connector.getTableDetails(conn, schemaName, tableName);
            if (tableDetails && tableDetails.length > 0) {
              columns = tableDetails.map((col: any) => ({
                name: col.name,
                type: col.type,
                not_nullable: Boolean(col.not_nullable),
                default_value: col.default_value,
                is_primary_key: Boolean(col.is_primary_key),
              }));
            }
          }
          if (
            (!foreignKeys || foreignKeys.length === 0) &&
            typeof connector.listForeignKeys === "function"
          ) {
            foreignKeys = await connector.listForeignKeys(conn, schemaName, tableName);
          }
        } catch (inspectErr) {
          this.logger?.warn(
            { err: inspectErr },
            "Could not inspect table before drop migration generation",
          );
        }
      }

      // 2. If table was already dropped or live inspection failed, fall back to project schema snapshot
      if (!columns || columns.length === 0) {
        try {
          const project = projectId
            ? await projectStoreInstance.getProject(projectId)
            : await projectStoreInstance.getProjectByDatabaseId(dbId);
          if (project) {
            const schemaFile = await projectStoreInstance.getSchema(project.id);
            const schemaGroup = schemaFile?.schemas?.find((s: any) => s.name === schemaName);
            const tableSnap = schemaGroup?.tables?.find((t: any) => t.name === tableName);
            if (tableSnap?.columns?.length) {
              columns = tableSnap.columns.map((c: any) => ({
                name: c.name,
                type: c.type,
                not_nullable: !c.nullable,
                default_value: c.defaultValue,
                is_primary_key: Boolean(c.isPrimaryKey),
              }));
            }
          }
        } catch (snapErr) {
          this.logger?.warn(
            { err: snapErr },
            "Could not load schema snapshot before drop migration generation",
          );
        }
      }

      // Generate migration file with reverse CREATE TABLE in downSQL
      const { generateDropTableMigration, writeMigrationFile } =
        await import("../utils/migrationGenerator");
      const migration = generateDropTableMigration({
        schemaName,
        tableName,
        mode,
        columns,
        foreignKeys,
        dbType,
      });

      const filepath = writeMigrationFile(migrationsDir, migration);

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          version: migration.version,
          filename: migration.filename,
          filepath,
        },
      });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.generateDrop failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  async handleApplyMigration(params: any, id: number | string) {
    try {
      const { projectId, version, dryRun, projectRoot: customRoot, ownerId } = params || {};
      let { dbId } = params || {};

      if (!dbId && projectId) {
        const project = await projectStoreInstance.getProject(projectId);
        if (!project?.databaseId) {
          return this.rpc.sendError(id, {
            code: "BAD_REQUEST",
            message: "Project has no linked database",
          });
        }
        dbId = project.databaseId;
      }

      if (!dbId) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId",
        });
      }

      const dbConn = await this.dbService.getDatabaseConnection(dbId);
      if (dbConn.dbType === "mongodb") {
        const readOnly = Boolean(
          (dbConn.db as any)?.readonly ||
          (dbConn.db as any)?.readOnly ||
          (dbConn.conn as any)?.readonly ||
          (dbConn.conn as any)?.readOnly,
        );
        if (readOnly) {
          return this.rpc.sendError(id, {
            code: "MONGO_READ_ONLY",
            message: "Database is in read-only mode",
          });
        }

        const db = selectDb(dbConn.conn);
        const projectRoot = await this.resolveProjectRoot(dbId, customRoot, projectId);
        const data = await mongoMigrationEngine.applyMigration(db, projectRoot, version, {
          dryRun,
          readOnly,
          ownerId,
        });
        return this.rpc.sendResponse(id, { ok: true, data });
      }

      if (!version) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId or version",
        });
      }

      const { conn, dbType } = dbConn;
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      // Find migration file
      const { listMigrationFiles } = await import("../utils/migrationFileReader");
      const files = listMigrationFiles(migrationsDir);
      const migrationFile = files.find((f) => f.startsWith(version));

      if (!migrationFile) {
        return this.rpc.sendError(id, {
          code: "NOT_FOUND",
          message: `Migration file not found for version: ${version}`,
        });
      }

      const migrationFilePath = path.join(migrationsDir, migrationFile);

      const connector = getConnector(dbType) as any;
      await connector.applyMigration(conn, migrationFilePath);

      // Hook syncMigrationFiles
      try {
        const { projectStoreInstance } = await import("../services/projectStore");
        const { gitServiceInstance } = await import("../services/gitService");
        const { writeMigrationLock } = await import("../services/migrationLock");

        const project = projectId
          ? await projectStoreInstance.getProject(projectId)
          : await projectStoreInstance.getProjectByDatabaseId(dbId);
        if (project) {
          // Refresh schema from DB so project schema.json stays up-to-date with newly created tables/columns/views
          let schemaHash = await this.refreshProjectSchemaSnapshot(
            project.id,
            dbId,
            conn,
            dbType,
            "migration apply",
          );

          // Update Migration Lock first so it gets included in the git sync commit
          const appliedMigrations = await connector.listAppliedMigrations(conn);

          if (!schemaHash) {
            const schemaFile = await projectStoreInstance.getSchema(project.id);
            schemaHash = (schemaFile as any)?.schemaHash || "";
          }

          const appliedVersions = appliedMigrations.map((m: any) => m.version);
          await writeMigrationLock(dbId, schemaHash, appliedVersions, migrationsDir);

          const projectDir = await projectStoreInstance.resolveProjectDir(project.id);
          if (projectDir) {
            const syncResult = await gitServiceInstance.syncMigrationFiles(projectDir);
            if (syncResult.error) {
              this.logger?.warn(
                { error: syncResult.error },
                "Git sync failed after migration apply",
              );
            }
            try {
              await gitServiceInstance.syncSchemaFile(projectDir);
            } catch {}
          }
        }
      } catch (syncErr) {
        this.logger?.error({ err: syncErr }, "syncMigrationFiles/lock hook failed");
      }

      this.rpc.sendResponse(id, { ok: true });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.apply failed");
    }
  }

  async handleApplyMigrations(params: any, id: number | string) {
    try {
      const { projectId } = params || {};
      let { dbId } = params || {};

      // Resolve dbId from projectId if not directly provided
      if (!dbId && projectId) {
        const project = await projectStoreInstance.getProject(projectId);
        if (!project?.databaseId) {
          return this.rpc.sendError(id, {
            code: "BAD_REQUEST",
            message: "Project has no linked database",
          });
        }
        dbId = project.databaseId;
      }
      if (!dbId)
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId or projectId",
        });

      const { conn, dbType } = await this.dbService.getDatabaseConnection(dbId);
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      const { loadLocalMigrations } = await import("../utils/baselineMigration");
      const localMigrations = await loadLocalMigrations(migrationsDir);

      const connector = getConnector(dbType) as any;
      const appliedMigrations = await connector.listAppliedMigrations(conn);
      const appliedSet = new Set(appliedMigrations.map((m: any) => m.version));

      const pending = localMigrations
        .filter((m) => !appliedSet.has(m.version))
        .sort((a, b) => a.version.localeCompare(b.version));

      for (const migration of pending) {
        const migrationFile = (await fs.promises.readdir(migrationsDir)).find((f) =>
          f.startsWith(migration.version),
        );
        if (!migrationFile)
          throw new Error(`Migration file not found for version: ${migration.version}`);

        const migrationFilePath = path.join(migrationsDir, migrationFile);
        await connector.applyMigration(conn, migrationFilePath);
      }

      try {
        const { projectStoreInstance } = await import("../services/projectStore");
        const { writeMigrationLock } = await import("../services/migrationLock");
        const project = projectId
          ? await projectStoreInstance.getProject(projectId)
          : await projectStoreInstance.getProjectByDatabaseId(dbId);
        if (project) {
          let schemaHash = await this.refreshProjectSchemaSnapshot(
            project.id,
            dbId,
            conn,
            dbType,
            "applyMigrations",
          );

          if (!schemaHash) {
            const schemaFile = await projectStoreInstance.getSchema(project.id);
            schemaHash = (schemaFile as any)?.schemaHash || "";
          }
          const updatedApplied = await connector.listAppliedMigrations(conn);
          await writeMigrationLock(
            dbId,
            schemaHash,
            updatedApplied.map((m: any) => m.version),
            migrationsDir,
          );

          const projectDir = await projectStoreInstance.resolveProjectDir(project.id);
          if (projectDir) {
            try {
              const { gitServiceInstance } = await import("../services/gitService");
              await gitServiceInstance.syncMigrationFiles(projectDir);
              await gitServiceInstance.syncSchemaFile(projectDir);
            } catch {}
          }
        }
      } catch (syncErr) {
        this.logger?.error({ err: syncErr }, "Lock hook failed");
      }

      this.rpc.sendResponse(id, { ok: true, count: pending.length });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.applyMigrations failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  async handleApplySnapshot(params: any, id: number | string) {
    try {
      const { projectId } = params || {};
      let { dbId } = params || {};
      const { projectStoreInstance } = await import("../services/projectStore");

      // Resolve dbId from projectId if not directly provided
      if (!dbId && projectId) {
        const project = await projectStoreInstance.getProject(projectId);
        if (!project?.databaseId) {
          return this.rpc.sendError(id, {
            code: "BAD_REQUEST",
            message: "Project has no linked database",
          });
        }
        dbId = project.databaseId;
      }
      if (!dbId)
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId or projectId",
        });

      const { conn, dbType } = await this.dbService.getDatabaseConnection(dbId);

      const project = projectId
        ? await projectStoreInstance.getProject(projectId)
        : await projectStoreInstance.getProjectByDatabaseId(dbId);
      if (!project) throw new Error("Project not found for database");
      const snapshot = await projectStoreInstance.getSchema(project.id);
      if (!snapshot) throw new Error("Schema snapshot not found");

      const { generateBaselineSQL } = await import("../utils/baselineMigration");
      const baselineSQL = generateBaselineSQL(snapshot, Date.now().toString(), "apply_snapshot");

      const connector = getConnector(dbType) as any;

      // For full snapshot apply, we assume DB is empty or we should drop it.
      // A full implementation would drop tables here.
      // For now, we write the SQL and apply it.

      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);
      const versionStr = Date.now().toString();
      const baselinePath = path.join(migrationsDir, `${versionStr}_apply_snapshot.sql`);
      fs.writeFileSync(baselinePath, baselineSQL, "utf8");

      await connector.applyMigration(conn, baselinePath);

      if (fs.existsSync(baselinePath)) fs.unlinkSync(baselinePath);

      try {
        const { writeMigrationLock } = await import("../services/migrationLock");
        const schemaHash = (snapshot as any)?.schemaHash || "";
        const updatedApplied = await connector.listAppliedMigrations(conn);
        await writeMigrationLock(
          dbId,
          schemaHash,
          updatedApplied.map((m: any) => m.version),
          migrationsDir,
        );
      } catch (syncErr) {
        this.logger?.error({ err: syncErr }, "Lock hook failed");
      }

      this.rpc.sendResponse(id, { ok: true });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.applySnapshot failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  async handleRollbackMigration(params: any, id: number | string) {
    try {
      const { projectId, version, force, projectRoot: customRoot, ownerId } = params || {};
      let { dbId } = params || {};

      if (!dbId && projectId) {
        const project = await projectStoreInstance.getProject(projectId);
        if (!project?.databaseId) {
          return this.rpc.sendError(id, {
            code: "BAD_REQUEST",
            message: "Project has no linked database",
          });
        }
        dbId = project.databaseId;
      }

      if (!dbId || !version) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId or version",
        });
      }

      const dbConn = await this.dbService.getDatabaseConnection(dbId);
      if (dbConn.dbType === "mongodb") {
        const readOnly = Boolean(
          (dbConn.db as any)?.readonly ||
          (dbConn.db as any)?.readOnly ||
          (dbConn.conn as any)?.readonly ||
          (dbConn.conn as any)?.readOnly,
        );
        if (readOnly) {
          return this.rpc.sendError(id, {
            code: "MONGO_READ_ONLY",
            message: "Database is in read-only mode",
          });
        }

        const db = selectDb(dbConn.conn);
        const projectRoot = await this.resolveProjectRoot(dbId, customRoot, projectId);
        const data = await mongoMigrationEngine.rollbackMigration(db, version, projectRoot, {
          readOnly,
          force,
          ownerId,
        });
        return this.rpc.sendResponse(id, { ok: true, data });
      }

      const { conn, dbType } = dbConn;
      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      // Find migration file
      const { listMigrationFiles } = await import("../utils/migrationFileReader");
      const files = listMigrationFiles(migrationsDir);
      const migrationFile = files.find((f) => f.startsWith(version));

      if (!migrationFile) {
        return this.rpc.sendError(id, {
          code: "NOT_FOUND",
          message: `Migration file not found for version: ${version}`,
        });
      }

      const migrationFilePath = path.join(migrationsDir, migrationFile);

      const connector = getConnector(dbType) as any;
      await connector.rollbackMigration(conn, version, migrationFilePath);

      // Hook syncMigrationFiles and Lock Update
      try {
        const { projectStoreInstance } = await import("../services/projectStore");
        const { gitServiceInstance } = await import("../services/gitService");
        const { writeMigrationLock } = await import("../services/migrationLock");

        const project = projectId
          ? await projectStoreInstance.getProject(projectId)
          : await projectStoreInstance.getProjectByDatabaseId(dbId);
        if (project) {
          let schemaHash = await this.refreshProjectSchemaSnapshot(
            project.id,
            dbId,
            conn,
            dbType,
            "migration rollback",
          );

          // Update Migration Lock first so it gets included in the git sync commit
          const appliedMigrations = await connector.listAppliedMigrations(conn);

          if (!schemaHash) {
            const schemaFile = await projectStoreInstance.getSchema(project.id);
            schemaHash = (schemaFile as any)?.schemaHash || "";
          }

          const appliedVersions = appliedMigrations.map((m) => m.version);
          await writeMigrationLock(dbId, schemaHash, appliedVersions, migrationsDir);

          const projectDir = await projectStoreInstance.resolveProjectDir(project.id);
          if (projectDir) {
            const syncResult = await gitServiceInstance.syncMigrationFiles(projectDir);
            if (syncResult.error) {
              this.logger?.warn(
                { error: syncResult.error },
                "Git sync failed after migration rollback",
              );
            }
            try {
              await gitServiceInstance.syncSchemaFile(projectDir);
            } catch {}
          }
        }
      } catch (syncErr) {
        this.logger?.error({ err: syncErr }, "syncMigrationFiles/lock hook failed");
      }

      this.rpc.sendResponse(id, { ok: true });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.rollback failed");
    }
  }

  async handleDeleteMigration(params: any, id: number | string) {
    try {
      const { dbId, projectId, version } = params || {};

      if ((!dbId && !projectId) || !version) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId/projectId or version",
        });
      }

      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      // Find and delete migration file
      const { listMigrationFiles } = await import("../utils/migrationFileReader");
      const files = listMigrationFiles(migrationsDir);
      const migrationFile = files.find((f) => f.startsWith(version));

      if (!migrationFile) {
        return this.rpc.sendError(id, {
          code: "NOT_FOUND",
          message: `Migration file not found for version: ${version}`,
        });
      }

      const migrationFilePath = path.join(migrationsDir, migrationFile);
      fs.unlinkSync(migrationFilePath);

      this.rpc.sendResponse(id, { ok: true });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.delete failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  async handleGetMigrationSQL(params: any, id: number | string) {
    try {
      const { dbId, projectId, version } = params || {};

      if ((!dbId && !projectId) || !version) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing dbId/projectId or version",
        });
      }

      const migrationsDir = await this.resolveSqlMigrationsDir(dbId, projectId);

      // Find and read migration file
      const { listMigrationFiles, readMigrationFile } =
        await import("../utils/migrationFileReader");
      const files = listMigrationFiles(migrationsDir);
      const migrationFile = files.find((f) => f.startsWith(version));

      if (!migrationFile) {
        return this.rpc.sendError(id, {
          code: "NOT_FOUND",
          message: `Migration file not found for version: ${version}`,
        });
      }

      const migrationFilePath = path.join(migrationsDir, migrationFile);
      const migration = readMigrationFile(migrationFilePath);

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          up: migration.upSQL,
          down: migration.downSQL,
        },
      });
    } catch (e: any) {
      this.logger?.error({ e }, "migration.getSQL failed");
      this.rpc.sendError(id, { code: "IO_ERROR", message: String(e) });
    }
  }

  /**
   * Resolves source & target CanonicalSchemaASTs and computes their SchemaDiffResult
   * for `live-vs-snapshot`, `live-vs-ref`, or `ref-vs-ref` modes.
   */
  private async resolveSchemaDiff(params: {
    projectId?: string;
    mode?: string;
    sourceRef?: string;
    targetRef?: string;
    detectRenames?: boolean;
  }): Promise<{
    project: any;
    sourceAST: CanonicalSchemaAST;
    targetAST: CanonicalSchemaAST;
    diff: SchemaDiffResult;
  }> {
    const { projectId, mode = "live-vs-snapshot", sourceRef, targetRef, detectRenames } = params;
    const renameOpt = detectRenames !== undefined ? { detectRenames } : {};
    if (!projectId) {
      throw new RpcInputError("BAD_REQUEST", "Missing projectId");
    }

    const project = await projectStoreInstance.getProject(projectId);
    if (!project) {
      throw new RpcInputError("NOT_FOUND", "Project not found");
    }

    const schemaRelPath = "schema/schema.json";

    if (mode === "live-vs-snapshot") {
      if (!project.databaseId) {
        throw new RpcInputError("BAD_REQUEST", "Project has no database ID");
      }
      const savedSchema = await projectStoreInstance.getSchema(projectId);
      if (!savedSchema) {
        throw new RpcInputError("NOT_FOUND", "No saved schema snapshot found for project");
      }

      const targetAST = await introspectLiveCanonicalAST(
        this.dbService,
        this.queryExecutor,
        project.databaseId,
      );

      const projectDialect = project.engine ? normalizeDialect(project.engine) : undefined;
      const savedDialectRaw = (savedSchema as any).dialect;

      // Known valid engine dialects — a saved snapshot with one of these labels came from
      // that engine and must not be treated as stale when it differs from the live dialect
      // (the project was relinked to a different engine; the user needs a fresh snapshot).
      const knownDialects = new Set([
        "postgres",
        "postgresql",
        "mysql",
        "mariadb",
        "sqlite",
        "duckdb",
        "clickhouse",
        "mongodb",
      ]);
      const savedIsKnownEngine =
        typeof savedDialectRaw === "string" && knownDialects.has(savedDialectRaw);

      // Repair only when: (a) dialect is missing/unknown, or (b) the legacy
      // sqlite-label bug (snapshot saved as "sqlite" for a non-sqlite engine).
      const isStaleDialect =
        !savedDialectRaw ||
        savedDialectRaw === "unknown" ||
        (savedDialectRaw === "sqlite" &&
          targetAST.dialect !== "sqlite" &&
          projectDialect === targetAST.dialect);

      // If the snapshot is from a genuinely different engine (relinked DB), do not
      // normalize it under the live dialect — require a fresh snapshot instead.
      const isCrossEngineSnapshot =
        savedIsKnownEngine && savedDialectRaw !== targetAST.dialect && !isStaleDialect;

      let sourceAST: CanonicalSchemaAST;
      if (isCrossEngineSnapshot) {
        // The snapshot was captured from a different engine — cannot safely compare.
        // Fail early so the user knows they need a fresh snapshot.
        throw new RpcInputError(
          "SCHEMA_DIALECT_MISMATCH",
          `Saved schema snapshot dialect '${savedDialectRaw}' does not match the live database dialect '${targetAST.dialect}'. Capture a new snapshot after relinking the database.`,
        );
      } else if (isStaleDialect) {
        try {
          await projectStoreInstance.repairSchemaDialect(
            projectId,
            savedSchema.schemaHash,
            savedSchema.cachedAt,
            targetAST.dialect,
          );
        } catch {
          // Best-effort repair; normalize with live dialect below either way
        }
        sourceAST = normalizeSchemaFile(savedSchema, targetAST.dialect);
      } else {
        sourceAST = normalizeSchemaFile(savedSchema);
      }

      const rawDiff = diffSchemas(sourceAST, targetAST, {
        sourceLabel: "snapshot",
        targetLabel: "live",
        ...renameOpt,
      });
      const diff = filterIncompleteViewDiffs(rawDiff, savedSchema.schemas, undefined);
      return { project, sourceAST, targetAST, diff };
    }

    if (mode === "live-vs-ref") {
      if (!project.databaseId) {
        throw new RpcInputError("BAD_REQUEST", "Project has no database ID");
      }
      if (!targetRef) {
        throw new RpcInputError("BAD_REQUEST", "Missing targetRef");
      }

      const projectDir = await projectStoreInstance.resolveProjectDir(projectId);
      const rawRefJson = await gitServiceInstance.getFileAtRef(
        projectDir,
        schemaRelPath,
        targetRef,
      );
      if (rawRefJson === null) {
        throw new RpcInputError("NOT_FOUND", `Schema snapshot not found at ref ${targetRef}`);
      }

      const parsedRef = JSON.parse(rawRefJson);
      const sourceAST = await introspectLiveCanonicalAST(
        this.dbService,
        this.queryExecutor,
        project.databaseId,
      );
      const targetAST = normalizeSchemaFile(parsedRef);
      const rawDiff = diffSchemas(sourceAST, targetAST, {
        sourceLabel: "live",
        targetLabel: targetRef,
        ...renameOpt,
      });
      const diff = filterIncompleteViewDiffs(rawDiff, undefined, parsedRef?.schemas);
      return { project, sourceAST, targetAST, diff };
    }

    if (mode === "ref-vs-ref") {
      if (!sourceRef || !targetRef) {
        throw new RpcInputError("BAD_REQUEST", "Missing sourceRef or targetRef");
      }

      const projectDir = await projectStoreInstance.resolveProjectDir(projectId);
      const [rawSourceJson, rawTargetJson] = await Promise.all([
        gitServiceInstance.getFileAtRef(projectDir, schemaRelPath, sourceRef),
        gitServiceInstance.getFileAtRef(projectDir, schemaRelPath, targetRef),
      ]);

      if (rawSourceJson === null) {
        throw new RpcInputError("NOT_FOUND", `Schema snapshot not found at ref ${sourceRef}`);
      }
      if (rawTargetJson === null) {
        throw new RpcInputError("NOT_FOUND", `Schema snapshot not found at ref ${targetRef}`);
      }

      const parsedSource = JSON.parse(rawSourceJson);
      const parsedTarget = JSON.parse(rawTargetJson);
      const sourceAST = normalizeSchemaFile(parsedSource);
      const targetAST = normalizeSchemaFile(parsedTarget);
      const rawDiff = diffSchemas(sourceAST, targetAST, {
        sourceLabel: sourceRef,
        targetLabel: targetRef,
        ...renameOpt,
      });
      const diff = filterIncompleteViewDiffs(rawDiff, parsedSource?.schemas, parsedTarget?.schemas);
      return { project, sourceAST, targetAST, diff };
    }

    throw new RpcInputError("BAD_REQUEST", `Unsupported diff mode: ${mode}`);
  }

  /**
   * Compare two schema sources (live-vs-snapshot, live-vs-ref, ref-vs-ref)
   * and return a structured SchemaDiffResult.
   */
  async handleDiffSchema(params: any, id: number | string) {
    try {
      const { diff } = await this.resolveSchemaDiff(params || {});
      return this.rpc.sendResponse(id, { ok: true, data: diff });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.diffSchema failed");
    }
  }

  /**
   * Generate a SQL (.sql) or MongoDB (.mql.json) migration from a schema diff,
   * optionally persisting it to the project's migrations directory.
   */
  async handleGenerateFromDiff(params: any, id: number | string) {
    try {
      const {
        projectId,
        mode = "live-vs-snapshot",
        sourceRef,
        targetRef,
        detectRenames,
        name,
        version,
        save = false,
        acceptRenameIds,
        confirmDestructive = false,
        concurrentIndexes = false,
        expectedContentHash,
      } = params || {};

      const { sourceAST, targetAST, diff } = await this.resolveSchemaDiff({
        projectId,
        mode,
        sourceRef,
        targetRef,
        detectRenames,
      });

      const generated = generateMigrationFromDiff(diff, sourceAST, targetAST, {
        name,
        version,
        acceptRenameIds,
        concurrentIndexes,
      });

      const coverageWarnings = diff.coverageWarnings ?? [];
      if (!save) {
        return this.rpc.sendResponse(id, {
          ok: true,
          data: {
            format: generated.format,
            filename: generated.filename,
            version: generated.version,
            content: generated.content,
            upSql: generated.upSql,
            downSql: generated.downSql,
            manifest: generated.manifest,
            warnings: [...coverageWarnings, ...generated.warnings],
            hasDestructive: generated.hasDestructive,
            diff,
          },
        });
      }

      if (expectedContentHash) {
        const actualContentHash = crypto
          .createHash("sha256")
          .update(generated.content.replace(/\r\n/g, "\n"))
          .digest("hex");
        if (actualContentHash !== String(expectedContentHash).trim().toLowerCase()) {
          return this.rpc.sendError(id, {
            code: "STALE_PREVIEW_ERROR",
            message:
              "Schema or generated migration content changed since preview. Re-preview before saving.",
          });
        }
      }

      if (generated.hasDestructive && confirmDestructive !== true) {
        return this.rpc.sendError(id, {
          code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
          message:
            "Generated migration contains destructive operations. Pass confirmDestructive: true to save.",
        });
      }

      const migrationsDir =
        diff.dialect === "mongodb"
          ? resolveMongoMigrationsDir(await projectStoreInstance.resolveProjectDir(projectId))
          : await this.resolveSqlMigrationsDir(undefined, projectId);

      const { filepath, generated: saved } = this.writeMigrationFileExclusive(
        migrationsDir,
        generated,
        (nextVersion) =>
          generateMigrationFromDiff(diff, sourceAST, targetAST, {
            name,
            version: nextVersion,
            acceptRenameIds,
            concurrentIndexes,
          }),
      );

      return this.rpc.sendResponse(id, {
        ok: true,
        data: {
          version: saved.version,
          filename: saved.filename,
          filepath,
          format: saved.format,
          content: saved.content,
          upSql: saved.upSql,
          downSql: saved.downSql,
          manifest: saved.manifest,
          warnings: [...coverageWarnings, ...saved.warnings],
          hasDestructive: saved.hasDestructive,
          diff,
        },
      });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.generateFromDiff failed");
    }
  }

  /**
   * Scaffold a SQL (.sql) or MongoDB (.mql.json) migration for creating/dropping indexes,
   * optionally persisting it to the project's migrations directory.
   */
  async handleScaffoldIndexMigration(params: any, id: number | string) {
    try {
      const {
        projectId,
        name,
        version,
        save = false,
        confirmDestructive = false,
        concurrentIndexes = false,
        createIndexes = [],
        dropIndexes = [],
      } = params || {};

      if (!projectId) {
        throw new RpcInputError("BAD_REQUEST", "Missing projectId");
      }
      if (
        (!Array.isArray(createIndexes) || createIndexes.length === 0) &&
        (!Array.isArray(dropIndexes) || dropIndexes.length === 0)
      ) {
        throw new RpcInputError(
          "BAD_REQUEST",
          "At least one createIndexes or dropIndexes entry is required.",
        );
      }

      const project = await projectStoreInstance.getProject(projectId);
      if (!project) {
        throw new RpcInputError("NOT_FOUND", "Project not found");
      }

      let rawEngine = project.engine;
      if (!rawEngine && project.databaseId) {
        const { dbType } = await this.dbService.getDatabaseConnection(project.databaseId);
        rawEngine = dbType;
      }
      if (!rawEngine) {
        throw new RpcInputError(
          "BAD_REQUEST",
          "Project has no engine or databaseId to determine dialect",
        );
      }

      const dialect = normalizeDialect(rawEngine);
      const generated = generateIndexMigration({
        dialect,
        name,
        version,
        concurrentIndexes,
        createIndexes,
        dropIndexes,
      });

      if (!save) {
        return this.rpc.sendResponse(id, {
          ok: true,
          data: {
            version: generated.version,
            filename: generated.filename,
            format: generated.format,
            content: generated.content,
            upSql: generated.upSql,
            downSql: generated.downSql,
            manifest: generated.manifest,
            warnings: generated.warnings,
            hasDestructive: generated.hasDestructive,
          },
        });
      }

      if (generated.hasDestructive && confirmDestructive !== true) {
        return this.rpc.sendError(id, {
          code: "DESTRUCTIVE_CONFIRMATION_REQUIRED",
          message:
            "Generated index migration contains destructive operations. Pass confirmDestructive: true to save.",
        });
      }

      const migrationsDir =
        dialect === "mongodb"
          ? resolveMongoMigrationsDir(await projectStoreInstance.resolveProjectDir(projectId))
          : await this.resolveSqlMigrationsDir(undefined, projectId);

      const { filepath, generated: saved } = this.writeMigrationFileExclusive(
        migrationsDir,
        generated,
        (nextVersion) =>
          generateIndexMigration({
            dialect,
            name,
            version: nextVersion,
            concurrentIndexes,
            createIndexes,
            dropIndexes,
          }),
      );

      return this.rpc.sendResponse(id, {
        ok: true,
        data: {
          version: saved.version,
          filename: saved.filename,
          filepath,
          format: saved.format,
          content: saved.content,
          upSql: saved.upSql,
          downSql: saved.downSql,
          manifest: saved.manifest,
          warnings: saved.warnings,
          hasDestructive: saved.hasDestructive,
        },
      });
    } catch (e: any) {
      this.sendMigrationError(id, e, "migration.scaffoldIndexMigration failed");
    }
  }
}
