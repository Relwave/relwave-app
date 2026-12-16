import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import { databaseServiceInstance, DatabaseService } from "../databaseService";
import { QueryExecutor } from "../queryExecutor";
import { MongoRelationshipEngine } from "../mongoRelationshipEngine";
import { introspectLiveCanonicalAST } from "../liveSchemaIntrospector";
import { diffSchemas } from "../schemaDiffEngine";
import { generateMigrationFromDiff, type GeneratedMigrationResult } from "../migrationGenerator";
import { projectStoreInstance, type ERDiagramFile, type ProjectStore } from "../projectStore";
import { collectIndexHealth } from "../indexStatsService";
import type { AIService } from "../aiService";
import type { AISettings } from "../../types/ai";
import type { CanonicalSchemaAST } from "../../types/schemaDiff";
import type { MongoListRelationshipsResult } from "../../types/mongo";
import { resolveVaultSubpath, sanitizeFileSegment } from "./pathGuard";
import { buildNoteContent, sha256, spliceGeneratedSection } from "./frontmatter";
import { buildSchemaStemMaps, generateObsidianNotes } from "./markdownGenerator";
import { generateQueryNotes } from "./queryExporter";
import { generateMigrationRunbookNote, summarizeSchemaDiff } from "./migrationExporter";
import { generateMermaidErDiagram, generateObsidianCanvas } from "./diagramExporter";
import { generateIndexHealthNote } from "./diagnosticsExporter";
import { draftAiSchemaSummary, generateAiSchemaSummaryNote } from "./aiDocsExporter";
import { atomicWriteFile, readManifest, writeManifest } from "./manifestStore";
import type {
  ObsidianExportOptions,
  ObsidianExportResult,
  ObsidianFileAction,
  ObsidianGeneratedNote,
  ObsidianGeneratedRawFile,
  ObsidianManifest,
  ObsidianManifestEntry,
  ObsidianPreviewItem,
  ObsidianPreviewResult,
  ObsidianSchemaDiffSummary,
  ObsidianStatusResult,
} from "./types";

interface PlannedFile {
  objectId: string;
  relativePath: string;
  filePath: string;
  vaultRelativePath: string;
  action: ObsidianFileAction;
  reason?: string;
  contentToWrite?: string;
  generatedHash: string;
  plannedDiskHash: string | null;
}

export function buildDbExportFolderName(dbId: string, dbName: string): string {
  const shortDbId = sha256(dbId).slice(0, 6);
  return `${sanitizeFileSegment(dbName, "database")}-${shortDbId}`;
}

function buildKnownObjectsMap(
  ast: CanonicalSchemaAST,
  existingManifest?: ObsidianManifest | null,
): Map<string, string> {
  const map = new Map<string, string>();
  const { collectionNoteMap, tableNoteMap, viewNoteMap } = buildSchemaStemMaps(
    ast,
    existingManifest,
  );
  if (ast.dialect === "mongodb") {
    for (const [name, stem] of collectionNoteMap.entries()) {
      map.set(name, stem);
    }
    return map;
  }

  for (const [key, stem] of tableNoteMap.entries()) {
    map.set(key, stem);
  }
  for (const [key, stem] of viewNoteMap.entries()) {
    map.set(key, stem);
  }
  return map;
}

function collectPresentSchemaObjectIds(ast: CanonicalSchemaAST): Set<string> {
  const ids = new Set<string>();
  if (ast.dialect === "mongodb") {
    for (const col of ast.collections || []) {
      ids.add(`collection:${col.name}`);
    }
    return ids;
  }
  for (const schema of ast.schemas || []) {
    for (const table of schema.tables) {
      ids.add(`table:${schema.name}.${table.name}`);
    }
    for (const view of schema.views) {
      ids.add(`view:${schema.name}.${view.name}`);
    }
  }
  return ids;
}

function findRemovedObjects(manifest: ObsidianManifest | null, ast: CanonicalSchemaAST): string[] {
  if (!manifest) return [];
  const present = collectPresentSchemaObjectIds(ast);
  const removed = new Set<string>();
  for (const entry of Object.values(manifest.entries)) {
    const isSchemaObject =
      entry.objectId.startsWith("table:") ||
      entry.objectId.startsWith("collection:") ||
      entry.objectId.startsWith("view:");
    if (isSchemaObject && !present.has(entry.objectId)) {
      removed.add(entry.objectId);
    }
  }
  return Array.from(removed).sort((a, b) => a.localeCompare(b));
}

function normalizeRootSegments(rootFolder?: string): string[] {
  const raw = (rootFolder ?? "RelWave").trim() || "RelWave";
  const segments = raw
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    return ["RelWave"];
  }
  return segments.map((s) => {
    if (s === "." || s === "..") {
      throw new Error(`Invalid rootFolder segment: ${s}`);
    }
    return sanitizeFileSegment(s);
  });
}

function findManifestEntry(
  manifest: ObsidianManifest | null,
  objectId: string,
  relativePath: string,
): ObsidianManifestEntry | undefined {
  if (!manifest?.entries) return undefined;
  const byPath = manifest.entries[relativePath];
  if (byPath) {
    return byPath.objectId === objectId ? byPath : undefined;
  }
  const byObjectId = manifest.entries[objectId];
  if (byObjectId && byObjectId.objectId === objectId && byObjectId.relativePath === relativePath) {
    return byObjectId;
  }
  return undefined;
}

function toPosixPath(p: string): string {
  return p.split(path.sep).join("/");
}

export class ObsidianExportService {
  private dbService: DatabaseService;
  private queryExecutor: QueryExecutor;
  private mongoRelationshipEngine: MongoRelationshipEngine;
  private projectStore: Pick<
    ProjectStore,
    "getProjectByDatabaseId" | "getQueries" | "getERDiagram"
  >;
  private aiService?: Pick<AIService, "resolveProvider">;
  private aiSettings?: AISettings;

  constructor(deps?: {
    dbService?: DatabaseService;
    queryExecutor?: QueryExecutor;
    mongoRelationshipEngine?: MongoRelationshipEngine;
    projectStore?: Pick<ProjectStore, "getProjectByDatabaseId" | "getQueries" | "getERDiagram">;
    aiService?: Pick<AIService, "resolveProvider">;
    aiSettings?: AISettings;
  }) {
    this.dbService = deps?.dbService ?? databaseServiceInstance;
    this.queryExecutor = deps?.queryExecutor ?? new QueryExecutor();
    this.mongoRelationshipEngine =
      deps?.mongoRelationshipEngine ?? new MongoRelationshipEngine(this.dbService);
    this.projectStore = deps?.projectStore ?? projectStoreInstance;
    this.aiService = deps?.aiService;
    this.aiSettings = deps?.aiSettings;
  }

  private async preparePlan(
    options: ObsidianExportOptions,
    mode: "preview" | "export",
  ): Promise<{
    dbName: string;
    exportDir: string;
    exportRoot: string;
    ast: CanonicalSchemaAST;
    existingManifest: ObsidianManifest | null;
    planned: PlannedFile[];
    schemaDiff?: ObsidianSchemaDiffSummary;
    removedObjects: string[];
    warnings: string[];
    aiDraftMarkdown?: string;
  }> {
    if (!options.dbId) {
      throw new Error("Missing required field: dbId");
    }
    if (!options.vaultPath || !options.vaultPath.trim()) {
      throw new Error("Missing required field: vaultPath");
    }

    const db = await this.dbService.getDatabase(options.dbId);
    if (!db) {
      throw new Error(`Database not found: ${options.dbId}`);
    }

    const dbName = db.name || db.database || db.id;
    const rootSegments = normalizeRootSegments(options.rootFolder);
    const dbSlug = buildDbExportFolderName(options.dbId, dbName);
    const exportRoot = [...rootSegments, dbSlug].join("/");
    const exportDir = resolveVaultSubpath(options.vaultPath, ...rootSegments, dbSlug);

    const ast = await introspectLiveCanonicalAST(this.dbService, this.queryExecutor, options.dbId);

    const includeQueries = options.includeQueries !== false;
    const includeDiagrams = options.includeDiagrams !== false;
    const includeMigrations = options.includeMigrations !== false;
    const existingManifest = await readManifest(exportDir);
    if (existingManifest && existingManifest.dbId !== options.dbId) {
      throw new Error(
        `Obsidian export directory "${exportRoot}" belongs to a different database (${existingManifest.dbId} !== ${options.dbId}).`,
      );
    }
    const knownObjects = buildKnownObjectsMap(ast, existingManifest);
    const removedObjects = findRemovedObjects(existingManifest, ast);
    const warnings: string[] = [];
    const nowIso = new Date().toISOString();

    let schemaDiff: ObsidianSchemaDiffSummary | undefined;
    const migrationNotes: ObsidianGeneratedNote[] = [];

    if (
      existingManifest?.lastSchemaSnapshot &&
      existingManifest.lastSchemaSnapshot.dialect === ast.dialect
    ) {
      const diff = diffSchemas(existingManifest.lastSchemaSnapshot, ast, {
        detectRenames: true,
        sourceLabel: existingManifest.lastExportedAt,
        targetLabel: "current",
      });
      schemaDiff = summarizeSchemaDiff(diff);

      if (diff.summary.total > 0 && includeMigrations) {
        let migrationResult: GeneratedMigrationResult | null = null;
        let migrationError: string | undefined;
        try {
          migrationResult = generateMigrationFromDiff(
            diff,
            existingManifest.lastSchemaSnapshot,
            ast,
          );
        } catch (err) {
          migrationError = err instanceof Error ? err.message : String(err);
        }
        migrationNotes.push(
          generateMigrationRunbookNote(
            options.dbId,
            dbName,
            diff,
            migrationResult,
            knownObjects,
            new Date().toISOString(),
            migrationError,
          ),
        );
      }
    }

    let projectId = options.projectId;
    if (!projectId && (includeQueries || includeDiagrams)) {
      try {
        const linkedProject = await this.projectStore.getProjectByDatabaseId(options.dbId);
        projectId = linkedProject?.id;
      } catch {
        projectId = undefined;
      }
    }

    let mongoRelationships: MongoListRelationshipsResult | undefined;
    if (ast.dialect === "mongodb") {
      try {
        mongoRelationships = await this.mongoRelationshipEngine.listRelationships(
          options.dbId,
          projectId,
        );
      } catch {
        mongoRelationships = undefined;
      }
    }

    let queryNotes: ObsidianGeneratedNote[] = [];
    if (includeQueries && projectId) {
      try {
        const queriesFile = await this.projectStore.getQueries(projectId);
        if (queriesFile && queriesFile.queries.length > 0) {
          queryNotes = generateQueryNotes(
            options.dbId,
            dbName,
            ast.dialect,
            queriesFile.queries,
            knownObjects,
            existingManifest,
          );
        }
      } catch {
        queryNotes = [];
      }
    }

    const diagnosticsNotes: ObsidianGeneratedNote[] = [];
    if (options.includeDiagnostics) {
      try {
        const report = await this.dbService.withConnection(options.dbId, (conn, _db, dbType) =>
          collectIndexHealth(conn, dbType),
        );
        diagnosticsNotes.push(
          generateIndexHealthNote(options.dbId, dbName, report, knownObjects, nowIso),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Index health report skipped: ${msg}`);
      }
    }

    let aiDraftMarkdown: string | undefined;
    if (options.includeAiDocs) {
      const hasApprovedAiMarkdown =
        typeof options.approvedAiMarkdown === "string" &&
        options.approvedAiMarkdown.trim().length > 0;
      if (hasApprovedAiMarkdown) {
        const approvedMarkdown = options.approvedAiMarkdown!;
        diagnosticsNotes.push(
          generateAiSchemaSummaryNote(options.dbId, dbName, ast, approvedMarkdown, nowIso),
        );
        aiDraftMarkdown = approvedMarkdown;
      } else if (mode === "preview") {
        const aiResult = await draftAiSchemaSummary(ast, dbName, this.aiService, {
          dbId: options.dbId,
          timestamp: nowIso,
          settings: this.aiSettings,
        });
        if (aiResult.note) {
          diagnosticsNotes.push(aiResult.note);
          aiDraftMarkdown = aiResult.summaryMarkdown;
        }
        if (aiResult.warning) {
          warnings.push(aiResult.warning);
        }
      }
    }

    const schemaNotes = generateObsidianNotes({
      dbId: options.dbId,
      dbName,
      ast,
      mongoRelationships,
      includeViews: options.includeViews,
      includeIndexes: options.includeIndexes,
      includeDiagrams,
      queryLinks: queryNotes.map((q) => ({ title: q.title, relativePath: q.relativePath })),
      migrationLinks: migrationNotes.map((m) => ({
        title: m.title,
        relativePath: m.relativePath,
      })),
      diagnosticsLinks: diagnosticsNotes.map((d) => ({
        title: d.title,
        relativePath: d.relativePath,
      })),
      selectedObjects: options.selectedObjects,
      existingManifest,
    });

    const notes: ObsidianGeneratedNote[] = [
      ...schemaNotes,
      ...queryNotes,
      ...migrationNotes,
      ...diagnosticsNotes,
    ];
    const rawFiles: ObsidianGeneratedRawFile[] = [];

    if (includeDiagrams) {
      notes.push(generateMermaidErDiagram(options.dbId, dbName, ast, mongoRelationships));

      let erDiagram: ERDiagramFile | null = null;
      if (projectId) {
        try {
          erDiagram = await this.projectStore.getERDiagram(projectId);
        } catch {
          erDiagram = null;
        }
      }
      rawFiles.push(generateObsidianCanvas(ast, erDiagram, mongoRelationships, existingManifest));
    }

    const planned: PlannedFile[] = [];

    for (const note of notes) {
      const filePath = resolveVaultSubpath(exportDir, ...note.relativePath.split("/"));
      const vaultRelativePath = `${exportRoot}/${note.relativePath}`;
      const manifestEntry = findManifestEntry(existingManifest, note.objectId, note.relativePath);

      let existingContent: string | null = null;
      try {
        existingContent = await fs.readFile(filePath, "utf8");
      } catch (err: any) {
        if (err?.code !== "ENOENT") {
          throw err;
        }
      }

      if (existingContent === null) {
        const built = buildNoteContent({
          frontmatter: note.frontmatter,
          title: note.title,
          generatedBody: note.generatedBody,
        });
        planned.push({
          objectId: note.objectId,
          relativePath: note.relativePath,
          filePath,
          vaultRelativePath,
          action: "create",
          contentToWrite: built.content,
          generatedHash: built.generatedHash,
          plannedDiskHash: null,
        });
        continue;
      }

      const plannedDiskHash = sha256(existingContent);
      const spliced = spliceGeneratedSection({
        existingContent,
        frontmatter: note.frontmatter,
        title: note.title,
        generatedBody: note.generatedBody,
        expectedHash: manifestEntry?.generatedHash,
        overwriteConflicts: options.overwriteConflicts,
      });

      if (spliced.status === "unchanged") {
        planned.push({
          objectId: note.objectId,
          relativePath: note.relativePath,
          filePath,
          vaultRelativePath,
          action: "skip",
          generatedHash: spliced.generatedHash,
          plannedDiskHash,
        });
      } else if (spliced.status === "conflict") {
        planned.push({
          objectId: note.objectId,
          relativePath: note.relativePath,
          filePath,
          vaultRelativePath,
          action: "conflict",
          reason: spliced.reason,
          generatedHash: spliced.generatedHash,
          plannedDiskHash,
        });
      } else if (!manifestEntry && !options.overwriteConflicts) {
        planned.push({
          objectId: note.objectId,
          relativePath: note.relativePath,
          filePath,
          vaultRelativePath,
          action: "conflict",
          reason: "Existing file has no RelWave manifest baseline",
          generatedHash: spliced.generatedHash,
          plannedDiskHash,
        });
      } else {
        planned.push({
          objectId: note.objectId,
          relativePath: note.relativePath,
          filePath,
          vaultRelativePath,
          action: "update",
          contentToWrite: spliced.content,
          generatedHash: spliced.generatedHash,
          plannedDiskHash,
        });
      }
    }

    for (const rawFile of rawFiles) {
      const filePath = resolveVaultSubpath(exportDir, ...rawFile.relativePath.split("/"));
      const vaultRelativePath = `${exportRoot}/${rawFile.relativePath}`;
      const manifestEntry = findManifestEntry(
        existingManifest,
        rawFile.objectId,
        rawFile.relativePath,
      );
      const newHash = sha256(rawFile.content);

      let existingContent: string | null = null;
      try {
        existingContent = await fs.readFile(filePath, "utf8");
      } catch (err: any) {
        if (err?.code !== "ENOENT") {
          throw err;
        }
      }

      if (existingContent === null) {
        planned.push({
          objectId: rawFile.objectId,
          relativePath: rawFile.relativePath,
          filePath,
          vaultRelativePath,
          action: "create",
          contentToWrite: rawFile.content,
          generatedHash: newHash,
          plannedDiskHash: null,
        });
        continue;
      }

      const currentHash = sha256(existingContent);
      if (currentHash === newHash) {
        planned.push({
          objectId: rawFile.objectId,
          relativePath: rawFile.relativePath,
          filePath,
          vaultRelativePath,
          action: "skip",
          generatedHash: newHash,
          plannedDiskHash: currentHash,
        });
      } else if (
        !options.overwriteConflicts &&
        (!manifestEntry?.generatedHash || currentHash !== manifestEntry.generatedHash)
      ) {
        planned.push({
          objectId: rawFile.objectId,
          relativePath: rawFile.relativePath,
          filePath,
          vaultRelativePath,
          action: "conflict",
          reason: manifestEntry?.generatedHash
            ? "Canvas file was modified outside RelWave"
            : "Existing canvas file has no RelWave manifest baseline",
          generatedHash: newHash,
          plannedDiskHash: currentHash,
        });
      } else {
        planned.push({
          objectId: rawFile.objectId,
          relativePath: rawFile.relativePath,
          filePath,
          vaultRelativePath,
          action: "update",
          contentToWrite: rawFile.content,
          generatedHash: newHash,
          plannedDiskHash: currentHash,
        });
      }
    }

    return {
      dbName,
      exportDir,
      exportRoot,
      ast,
      existingManifest,
      planned,
      schemaDiff,
      removedObjects,
      warnings,
      aiDraftMarkdown,
    };
  }

  async previewExport(options: ObsidianExportOptions): Promise<ObsidianPreviewResult> {
    const { dbName, exportRoot, planned, schemaDiff, removedObjects, warnings, aiDraftMarkdown } =
      await this.preparePlan(options, "preview");

    const items: ObsidianPreviewItem[] = planned.map((p) => ({
      objectId: p.objectId,
      relativePath: p.relativePath,
      vaultRelativePath: p.vaultRelativePath,
      action: p.action,
      ...(p.reason ? { reason: p.reason } : {}),
    }));

    const summary = {
      create: items.filter((i) => i.action === "create").length,
      update: items.filter((i) => i.action === "update").length,
      skip: items.filter((i) => i.action === "skip").length,
      conflict: items.filter((i) => i.action === "conflict").length,
      total: items.length,
    };

    return {
      dbId: options.dbId,
      dbName,
      vaultPath: path.resolve(options.vaultPath),
      exportRoot,
      items,
      summary,
      ...(schemaDiff ? { schemaDiff } : {}),
      ...(removedObjects.length > 0 ? { removedObjects } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(aiDraftMarkdown !== undefined ? { aiDraftMarkdown } : {}),
    };
  }

  private async checkDiskBeforeWrite(
    filePath: string,
    plannedDiskHash: string | null,
    contentToWrite?: string,
  ): Promise<"ok" | "already-identical" | "conflict"> {
    try {
      const stat = fsSync.lstatSync(filePath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to write to symlink target: ${filePath}`);
      }
      const currentContent = await fs.readFile(filePath, "utf8");
      const currentHash = sha256(currentContent);
      if (plannedDiskHash !== null && currentHash === plannedDiskHash) {
        return "ok";
      }
      if (contentToWrite !== undefined && currentHash === sha256(contentToWrite)) {
        return "already-identical";
      }
      return "conflict";
    } catch (err: any) {
      if (err?.code === "ENOENT") {
        return plannedDiskHash === null ? "ok" : "conflict";
      }
      throw err;
    }
  }

  async runExport(options: ObsidianExportOptions): Promise<ObsidianExportResult> {
    const {
      dbName,
      exportDir,
      exportRoot,
      ast,
      existingManifest,
      planned,
      schemaDiff,
      removedObjects,
      warnings,
    } = await this.preparePlan(options, "export");

    const exportedAt = new Date().toISOString();
    const written: string[] = [];
    const skipped: string[] = [];
    const conflicts: string[] = [];

    const nextEntries: Record<string, ObsidianManifestEntry> = {
      ...(existingManifest?.entries || {}),
    };

    for (const item of planned) {
      if (item.action === "create" || item.action === "update") {
        if (!options.overwriteConflicts) {
          const diskStatus = await this.checkDiskBeforeWrite(
            item.filePath,
            item.plannedDiskHash,
            item.contentToWrite,
          );
          if (diskStatus === "conflict") {
            conflicts.push(item.vaultRelativePath);
            continue;
          }
          if (diskStatus === "already-identical") {
            skipped.push(item.vaultRelativePath);
            nextEntries[item.relativePath] = {
              objectId: item.objectId,
              relativePath: item.relativePath,
              generatedHash: item.generatedHash,
              updatedAt: exportedAt,
            };
            continue;
          }
        }
        await atomicWriteFile(item.filePath, item.contentToWrite!, options.vaultPath);
        written.push(item.vaultRelativePath);
        nextEntries[item.relativePath] = {
          objectId: item.objectId,
          relativePath: item.relativePath,
          generatedHash: item.generatedHash,
          updatedAt: exportedAt,
        };
      } else if (item.action === "skip") {
        skipped.push(item.vaultRelativePath);
        const existingEntry = nextEntries[item.relativePath];
        if (
          !existingEntry ||
          existingEntry.objectId !== item.objectId ||
          existingEntry.generatedHash !== item.generatedHash
        ) {
          nextEntries[item.relativePath] = {
            objectId: item.objectId,
            relativePath: item.relativePath,
            generatedHash: item.generatedHash,
            updatedAt: exportedAt,
          };
        }
      } else {
        conflicts.push(item.vaultRelativePath);
      }
    }

    const nextManifest: ObsidianManifest = {
      version: 1,
      dbId: options.dbId,
      dbName,
      dialect: ast.dialect,
      lastExportedAt: exportedAt,
      entries: nextEntries,
      lastSchemaSnapshot: ast,
    };

    const manifestAbsPath = await writeManifest(exportDir, nextManifest, options.vaultPath);
    const resolvedVault = path.resolve(options.vaultPath);
    const manifestPath = toPosixPath(path.relative(resolvedVault, manifestAbsPath));

    return {
      dbId: options.dbId,
      dbName,
      vaultPath: resolvedVault,
      exportRoot,
      written,
      skipped,
      conflicts,
      manifestPath,
      exportedAt,
      ...(schemaDiff ? { schemaDiff } : {}),
      ...(removedObjects.length > 0 ? { removedObjects } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  async getStatus(
    dbId: string,
    vaultPath: string,
    rootFolder?: string,
  ): Promise<ObsidianStatusResult> {
    if (!dbId) {
      throw new Error("Missing required field: dbId");
    }
    if (!vaultPath || !vaultPath.trim()) {
      throw new Error("Missing required field: vaultPath");
    }

    const resolvedVault = path.resolve(vaultPath);
    const vaultExists = fsSync.existsSync(resolvedVault);

    const db = await this.dbService.getDatabase(dbId);
    const dbName = db?.name || db?.database || dbId;
    const rootSegments = normalizeRootSegments(rootFolder);
    const dbSlug = buildDbExportFolderName(dbId, dbName);
    const exportRoot = [...rootSegments, dbSlug].join("/");
    const exportDir = resolveVaultSubpath(resolvedVault, ...rootSegments, dbSlug);

    let manifest: ObsidianManifest | null = null;
    if (vaultExists && fsSync.existsSync(exportDir)) {
      manifest = await readManifest(exportDir);
    }

    return {
      vaultPath: resolvedVault,
      vaultExists,
      exportRoot,
      manifestExists: manifest !== null,
      lastExportedAt: manifest?.lastExportedAt ?? null,
      trackedFiles: manifest ? Object.keys(manifest.entries).length : 0,
      dialect: manifest?.dialect ?? null,
    };
  }
}
