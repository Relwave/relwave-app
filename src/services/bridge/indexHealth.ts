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
      return result?.data;
    } catch (error: any) {
      console.error("Failed to fetch index health:", error);
      throw new Error(`Failed to fetch index health: ${error.message}`);
    }
  }
}

export const indexHealthService = new IndexHealthService();
