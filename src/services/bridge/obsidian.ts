import { bridgeRequest } from "./bridgeClient";

export type ObsidianFileAction = "create" | "update" | "skip" | "conflict";

export type ObsidianObjectType =
  | "overview"
  | "table"
  | "view"
  | "collection"
  | "query"
  | "diagram"
  | "migration"
  | "diagnostics"
  | "ai";

export interface ObsidianExportOptions {
  dbId: string;
  vaultPath: string;
  rootFolder?: string;
  selectedObjects?: string[];
  includeViews?: boolean;
  includeIndexes?: boolean;
  includeQueries?: boolean;
  includeDiagrams?: boolean;
  includeMigrations?: boolean;
  includeDiagnostics?: boolean;
  includeAiDocs?: boolean;
  approvedAiMarkdown?: string;
  overwriteConflicts?: boolean;
  projectId?: string;
}

export interface ObsidianPreviewItem {
  objectId: string;
  relativePath: string;
  vaultRelativePath: string;
  action: ObsidianFileAction;
  reason?: string;
}

export interface ObsidianPreviewSummary {
  create: number;
  update: number;
  skip: number;
  conflict: number;
  total: number;
}

export interface ObsidianSchemaDiffSummary {
  total: number;
  safe: number;
  warning: number;
  destructive: number;
  added: number;
  modified: number;
  removed: number;
  renamed: number;
}

export interface ObsidianPreviewResult {
  dbId: string;
  dbName: string;
  vaultPath: string;
  exportRoot: string;
  items: ObsidianPreviewItem[];
  summary: ObsidianPreviewSummary;
  schemaDiff?: ObsidianSchemaDiffSummary;
  removedObjects?: string[];
  warnings?: string[];
  aiDraftMarkdown?: string;
}

export interface ObsidianExportResult {
  dbId: string;
  dbName: string;
  vaultPath: string;
  exportRoot: string;
  written: string[];
  skipped: string[];
  conflicts: string[];
  manifestPath: string;
  exportedAt: string;
  schemaDiff?: ObsidianSchemaDiffSummary;
  warnings?: string[];
}

export interface ObsidianStatusResult {
  vaultPath: string;
  vaultExists: boolean;
  exportRoot: string;
  manifestExists: boolean;
  lastExportedAt: string | null;
  trackedFiles: number;
  dialect: string | null;
}

function unwrapBridgeData<T>(result: unknown): T {
  if (
    result &&
    typeof result === "object" &&
    "data" in result &&
    (result as { ok?: boolean }).ok !== false
  ) {
    return (result as { data: T }).data;
  }
  return result as T;
}

/**
 * Preview an Obsidian vault export without writing any files.
 */
export async function previewObsidianExport(
  options: ObsidianExportOptions,
): Promise<ObsidianPreviewResult> {
  const result = await bridgeRequest("obsidian.previewExport", options);
  return unwrapBridgeData<ObsidianPreviewResult>(result);
}

/**
 * Run an Obsidian vault export, writing markdown notes and updating the manifest.
 */
export async function runObsidianExport(
  options: ObsidianExportOptions,
): Promise<ObsidianExportResult> {
  const result = await bridgeRequest("obsidian.export", options);
  return unwrapBridgeData<ObsidianExportResult>(result);
}

/**
 * Inspect the current Obsidian export status and manifest metadata for a database.
 */
export async function getObsidianStatus(
  dbId: string,
  vaultPath: string,
  rootFolder?: string,
): Promise<ObsidianStatusResult> {
  const result = await bridgeRequest("obsidian.getStatus", {
    dbId,
    vaultPath,
    ...(rootFolder ? { rootFolder } : {}),
  });
  return unwrapBridgeData<ObsidianStatusResult>(result);
}
