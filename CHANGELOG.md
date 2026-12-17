# Changelog

All notable changes to the RelWave project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added

- **Redis Connector (Engine #8, Phases M1–M6):**
  - **Bridge Driver & Lifecycle:** Integrated `ioredis` in `bridge/` with `DBType.REDIS`, `"kv"` `DatabaseKind`, `redisUri.ts` (`buildRedisConnectionUri`, `parseRedisUrl`, `redactRedisUri`, `safeRedisError`), `connectionPool.safeCloseRedisClient()`, SSH tunnel support, and local/Docker Redis (`6379`) auto-discovery.
  - **Non-Blocking Key Browser & Value Editors:** Added `redisService.ts` & `redisHandlers.ts` (`redis.scanKeys`, `redis.getKey`, `redis.setKey`, `redis.deleteKeys`, `redis.setTtl`, `redis.mutateCollection`, `redis.getServerInfo`) and frontend `RedisKeyBrowser.tsx`, `RedisValueViewer.tsx`, and `NewRedisKeyDialog.tsx` supporting `string`, `hash`, `list`, `set`, `zset`, and `stream`.
  - **Safe CLI Console:** Added `redisCommandGuard.ts` and `RedisCliConsole.tsx` (`redis.executeCommand`) with `readOnly` enforcement and confirmation guardrails for destructive commands (`FLUSHDB`, `FLUSHALL`, `DEL`, `UNLINK`, `CONFIG`, `EVAL`, `SHUTDOWN`).
  - **Live Telemetry, Slowlog & Pub/Sub Inspector:** Added `DBType.REDIS` telemetry in `monitoringService.ts` / `monitoringWebSocketServer.ts`, `redis.getSlowlog` + `RedisSlowlogPanel.tsx`, and `redisPubSubService.ts` (`redis.pubsubSubscribe`, `redis.pubsubUnsubscribe`, `redis.pubsubPublish`, `redis.pubsub.message`) + `RedisPubSubPanel.tsx`.
- **Obsidian Vault Integration (Phases M1–M5):**
  - **Bridge Export Engine (`bridge/src/services/obsidian/`):** Added `ObsidianExportService` (`obsidian.previewExport`, `obsidian.export`, `obsidian.getStatus` via `ObsidianHandlers`) with vault path-traversal and symlink-escape protection (`pathGuard.ts`), atomic `.relwave-manifest.json` tracking (`manifestStore.ts`), and non-destructive YAML frontmatter + `<!-- RELWAVE:GENERATED:START/END -->` splicing (`frontmatter.ts`) that preserves user frontmatter keys and personal notes.
  - **Schema, Queries, Diagrams & Runbooks:** Generated interlinked `Overview.md`, `Tables/*.md`, `Collections/*.md`, `Views/*.md` (`markdownGenerator.ts`), `Queries/*.md` with `[[wikilinks]]` (`queryExporter.ts`), Mermaid `erDiagram` + native Obsidian `Diagrams/schema.canvas` from saved ER positions (`diagramExporter.ts`), and `Migrations/*-schema-diff.md` runbooks (`migrationExporter.ts`) via `diffSchemas` and `generateMigrationFromDiff` while preserving notes for removed objects.
  - **Index Health & Opt-In AI Drafts:** Added `Diagnostics/index-health.md` (`diagnosticsExporter.ts`) from `collectIndexHealth`, and `Diagnostics/ai-schema-summary.md` (`aiDocsExporter.ts`) gated behind explicit user review and approval in the export dialog.
  - **Frontend Settings & Export UI:** Added **Settings → Obsidian** (`ObsidianSettingsSection.tsx`) with Tauri folder picker (`@tauri-apps/plugin-dialog`), per-database vault overrides (`obsidianSettingsStore.ts`), `ObsidianExportDialog.tsx` with `create`/`update`/`skip`/`conflict` previews and **Open in Obsidian** (`@tauri-apps/plugin-opener`), and workspace triggers in `SchemaExplorerHeader.tsx` and `ERDiagramContent.tsx` using `ObsidianIcon.tsx`.

### Changed

- **Migrations Panel Layout:** Removed the outer `<Card>` wrapper in `MigrationsPanel.tsx` to match full-bleed workspace panels and wrapped header actions so **Generate from Diff** stays inside narrow panes.

### Fixed

- **Dialog Titlebar Clearance & Sidebar Tree Truncation:** Offset `ObsidianExportDialog.tsx` and `SettingsDialog.tsx` below `TitleBar` (`--title-bar-height`) with scrollable content and pinned headers/footers, and replaced Radix `ScrollArea` in `TreeViewPanel.tsx` + added `flex-1 min-w-0` in `TableTreeItem.tsx` so SQLite `VIEW` and `FK` badges remain visible.

## [1.5.5] - 2026-12-14

### Added

- **Shared Monitoring Stream Cache & Keepalive:** Added module-level WebSocket stream caching in `src/features/monitoring/hooks/useMonitoringStream.ts` with 5-minute idle disposal (`IDLE_DISCONNECT_MS = 300_000`) and `sampledAt` timestamp ordering guards for snapshots.
- **Desktop Notifications:** Integrated `tauri-plugin-notification` via `src/services/notifications.ts` (with `isTauriRuntime()` detection and in-memory preference fallback), added the **Notifications** tab (`NotificationSettings.tsx`) in `SettingsDialog`, and wired monitoring WebSocket connect/idle-disconnect alerts.
- **ER Diagram Layouts & Transparent Annotations:** Added 3 ER diagram layout/sorting modes (`hierarchy-lr`, `hierarchy-tb`, `grid-alpha`) in `schemaTransformer.ts` and `ERDiagramContent.tsx`, replaced the opaque `tldraw` whiteboard fill in `AnnotationLayer.tsx` with a transparent theme-synced overlay, synced wheel scroll/zoom with React Flow, blurred `tldraw` on mode exit, and fixed PNG/SVG export targeting.

### Changed

- **Minimal Git History Sidebar:** Replaced the standalone History tab in `GitStatusPanel.tsx` with a compact left sidebar in **Changes** (`GitHistoryGraph.tsx` `minimal` mode) featuring copyable short hashes, `HEAD`/detached-`HEAD` indicators, horizontal scroll for wide lane graphs, and a right-side dropright for full commit details and revert actions.

### Fixed

- **ER Diagram Controls & Pool Cleanup:** Added dark-mode CSS overrides for React Flow `<Controls />`, `<MiniMap />`, and attribution in `src/App.css`, prevented saved custom layouts from defaulting to `hierarchy-lr`, and re-invalidated the bridge connection pool after `deleteDatabase()` in `bridge/src/services/databaseService.ts`.

## [1.5.0] - 2026-12-08

### Added

- **Git History Author Email:** Extracted `%ae` (`authorEmail`) in `GitService` (`log`, `logGraph`, `fileHistory`) and displayed author emails in `GitHistoryGraph.tsx` tooltips and non-compact rows.

### Changed

- **Linear-Inspired UI Redesign (M1–M7):**
  - **Foundation & Shell (M1–M2):** Bundled Geist Variable (`public/fonts/geist.ttf`), introduced graphite surface/action/selection/focus tokens in `src/App.css`, documented conventions in `DESIGN_SYSTEM.md`, and updated `TitleBar`, `VerticalIconBar`, `CommandPalette`, `SlideOutPanel`, and shared UI primitives.
  - **Dashboard & Table Viewer (M3–M4):** Redesigned `WelcomeView`, `ConnectionList`, `DatabasePreview`, `DiscoveredDatabasesCard`, `AddConnectionDialog`, and SQL Table Viewer (`DataViewPanel`, `TablesExplorerPanel`, `ContentViewerPanel`, `TableStructureView`, `DataTable` workspace mode).
  - **Core Workspaces & Builders (M4–M5):** Unified SQL Workspace (`WorkspaceHeader`, `WorkspaceSidebar`, `QueryTabBar`, `ResultsPanel`, `StatusBar`), Schema Explorer/Tree, MongoDB Workspace (`MongoDataViewPanel`, `MongoDocumentViewer`, `MongoWorkspacePanel`), ER Diagram (`TableNode`, `ERDiagramContent` with clamped `0.55` initial `fitView` zoom), SQL Query Builder, and MongoDB Aggregation/Relationship builders.
  - **Monitoring, AI, Git, Migrations & Settings (M6–M7):** Aligned Monitoring, Charts, AI Workspace/History, Git Status/History (including local author initials badges), SQL/Mongo Migrations, Schema Diff, Index Health, Bulk Operations, Settings (short-window scrollable layout), and solid `bg-popover` overlays/menus (`InputDialog`, `ShortcutsHelp`, `ConfirmDialog`, `WhatsNewDialog`, `BridgeFailed`).

### Fixed

- **Database Size Stats:** Fixed DuckDB `getDBStats` to query `duckdb_memory()` (`memory_usage_bytes`) and on-disk `.duckdb`/`.wal` files, and updated MongoDB `getDBStats` to read `totalSize` / `storageSize` / `dataSize` instead of non-existent `stats.size`.
- **PostgreSQL Index Health & Monitoring:** Fixed `c.collnamespace` typo in `indexStatsService.ts`, added horizontal scrolling to `IndexHealthPanel` and `MonitoringDashboard` Active Queries, and renamed `TablesExplorerPanel` heading to `Tables`.
- **Query Builder & MongoDB UI Polish:** Rebuilt `BuilderSidebar` containment and scrollable column dropdowns; synced `mongosh` `db.<collection>` prefix on collection switch in `MongoWorkspacePanel`; fixed `MongoExplainView` Raw Explain Tree flex collapse, `PipelinePreviewPane` / `MongoResultsViewer` split-pane overflow, `MongoCollectionRelationshipsTab` button alignment, `StagePreviewDialog` Refresh/Close overlap, and `MongoBulkExportDialog` footer spacing.

## [1.4.0] - 2026-11-29

### Added

- **Git-Native Auto-Migration Generator & Schema Diff Inspector:**
  - Canonical Schema AST (`CanonicalSchemaAST`, `CanonicalDialect`) in `bridge/src/types/schemaDiff.ts` providing a dialect-agnostic intermediate representation across relational SQL tables and MongoDB collections.
  - Schema normalization (`schemaSnapshotNormalizer.ts`) and live introspector (`liveSchemaIntrospector.ts`) normalizing DDL expressions, filtering internal migration tables (`schema_migrations`, `_relwave_migrations`), and sorting AST nodes deterministically.
  - Pure, deterministic Schema Diff Engine (`schemaDiffEngine.ts`) classifying schema drift into `safe`, `warning`, and `destructive` changes with rename candidate detection heuristics.
  - Dialect-aware migration generator (`migrationGenerator.ts`) creating reversible `-- +up` / `-- +down` SQL migrations across PostgreSQL (with `CONCURRENTLY` for index operations), MySQL, MariaDB, SQLite (12-step transactional table rebuild with foreign-key integrity validation), DuckDB, ClickHouse, and MongoDB `.mql.json` manifests.
  - Interactive Schema Diff Migration Dialog (`SchemaDiffMigrationDialog.tsx`) comparing `live-vs-snapshot`, `live-vs-ref`, and `ref-vs-ref` with responsive split-pane layout and generated migration preview.
  - Save safety guardrails enforcing `DESTRUCTIVE_CONFIRMATION_REQUIRED` when saving destructive migrations without explicit user confirmation.
  - Project migration management handlers (`migration.diffSchema`, `migration.generateFromDiff`, `migration.getMigrationSql`, `migration.listProjectMigrations`) for project-specific directory workflows.
- **Query Execution Telemetry & Explain Plan Visualizer:**
  - Cross-engine execution plan collector (`explainCollector.ts`, `query.explainPlan`) capturing plans from PostgreSQL (`EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS, FORMAT JSON)`), MySQL/MariaDB (`EXPLAIN FORMAT=JSON` / `EXPLAIN ANALYZE`), SQLite (`EXPLAIN QUERY PLAN`), DuckDB (`EXPLAIN (FORMAT JSON)` / `EXPLAIN ANALYZE`), ClickHouse (`EXPLAIN PLAN` / `EXPLAIN ESTIMATE`), and MongoDB (`.explain("executionStats")`).
  - Strict read-only SQL validation (`isReadOnlySelectSql`) blocking execution of mutating statements when `analyze: true` is requested.
  - Interactive `ExplainPlanDialog.tsx` launched from Workspace Header, featuring visual tree hierarchy, node cost/time metrics, bottleneck alerts, and raw plan output.
- **Cross-Engine Index Health Service & Scaffolding:**
  - Unified index health collector (`indexStatsService.ts`, `index.getHealth`) aggregating metrics from `pg_stat_user_indexes`, MySQL `performance_schema` with `STATISTICS` fallback, and MongoDB `$indexStats`.
  - Automated detection of unused indexes (zero/low scans relative to table size) and duplicate or prefix-redundant indexes (analyzing column ordering, unique constraints, WHERE clauses, NULLS NOT DISTINCT, and MySQL functional expressions).
  - Dedicated `IndexHealthPanel.tsx` in Database Details with search, filtering, and multi-select **Scaffold Drop Migration** generating safe, reversible drop scripts.
- **AI Performance Copilot:**
  - Execution-plan-aware performance diagnosis (`performance-copilot.ts`) and `ai.analyzePerformance` RPC handler.
  - Client-side privacy-preserving query literal redaction (`redactQueryLiterals`) stripping strings, numbers, UUIDs, and hex values before sending queries to AI providers.
  - Actionable index recommendation with one-click **Scaffold Migration** turning AI suggestions into reversible project migration files.
  - Fast cache-first retrieval using `"performance-copilot"` feature caching in `aiCacheService.ts`.

### Fixed

- **SQLite Migration Integrity:** Added `PRAGMA foreign_key_check` validation to SQLite table rebuild migrations prior to committing schema alterations.
- **ClickHouse Metadata Precision:** Preserved authoritative primary key error details and prevented unverified fallback promotion of primary keys.
- **Unicode & Lexer Robustness:** Fixed view metadata extraction in live introspection for Unicode identifiers and enforced ASCII-only token checks for `AS`.
- **Git Reference Hardening:** Hardened `GitService.getFileAtRef()` against directory traversal and malformed ref syntax.
- **Async Session Guards:** Added session-bound request tracking and completion guards in `IndexHealthPanel.tsx` to prevent cross-project state corruption during migration generation.

## [1.3.5] - 2026-11-19

### Added

- **MongoDB Local & Docker Discovery:**
  - Automated local MongoDB socket and wire-protocol discovery (`localhost:27017` / `127.0.0.1:27017`).
  - Automated Docker container discovery inspecting running containers (`mongo`, `mongodb`, `percona`, `bitnami`) with mapped host ports.
  - One-click connection prefilling via the frontend `useDiscoveredDatabases` hook and discovered connections dashboard card.
- **Tree-Shaken Database Icons:**
  - Migrated PostgreSQL, MySQL, MariaDB, SQLite, DuckDB, ClickHouse, and MongoDB iconography to `react-devicons`.
  - Dropped external Devicon CDN stylesheet from `index.html`, eliminating render-blocking network dependencies.

### Changed

- **Enhanced What's New Dialog:**
  - Expanded modal layout to `max-w-4xl` and `max-h-[85vh]` for desktop reading comfort.
  - Added comprehensive GitHub Flavored Markdown (GFM) styling for headers, lists, code syntax highlighting, markdown tables, and blockquotes.
  - Added localStorage release notes caching with fallback rendering.
- **Welcome View Navigation & Scrolling:**
  - Integrated `ScrollArea` into the "Total Tables" sheet to resolve content truncation and ensure fluid vertical scrolling.

### Fixed

- **Graceful Offline Database Handling:**
  - Added `isOfflineError` classifier across bridge database handlers (`db.listTables`, `db.listSchemas`, `db.getStats`, `db.connect`), returning structured `{ isOffline: true }` responses and logging warnings instead of throwing disruptive `IO_ERROR` exceptions to the webview.
  - Refined error classification to require connection-specific indicators, preventing SQL identifiers (e.g. `offline_orders`) or MySQL permission errors from triggering false offline states.
  - Added recursive `err.cause` unwrapping for wrapped driver exceptions.
- **Connection Status Lifecycle & Pending State Isolation:**
  - Separated initial pending connection checks (`isPending: true`) from confirmed offline results in `WelcomeView`.
  - Displayed checking status indicators during cold startup to eliminate false "Offline" flickers.
  - Propagated top-level `isOffline` flag through `getDataBaseStats` and `ConnectionSizeItem`, correctly distinguishing genuine zero statistics (`0.00 MB`) from unavailable offline statistics (`Offline`).

## [1.3.0] - 2026-11-17

### Added

- **MongoDB Document Database Support:**
  - Official `mongodb` driver v6 integration with connection support for standalone (`mongodb://`), replica sets, and MongoDB Atlas SRV (`mongodb+srv://`).
  - Structural connector registry integration with runtime `connectorKind` dispatch (`"nosql"`).
  - High-performance collection tree explorer and database stats visualizer.
  - Full document CRUD operations with paginated viewing and inline editing dialogs.
  - Canonical Extended JSON v2 (EJSON) serialization preserving BSON fidelity (`ObjectId`, `ISODate`, `Long`, `Decimal128`, `Binary`, `Timestamp`, `Regex`).
  - Probabilistic schema inference with stratified sampling (100–1,000 documents), polymorphic type detection, and presence frequency calculation.
  - Visual Aggregation Pipeline Composer supporting `$match`, `$group`, `$project`, `$sort`, `$unwind`, and `$lookup` stages with live preview and explain visualizer.
  - Client-side mongosh query parser translating shell syntax (`db.collection.find(...)`, `aggregate(...)`) into structured driver calls.
  - Declarative migrations runner with compensation rollback logic and distributed mutex locking (`_relwave_migrations_lock`) using monotonic fencing tokens.
  - MongoDB Index Management panel to inspect, create, drop, and hide indexes (single-field, compound, text, TTL, 2dsphere).
  - Interactive React Flow ER diagrams with ObjectId and DBRef relationship inference and persistent canvas layouts.
  - Streaming background bulk operations engine supporting NDJSON, JSON array, and CSV imports and exports with progress notifications and pause/resume capabilities.

### Security & Reliability

- Connection-level `readOnly` mode validation enforced at the JSON-RPC bridge boundary before driver dispatch.
- Mandatory semantic empty filter validation (`allowUnrestricted: true`) blocking accidental whole-collection wipeouts.
- Pipeline safety blacklisting preventing execution of dangerous server-side operators (`$where`, `$function`, `$accumulator`, `$out`, `$merge`).
- Automated MongoDB URI credential sanitization in logs, exceptions, and error payloads (`safeMongoError` / `redactMongoUri`).
- Windows Job Object containment (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) ensuring child process and socket teardown on host shutdown.
- Request-scoped query cancellation via `AbortController` across cursor streams and bulk data transfers.

---

## [1.2.0] - 2026-10-15

### Added

- **Analytical & Columnar Database Engines:**
  - ClickHouse connector via `@clickhouse/client` over HTTP/HTTPS with `MergeTree` introspection and data skipping index detection.
  - Embedded DuckDB analytical engine via `@duckdb/node-api` with in-process columnar querying.
- **Embedded Database Support:**
  - SQLite connector via `better-sqlite3` with native file dialog integration.
- **Git-Native Schema Versioning:**
  - Direct branch switching, commit dialogs, and schema snapshot tracking within the desktop client.
  - Visual schema drift detection comparing live database schemas against committed Git snapshots.
- Query history drawer with execution timing and row count metrics.

---

## [1.1.0] - 2026-09-01

### Added

- **Relational Database Connectors:**
  - PostgreSQL connector via `pg` and `pg-query-stream` with server-side cancellation (`client.cancel()`).
  - MySQL and MariaDB connectors via `mysql2` with cancelable thread execution (`KILL QUERY`).
- **Interactive SQL Workspace:**
  - CodeMirror 6 SQL editor with syntax highlighting, autocomplete, and multi-tab query execution.
  - Visual query builder for relational schemas.
- **AI Query Assistant:**
  - Natural-language-to-SQL generation with multi-provider integration (OpenAI, Anthropic, Google Gemini, Ollama).
  - Dialect-aware schema context injection and LRU prompt caching.
- **Security & Tunneling:**
  - Two-tier credential storage: AES-256-CBC local encrypted storage for database passwords; OS keyring integration via `@napi-rs/keyring` for SSH private key passphrases.
  - Integrated SSH bastion host tunneling via `ssh2`.

---

## [1.0.0] - 2026-07-20

### Added

- Initial public release of RelWave desktop application.
- Tri-layer desktop architecture: React 19 SPA + Tauri 2 Rust Shell + Node.js 22 Bridge Engine.
- JSON-RPC 2.0 protocol framed with newline-delimited JSON over standard streams (`stdin` / `stdout`).
- Cross-platform packaging support for Windows (NSIS) and Linux (AppImage / Deb).
