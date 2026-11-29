/**
 * Performance & Index Health Types
 *
 * Normalized types for EXPLAIN plan analysis and index health diagnostics
 * across all supported SQL and NoSQL dialects.
 */

export type ExplainBottleneckType =
  "FULL_SCAN" | "FILESORT" | "TEMP_TABLE" | "HIGH_COST" | "LOW_SELECTIVITY";

export type ExplainBottleneck = {
  type: ExplainBottleneckType;
  target?: string;
  details: string;
  severity: "warning" | "critical";
};

export type ExplainPlanNode = {
  nodeType: string;
  relation?: string;
  indexName?: string;
  cost?: number;
  rows?: number;
  actualRows?: number;
  actualTimeMs?: number;
  filter?: string;
  children: ExplainPlanNode[];
};

export type NormalizedExplainPlan = {
  dialect: string;
  query: string;
  analyzed: boolean;
  executionTimeMs?: number;
  planningTimeMs?: number;
  totalCost?: number;
  rowsExamined?: number;
  rowsReturned?: number;
  bottlenecks: ExplainBottleneck[];
  planTree: ExplainPlanNode;
  rawPlan: unknown;
};

export type IndexHealthEntry = {
  schema?: string;
  tableOrCollection: string;
  indexName: string;
  columns: string[];
  indexType?: string;
  isUnique: boolean;
  isPrimary: boolean;
  sqlDefinition?: string;
  predicate?: string | null;
  isPartial?: boolean;
  scans: number | null;
  sizeBytes: number | null;
  status: "healthy" | "unused" | "duplicate";
  duplicateOf?: string;
};

export type DuplicateIndexPair = {
  schema?: string;
  tableOrCollection: string;
  indexName: string;
  redundantWith: string;
  reason: string;
};

export type IndexHealthReport = {
  dialect: string;
  indexes: IndexHealthEntry[];
  unusedIndexes: IndexHealthEntry[];
  duplicateIndexes: DuplicateIndexPair[];
  summary: {
    total: number;
    unusedCount: number;
    duplicateCount: number;
    totalSizeBytes: number;
  };
};
