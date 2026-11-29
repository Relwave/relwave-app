import { DBType, Rpc, QueryParams } from "../types";
import { getConnector } from "./connectorRegistry";
import logger from "./logger";
import { mongoConnector, MongoApiError } from "../connectors/mongo";
import {
  MongoConfig,
  MongoExecutionContext,
  MongoCollectionInfo,
  MongoInferSchemaRequest,
  MongoCollectionSchema,
  MongoFindRequest,
  MongoFindResult,
  MongoInsertRequest,
  MongoInsertResult,
  MongoUpdateRequest,
  MongoUpdateResult,
  MongoDeleteRequest,
  MongoDeleteResult,
  MongoReplaceRequest,
  MongoReplaceResult,
  MongoCreateCollectionRequest,
  MongoCreateCollectionResult,
  MongoDropCollectionRequest,
  MongoDropCollectionResult,
  MongoAggregationRequest,
  MongoAggregationResult,
  MongoMqlExecuteRequest,
  MongoMqlExecuteResult,
  MongoExplainRequest,
  MongoExplainResult,
  MongoIndexListRequest,
  MongoIndexListResult,
  MongoIndexCreateRequest,
  MongoIndexCreateResult,
  MongoIndexDropRequest,
  MongoIndexDropResult,
  MongoIndexStatsRequest,
  MongoIndexStatsResult,
  MongoIndexHideRequest,
  MongoIndexHideResult,
} from "../types/mongo";

// Concurrency limit for parallel processing
const PARALLEL_LIMIT = 5;

/**
 * Process items in parallel with a concurrency limit.
 * Results are returned in INPUT ORDER regardless of completion order.
 */
async function parallelMap<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  limit: number = PARALLEL_LIMIT,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const i = nextIndex++;
      results[i] = await fn(items[i]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  if (workerCount === 0) return results;
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/** Map a column row to the canonical shape used by schemaExplorer */
function mapColumn(col: any) {
  return {
    name: col.name,
    type: col.type,
    nullable: !col.not_nullable,
    isPrimaryKey: col.is_primary_key === true,
    isForeignKey: col.is_foreign_key === true,
    defaultValue: col.default_value || null,
    isUnique: col.is_unique === true,
    isSerial: col.is_serial === true,
    checkConstraint: col.check_constraint || null,
    comment: col.comment || null,
    maxLength: col.max_length || null,
    ordinalPosition: col.ordinal_position || 0,
  };
}

export class QueryExecutor {
  // Keep direct connector references for cache-clear calls in queryHandlers
  // (e.g. mysqlCache.clearForConnection). These aren't used for dispatch.
  public postgres = getConnector(DBType.POSTGRES) as typeof import("../connectors/postgres");
  public mysql = getConnector(DBType.MYSQL) as typeof import("../connectors/mysql");
  public mariadb = getConnector(DBType.MARIADB) as typeof import("../connectors/mariadb");
  public sqlite = getConnector(DBType.SQLITE) as typeof import("../connectors/sqlite");
  public duckdb = getConnector(DBType.DUCKDB) as typeof import("../connectors/duckdb");
  public clickhouse = getConnector(DBType.CLICKHOUSE) as typeof import("../connectors/clickhouse");

  async executeQuery(
    params: QueryParams,
    conn: unknown,
    dbType: DBType,
    rpc: Rpc,
    onCancel: (cancelFn: () => Promise<void>) => void,
  ) {
    const { sessionId, sql, batchSize = 200 } = params;
    const connector = getConnector(dbType);

    let totalRows = 0;
    let batchIndex = 0;
    const start = Date.now();
    let lastProgressEmit = Date.now();

    const onBatch = async (rows: unknown[], columns: unknown[]) => {
      totalRows += rows.length;
      rpc.sendNotification?.("query.result", {
        sessionId,
        batchIndex: batchIndex++,
        rows,
        columns,
        complete: false,
      });

      const now = Date.now();
      if (now - lastProgressEmit >= 500) {
        lastProgressEmit = now;
        rpc.sendNotification?.("query.progress", {
          sessionId,
          rowsSoFar: totalRows,
          elapsedMs: now - start,
        });
      }
    };

    const onDone = () => {
      rpc.sendNotification?.("query.done", {
        sessionId,
        rows: totalRows,
        timeMs: Date.now() - start,
        status: "success",
      });
    };

    const runner = (connector as any).streamQueryCancelable(conn, sql, batchSize, onBatch, onDone);
    onCancel(runner.cancel);
    return { runner, totalRows, start };
  }

  async testConnection(conn: unknown, dbType: DBType): Promise<unknown> {
    return (getConnector(dbType) as any).testConnection(conn);
  }

  async listTables(conn: unknown, dbType: DBType, schema?: string) {
    return (getConnector(dbType) as any).listTables(conn, schema);
  }

  async getStats(conn: unknown, dbType: DBType) {
    return (getConnector(dbType) as any).getDBStats(conn);
  }

  async listSchemaNames(conn: unknown, dbType: DBType): Promise<string[]> {
    const result = await (getConnector(dbType) as any).listSchemaNames(conn);
    return result ?? ["public"];
  }

  async listSchemas(conn: unknown, dbType: DBType): Promise<unknown> {
    const connector = getConnector(dbType) as any;
    const schemas: Array<{ name: string }> = await connector.listSchemas(conn);

    const finalSchemas = await parallelMap(schemas, async (schema) => {
      try {
        const tablesInSchema = await connector.listTables(conn, schema.name);
        let batchData: any;
        let isMetadataIncomplete = false;
        try {
          batchData = await connector.getSchemaMetadataBatch(conn, schema.name);
        } catch (batchErr: any) {
          isMetadataIncomplete = true;
          logger.warn(
            { err: batchErr.message, schema: schema.name },
            "getSchemaMetadataBatch failed; retaining discoverable tables with empty column metadata",
          );
          batchData = { tables: new Map() };
        }

        const finalTables = tablesInSchema.map((table: any) => {
          const tableData = batchData.tables?.get(table.name);
          return {
            name: table.name,
            type: table.type,
            columns: tableData?.columns?.map(mapColumn) ?? [],
            primaryKeys: tableData?.primaryKeys ?? [],
            foreignKeys: tableData?.foreignKeys ?? [],
            indexes: tableData?.indexes ?? [],
            uniqueConstraints: tableData?.uniqueConstraints ?? [],
            checkConstraints: tableData?.checkConstraints ?? [],
          };
        });

        // Merge any DB-type-specific extra fields from batchData
        const extra: Record<string, unknown> = {};
        if (batchData.enumTypes !== undefined) extra.enumTypes = batchData.enumTypes;
        if (batchData.sequences !== undefined) extra.sequences = batchData.sequences;
        if (batchData.enumColumns !== undefined) extra.enumColumns = batchData.enumColumns;
        if (batchData.autoIncrements !== undefined) extra.autoIncrements = batchData.autoIncrements;

        return {
          name: schema.name,
          tables: finalTables,
          ...extra,
          ...(isMetadataIncomplete ? { isMetadataIncomplete: true } : {}),
        };
      } catch (e: any) {
        logger.warn({ err: e.message, schema: schema.name }, "Skipping schema due to error");
        return null;
      }
    });

    const dbName =
      dbType === DBType.SQLITE || dbType === DBType.DUCKDB
        ? (conn as any).path || (conn as any).database
        : (conn as any).database;

    const hasIncompleteMetadata = finalSchemas.some((s: any) => s?.isMetadataIncomplete);
    return {
      name: dbName,
      schemas: finalSchemas.filter(Boolean),
      ...(hasIncompleteMetadata ? { hasIncompleteMetadata: true } : {}),
    };
  }

  // ---- M2: MongoDB document engine (docs/MONGODB_M2_SPEC.md §13) ----

  async findDocuments(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoFindRequest,
  ): Promise<MongoFindResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Document operations require a MongoDB connection",
      );
    }
    return mongoConnector.findDocuments(conn, req);
  }

  async insertDocument(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoInsertRequest,
  ): Promise<MongoInsertResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Document operations require a MongoDB connection",
      );
    }
    return mongoConnector.insertDocument(conn, req);
  }

  async updateDocument(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoUpdateRequest,
  ): Promise<MongoUpdateResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Document operations require a MongoDB connection",
      );
    }
    return mongoConnector.updateDocument(conn, req);
  }

  async replaceDocument(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoReplaceRequest,
  ): Promise<MongoReplaceResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Document operations require a MongoDB connection",
      );
    }
    return mongoConnector.replaceDocument(conn, req);
  }

  async createCollection(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoCreateCollectionRequest,
  ): Promise<MongoCreateCollectionResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Collection operations require a MongoDB connection",
      );
    }
    return mongoConnector.createCollection(conn, req);
  }

  async dropCollection(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoDropCollectionRequest,
  ): Promise<MongoDropCollectionResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Collection operations require a MongoDB connection",
      );
    }
    return mongoConnector.dropCollection(conn, req);
  }

  async deleteDocument(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoDeleteRequest,
  ): Promise<MongoDeleteResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "Document operations require a MongoDB connection",
      );
    }
    return mongoConnector.deleteDocument(conn, req);
  }

  async runAggregation(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoAggregationRequest,
  ): Promise<MongoAggregationResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "runAggregation requires a MongoDB connection",
      );
    }
    return mongoConnector.runAggregation(conn, req);
  }

  async listCollections(
    conn: MongoConfig,
    dbType: DBType,
    _req?: { collectionFilter?: string },
  ): Promise<{ collections: MongoCollectionInfo[] }> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "listCollections requires a MongoDB connection",
      );
    }
    const collections = await mongoConnector.listCollections(conn);
    return { collections };
  }

  async inferCollectionSchema(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoInferSchemaRequest,
  ): Promise<MongoCollectionSchema> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "inferCollectionSchema requires a MongoDB connection",
      );
    }
    return mongoConnector.inferCollectionSchema(conn, req);
  }

  async executeMql(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoMqlExecuteRequest,
    context?: MongoExecutionContext,
  ): Promise<MongoMqlExecuteResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "executeMql requires a MongoDB connection",
      );
    }
    return mongoConnector.executeMql(conn, req, context);
  }

  async explainMql(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoExplainRequest,
    context?: MongoExecutionContext,
  ): Promise<MongoExplainResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "explainMql requires a MongoDB connection",
      );
    }
    return mongoConnector.explainMql(conn, req, context);
  }

  // ===========================================================================
  // M6 — Secondary Index Management (docs/MONGODB_M6_SPEC.md §3)
  // ===========================================================================

  async listIndexes(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoIndexListRequest,
  ): Promise<MongoIndexListResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "listIndexes requires a MongoDB connection",
      );
    }
    return mongoConnector.listIndexes(conn, req);
  }

  async createIndex(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoIndexCreateRequest,
    options?: { readOnly?: boolean },
  ): Promise<MongoIndexCreateResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "createIndex requires a MongoDB connection",
      );
    }
    return mongoConnector.createIndex(conn, req, options);
  }

  async dropIndex(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoIndexDropRequest,
    options?: { readOnly?: boolean },
  ): Promise<MongoIndexDropResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "dropIndex requires a MongoDB connection",
      );
    }
    return mongoConnector.dropIndex(conn, req, options);
  }

  async getIndexStats(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoIndexStatsRequest,
  ): Promise<MongoIndexStatsResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "getIndexStats requires a MongoDB connection",
      );
    }
    return mongoConnector.getIndexStats(conn, req);
  }

  async hideIndex(
    conn: MongoConfig,
    dbType: DBType,
    req: MongoIndexHideRequest,
    options?: { readOnly?: boolean },
  ): Promise<MongoIndexHideResult> {
    if (dbType !== DBType.MONGODB) {
      throw new MongoApiError(
        "MONGO_UNSUPPORTED_OPERATION",
        "hideIndex requires a MongoDB connection",
      );
    }
    return mongoConnector.hideIndex(conn, req, options);
  }
}
