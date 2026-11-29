import { bridgeRequest } from "./bridgeClient";
import { analyticsService } from "../analytics";

export type SchemaDiffMode = "live-vs-snapshot" | "live-vs-ref" | "ref-vs-ref";
export type DiffSeverity = "safe" | "warning" | "destructive";

export interface SchemaDiffSummary {
  total: number;
  safe: number;
  warning: number;
  destructive: number;
}

export interface SchemaDiffItem {
  id: string;
  type: string;
  severity: DiffSeverity;
  schema?: string;
  tableOrCollection: string;
  objectName?: string;
  before?: unknown;
  after?: unknown;
  details: string;
  renameCandidate?: string;
}

export interface SchemaDiffResult {
  hasChanges: boolean;
  sourceLabel: string;
  targetLabel: string;
  dialect: string;
  summary: SchemaDiffSummary;
  items: SchemaDiffItem[];
  coverageWarnings?: string[];
}

export interface GeneratedMigrationResult {
  version?: string;
  filename: string;
  filepath?: string;
  format: "sql" | "mql";
  content: string;
  upSql?: string;
  downSql?: string;
  manifest?: Record<string, unknown>;
  warnings: string[];
  hasDestructive: boolean;
  diff: SchemaDiffResult;
}

export interface ScaffoldIndexCreateSpec {
  schema?: string;
  tableOrCollection: string;
  indexName: string;
  columns: string[];
  unique?: boolean;
}

export interface ScaffoldIndexDropSpec {
  schema?: string;
  tableOrCollection: string;
  indexName: string;
  columns?: string[];
  unique?: boolean;
  indexType?: string;
  sqlDefinition?: string;
  predicate?: string | null;
  isPartial?: boolean;
}

export interface ScaffoldIndexMigrationParams {
  projectId: string;
  name?: string;
  save?: boolean;
  confirmDestructive?: boolean;
  concurrentIndexes?: boolean;
  createIndexes?: ScaffoldIndexCreateSpec[];
  dropIndexes?: ScaffoldIndexDropSpec[];
}

export interface ScaffoldIndexMigrationResult {
  version?: string;
  filename: string;
  filepath?: string;
  format: "sql" | "mql";
  content: string;
  upSql?: string;
  downSql?: string;
  manifest?: unknown;
  warnings: string[];
  hasDestructive: boolean;
}

class MigrationService {
  /**
   * Generate CREATE TABLE migration file
   */
  async generateCreateMigration(params: {
    dbId: string;
    schemaName: string;
    tableName: string;
    columns: any[];
    foreignKeys?: any[];
  }): Promise<{ version: string; filename: string; filepath: string }> {
    try {
      const result = await bridgeRequest("migration.generateCreate", params);
      analyticsService.trackMigrationCreated();
      return result?.data;
    } catch (error: any) {
      console.error("Failed to generate create migration:", error);
      throw new Error(`Failed to generate migration: ${error.message}`);
    }
  }

  /**
   * Generate ALTER TABLE migration file
   */
  async generateAlterMigration(params: {
    dbId: string;
    schemaName: string;
    tableName: string;
    operations: any[];
  }): Promise<{ version: string; filename: string; filepath: string }> {
    try {
      const result = await bridgeRequest("migration.generateAlter", params);
      analyticsService.trackMigrationCreated();
      return result?.data;
    } catch (error: any) {
      console.error("Failed to generate alter migration:", error);
      throw new Error(`Failed to generate migration: ${error.message}`);
    }
  }

  /**
   * Generate DROP TABLE migration file
   */
  async generateDropMigration(params: {
    dbId: string;
    schemaName: string;
    tableName: string;
    mode?: "RESTRICT" | "DETACH_FKS" | "CASCADE";
  }): Promise<{ version: string; filename: string; filepath: string }> {
    try {
      const result = await bridgeRequest("migration.generateDrop", params);
      analyticsService.trackMigrationCreated();
      return result?.data;
    } catch (error: any) {
      console.error("Failed to generate drop migration:", error);
      throw new Error(`Failed to generate migration: ${error.message}`);
    }
  }

  /**
   * Apply a pending migration
   */
  async applyMigration(dbId: string, version: string, projectId?: string): Promise<boolean> {
    try {
      const result = await bridgeRequest("migration.apply", {
        dbId,
        version,
        ...(projectId ? { projectId } : {}),
      });
      if (result?.ok) {
        analyticsService.trackMigrationApplied();
      }
      return result?.ok === true;
    } catch (error: any) {
      console.error("Failed to apply migration:", error);
      throw new Error(`Failed to apply migration: ${error.message}`);
    }
  }

  /**
   * Rollback an applied migration
   */
  async rollbackMigration(dbId: string, version: string, projectId?: string): Promise<boolean> {
    try {
      const result = await bridgeRequest("migration.rollback", {
        dbId,
        version,
        ...(projectId ? { projectId } : {}),
      });
      return result?.ok === true;
    } catch (error: any) {
      console.error("Failed to rollback migration:", error);
      throw new Error(`Failed to rollback migration: ${error.message}`);
    }
  }

  /**
   * Delete a pending migration file
   */
  async deleteMigration(dbId: string, version: string, projectId?: string): Promise<boolean> {
    try {
      const result = await bridgeRequest("migration.delete", {
        dbId,
        version,
        ...(projectId ? { projectId } : {}),
      });
      return result?.ok === true;
    } catch (error: any) {
      console.error("Failed to delete migration:", error);
      throw new Error(`Failed to delete migration: ${error.message}`);
    }
  }

  /**
   * Get migration SQL (up and down)
   */
  async getMigrationSQL(
    dbId: string,
    version: string,
    projectId?: string,
  ): Promise<{ up: string; down: string }> {
    try {
      const result = await bridgeRequest("migration.getSQL", {
        dbId,
        version,
        ...(projectId ? { projectId } : {}),
      });
      return result?.data;
    } catch (error: any) {
      console.error("Failed to get migration SQL:", error);
      throw new Error(`Failed to get migration SQL: ${error.message}`);
    }
  }

  /**
   * Compare two schema sources and return structured diff items.
   */
  async diffSchema(params: {
    projectId: string;
    mode: SchemaDiffMode;
    sourceRef?: string;
    targetRef?: string;
    detectRenames?: boolean;
  }): Promise<SchemaDiffResult> {
    try {
      const result = await bridgeRequest("migration.diffSchema", params);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to diff schema:", error);
      throw new Error(`Failed to diff schema: ${error.message}`);
    }
  }

  /**
   * Generate a migration preview or save a migration file from schema diff.
   */
  async generateFromDiff(params: {
    projectId: string;
    mode: SchemaDiffMode;
    sourceRef?: string;
    targetRef?: string;
    name?: string;
    version?: string;
    save?: boolean;
    acceptRenameIds?: string[];
    confirmDestructive?: boolean;
    concurrentIndexes?: boolean;
    expectedContentHash?: string;
  }): Promise<GeneratedMigrationResult> {
    try {
      const result = await bridgeRequest("migration.generateFromDiff", params);
      if (params.save && result?.data) {
        analyticsService.trackMigrationCreated();
      }
      return result?.data;
    } catch (error: any) {
      console.error("Failed to generate migration from diff:", error);
      throw new Error(`Failed to generate migration from diff: ${error.message}`);
    }
  }

  /**
   * Preview or save an index creation/drop migration scaffold.
   */
  async scaffoldIndexMigration(
    params: ScaffoldIndexMigrationParams,
  ): Promise<ScaffoldIndexMigrationResult> {
    try {
      const result = await bridgeRequest("migration.scaffoldIndexMigration", params);
      if (params.save && result?.data) {
        analyticsService.trackMigrationCreated();
      }
      return result?.data;
    } catch (error: any) {
      console.error("Failed to scaffold index migration:", error);
      throw new Error(`Failed to scaffold index migration: ${error.message}`);
    }
  }
}

export const migrationService = new MigrationService();
