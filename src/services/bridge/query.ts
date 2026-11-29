import { RunQueryParams, TableRow } from "@/features/database/types";
import {
  MongoFindRequest,
  MongoFindResult,
  MongoInsertRequest,
  MongoInsertResult,
  MongoUpdateRequest,
  MongoUpdateResult,
  MongoReplaceRequest,
  MongoReplaceResult,
  MongoDeleteRequest,
  MongoDeleteResult,
  MongoMqlExecuteRequest,
  MongoMqlExecuteResult,
  MongoExplainRequest,
  MongoExplainResult,
  MongoAggregateMqlResult,
} from "@/features/mongodb/types";
import { bridgeRequest } from "./bridgeClient";

export type ExplainBottleneckType =
  "FULL_SCAN" | "FILESORT" | "TEMP_TABLE" | "HIGH_COST" | "LOW_SELECTIVITY";

export interface ExplainBottleneck {
  type: ExplainBottleneckType;
  target?: string;
  details: string;
  severity: "warning" | "critical";
}

export interface ExplainPlanNode {
  nodeType: string;
  relation?: string;
  indexName?: string;
  cost?: number;
  rows?: number;
  actualRows?: number;
  actualTimeMs?: number;
  filter?: string;
  children: ExplainPlanNode[];
}

export interface NormalizedExplainPlan {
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
}

export interface ExplainPlanParams {
  dbId: string;
  sql?: string;
  collection?: string;
  filter?: unknown;
  pipeline?: unknown[];
  analyze?: boolean;
}

class QueryService {
  /**
   * Executes a streaming/long-running SQL query.
   * The actual results, progress, and completion status are sent via asynchronous notifications
   * (query.started, query.result, query.done, query.error) handled by bridgeClient listeners.
   * @param params - Contains sessionId, dbId, SQL query, and optional batchSize.
   * @returns Promise resolves when the query is successfully *initiated* on the server.
   */
  async runQuery(params: RunQueryParams): Promise<void> {
    try {
      if (!params.sessionId || !params.dbId || !params.sql) {
        throw new Error("sessionId, dbId, and sql are required.");
      }

      // The server returns immediately after starting the background job.
      await bridgeRequest("query.run", params);
    } catch (error: any) {
      console.error("Failed to initiate query execution:", error);
      throw new Error(`Failed to run query: ${error.message}`);
    }
  }

  /**
   * Fetches data from a specific table with pagination support.
   * @param dbId - The ID of the database connection to use.
   * @param schemaName - The schema containing the table (e.g., 'public').
   * @param tableName - The name of the table.
   * @param limit - Number of rows per page.
   * @param page - Page number (1-based).
   * @returns Object with rows array and totalCount.
   */
  async fetchTableData(
    dbId: string,
    schemaName: string,
    tableName: string,
    limit: number,
    page: number,
  ): Promise<{ rows: TableRow[]; total: number }> {
    try {
      if (!dbId || !schemaName || !tableName) {
        throw new Error("Database ID, schema, and table name are required.");
      }
      const result = await bridgeRequest("query.fetchTableData", {
        dbId,
        schemaName,
        tableName,
        limit,
        page,
      });
      return {
        rows: result?.data?.rows || [],
        total: result?.data?.total || result?.data?.rows?.length || 0,
      };
    } catch (error: any) {
      console.error("Failed to fetch table data:", error);
      throw new Error(`Failed to fetch table data: ${error.message}`);
    }
  }

  /**
   * Fetches MongoDB documents with pagination, sorting, and filtering support (query.findDocuments).
   */
  async fetchMongoDocuments(req: MongoFindRequest): Promise<MongoFindResult> {
    try {
      if (!req.dbId || !req.collection) {
        throw new Error("Database ID and collection name are required.");
      }
      const result = await bridgeRequest("query.findDocuments", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to fetch MongoDB documents:", error);
      throw new Error(`Failed to fetch MongoDB documents: ${error.message}`);
    }
  }

  /**
   * Inserts a single MongoDB document (query.insertDocument).
   */
  async insertMongoDocument(req: MongoInsertRequest): Promise<MongoInsertResult> {
    try {
      if (!req.dbId || !req.collection || !req.document) {
        throw new Error("Database ID, collection, and document are required.");
      }
      const result = await bridgeRequest("query.insertDocument", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to insert MongoDB document:", error);
      throw new Error(`Failed to insert MongoDB document: ${error.message}`);
    }
  }

  /**
   * Updates a MongoDB document with operators ($set/$unset) (query.updateDocument).
   */
  async updateMongoDocument(req: MongoUpdateRequest): Promise<MongoUpdateResult> {
    try {
      if (!req.dbId || !req.collection || !req.filter || !req.update) {
        throw new Error("Database ID, collection, filter, and update are required.");
      }
      const result = await bridgeRequest("query.updateDocument", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to update MongoDB document:", error);
      throw new Error(`Failed to update MongoDB document: ${error.message}`);
    }
  }

  /**
   * Replaces an entire MongoDB document retaining _id (query.replaceDocument).
   */
  async replaceMongoDocument(req: MongoReplaceRequest): Promise<MongoReplaceResult> {
    try {
      if (!req.dbId || !req.collection || !req.filter || !req.replacement) {
        throw new Error("Database ID, collection, filter, and replacement are required.");
      }
      const result = await bridgeRequest("query.replaceDocument", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to replace MongoDB document:", error);
      throw new Error(`Failed to replace MongoDB document: ${error.message}`);
    }
  }

  /**
   * Deletes a MongoDB document (query.deleteDocument).
   */
  async deleteMongoDocument(req: MongoDeleteRequest): Promise<MongoDeleteResult> {
    try {
      if (!req.dbId || !req.collection || !req.filter) {
        throw new Error("Database ID, collection, and filter are required.");
      }
      const result = await bridgeRequest("query.deleteDocument", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to delete MongoDB document:", error);
      throw new Error(`Failed to delete MongoDB document: ${error.message}`);
    }
  }

  /**
   * Executes a general-purpose MQL read operation (query.executeMql).
   */
  async executeMql(req: MongoMqlExecuteRequest): Promise<MongoMqlExecuteResult> {
    try {
      if (!req.dbId || !req.collection || !req.op) {
        throw new Error("Database ID, collection name, and operation are required.");
      }
      const result = await bridgeRequest("query.executeMql", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to execute MQL operation:", error);
      throw new Error(`Failed to execute MQL operation: ${error.message}`);
    }
  }

  /**
   * Explains an MQL query or aggregation plan (query.explainMql).
   */
  async explainMql(req: MongoExplainRequest): Promise<MongoExplainResult> {
    try {
      if (!req.dbId || !req.collection || !req.target) {
        throw new Error("Database ID, collection name, and explain target are required.");
      }
      const result = await bridgeRequest("query.explainMql", req);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to explain MQL operation:", error);
      throw new Error(`Failed to explain MQL operation: ${error.message}`);
    }
  }

  /**
   * Runs an aggregation pipeline on a MongoDB collection (query.runAggregation).
   */
  async runAggregation(req: {
    dbId: string;
    collection: string;
    pipeline: any[];
    options?: { maxTimeMS?: number; allowDiskUse?: boolean; batchSize?: number };
  }): Promise<MongoAggregateMqlResult> {
    try {
      if (!req.dbId || !req.collection || !req.pipeline) {
        throw new Error("Database ID, collection name, and pipeline are required.");
      }
      const result = await bridgeRequest("query.runAggregation", req);
      return {
        operation: "aggregate",
        ...result?.data,
      };
    } catch (error: any) {
      console.error("Failed to run aggregation:", error);
      throw new Error(`Failed to run aggregation: ${error.message}`);
    }
  }

  /**
   * Computes a normalized execution plan and bottleneck analysis for a SQL or MQL query (query.explainPlan).
   */
  async explainPlan(params: ExplainPlanParams): Promise<NormalizedExplainPlan> {
    try {
      if (!params.dbId) {
        throw new Error("Database ID is required.");
      }
      if (!params.sql?.trim() && !params.collection) {
        throw new Error("Either SQL query or collection name is required.");
      }
      const result = await bridgeRequest("query.explainPlan", params);
      return result?.data;
    } catch (error: any) {
      console.error("Failed to explain query plan:", error);
      throw new Error(`Failed to explain query plan: ${error.message}`);
    }
  }

  /**
   * Cancels an ongoing query or MQL operation by sessionId (query.cancel).
   */
  async cancelQuery(sessionId: string): Promise<{ cancelled: boolean }> {
    try {
      if (!sessionId) {
        throw new Error("sessionId is required to cancel a query.");
      }
      const result = await bridgeRequest("query.cancel", { sessionId });
      return result?.data ?? { cancelled: false };
    } catch (error: any) {
      console.error("Failed to cancel query:", error);
      throw new Error(`Failed to cancel query: ${error.message}`);
    }
  }

  async cancel(sessionId: string): Promise<{ cancelled: boolean }> {
    return this.cancelQuery(sessionId);
  }
}

export const queryService = new QueryService();
