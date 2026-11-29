import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { TableInfo } from "@/features/database/types";
import type { MongoFindRequest } from "@/features/mongodb/types";
import { isBridgeReady } from "@/services/bridge/bridgeClient";
import { databaseService } from "@/services/bridge/database";
import { databaseBridge } from "@/services/bridge/databaseBridge";
import { queryService } from "@/services/bridge/query";

// ============================================
// Query Keys - Centralized for cache management
// ============================================
export const queryKeys = {
  // Database connections
  databases: ["databases"] as const,
  database: (id: string) => ["databases", id] as const,

  // Tables
  tables: (dbId: string, schema?: string) => ["tables", dbId, schema || "all"] as const,
  tableData: (dbId: string, schema: string, table: string, page: number, pageSize: number) =>
    ["tableData", dbId, schema, table, page, pageSize] as const,

  // Database metadata
  stats: (dbId: string) => ["stats", dbId] as const,
  schemas: (dbId: string) => ["schemas", dbId] as const,
  tableDetails: (dbId: string, schema: string, table: string) =>
    ["tableDetails", dbId, schema, table] as const,
  primaryKeys: (dbId: string, schema: string, table: string) =>
    ["primaryKeys", dbId, schema, table] as const,

  // MongoDB collections, documents, schema
  mongoCollections: (dbId: string) => ["mongoCollections", dbId] as const,
  mongoDocuments: (req: MongoFindRequest) =>
    [
      "mongoDocuments",
      req.dbId,
      req.collection,
      req.page,
      req.pageSize,
      req.filter,
      req.sort,
    ] as const,
  mongoSchema: (dbId: string, col: string, sampleSize?: number, maxDepth?: number) =>
    ["mongoSchema", dbId, col, sampleSize ?? 100, maxDepth ?? 8] as const,
};

// ============================================
// Stale Time Configuration (client-side cache TTL)
// ============================================
const STALE_TIMES = {
  databases: 5 * 60 * 1000, // 5 minutes - connection list rarely changes
  tables: 60 * 1000, // 1 minute - table list
  tableData: 30 * 1000, // 30 seconds - actual data
  stats: 30 * 1000, // 30 seconds - database stats
  schemas: 5 * 60 * 1000, // 5 minutes - schemas rarely change
  tableDetails: 60 * 1000, // 1 minute - column info
  mongoCollections: 60 * 1000,
  mongoDocuments: 30 * 1000,
  mongoSchema: 5 * 60 * 1000,
};

// ============================================
// Database Connection Hooks
// ============================================

/**
 * Fetch all database connections
 * - Cached for 5 minutes
 * - Background refetch on window focus
 */
export function useDatabases() {
  const queryClient = useQueryClient();
  const bridgeReady = queryClient.getQueryData<boolean>(["bridge-ready"]) ?? isBridgeReady();

  return useQuery({
    queryKey: queryKeys.databases,
    queryFn: () => databaseService.listDatabases(),
    staleTime: STALE_TIMES.databases,
    gcTime: 10 * 60 * 1000, // Keep in cache for 10 minutes
    enabled: bridgeReady, // Only fetch when bridge is ready
  });
}

/**
 * Fetch a single database connection by ID
 */
export function useDatabase(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.database(id!),
    queryFn: () => databaseService.getDatabase(id!),
    enabled: !!id,
    staleTime: STALE_TIMES.databases,
  });
}

/**
 * Fetch migrations data for a database
 */
export function useMigrations(dbId: string | undefined, projectId?: string) {
  return useQuery({
    queryKey: ["migrations", dbId, projectId ?? null] as const,
    queryFn: async () => {
      const connectResult = await databaseService.getMigrations(dbId!);
      if (!projectId) {
        return connectResult;
      }
      const listResult = await databaseBridge.listMigrations(dbId!, undefined, projectId);
      if (
        listResult &&
        typeof listResult === "object" &&
        "localMigrations" in listResult &&
        Array.isArray(listResult.localMigrations)
      ) {
        const sqlList = listResult as {
          localMigrations: Array<{ version: string; name: string }>;
          appliedMigrations?: Array<{
            version: string;
            name: string;
            applied_at: string;
            checksum: string;
          }>;
        };
        return {
          baselined: connectResult?.baselined ?? false,
          migrations: {
            local: sqlList.localMigrations,
            applied: sqlList.appliedMigrations ?? connectResult?.migrations?.applied ?? [],
          },
        };
      }
      return connectResult;
    },
    enabled: !!dbId,
    staleTime: 30 * 1000, // 30 seconds
    gcTime: 5 * 60 * 1000,
  });
}

// ============================================
// Table Hooks
// ============================================

/**
 * Fetch tables for a database
 * - Returns cached data instantly if available
 * - Background refetch if stale
 */
export function useTables(dbId: string | undefined, schema?: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.tables(dbId!, schema),
    queryFn: async () => {
      const result = await databaseService.listTables(dbId!, schema);
      const mapped = result.map((item: any): TableInfo => ({
        schema: item.schema || "public",
        name: item.name || "unknown",
        type: item.type || "table",
      }));
      if ((result as any)?.isOffline) {
        (mapped as any).isOffline = true;
      }
      return mapped;
    },
    enabled: !!dbId && enabled,
    staleTime: STALE_TIMES.tables,
    gcTime: 5 * 60 * 1000,
  });
}

/**
 * Fetch schema names for a database
 */
export function useSchemaNames(dbId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ["schemaNames", dbId] as const,
    queryFn: () => databaseService.listSchemas(dbId!),
    enabled: !!dbId && enabled,
    staleTime: STALE_TIMES.schemas,
  });
}

/**
 * Fetch paginated table data
 * - Each page is cached separately
 * - Supports prefetching next page
 */
export function useTableData(
  dbId: string | undefined,
  schema: string | undefined,
  table: string | undefined,
  page: number = 1,
  pageSize: number = 50,
) {
  return useQuery({
    queryKey: queryKeys.tableData(dbId!, schema!, table!, page, pageSize),
    queryFn: () => queryService.fetchTableData(dbId!, schema!, table!, pageSize, page),
    enabled: !!dbId && !!schema && !!table,
    staleTime: STALE_TIMES.tableData,
    placeholderData: (previousData) => previousData, // Keep showing old data while fetching
  });
}

// ============================================
// MongoDB Collection, Document, & Schema Hooks
// ============================================

export function useMongoCollections(dbId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.mongoCollections(dbId!),
    queryFn: () => databaseService.listMongoCollections(dbId!),
    enabled: !!dbId,
    staleTime: STALE_TIMES.mongoCollections,
  });
}

export function useMongoDocuments(req: MongoFindRequest | null, enabled = true) {
  return useQuery({
    queryKey: req ? queryKeys.mongoDocuments(req) : ["mongoDocuments", "none"],
    queryFn: () => queryService.fetchMongoDocuments(req!),
    enabled: !!req && !!req.dbId && !!req.collection && enabled,
    staleTime: STALE_TIMES.mongoDocuments,
  });
}

export function useMongoSchema(
  dbId: string | undefined,
  collection: string | undefined,
  sampleSize?: number,
  maxDepth?: number,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.mongoSchema(dbId!, collection!, sampleSize, maxDepth),
    queryFn: () => databaseService.getMongoInferredSchema(dbId!, collection!, sampleSize, maxDepth),
    enabled: !!dbId && !!collection && enabled,
    staleTime: STALE_TIMES.mongoSchema,
  });
}

// ============================================
// Database Metadata Hooks
// ============================================

/**
 * Fetch database statistics
 * - Short cache time since stats change frequently
 */
export function useDbStats(dbId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.stats(dbId!),
    queryFn: () => databaseService.getDataBaseStats(dbId!),
    enabled: !!dbId && enabled,
    staleTime: STALE_TIMES.stats,
    refetchInterval: enabled ? 60 * 1000 : false, // Auto-refresh every minute when enabled
  });
}

// Polling hook intentionally removed — prefer WebSocket streaming.
// If a polling-based snapshot is needed in the future, call
// `databaseService.getMonitoringSnapshot(dbId)` directly or reintroduce
// a dedicated polling hook with an explicit name to avoid accidental use.

/**
 * Fetch schemas for a database
 */
export function useSchemas(dbId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.schemas(dbId!),
    queryFn: () => databaseService.getSchema(dbId!),
    enabled: !!dbId,
    staleTime: STALE_TIMES.schemas,
  });
}

/**
 * Fetch full database schema with tables and columns (for ER diagrams, Schema Explorer)
 * - Longer cache time since schema structure rarely changes
 */
export function useFullSchema(dbId: string | undefined) {
  const queryClient = useQueryClient();
  const bridgeReady = queryClient.getQueryData<boolean>(["bridge-ready"]) ?? isBridgeReady();

  return useQuery({
    queryKey: ["fullSchema", dbId] as const,
    queryFn: () => databaseService.getSchema(dbId!),
    enabled: !!dbId && bridgeReady,
    staleTime: STALE_TIMES.schemas, // 5 minutes - schema structure rarely changes
    gcTime: 10 * 60 * 1000, // Keep in cache for 10 minutes
  });
}

/**
 * Fetch primary keys for a table
 */
export function usePrimaryKeys(
  dbId: string | undefined,
  schema: string | undefined,
  table: string | undefined,
) {
  return useQuery({
    queryKey: queryKeys.primaryKeys(dbId!, schema!, table!),
    queryFn: () => databaseService.getPrimaryKeys(dbId!, schema!, table!),
    enabled: !!dbId && !!schema && !!table,
    staleTime: STALE_TIMES.tableDetails,
  });
}

// ============================================
// Mutation Hooks (with cache invalidation)
// ============================================

/**
 * Add a new database connection
 * - Invalidates database list cache on success
 */
export function useAddDatabase() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: databaseService.addDatabase.bind(databaseService),
    onSuccess: () => {
      // Invalidate and refetch database list
      queryClient.invalidateQueries({ queryKey: queryKeys.databases });
      queryClient.invalidateQueries({ queryKey: ["totalStats"] });
      queryClient.invalidateQueries({ queryKey: ["connectionStatus"] });
    },
  });
}

/**
 * Update a database connection
 */
export function useUpdateDatabase() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: any) => databaseService.updateDatabase(params),
    onSuccess: (_, params) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.databases });
      if (params.id) {
        queryClient.invalidateQueries({ queryKey: queryKeys.database(params.id) });
      }
    },
  });
}

/**
 * Delete a database connection
 */
export function useDeleteDatabase() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => databaseService.deleteDatabase(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.databases });
      queryClient.invalidateQueries({ queryKey: ["totalStats"] });
      queryClient.invalidateQueries({ queryKey: ["connectionStatus"] });
      // Remove all cached data for this database
      queryClient.removeQueries({ queryKey: queryKeys.tables(id) });
      queryClient.removeQueries({ queryKey: queryKeys.stats(id) });
    },
  });
}

/**
 * Test database connection
 */
export function useTestConnection() {
  return useMutation({
    mutationFn: databaseService.testConnection.bind(databaseService),
  });
}

// ============================================
// Prefetch Utilities
// ============================================

/**
 * Hook to prefetch data for better UX
 */
export function usePrefetch() {
  const queryClient = useQueryClient();

  return {
    /**
     * Prefetch tables when hovering over a database card
     */
    prefetchTables: (dbId: string) => {
      queryClient.prefetchQuery({
        queryKey: queryKeys.tables(dbId),
        queryFn: () => databaseService.listTables(dbId),
        staleTime: STALE_TIMES.tables,
      });
    },

    /**
     * Prefetch next page of table data
     */
    prefetchNextPage: (
      dbId: string,
      schema: string,
      table: string,
      currentPage: number,
      pageSize: number,
    ) => {
      queryClient.prefetchQuery({
        queryKey: queryKeys.tableData(dbId, schema, table, currentPage + 1, pageSize),
        queryFn: () => queryService.fetchTableData(dbId, schema, table, pageSize, currentPage + 1),
        staleTime: STALE_TIMES.tableData,
      });
    },

    /**
     * Prefetch database stats
     */
    prefetchStats: (dbId: string) => {
      queryClient.prefetchQuery({
        queryKey: queryKeys.stats(dbId),
        queryFn: () => databaseService.getDataBaseStats(dbId),
        staleTime: STALE_TIMES.stats,
      });
    },

    /**
     * Prefetch full schema for ER diagram / Schema Explorer
     */
    prefetchSchema: (dbId: string) => {
      queryClient.prefetchQuery({
        queryKey: ["fullSchema", dbId],
        queryFn: () => databaseService.getSchema(dbId),
        staleTime: STALE_TIMES.schemas,
      });
    },

    prefetchMongoNextPage: (req: MongoFindRequest) => {
      if (!req.dbId || !req.collection) return;
      const nextPageReq: MongoFindRequest = {
        ...req,
        page: (req.page || 1) + 1,
      };
      queryClient.prefetchQuery({
        queryKey: queryKeys.mongoDocuments(nextPageReq),
        queryFn: () => queryService.fetchMongoDocuments(nextPageReq),
        staleTime: STALE_TIMES.mongoDocuments,
      });
    },
  };
}

// ============================================
// Cache Invalidation Utilities
// ============================================

/**
 * Hook to manually invalidate caches
 */
export function useInvalidateCache() {
  const queryClient = useQueryClient();

  return {
    invalidateDatabase: (dbId: string) => {
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tables", dbId] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.stats(dbId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.schemas(dbId) }),
        queryClient.invalidateQueries({ queryKey: ["schemaNames", dbId] }),
        queryClient.invalidateQueries({ queryKey: ["schema", dbId] }),
        queryClient.invalidateQueries({ queryKey: ["fullSchema", dbId] }), // Also invalidate fullSchema
        queryClient.invalidateQueries({ queryKey: ["migrations", dbId] }), // Also invalidate migrations
        queryClient.invalidateQueries({ queryKey: ["tableData", dbId] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["mongoCollections", dbId] }),
        queryClient.invalidateQueries({ queryKey: ["mongoDocuments", dbId] }),
        queryClient.invalidateQueries({ queryKey: ["mongoSchema", dbId] }),
      ]);
    },

    /** Invalidate table-specific caches */
    invalidateTable: (dbId: string, schema: string, table: string) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.tableDetails(dbId, schema, table),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.primaryKeys(dbId, schema, table),
      });
      // Invalidate all pages for this table
      queryClient.invalidateQueries({
        queryKey: ["tableData", dbId, schema, table],
      });
    },

    invalidateMongoCollections: (dbId: string) => {
      return queryClient.invalidateQueries({ queryKey: ["mongoCollections", dbId] });
    },
    invalidateMongoDocuments: (dbId: string, collection?: string) => {
      return queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey;
          if (key[0] !== "mongoDocuments") return false;
          if (key[1] !== dbId) return false;
          if (collection && key[2] !== collection) return false;
          return true;
        },
      });
    },
    invalidateMongoSchema: (dbId: string, collection?: string) => {
      return queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey;
          if (key[0] !== "mongoSchema") return false;
          if (key[1] !== dbId) return false;
          if (collection && key[2] !== collection) return false;
          return true;
        },
      });
    },

    /** Force refresh all data */
    invalidateAll: () => {
      queryClient.invalidateQueries();
    },
  };
}
