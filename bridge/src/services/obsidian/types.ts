import type { CanonicalSchemaAST } from "../../types/schemaDiff";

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

export type ObsidianFrontmatterValue = string | number | boolean | string[];
export type ObsidianFrontmatter = Record<string, ObsidianFrontmatterValue>;

export interface ObsidianGeneratedNote {
  objectId: string;
  relativePath: string;
  title: string;
  frontmatter: ObsidianFrontmatter;
  generatedBody: string;
}

export interface ObsidianGeneratedRawFile {
  objectId: string;
  relativePath: string;
  content: string;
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
  removedObjects?: string[];
  warnings?: string[];
  aiDraftMarkdown?: string;
}

export interface ObsidianManifestEntry {
  objectId: string;
  relativePath: string;
  generatedHash: string;
  updatedAt: string;
}

export interface ObsidianManifest {
  version: 1;
  dbId: string;
  dbName: string;
  dialect: string;
  lastExportedAt: string;
  entries: Record<string, ObsidianManifestEntry>;
  lastSchemaSnapshot?: CanonicalSchemaAST;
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
