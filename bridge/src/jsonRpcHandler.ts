import { Rpc } from "./types";
import { SessionManager } from "./sessionManager";
import { databaseServiceInstance } from "./services/databaseService";
import { QueryExecutor } from "./services/queryExecutor";
import { QueryHandlers } from "./handlers/queryHandlers";
import { DatabaseHandlers } from "./handlers/databaseHandlers";
import { IndexHandlers } from "./handlers/indexHandlers";
import { MongoRelationshipEngine } from "./services/mongoRelationshipEngine";
import { MongoRelationshipHandlers } from "./handlers/mongoRelationshipHandlers";
import { MongoBulkEngine } from "./services/mongoBulkEngine";
import { MongoBulkHandlers } from "./handlers/mongoBulkHandlers";
import { SessionHandlers } from "./handlers/sessionHandlers";
import { StatsHandlers } from "./handlers/statsHandlers";
import { MigrationHandlers } from "./handlers/migrationHandlers";
import { ProjectHandlers } from "./handlers/projectHandlers";
import { GitHandlers } from "./handlers/gitHandlers";
import { GitAdvancedHandlers } from "./handlers/gitAdvancedHandlers";
import { MonitoringHandlers } from "./handlers/monitoringHandlers";
import { RedisHandlers } from "./handlers/redisHandlers";
import { ObsidianHandlers } from "./handlers/obsidianHandlers";
import { ObsidianExportService } from "./services/obsidian/obsidianExportService";
import { discoveryService } from "./services/discoveryService";
import { MonitoringService } from "./services/monitoringService";
import { MonitoringWebSocketServer } from "./services/monitoringWebSocketServer";
import { Logger } from "pino";

/**
 * Main entry point for registering all RPC handlers
 * @param rpc - RPC interface for sending responses/errors
 * @param logger - Logger instance
 * @param sessions - Session manager instance
 */
export function registerDbHandlers(rpc: Rpc, logger: Logger, sessions: SessionManager) {
  // Initialize services
  const dbService = databaseServiceInstance;
  const queryExecutor = new QueryExecutor();
  const monitoringService = new MonitoringService();
  const monitoringWebSocketServer = new MonitoringWebSocketServer(
    dbService,
    monitoringService,
    logger,
  );
  monitoringWebSocketServer.start();

  // Initialize handlers with dependencies
  const sessionHandlers = new SessionHandlers(rpc, logger, sessions);
  const queryHandlers = new QueryHandlers(rpc, logger, sessions, dbService, queryExecutor);
  const databaseHandlers = new DatabaseHandlers(rpc, logger, dbService, queryExecutor);
  const statsHandlers = new StatsHandlers(rpc, logger, dbService, queryExecutor);
  const migrationHandlers = new MigrationHandlers(rpc, logger, dbService, queryExecutor);
  const projectHandlers = new ProjectHandlers(rpc, logger, dbService, queryExecutor);
  const gitHandlers = new GitHandlers(rpc, logger);
  const gitAdvancedHandlers = new GitAdvancedHandlers(rpc, logger);
  const monitoringHandlers = new MonitoringHandlers(rpc, logger, dbService, monitoringService);
  const aiHandlers = new (require("./handlers/aiHandlers").AIHandlers)(rpc, logger, dbService);
  const indexHandlers = new IndexHandlers(rpc, logger, dbService, queryExecutor);
  const mongoRelationshipEngine = new MongoRelationshipEngine(dbService);
  const mongoRelationshipHandlers = new MongoRelationshipHandlers(
    rpc,
    logger,
    mongoRelationshipEngine,
  );
  const mongoBulkEngine = new MongoBulkEngine(dbService);
  const mongoBulkHandlers = new MongoBulkHandlers(rpc, logger, mongoBulkEngine);
  const obsidianExportService = new ObsidianExportService({
    dbService,
    queryExecutor,
    mongoRelationshipEngine,
  });
  const obsidianHandlers = new ObsidianHandlers(rpc, logger, obsidianExportService);
  const redisHandlers = new RedisHandlers(rpc, logger);

  // ==========================================
  // SESSION MANAGEMENT HANDLERS
  // ==========================================
  rpcRegister(rpc, "query.createSession", (p, id) => sessionHandlers.handleCreateSession(p, id));
  rpcRegister(rpc, "query.cancel", (p, id) => sessionHandlers.handleCancelSession(p, id));
  rpcRegister(rpc, "query.getSession", (p, id) => sessionHandlers.handleGetSession(p, id));
  rpcRegister(rpc, "query.listSessions", (p, id) => sessionHandlers.handleListSessions(p, id));
  rpcRegister(rpc, "query.destroySession", (p, id) => sessionHandlers.handleDestroySession(p, id));

  // ==========================================
  // QUERY HANDLERS
  // ==========================================
  rpcRegister(rpc, "query.run", (p, id) => queryHandlers.handleQueryRun(p, id));
  rpcRegister(rpc, "query.fetchTableData", (p, id) => queryHandlers.handleFetchTableData(p, id));
  rpcRegister(rpc, "query.listPrimaryKeys", (p, id) => queryHandlers.handleFetchPrimaryKeys(p, id));
  rpcRegister(rpc, "query.createTable", (p, id) => queryHandlers.handleCreateTable(p, id));
  rpcRegister(rpc, "query.createIndexes", (p, id) => queryHandlers.handleCreateIndexes(p, id));
  rpcRegister(rpc, "query.dropTable", (p, id) => queryHandlers.handleDropTable(p, id));
  rpcRegister(rpc, "query.alterTable", (p, id) => queryHandlers.handleAlterTable(p, id));
  rpcRegister(rpc, "query.connectToDatabase", (p, id) => queryHandlers.connectToDatabase(p, id));
  rpcRegister(rpc, "query.insertRow", (p, id) => queryHandlers.handleInsertRow(p, id));
  rpcRegister(rpc, "query.updateRow", (p, id) => queryHandlers.handleUpdateRow(p, id));
  rpcRegister(rpc, "query.deleteRow", (p, id) => queryHandlers.handleDeleteRow(p, id));
  rpcRegister(rpc, "query.searchTable", (p, id) => queryHandlers.handleSearchTable(p, id));
  // M2: MongoDB document engine (docs/MONGODB_M2_SPEC.md §13)
  rpcRegister(rpc, "query.fetchDocuments", (p, id) => queryHandlers.handleFetchDocuments(p, id));
  rpcRegister(rpc, "query.findDocuments", (p, id) => queryHandlers.handleFetchDocuments(p, id));
  rpcRegister(rpc, "query.insertDocument", (p, id) => queryHandlers.handleInsertDocument(p, id));
  rpcRegister(rpc, "query.updateDocument", (p, id) => queryHandlers.handleUpdateDocument(p, id));
  rpcRegister(rpc, "query.replaceDocument", (p, id) => queryHandlers.handleReplaceDocument(p, id));
  rpcRegister(rpc, "query.deleteDocument", (p, id) => queryHandlers.handleDeleteDocument(p, id));
  rpcRegister(rpc, "query.runAggregation", (p, id) => queryHandlers.handleRunAggregation(p, id));
  // M5: MongoDB MQL Workspace & Read-Only Engine (docs/MONGODB_M5_SPEC.md §5)
  rpcRegister(rpc, "query.executeMql", (p, id) => queryHandlers.handleExecuteMql(p, id));
  rpcRegister(rpc, "query.explainMql", (p, id) => queryHandlers.handleExplainMql(p, id));
  rpcRegister(rpc, "query.explainPlan", (p, id) => queryHandlers.handleExplainPlan(p, id));

  // ==========================================
  // DATABASE CRUD HANDLERS
  // ==========================================
  rpcRegister(rpc, "db.list", (p, id) => databaseHandlers.handleListDatabases(p, id));
  rpcRegister(rpc, "db.get", (p, id) => databaseHandlers.handleGetDatabase(p, id));
  rpcRegister(rpc, "db.add", (p, id) => databaseHandlers.handleAddDatabase(p, id));
  rpcRegister(rpc, "db.delete", (p, id) => databaseHandlers.handleDeleteDatabase(p, id));
  rpcRegister(rpc, "db.connectTest", (p, id) => databaseHandlers.handleTestConnection(p, id));
  rpcRegister(rpc, "db.touch", (p, id) => databaseHandlers.handleTouchDatabase(p, id));

  // ==========================================
  // DATABASE METADATA HANDLERS
  // ==========================================
  rpcRegister(rpc, "db.listTables", (p, id) => databaseHandlers.handleListTables(p, id));
  rpcRegister(rpc, "db.getSchema", (p, id) => databaseHandlers.handleGetSchema(p, id));
  rpcRegister(rpc, "db.listSchemas", (p, id) => databaseHandlers.handleListSchemas(p, id));
  rpcRegister(rpc, "db.listCollections", (p, id) => queryHandlers.handleListCollections(p, id));
  rpcRegister(rpc, "db.getInferredSchema", (p, id) => queryHandlers.handleGetInferredSchema(p, id));
  rpcRegister(rpc, "db.createCollection", (p, id) => queryHandlers.handleCreateCollection(p, id));
  rpcRegister(rpc, "db.dropCollection", (p, id) => queryHandlers.handleDropCollection(p, id));

  // ==========================================
  // INDEX MANAGEMENT HANDLERS (docs/MONGODB_M6_SPEC.md §11)
  // ==========================================
  rpcRegister(rpc, "index.list", (p, id) => indexHandlers.handleListIndexes(p, id));
  rpcRegister(rpc, "index.create", (p, id) => indexHandlers.handleCreateIndex(p, id));
  rpcRegister(rpc, "index.drop", (p, id) => indexHandlers.handleDropIndex(p, id));
  rpcRegister(rpc, "index.getStats", (p, id) => indexHandlers.handleGetIndexStats(p, id));
  rpcRegister(rpc, "index.getHealth", (p, id) => indexHandlers.handleGetIndexHealth(p, id));
  rpcRegister(rpc, "index.hide", (p, id) => indexHandlers.handleHideIndex(p, id));

  // ==========================================
  // MONGO RELATIONSHIP HANDLERS (M7 Phase 1)
  // ==========================================
  rpcRegister(rpc, "mongo.relationship.infer", (p, id) =>
    mongoRelationshipHandlers.handleInfer(p, id),
  );
  rpcRegister(rpc, "mongo.relationship.list", (p, id) =>
    mongoRelationshipHandlers.handleList(p, id),
  );
  rpcRegister(rpc, "mongo.relationship.setStatus", (p, id) =>
    mongoRelationshipHandlers.handleSetStatus(p, id),
  );
  rpcRegister(rpc, "mongo.relationship.save", (p, id) =>
    mongoRelationshipHandlers.handleSave(p, id),
  );
  rpcRegister(rpc, "mongo.relationship.delete", (p, id) =>
    mongoRelationshipHandlers.handleDelete(p, id),
  );

  // ==========================================
  // MONGO BULK OPERATIONS HANDLERS (M7 Phase 3)
  // ==========================================
  rpcRegister(rpc, "mongo.bulk.importStart", (p, id) => mongoBulkHandlers.handleImportStart(p, id));
  rpcRegister(rpc, "mongo.bulk.importChunk", (p, id) => mongoBulkHandlers.handleImportChunk(p, id));
  rpcRegister(rpc, "mongo.bulk.exportStart", (p, id) => mongoBulkHandlers.handleExportStart(p, id));
  rpcRegister(rpc, "mongo.bulk.getOperationStatus", (p, id) =>
    mongoBulkHandlers.handleGetOperationStatus(p, id),
  );
  rpcRegister(rpc, "mongo.bulk.cancelOperation", (p, id) =>
    mongoBulkHandlers.handleCancelOperation(p, id),
  );
  rpcRegister(rpc, "mongo.bulk.cleanupOperation", (p, id) =>
    mongoBulkHandlers.handleCleanupOperation(p, id),
  );
  rpcRegister(rpc, "mongo.bulk.exportSaveTo", (p, id) =>
    mongoBulkHandlers.handleExportSaveTo(p, id),
  );
  rpcRegister(rpc, "mongo.bulk.insert", (p, id) => mongoBulkHandlers.handleBulkInsert(p, id));
  rpcRegister(rpc, "mongo.bulk.update", (p, id) => mongoBulkHandlers.handleBulkUpdate(p, id));
  rpcRegister(rpc, "mongo.bulk.delete", (p, id) => mongoBulkHandlers.handleBulkDelete(p, id));

  // ==========================================
  // MIGRATION HANDLERS
  // ==========================================
  rpcRegister(rpc, "migration.generateCreate", (p, id) =>
    migrationHandlers.handleGenerateCreateMigration(p, id),
  );
  rpcRegister(rpc, "migration.generateAlter", (p, id) =>
    migrationHandlers.handleGenerateAlterMigration(p, id),
  );
  rpcRegister(rpc, "migration.generateDrop", (p, id) =>
    migrationHandlers.handleGenerateDropMigration(p, id),
  );
  rpcRegister(rpc, "migration.list", (p, id) => migrationHandlers.handleListMigrations(p, id));
  rpcRegister(rpc, "migration.validate", (p, id) =>
    migrationHandlers.handleValidateMigration(p, id),
  );
  rpcRegister(rpc, "migration.getStatus", (p, id) =>
    migrationHandlers.handleGetMigrationStatus(p, id),
  );
  rpcRegister(rpc, "migration.apply", (p, id) => migrationHandlers.handleApplyMigration(p, id));
  rpcRegister(rpc, "migration.applyMigrations", (p, id) =>
    migrationHandlers.handleApplyMigrations(p, id),
  );
  rpcRegister(rpc, "migration.applySnapshot", (p, id) =>
    migrationHandlers.handleApplySnapshot(p, id),
  );
  rpcRegister(rpc, "migration.rollback", (p, id) =>
    migrationHandlers.handleRollbackMigration(p, id),
  );
  rpcRegister(rpc, "migration.delete", (p, id) => migrationHandlers.handleDeleteMigration(p, id));
  rpcRegister(rpc, "migration.getSQL", (p, id) => migrationHandlers.handleGetMigrationSQL(p, id));
  rpcRegister(rpc, "migration.diffSchema", (p, id) => migrationHandlers.handleDiffSchema(p, id));
  rpcRegister(rpc, "migration.generateFromDiff", (p, id) =>
    migrationHandlers.handleGenerateFromDiff(p, id),
  );
  rpcRegister(rpc, "migration.scaffoldIndexMigration", (p, id) =>
    migrationHandlers.handleScaffoldIndexMigration(p, id),
  );

  // ==========================================
  // STATISTICS HANDLERS
  // ==========================================
  rpcRegister(rpc, "db.getStats", (p, id) => statsHandlers.handleGetStats(p, id));
  rpcRegister(rpc, "db.getTotalStats", (p, id) => statsHandlers.handleGetTotalStats(p, id));

  rpcRegister(rpc, "db.monitoringSnapshot", (p, id) => monitoringHandlers.handleGetSnapshot(p, id));
  rpcRegister(rpc, "db.monitoringWsInfo", (_p, id) => {
    try {
      rpc.sendResponse(id, { ok: true, data: monitoringWebSocketServer.getInfo() });
    } catch (error: any) {
      rpc.sendError(id, {
        code: "MONITORING_WS_ERROR",
        message: error?.message || String(error),
      });
    }
  });

  // ==========================================
  // PROJECT HANDLERS
  // ==========================================
  rpcRegister(rpc, "project.list", (p, id) => projectHandlers.handleListProjects(p, id));
  rpcRegister(rpc, "project.get", (p, id) => projectHandlers.handleGetProject(p, id));
  rpcRegister(rpc, "project.getByDatabaseId", (p, id) =>
    projectHandlers.handleGetProjectByDatabaseId(p, id),
  );
  rpcRegister(rpc, "project.create", (p, id) => projectHandlers.handleCreateProject(p, id));
  rpcRegister(rpc, "project.update", (p, id) => projectHandlers.handleUpdateProject(p, id));
  rpcRegister(rpc, "project.delete", (p, id) => projectHandlers.handleDeleteProject(p, id));
  rpcRegister(rpc, "project.getSchema", (p, id) => projectHandlers.handleGetSchema(p, id));
  rpcRegister(rpc, "project.saveSchema", (p, id) => projectHandlers.handleSaveSchema(p, id));
  rpcRegister(rpc, "project.refreshSchemaCache", (p, id) =>
    projectHandlers.handleRefreshSchemaCache(p, id),
  );
  rpcRegister(rpc, "project.getERDiagram", (p, id) => projectHandlers.handleGetERDiagram(p, id));
  rpcRegister(rpc, "project.saveERDiagram", (p, id) => projectHandlers.handleSaveERDiagram(p, id));
  rpcRegister(rpc, "project.getAnnotations", (p, id) =>
    projectHandlers.handleGetAnnotations(p, id),
  );
  rpcRegister(rpc, "project.saveAnnotations", (p, id) =>
    projectHandlers.handleSaveAnnotations(p, id),
  );
  rpcRegister(rpc, "project.analyzeImport", (p, id) => projectHandlers.handleAnalyzeImport(p, id));
  rpcRegister(rpc, "project.verifyLock", (p, id) => projectHandlers.handleVerifyLock(p, id));
  rpcRegister(rpc, "project.pushMigrations", (p, id) =>
    projectHandlers.handlePushMigrations(p, id),
  );
  rpcRegister(rpc, "project.syncMigrations", (p, id) =>
    projectHandlers.handleSyncMigrations(p, id),
  );
  rpcRegister(rpc, "project.generateSQL", (p, id) => projectHandlers.handleGenerateSQL(p, id));
  rpcRegister(rpc, "project.getDrift", (p, id) => projectHandlers.handleGetDrift(p, id));
  rpcRegister(rpc, "project.getQueries", (p, id) => projectHandlers.handleGetQueries(p, id));
  rpcRegister(rpc, "project.addQuery", (p, id) => projectHandlers.handleAddQuery(p, id));
  rpcRegister(rpc, "project.updateQuery", (p, id) => projectHandlers.handleUpdateQuery(p, id));
  rpcRegister(rpc, "project.deleteQuery", (p, id) => projectHandlers.handleDeleteQuery(p, id));
  rpcRegister(rpc, "project.export", (p, id) => projectHandlers.handleExportProject(p, id));
  rpcRegister(rpc, "project.getDir", (p, id) => projectHandlers.handleGetProjectDir(p, id));
  rpcRegister(rpc, "project.getLocalConfig", (p, id) =>
    projectHandlers.handleGetLocalConfig(p, id),
  );
  rpcRegister(rpc, "project.saveLocalConfig", (p, id) =>
    projectHandlers.handleSaveLocalConfig(p, id),
  );
  rpcRegister(rpc, "project.ensureGitignore", (p, id) =>
    projectHandlers.handleEnsureGitignore(p, id),
  );
  rpcRegister(rpc, "project.scanImport", (p, id) => projectHandlers.handleScanImport(p, id));
  rpcRegister(rpc, "project.import", (p, id) => projectHandlers.handleImportProject(p, id));
  rpcRegister(rpc, "project.linkDatabase", (p, id) => projectHandlers.handleLinkDatabase(p, id));
  rpcRegister(rpc, "project.unlinkFromConnection", (p, id) =>
    projectHandlers.handleUnlinkFromConnection(p, id),
  );
  rpcRegister(rpc, "project.deleteWithConnection", (p, id) =>
    projectHandlers.handleDeleteWithConnection(p, id),
  );
  rpcRegister(rpc, "project.getGitRemote", (p, id) => projectHandlers.handleGetGitRemote(p, id));
  rpcRegister(rpc, "project.relinkToConnection", (p, id) =>
    projectHandlers.handleRelinkToConnection(p, id),
  );

  // ==========================================
  // GIT HANDLERS
  // ==========================================
  rpcRegister(rpc, "git.status", (p, id) => gitHandlers.handleStatus(p, id));
  rpcRegister(rpc, "git.init", (p, id) => gitHandlers.handleInit(p, id));
  rpcRegister(rpc, "git.changes", (p, id) => gitHandlers.handleChanges(p, id));
  rpcRegister(rpc, "git.stage", (p, id) => gitHandlers.handleStage(p, id));
  rpcRegister(rpc, "git.stageAll", (p, id) => gitHandlers.handleStageAll(p, id));
  rpcRegister(rpc, "git.unstage", (p, id) => gitHandlers.handleUnstage(p, id));
  rpcRegister(rpc, "git.commit", (p, id) => gitHandlers.handleCommit(p, id));
  rpcRegister(rpc, "git.log", (p, id) => gitHandlers.handleLog(p, id));
  rpcRegister(rpc, "git.branches", (p, id) => gitHandlers.handleBranches(p, id));
  rpcRegister(rpc, "git.createBranch", (p, id) => gitHandlers.handleCreateBranch(p, id));
  rpcRegister(rpc, "git.checkout", (p, id) => gitHandlers.handleCheckout(p, id));
  rpcRegister(rpc, "git.discard", (p, id) => gitHandlers.handleDiscard(p, id));
  rpcRegister(rpc, "git.stash", (p, id) => gitHandlers.handleStash(p, id));
  rpcRegister(rpc, "git.stashPop", (p, id) => gitHandlers.handleStashPop(p, id));
  rpcRegister(rpc, "git.diff", (p, id) => gitHandlers.handleDiff(p, id));
  rpcRegister(rpc, "git.ensureIgnore", (p, id) => gitHandlers.handleEnsureIgnore(p, id));
  rpcRegister(rpc, "git.logGraph", (p, id) => gitHandlers.handleLogGraph(p, id));

  // ==========================================
  // GIT ADVANCED HANDLERS
  // ==========================================
  rpcRegister(rpc, "git.remoteList", (p, id) => gitAdvancedHandlers.handleRemoteList(p, id));
  rpcRegister(rpc, "git.remoteAdd", (p, id) => gitAdvancedHandlers.handleRemoteAdd(p, id));
  rpcRegister(rpc, "git.remoteRemove", (p, id) => gitAdvancedHandlers.handleRemoteRemove(p, id));
  rpcRegister(rpc, "git.remoteGetUrl", (p, id) => gitAdvancedHandlers.handleRemoteGetUrl(p, id));
  rpcRegister(rpc, "git.remoteSetUrl", (p, id) => gitAdvancedHandlers.handleRemoteSetUrl(p, id));

  rpcRegister(rpc, "git.push", (p, id) => gitAdvancedHandlers.handlePush(p, id));
  rpcRegister(rpc, "git.pull", (p, id) => gitAdvancedHandlers.handlePull(p, id));
  rpcRegister(rpc, "git.fetch", (p, id) => gitAdvancedHandlers.handleFetch(p, id));
  rpcRegister(rpc, "git.revert", (p, id) => gitAdvancedHandlers.handleRevert(p, id));

  // ==========================================
  // DATABASE DISCOVERY HANDLERS
  // ==========================================
  rpcRegister(rpc, "db.discover", async (_p, id) => {
    try {
      const discovered = await discoveryService.discoverLocalDatabases();
      rpc.sendResponse(id, { ok: true, data: discovered });
    } catch (error: any) {
      rpc.sendError(id, { code: "DISCOVERY_ERROR", message: error.message });
    }
  });

  // ==========================================
  // AI HANDLERS
  // ==========================================
  rpcRegister(rpc, "ai.testConnection", (p, id) => aiHandlers.handleTestConnection(p, id));
  rpcRegister(rpc, "ai.analyzeSchema", (p, id) => aiHandlers.handleAnalyzeSchema(p, id));
  rpcRegister(rpc, "ai.explainQuery", (p, id) => aiHandlers.handleExplainQuery(p, id));
  rpcRegister(rpc, "ai.recommendChart", (p, id) => aiHandlers.handleRecommendChart(p, id));
  rpcRegister(rpc, "ai.analyzePerformance", (p, id) => aiHandlers.handleAnalyzePerformance(p, id));
  rpcRegister(rpc, "ai.naturalLanguageQuery", (p, id) =>
    aiHandlers.handleNaturalLanguageQuery(p, id),
  );
  rpcRegister(rpc, "ai.getHistory", (p, id) => aiHandlers.handleGetHistory(p, id));
  rpcRegister(rpc, "ai.getHistoryById", (p, id) => aiHandlers.handleGetHistoryById(p, id));
  rpcRegister(rpc, "ai.deleteHistory", (p, id) => aiHandlers.handleDeleteHistory(p, id));
  rpcRegister(rpc, "ai.clearHistory", (p, id) => aiHandlers.handleClearHistory(p, id));
  rpcRegister(rpc, "ai.loadSettings", (p, id) => aiHandlers.handleLoadSettings(p, id));
  rpcRegister(rpc, "ai.saveSettings", (p, id) => aiHandlers.handleSaveSettings(p, id));

  // ==========================================
  // OBSIDIAN INTEGRATION HANDLERS
  // ==========================================
  rpcRegister(rpc, "obsidian.previewExport", (p, id) =>
    obsidianHandlers.handlePreviewExport(p, id),
  );
  rpcRegister(rpc, "obsidian.export", (p, id) => obsidianHandlers.handleExport(p, id));
  rpcRegister(rpc, "obsidian.getStatus", (p, id) => obsidianHandlers.handleGetStatus(p, id));

  // ==========================================
  // REDIS HANDLERS
  // ==========================================
  rpcRegister(rpc, "redis.scanKeys", (p, id) => redisHandlers.handleScanKeys(p, id));
  rpcRegister(rpc, "redis.getKey", (p, id) => redisHandlers.handleGetKey(p, id));
  rpcRegister(rpc, "redis.setKey", (p, id) => redisHandlers.handleSetKey(p, id));
  rpcRegister(rpc, "redis.deleteKeys", (p, id) => redisHandlers.handleDeleteKeys(p, id));
  rpcRegister(rpc, "redis.setTtl", (p, id) => redisHandlers.handleSetTtl(p, id));
  rpcRegister(rpc, "redis.mutateCollection", (p, id) =>
    redisHandlers.handleMutateCollection(p, id),
  );
  rpcRegister(rpc, "redis.getServerInfo", (p, id) => redisHandlers.handleGetServerInfo(p, id));
  rpcRegister(rpc, "redis.executeCommand", (p, id) => redisHandlers.handleExecuteCommand(p, id));
  rpcRegister(rpc, "redis.getSlowlog", (p, id) => redisHandlers.handleGetSlowlog(p, id));
  rpcRegister(rpc, "redis.pubsubSubscribe", (p, id) => redisHandlers.handlePubSubSubscribe(p, id));
  rpcRegister(rpc, "redis.pubsubUnsubscribe", (p, id) =>
    redisHandlers.handlePubSubUnsubscribe(p, id),
  );
  rpcRegister(rpc, "redis.pubsubPublish", (p, id) => redisHandlers.handlePubSubPublish(p, id));

  logger?.info("All RPC handlers registered successfully");
}

/**
 * Register an RPC method directly on the JsonStdio instance.
 * Falls back to the global handlers map for test environments that
 * provide a plain Rpc mock instead of a full JsonStdio instance.
 */
function rpcRegister(
  rpc: Rpc,
  method: string,
  fn: (params: any, id: number | string) => Promise<void> | void,
) {
  if (typeof (rpc as any).register === "function") {
    (rpc as any).register(method, fn);
  } else {
    // Fallback for test mocks that don't implement register()
    (rpc as any)[method] = fn;
  }
}

// Export for testing and external use
export { rpcRegister };
