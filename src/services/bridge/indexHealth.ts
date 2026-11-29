import { bridgeRequest } from "./bridgeClient";

export type IndexHealthStatus = "healthy" | "unused" | "duplicate";

export interface IndexHealthEntry {
  name: string;
  tableOrCollection: string;
  schema?: string;
  columns: string[];
  unique?: boolean;
  primary?: boolean;
  sizeBytes?: number;
  scans?: number;
  tuplesRead?: number;
  tuplesFetched?: number;
  status: IndexHealthStatus;
  definition?: string;
  sqlDefinition?: string;
  indexType?: string;
  predicate?: string | null;
  isPartial?: boolean;
  reason?: string;
  redundantWith?: string;
}

export interface DuplicateIndexPair {
  tableOrCollection: string;
  schema?: string;
  indexName: string;
  redundantWith: string;
  columns: string[];
  reason?: string;
}

export interface IndexHealthSummary {
  total: number;
  unusedCount: number;
  duplicateCount: number;
  totalSizeBytes: number;
}

export interface IndexHealthReport {
  dialect: string;
  indexes: IndexHealthEntry[];
  unusedIndexes: IndexHealthEntry[];
  duplicateIndexes: DuplicateIndexPair[];
  summary: IndexHealthSummary;
  isOffline?: boolean;
}

/**
 * Normalizes a raw index health entry from the bridge (`indexName`, `isUnique`,
 * `isPrimary`, `duplicateOf`) into the frontend `IndexHealthEntry` shape.
 */
export function normalizeIndexHealthEntry(raw: any): IndexHealthEntry {
  return {
    name: raw?.name ?? raw?.indexName ?? "",
    tableOrCollection: raw?.tableOrCollection ?? "",
    schema: raw?.schema,
    columns: Array.isArray(raw?.columns) ? raw.columns : [],
    unique: raw?.unique ?? raw?.isUnique,
    primary: raw?.primary ?? raw?.isPrimary,
    sizeBytes: raw?.sizeBytes ?? undefined,
    scans: raw?.scans ?? undefined,
    tuplesRead: raw?.tuplesRead,
    tuplesFetched: raw?.tuplesFetched,
    status: raw?.status,
    definition: raw?.definition,
    sqlDefinition: raw?.sqlDefinition,
    indexType: raw?.indexType,
    predicate: raw?.predicate,
    isPartial: raw?.isPartial,
    reason: raw?.reason,
    redundantWith: raw?.redundantWith ?? raw?.duplicateOf,
  };
}

/**
 * Normalizes the bridge `index.getHealth` response into an `IndexHealthReport`,
 * mapping index entries and preserving `summary`, `duplicateIndexes`, and `isOffline`.
 */
export function normalizeIndexHealthReport(result: any): IndexHealthReport {
  const report = result?.data ?? {};
  return {
    dialect: report.dialect ?? "unknown",
    indexes: Array.isArray(report.indexes) ? report.indexes.map(normalizeIndexHealthEntry) : [],
    unusedIndexes: Array.isArray(report.unusedIndexes)
      ? report.unusedIndexes.map(normalizeIndexHealthEntry)
      : [],
    duplicateIndexes: Array.isArray(report.duplicateIndexes) ? report.duplicateIndexes : [],
    summary: report.summary ?? {
      total: 0,
      unusedCount: 0,
      duplicateCount: 0,
      totalSizeBytes: 0,
    },
    isOffline: Boolean(result?.isOffline),
  };
}

class IndexHealthService {
  /**
   * Fetches index health diagnostics (unused, duplicate, size, scan counts) for a database
   * or an optional specific table/collection via `index.getHealth`.
   */
  async getIndexHealth(dbId: string, tableOrCollection?: string): Promise<IndexHealthReport> {
    try {
      if (!dbId) {
        throw new Error("Database ID is required.");
      }
      const result = await bridgeRequest("index.getHealth", {
        dbId,
        ...(tableOrCollection ? { tableOrCollection } : {}),
      });
      return normalizeIndexHealthReport(result);
    } catch (error: any) {
      console.error("Failed to fetch index health:", error);
      throw new Error(`Failed to fetch index health: ${error.message}`);
    }
  }
}

export const indexHealthService = new IndexHealthService();
