# RelWave — Feature Reference

This document provides a comprehensive breakdown of all features and capabilities in RelWave. For installation and setup instructions, see the main [README](README.md).

**Tech Stack:** Tauri + React 19 + TypeScript + Tailwind CSS + shadcn/ui + React Query + ReactFlow + Recharts + CodeMirror + better-sqlite3 + DuckDB + ClickHouse + MongoDB + ioredis

---

## Table of Contents

- [Supported Databases](#supported-databases)
- [Core Pages and Navigation](#core-pages-and-navigation)
- [Git Version Control](#git-version-control)
- [Visual Tools](#visual-tools)
- [Monitoring](#monitoring)
- [UI and Design System](#ui-and-design-system)
- [Integration and Architecture](#integration-and-architecture)
- [Performance](#performance)
- [Cross-Platform Support](#cross-platform-support)
- [Design Principles](#design-principles)

---

## Supported Databases

| Database   | Connection Type | Schema Explorer | ER Diagram | Query Builder | Migrations | Auto-Migrations  | Explain Plan   | Index Health     | CRUD |
| ---------- | --------------- | --------------- | ---------- | ------------- | ---------- | ---------------- | -------------- | ---------------- | ---- |
| PostgreSQL | Host/port + SSL | ✅              | ✅         | ✅            | ✅         | ✅ (Concurrent)  | ✅ (Analyze)   | ✅ (StatIO)      | ✅   |
| MySQL      | Host/port + SSL | ✅              | ✅         | ✅            | ✅         | ✅ (Dialect DDL) | ✅ (Analyze)   | ✅ (PerfSchema)  | ✅   |
| MariaDB    | Host/port + SSL | ✅              | ✅         | ✅            | ✅         | ✅ (Dialect DDL) | ✅ (JSON)      | ✅ (PerfSchema)  | ✅   |
| SQLite     | Local file path | ✅              | ✅         | ✅            | ✅         | ✅ (12-step)     | ✅ (QueryPlan) | —                | ✅   |
| DuckDB     | Local file path | ✅              | ✅         | ✅            | ✅         | ✅ (Dialect DDL) | ✅ (Analyze)   | —                | ✅   |
| ClickHouse | Host/port + SSL | ✅              | ✅         | ✅            | ✅         | ✅ (DDL Engine)  | ✅ (Plan/Est)  | —                | ✅   |
| MongoDB    | URI / Host/port | ✅              | ✅         | ✅            | ✅         | ✅ (.mql.json)   | ✅ (ExecStats) | ✅ ($indexStats) | ✅   |
| Redis      | URI / Host/port | ✅ (Key Tree)   | —          | ✅ (CLI/SCAN) | —          | —                | ✅ (Slowlog)   | —                | ✅   |

### MongoDB-Specific Features

- **Document & Analytical Engine** — powered by official `mongodb` Node driver (^6.21.0), verified on MongoDB 7.0
- **Flexible Connection Topologies** — connect via Standalone (`mongodb://`), Replica Sets (`replicaSet=rs0`), and MongoDB Atlas (`mongodb+srv://`)
- **Secure Credentials & TLS** — AES-256-CBC encrypted credential storage with SCRAM-SHA-1 / SCRAM-SHA-256 authentication and full TLS/SSL certificate support
- **MQL Workspace & Visual Aggregations** — interactive aggregation pipeline builder with stage reordering, stage previews, and live query cancellation
- **Strict BSON Fidelity** — canonical EJSON serialization preserving ObjectId, Date, Decimal128, Long (64-bit int), and Binary data
- **Schema Intelligence & Visual ERD** — probabilistic schema inference with stratified sampling, field type distribution charts, and automatic relationship detection (ObjectId refs, DBRefs, and embedded arrays)
- **Streaming Bulk Operations** — chunked mutations, document imports, and streaming exports (JSON, NDJSON, CSV) with automatic 2-hour orphan purge
- **Safe Schema & Document Migrations** — dry-run previews, mutex lock acquisition (`_relwave_migrations_lock`), and auto-generated rollback scripts
- **Production Safety Controls** — read-only connection enforcement and safe MQL operator blacklisting (`$where`, `$function`, `$accumulator`, `$out`, `$merge`)

### ClickHouse-Specific Features

- **Column-oriented analytical engine** — powered by `@clickhouse/client` over high-performance HTTP/HTTPS interface
- **Flexible connection modes** — connect via standard HTTP (`8123`) or secure HTTPS/TLS (`8443`), with custom user credentials and databases
- **URL & Parameter parsing** — parses `clickhouse://` and `clickhouses://` connection strings seamlessly
- **Introspection & Key detection** — queries `system.tables`, `system.columns`, and `system.data_skipping_indices` with `ENGINE = MergeTree()` awareness and sorting/primary key recognition
- **Cancelable streaming queries** — streams large analytical query result sets with `AbortController` support
- **Lightweight mutations** — executes `ALTER TABLE ... UPDATE` and `ALTER TABLE ... DELETE` with synchronous mutation options (`mutations_sync = 1`)
- **DDL & Schema migrations** — automated `schema_migrations` table tracking (`MergeTree() ORDER BY version`), table creations, and column migrations
- **Local & Docker discovery** — automatically scans ports `8123`/`8124` and detects ClickHouse Docker containers

### DuckDB-Specific Features

- **Embedded analytical engine** — powered by `@duckdb/node-api` for lightning-fast columnar analytics
- **Local file & in-memory databases** — connect to `.db`, `.duckdb`, `.ddb`, or temporary/in-memory databases
- **Native file picker** — native Tauri file browser for selecting database files
- **Full DDL & schema migrations** — automated migration table (`schema_migrations`), table creations, index creation, column mutations, and schema diffing
- **Vectorized & parallel execution** — ultra-fast aggregations and queries on large datasets (millions of rows)
- **Native Windows packaging** — bundled with `duckdb.dll` runtime binaries
- **High-throughput benchmark seeder** — built-in seed generator (`npm run seed:duckdb`) generating up to 3.5M+ rows across users, products, orders, and analytics events

### SQLite-Specific Features

- **File-based connections** — no server required; connect directly to `.db`, `.sqlite`, `.sqlite3`, `.s3db` files
- **Native file picker** — Tauri file dialog for browsing and selecting database files
- **Read-only mode** — open databases in read-only mode when write access isn't needed
- **PRAGMA-based introspection** — uses `table_xinfo`, `foreign_key_list`, `index_list`, and `index_info` for full schema discovery
- **Synchronous driver** — uses `better-sqlite3` for efficient, synchronous access to SQLite databases
- **Full test coverage** — 69 tests covering connector operations and caching (38 integration + 31 unit)

---

## Core Pages and Navigation

### 1. Dashboard

The main landing page for managing database connections. Features a clean, IDE-inspired design.

**Connection Management**

- Add new database connections with detailed configuration (name, type, host, port, user, password, SSL options)
- **SSH Tunneling** — connect securely to remote databases via SSH tunnels using private keys and passphrases
- **SQLite & DuckDB support** — connect to local relational or columnar analytical database files (`.db`, `.duckdb`, `.ddb`, `.sqlite`, `.sqlite3`, `.s3db`) via native file picker
- Connect via URL — paste connection strings like `postgres://user:pass@host:port/db`
- Auto-parse URLs to populate connection form fields (including `sqlite://` and `duckdb://` protocols)
- **Safe connection deletion** — intercepts deletion to prevent accidental loss of associated project data (schemas, queries, diagrams)
- **Unlinked project management** — view, delete, or relink orphaned projects to new connections directly from the sidebar
- Delete existing database connections
- Test connections with real-time feedback
- Connection status indicators for all databases

**Auto-Discovery**

- Automatically discover databases running on the local machine
- TCP port scanning for PostgreSQL (`5432–5434`), MySQL / MariaDB (`3306–3308`), and ClickHouse (`8123`, `8124`)
- SQLite & DuckDB file-based connections (no host/port — uses native file browser)
- Docker container detection with image recognition (PostgreSQL, MySQL, MariaDB, and ClickHouse)
- Docker credential extraction — reads `POSTGRES_USER`, `POSTGRES_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, etc. from container environment variables
- One-click add with pre-filled connection details
- Auto-generated connection names
- Visual indicators for database source (local or Docker)
- Manual rescan capability

**Statistics Overview**

- Total connected databases count
- Aggregate table count across all databases
- Total row count across all databases
- Total database size (displayed in MB)
- Real-time loading indicators

**Search and Filtering**

- Search databases by name with instant filtering
- Empty state messaging when no databases match

**Performance Optimizations**

- Hover-based prefetching for faster navigation
- Cached queries using React Query
- Optimistic UI updates
- Manual refresh with automatic cache invalidation

---

### 2. Database Details

Detailed view for individual database operations with a split-panel layout.

**Layout:**

- Left panel — Tables Explorer with collapsible table list
- Right panel — Content Viewer with data table, pagination, and actions
- Slide-out panels — Chart visualization and migrations

**Tables Explorer**

- Collapsible table list with search
- Click to select and load table data
- Visual indicators for the selected table
- Table count display

**Content Viewer**

- Table name and row count header
- Quick action buttons: Insert, Chart, Export, Refresh
- Search bar for filtering table data
- **Interactive Data Grid** component with:
  - Row numbers column with sticky positioning
  - **Keyboard cell navigation** — navigate seamlessly across cells using `ArrowUp`, `ArrowDown`, `ArrowLeft`, and `ArrowRight`
  - **Inline cell editing** — press `Enter` or double-click to start editing directly in-cell; `Escape` cancels edits, `Enter` commits changes
  - **Clipboard support** — press `Ctrl+C` (or `Cmd+C`) to copy cell content to clipboard
  - **Multi-row selection** — select continuous row ranges via `Shift+Click` or toggle non-contiguous rows with `Ctrl/Cmd+Click`
  - **Content-aware column auto-sizing** — auto-fit columns based on content and header widths
  - Enhanced data type formatting (booleans as colored pills, numbers in indigo, dates in violet, JSON in amber, NULL as muted badges)
  - Edit and delete actions on row hover
  - Empty state with messaging

**Pagination**

- Compact button-based navigation
- Page size selector (10, 25, 50, 100, 250 rows)
- Row range indicator ("Showing X to Y of Z rows")
- First, previous, next, and last page controls

**Search**

- Cross-column search across all table fields
- Case-insensitive matching (ILIKE for PostgreSQL and DuckDB, LIKE for MySQL/MariaDB/SQLite)
- Paginated search results
- Real-time result count display
- Clear search to return to the default view

**Row Operations**

- Insert data dialog — add new rows with foreign key dropdown support
- Edit row dialog — modify existing row data with form fields
- Delete confirmation — styled alert dialog with row preview

**Chart Visualization** (slide-out panel)

- Bar, Line, Pie, and Scatter chart types
- Icon-based chart type selector
- X/Y axis column selection
- Chart title customization
- Export as PNG or SVG

**Migrations Panel** (slide-out panel)

- View local migrations (pending)
- View applied migrations with timestamps
- Rollback functionality for applied migrations
- Baseline support for migration management
- **Compare & Generate Migration** — open the Schema Diff Migration Dialog to compare schemas against Git snapshots or revisions and generate dialect-aware migrations

**Index Health Panel** (slide-out panel & database insights)

- **Cross-Engine Index Metrics** — inspect index scan counts, total size on disk, index names, and associated tables across PostgreSQL (`pg_stat_user_indexes`), MySQL (`performance_schema` / `STATISTICS`), and MongoDB (`$indexStats`)
- **Unused Index Discovery** — automatically flags indexes that have zero or low scan counts relative to table activity
- **Duplicate & Redundant Index Detection** — identifies duplicate and prefix-redundant indexes analyzing column sequences, uniqueness, partial filter predicates, `NULLS NOT DISTINCT`, and functional expressions
- **One-Click Scaffold Drop Migration** — multi-select unneeded indexes and scaffold safe, reversible `-- +up` / `-- +down` migration files directly into the project's migrations directory
- Search and filter diagnostics by index name, table name, or status (active, unused, redundant)

**Header Actions**

- SQL Workspace quick access
- Migrations panel toggle
- Index Health panel toggle
- Export All dropdown (CSV/JSON)
- Refresh button

---

### 3. SQL Workspace

A full IDE-style SQL editor for writing and executing queries.

**Layout:**

- Top bar — database breadcrumb, execution status, Run/Stop buttons
- Left sidebar — collapsible with Tables and History sections
- Main area — split between editor (top) and results (bottom)
- Status bar — connection info, row count, execution time

**Multi-Tab Support**

- Create multiple query tabs
- Tab status indicators (idle, running, success, error)
- Close tabs with unsaved warning
- Rename tabs by double-clicking

**Sidebar**

- Tables section with complete table list; click to insert `SELECT * FROM table`
- History section with recent queries, timestamps, and clear option

**Editor**

- CodeMirror-based editor with SQL syntax highlighting
- Auto-resize based on content
- Keyboard shortcut: Ctrl+Enter to execute

**Query Execution**

- Real-time progress indicator (rows fetched, elapsed time)
- Cancel running queries
- Streaming results display
- Detailed error handling

**Results Panel**

- DataTable with row numbers and type-aware formatting
- Row count and execution time display
- Empty state when no results

**Execution Plan & Telemetry (EXPLAIN / EXPLAIN ANALYZE)**

- **Workspace Header Integration** — dedicated "Explain Plan" modal triggerable directly from the SQL workspace header
- **Estimated & Actual Telemetry** — supports standard compile-time query plans (`EXPLAIN`) and live profiling (`EXPLAIN ANALYZE` / `executionStats`) with millisecond timings and row counts
- **Cross-Engine Support** — parses native execution plans for PostgreSQL, MySQL, MariaDB, SQLite (`EXPLAIN QUERY PLAN`), DuckDB, ClickHouse, and MongoDB
- **Visual Plan Hierarchy** — presents execution plan steps in an interactive hierarchical node tree with costs, durations, and examined document metrics
- **Bottleneck Highlighting** — surfaces full table scans, high-cost nodes, and unindexed filter predicates
- **Strict Read-Only Enforcement** — rejects execution of mutating or multi-statement SQL when `analyze: true` is enabled (`isReadOnlySelectSql`), preventing accidental data modifications during profiling
- **Raw Plan Output** — toggle between visual tree representation and native raw JSON / text plan output

---

### 4. Query Builder

Visual SQL query builder with drag-and-drop canvas.

**Layout:**

- Top bar — database breadcrumb, Generate and Execute buttons, progress indicator
- Left sidebar — collapsible Explorer with Tables, Configuration, and History
- Main canvas — ReactFlow diagram for visual table relationships
- Bottom panel — SQL preview (1/3) and results table (2/3)
- Status bar — table count, join count, filter count, limit

**Tables**

- Click to add or remove tables from the canvas (toggle behavior)
- Checkmark indicator for added tables
- Table count badge
- Automatic stale query pruning — removing a table automatically cleans up referenced columns from SELECT, WHERE, and ORDER BY clauses

**Configuration**

- Columns — grouped by table headers in the sidebar to prevent ambiguous column name collisions; toggle individual columns or select all per table
- Filters — add WHERE conditions with column, operator, and value
- Sort By — ORDER BY with ascending/descending toggle
- Group By — GROUP BY column selection
- Limit — quick select buttons (10, 50, 100, 500)

**Visual Canvas**

- Drag-and-drop table nodes
- **Interactive column handles** — drag directly from any column's source handle to another table's target handle to visually define relationships
- Connect tables to create JOINs
- Click edges to change join type (INNER, LEFT, RIGHT, FULL)
- Color-coded join types
- Zoom and pan controls

**SQL Generation & Execution**

- **Connected graph generation** — traverses active JOIN edges to build clean, connected query graphs; isolated tables on the canvas do not create invalid binder errors or unintentional cross-joins
- **Strict identifier quoting** — generates fully qualified, engine-compatible column references (`"table"."column"`) without synthetic table aliases
- Real-time SQL preview
- Auto-save to query history
- Execute generated queries directly
- Streaming results with progress

---

### 5. Schema Explorer

Comprehensive database schema visualization and management.

**Tree View**

- Hierarchical display: Database > Schema > Tables > Columns
- Expandable and collapsible nodes
- Visual indicators for primary keys, foreign keys, column types, and constraints

**Metadata Panel**

- Detailed information for the selected database, schema, or table
- Column details: name, type, nullable, primary key, foreign key references, defaults, auto-increment
- Index information
- Foreign key relationships

**Table Operations & Table Designer**

- **Create Table** — intuitive visual designer to define columns, types, NOT NULL, primary keys, defaults, and auto-increment; generates clean DDL migrations
- **Engine-Specific Datatype Catalogs** — curated, engine-compliant datatype categories preventing invalid DDL:
  - _PostgreSQL_: `INT`, `BIGINT`, `SERIAL`, `VARCHAR`, `TEXT`, `BOOLEAN`, `TIMESTAMP`, `JSONB`, `UUID`, etc.
  - _MySQL / MariaDB_: `INT`, `BIGINT`, `VARCHAR`, `TEXT`, `DATETIME`, `DECIMAL`, `JSON`, `TINYINT(1)`, etc.
  - _SQLite_: Strict adherence to SQLite dynamic type affinity (`INTEGER`, `TEXT`, `REAL`, `BLOB`, `NUMERIC`)
  - _DuckDB_: `HUGEINT`, `UBIGINT`, `TIMESTAMP_TZ`, `DECIMAL`, `UUID`, `VARCHAR`, `DOUBLE`, etc.
  - _ClickHouse_: `UInt8`–`UInt256`, `Int8`–`Int256`, `Float32`/`Float64`, `String`, `FixedString`, `Date32`, `DateTime64`, `LowCardinality`, `Array`, `Map`
- **Engine-Aware Foreign Key Enforcement** — automatically detects engine constraint capabilities; allows foreign keys and cascade rules (`CASCADE`, `SET NULL`, `RESTRICT`) for relational engines, while gracefully disabling and hiding foreign key configurations for engines that do not support them (e.g. ClickHouse)
- **Alter Table** — add, drop, rename columns; change types; modify constraints; auto-generate migrations
- **Drop Table** — safe deletion with confirmation, cascade/restrict options; auto-generate migrations

**Index Management**

- Create indexes with multiple columns
- Specify index type (B-tree, Hash, data skipping indexes, etc.)
- Set unique constraints
- View existing indexes

**Foreign Key Management**

- Create foreign key relationships across supported engines
- Reference columns across tables
- Set cascade rules (CASCADE, SET NULL, RESTRICT)
- Visual foreign key indicators

**Auto-Migration**

- Automatically generate migrations for all schema modifications
- Immediate application with rollback support

---

### 6. ER Diagram

Interactive entity-relationship diagram visualization.

- ReactFlow-based interactive canvas with theme-aware controls and minimap
- Automatic table node generation with column, PK/FK, and index badges
- **3 Layout & Sorting Modes** — Left-to-Right Flow, Top-to-Bottom Hierarchy, and Alphabetical Grid
- **Transparent `tldraw` Annotation Overlay** — draw notes directly on the live ER diagram with synchronized pan/zoom scrolling and PNG/SVG export
- Pan, zoom, and fit-to-screen controls

### 7. Settings

- **General** — Light, dark, and system-preference (auto) modes plus **6 Curated Accent Themes** (Blue, Slate, Green, Purple, Orange, Rose) with live preview
- **Notifications** — toggle native OS desktop notifications (`tauri-plugin-notification`) on/off and send a test notification
- **AI Providers, Analytics, Shortcuts, & About** — configure LLM providers, anonymous telemetry, developer mode, and in-app updates
- Persistent preferences via `localStorage` and local encrypted stores

---

## Git Version Control

RelWave includes native Git integration powered by `simple-git`, providing a full version control workflow directly within the application.

### Core Operations

| Operation      | Description                                                          |
| -------------- | -------------------------------------------------------------------- |
| `git.status`   | Repository status including branch, dirty state, ahead/behind counts |
| `git.init`     | Initialize a new repository with configurable default branch         |
| `git.changes`  | List all changed files with status indicators                        |
| `git.stage`    | Stage specific files for commit                                      |
| `git.stageAll` | Stage all changed files                                              |
| `git.unstage`  | Unstage files from the index                                         |
| `git.commit`   | Commit staged changes with a message                                 |
| `git.log`      | View recent commit history                                           |
| `git.diff`     | View file-level diff output                                          |
| `git.discard`  | Discard changes to specific files                                    |

### Branch Management

| Operation          | Description                      |
| ------------------ | -------------------------------- |
| `git.branches`     | List all local branches          |
| `git.createBranch` | Create and checkout a new branch |
| `git.checkout`     | Switch to an existing branch     |

### Stash Operations

| Operation      | Description                            |
| -------------- | -------------------------------------- |
| `git.stash`    | Stash current work-in-progress changes |
| `git.stashPop` | Restore the most recent stash          |

### Remote Management

| Operation          | Description                        |
| ------------------ | ---------------------------------- |
| `git.remoteList`   | List all configured remotes        |
| `git.remoteAdd`    | Add a new remote with name and URL |
| `git.remoteRemove` | Remove an existing remote          |
| `git.remoteGetUrl` | Get the URL of a remote            |
| `git.remoteSetUrl` | Update the URL of a remote         |

### Sync Operations

| Operation    | Description                                 |
| ------------ | ------------------------------------------- |
| `git.push`   | Push commits to a remote repository         |
| `git.pull`   | Pull changes from a remote repository       |
| `git.fetch`  | Fetch updates from a remote without merging |
| `git.revert` | Revert a specific commit                    |

### Additional Features

- Minimal Git History sidebar alongside Changes with commit graph, copyable short hashes, `HEAD` indicator, and a right-side dropright for full commit details and revert actions
- Automatic `.gitignore` generation when initializing repositories
- Smart ignore rules for database credentials and application configuration
- Full error forwarding with descriptive messages

### Git-Native Schema Diff & Auto-Migration Generator

RelWave includes an end-to-end schema lifecycle diff engine and migration generator directly integrated with Git repositories:

- **Canonical Schema AST** — maps dialect-specific tables, columns, indexes, foreign keys, and MongoDB collections into a normalized, deterministic intermediate representation (`CanonicalSchemaAST`)
- **Multi-Mode Drift Comparison** — compare:
  - `live-vs-snapshot` — compare live database against the latest saved Git snapshot
  - `live-vs-ref` — compare live database against any Git revision, branch, or tag (e.g. `main`, `HEAD~1`)
  - `ref-vs-ref` — compare two Git revisions against each other
- **Drift Safety Classification** — classifies every structural difference into:
  - `safe` — non-breaking changes (new nullable columns, added indexes, new collections/tables)
  - `warning` — changes requiring attention (new non-null columns with defaults, index alterations)
  - `destructive` — potential data-loss operations (dropped tables, dropped columns, narrowed data types)
- **Rename Candidate Heuristics** — detects probable renames when a drop and create occur on matching types and constraints
- **Dialect-Aware Reversible DDL** — generates `-- +up` and `-- +down` migrations tailored to each engine:
  - PostgreSQL: adds/drops indexes with `CONCURRENTLY`
  - SQLite: automated 12-step transactional table rebuild (`temp_` table creation, data copying, table dropping, renaming, index recreation, and `PRAGMA foreign_key_check`)
  - MySQL / MariaDB / DuckDB / ClickHouse: engine-specific `ALTER TABLE` statements
  - MongoDB: declarative `.mql.json` manifests with forward steps and compensation rollback operations
- **Destructive Confirmation Guardrails** — blocks saving destructive migrations unless `confirmDestructive: true` is explicitly passed

---

## AI Features and Providers

RelWave integrates deeply with multiple Large Language Models (LLMs) to provide intelligent database assistance, schema analysis, and query explanations.

### Supported Providers

The application supports a flexible, multi-provider AI architecture:

- **OpenAI** (GPT-4o, GPT-4 Turbo, etc.)
- **Anthropic** (Claude 3.5 Sonnet, Opus, etc.)
- **Mistral** (Mistral Large, Mistral Small, etc.)
- **Groq** (Llama 3, Mixtral, etc. for ultra-fast inference)
- **Ollama** (Local models like Llama 3, Phi-3, Mistral)
- **Google Gemini** (Gemini 1.5 Pro, Flash)

### AI Capabilities

| Feature                     | Description                                                                                                                                                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Schema Analysis**         | Analyzes the structure of your database, identifying relationships, potential optimizations, and providing a human-readable summary of complex schemas. Uses a highly optimized, token-efficient dense schema representation. |
| **Query Explanation**       | Breaks down complex SQL queries into plain English, explaining joins, filters, performance implications, and the overall intent of the query.                                                                                 |
| **AI Performance Copilot**  | Inspects real query execution plans (EXPLAIN / EXPLAIN ANALYZE), detects performance bottlenecks, estimates speedup impact, and provides one-click migration scaffolding for recommended indexes.                             |
| **Query Literal Redaction** | Preserves privacy by stripping strings, numbers, UUIDs, and hex values client-side before sending queries to cloud LLMs for performance analysis.                                                                             |
| **Local AI Support**        | Full privacy and zero-cost inference available through local Ollama integration, ensuring sensitive database schemas never leave your machine.                                                                                |
| **Context Aware**           | The AI system automatically receives the dialect (PostgreSQL, MySQL, SQLite) and the relevant database schema context to provide accurate, dialect-specific responses.                                                        |
| **High Token Capacity**     | Configured with large output windows (up to 4096 tokens) to handle extensive schema analyses and complex query breakdowns without truncation.                                                                                 |

### AI Performance Copilot Deep Dive

Integrated directly within the **Explain Plan Dialog**, the AI Performance Copilot bridges execution plan telemetry with generative AI assistance:

- **Telemetry-Backed Diagnosis** — unlike naive SQL assistants that only analyze query syntax, the copilot consumes the actual execution plan tree (node costs, actual durations, scanned vs returned rows, filter predicates, and join algorithms)
- **Privacy-Preserving Literal Redaction** — `redactQueryLiterals` automatically sanitizes queries by replacing sensitive literal values (e.g. `WHERE email = 'user@example.com' AND age > 25` becomes `WHERE email = ? AND age > ?`) before the prompt is dispatched
- **Deterministic Response Structure** — generates actionable findings, root-cause bottleneck explanations, estimated speedup multipliers, and concrete index definitions
- **One-Click Scaffold Migration** — turning AI advice into immediate code: click "Scaffold Migration" to generate a reversible `-- +up` / `-- +down` migration script in your project repository ready for review and application
- **Cached Invocations** — deterministic hashing caches prompt responses under `"performance-copilot"`, preventing duplicate token usage on identical execution plans

---

## Visual Tools

### Chart Visualization

**Supported chart types:**

- Bar Chart (vertical bars)
- Line Chart (with data points)
- Pie Chart (with labels)
- Scatter Chart (data point distribution)

**Configuration:**

- Icon-based chart type selector
- X-axis and Y-axis column selection via dropdowns
- Chart title input
- Compact three-column layout

**Export:**

- PNG export for raster output
- SVG export for vector output

**Styling:**

- Theme-aware coloring using CSS variables
- shadcn ChartContainer integration
- Responsive sizing

### Data Table & Grid

- Row numbers column with sticky layout
- **Spreadsheet-style keyboard navigation**:
  - Full keyboard cell traversal (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`)
  - Direct inline cell editing (`Enter` or double-click)
  - Cancel edits with `Escape`
  - Quick cell copying (`Ctrl+C` / `Cmd+C`)
  - Multi-row selection with `Shift+Click` (range) and `Ctrl/Cmd+Click` (toggle)
  - Content-aware column auto-sizing based on cell content and header width
- Type-aware cell formatting:
  - Booleans displayed as colored pills (green/red)
  - Numbers in indigo
  - Dates in violet
  - JSON/objects in amber with `{ }` indicator
  - NULL values as muted badges
  - Long text truncated with ellipsis
- Edit and delete action buttons on row hover
- Sortable columns
- Paginated results
- Empty state with messaging

---

## Monitoring

RelWave includes a dedicated monitoring feature for live database and bridge health metrics. It provides low-latency charts, gauges, and streaming query insights to help diagnose performance and availability issues.

### The Architecture

- The Poller (Backend): a background worker queries the database every 2–5 seconds (configurable). Use a separate monitoring connection pool.
- The Stream: metrics are pushed to the UI via WebSockets for real-time charts; HTTP polling is available as a fallback. A shared module-level cache keeps the stream and 30-sample throughput history alive for **5 minutes** when switching panels, closing automatically on idle timeout with optional desktop notifications.
- The Chart (Frontend): time-series charts (Recharts/ApexCharts) append incoming samples and support zoom/hover for details.

### 1. Application-Level Health Checks

- Add a `/health` or `/ping` endpoint that runs a lightweight query to confirm DB availability.

```sql
SELECT 1;
```

### 2. Database-Level Monitoring (Metrics & Request Counts)

- PostgreSQL exposes statistics via `pg_stat_database` and `pg_stat_activity` for live query and transaction counts.
- MySQL and MariaDB expose server status counters via `SHOW GLOBAL STATUS`.
- ClickHouse exposes real-time server telemetry via `system.events` and `system.metrics`.

Postgres example — total transactions:

```sql
SELECT xact_commit + xact_rollback AS total_transactions
FROM pg_stat_database
WHERE datname = 'your_db_name';
```

MySQL/MariaDB example — queries counter:

```sql
SHOW GLOBAL STATUS LIKE 'Queries';
```

ClickHouse example — queries counter:

```sql
SELECT toUInt64(value) AS total_queries FROM system.events WHERE event = 'Query';
```

### 3. Active Connections (Gauge)

Postgres:

```sql
SELECT
  (SELECT count(*) FROM pg_stat_activity) AS active_connections,
  (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max_connections;
```

MySQL/MariaDB:

```sql
SHOW GLOBAL STATUS LIKE 'Threads_connected';
SHOW VARIABLES LIKE 'max_connections';
```

ClickHouse:

```sql
SELECT metric, toInt64(value) AS value FROM system.metrics WHERE metric IN ('TCPConnection', 'HTTPConnection', 'Query');
SELECT value FROM system.settings WHERE name = 'max_concurrent_queries' LIMIT 1;
```

### 4. Database Throughput / QPS (Time-Series)

- Track total transaction and query counters over time and compute deltas to derive requests-per-second.

Example calculation: sample the total query count value every N seconds and compute `(current - previous) / N`.

### 5. Cache Hit Ratio (Health Percentage)

For Postgres the cache hit ratio is:
$$\text{Cache Hit Ratio} = \left( \frac{\text{blks\_hit}}{\text{blks\_read} + \text{blks\_hit}} \right) \times 100$$

SQL example:

```sql
SELECT
  datname,
  round(100 * blks_hit / (blks_read + blks_hit + 1), 2) AS cache_hit_ratio
FROM pg_stat_database
WHERE datname = 'your_db_name';
```

MySQL/MariaDB (InnoDB buffer pool): fetch `Innodb_buffer_pool_read_requests` and `Innodb_buffer_pool_reads` and compute:
$$\text{Buffer Pool Hit Ratio} = \left( 1 - \frac{\text{Innodb\_buffer\_pool\_reads}}{\text{Innodb\_buffer\_pool\_read\_requests}} \right) \times 100$$

ClickHouse (Mark Cache efficiency): fetch `MarkCacheHits` and `MarkCacheMisses` from `system.events` and compute:
$$\text{Mark Cache Efficiency} = \left( \frac{\text{MarkCacheHits}}{\text{MarkCacheHits} + \text{MarkCacheMisses}} \right) \times 100$$

SQL example:

```sql
SELECT event, toUInt64(value) AS value FROM system.events WHERE event IN ('MarkCacheHits', 'MarkCacheMisses');
```

### 6. Active Running Queries

RelWave inspects currently executing queries in real time to diagnose slow operations and blocked sessions:

- **PostgreSQL**: queried from `pg_stat_activity` filtered by `state != 'idle'`.
- **MySQL / MariaDB**: queried from `information_schema.processlist`.
- **ClickHouse**: queried directly from `system.processes` with `query_id`, `user`, `query`, and `elapsed` duration in seconds:

```sql
SELECT
  query_id AS id,
  user,
  query,
  'running' AS state,
  round(elapsed, 2) AS durationSeconds
FROM system.processes
WHERE is_cancelled = 0 AND query NOT LIKE '%system.processes%'
ORDER BY elapsed DESC
LIMIT 25;
```

### Implementation Tips

- Use a separate connection pool for monitoring queries so UI monitoring doesn't starve application queries.
- Default polling interval: 2–5 seconds; allow users to increase for low-impact polling.
- Prefer WebSocket streaming for live dashboards; fallback to polling for environments without persistent sockets.
- Monitoring queries are low-overhead (read internal stats) but should be rate-limited on large fleets.

---

## UI and Design System

### Layout Components

**Title Bar (Tauri)**

- 32px fixed height, draggable area for window movement
- Native minimize, maximize, and close buttons
- Proper z-index layering

**Vertical Icon Bar**

- Fixed 60px left sidebar with navigation icons
- Pages: Home, Settings, SQL Workspace, Query Builder, Schema Explorer, ER Diagram, Monitoring
- Active state indicators and tooltip labels
- Elevated Settings dialog trigger with optimized bottom-margin spacing for ergonomics

**Slide-Out Panels**

- Right-side panels for charts and migrations
- Backdrop overlay with click-to-close
- Smooth slide animation

**Collapsible Sidebars**

- Toggle to collapse/expand with smooth width transition
- Persistent state across sessions

**Command Palette (`Ctrl+K` / `Cmd+K`)**

- Fast fuzzy jump to any table, connection, query, or project
- Native SVG database brand logos for PostgreSQL, MySQL, MariaDB, SQLite, DuckDB, and ClickHouse
- Keyboard-accessible action shortcuts

### Database Engine Colors

| Engine     | Color  | Theme Class       |
| ---------- | ------ | ----------------- |
| PostgreSQL | Blue   | `text-blue-500`   |
| MySQL      | Orange | `text-orange-500` |
| MariaDB    | Teal   | `text-teal-500`   |
| SQLite     | Cyan   | `text-cyan-500`   |
| DuckDB     | Yellow | `text-yellow-600` |
| ClickHouse | Amber  | `text-amber-500`  |

### Theming

- Dark and light mode with seamless switching
- CSS variable-based color system with modern OKLCH color gamuts
- **6 Curated Accent Variants**: Blue, Slate, Green, Purple, Orange, and Rose
- Live swatch preview and instant UI component adaptation
- Persistent preferences via `localStorage`

### Loading and Feedback

- Bridge loader displayed during Tauri backend initialization
- Skeleton loaders for data tables
- Progress indicators for long-running queries
- Toast notifications: success (green), error (red), warning (yellow), info (blue)
- Auto-dismiss with configurable duration

### Form Handling

- Required field validation with real-time error feedback
- Custom validation rules
- Form state management
- Keyboard-accessible controls (Tab, Enter, Escape)

### Dialogs

- Create Table, Alter Table, Drop Table
- Add Database Connection
- Add Indexes
- Insert Data (with FK dropdown support)
- Edit Row
- Delete Confirmation (with row preview)

---

## Integration and Architecture

### React Query

- Automatic query caching with configurable stale time
- Background refetching and cache invalidation
- Optimistic updates for responsive UI
- Loading, error, success, and refetching state management

### Tauri Bridge API

- Type-safe API calls to the Node.js bridge
- Session management for concurrent queries
- Real-time event listeners for streaming query results
- Custom events: `bridge:query.result`, `bridge:query.progress`, `bridge:query.done`, `bridge:query.error`
- Session-based event filtering

### Event-Driven Architecture

All database and Git operations use a JSON-RPC protocol over stdin/stdout. The bridge process runs independently of the UI, providing process isolation and crash resilience.

---

## Performance

### Optimization Techniques

- Hover-based data prefetching for predictive loading
- Component-level code splitting and lazy loading
- `React.memo`, `useCallback`, and `useMemo` for render optimization

### Caching Strategy

| Layer           | Purpose                             |
| --------------- | ----------------------------------- |
| React Query     | API response caching                |
| localStorage    | User preferences and theme settings |
| Session storage | Temporary data and session state    |
| Query history   | Persistent query log                |

---

## Cross-Platform Support

### Supported Platforms

- **Windows**: Native installer (`.exe` via NSIS) and standalone portable desktop executable
- **Linux**: Native Debian package (`.deb`) and portable `AppImage` distributions
- **macOS**: Planned for upcoming releases

### Desktop Architecture (Tauri 2)

- Custom 32px title bar with draggable area and window controls
- **Instant window close responsiveness** — TitleBar close action executes an immediate `window.hide()` while background bridge process teardown completes asynchronously
- **Kernel-level orphan process prevention** — Windows `JobObject` / `TerminateJobObject` integration in the Rust backend guarantees that all bridge child processes are immediately terminated on exit, preventing background locks on `.db` files
- **Native binary packaging** — Bundles both `better-sqlite3` and `duckdb.dll` native binaries directly into production distributions
- All pages use `h-[calc(100vh-32px)]` for proper layout
- Fixed elements offset with `top-8` (32px)
- Z-index layering: title bar (z-100), panels (z-50), sidebar (z-40)
- File system access, native notifications, and system tray support

### Web Technologies

- React 19 with concurrent features
- Vite for development and bundling
- TypeScript for full type coverage
- CSS variables for runtime theming

---

## Design Principles

1. **Minimalistic UI** — Clean interfaces with subtle borders and muted backgrounds
2. **IDE-Inspired Layout** — Familiar sidebar, panel, and status bar patterns
3. **Theme Consistency** — Single primary color system using CSS variables
4. **Responsive Layout** — Precise height calculations to eliminate unnecessary scrollbars
5. **Progressive Disclosure** — Collapsible sections to reduce visual complexity
6. **Immediate Feedback** — Loading states, progress indicators, and toast notifications
7. **Keyboard First** — Shortcuts for common actions (Ctrl+Enter to execute queries)
8. **Error Resilience** — Graceful error handling with retry mechanisms and fallback states

---

### Obsidian Vault Integration

RelWave optionally exports connected SQL and MongoDB databases into a local Obsidian vault as an interlinked Markdown knowledge base without altering RelWave's local JSON storage:

- **Vault Configuration (`Settings → Obsidian`):** Pick a global Obsidian vault directory via native Tauri folder dialogs, customize the target subfolder (default `RelWave`), or set per-database vault overrides.
- **Non-Destructive Exports:** Preserves user-defined YAML frontmatter keys and manual Markdown outside `<!-- RELWAVE:GENERATED:START/END -->` markers, tracks hashes in `.relwave-manifest.json`, and flags conflicts or concurrent disk edits before writing.
- **Schema, Queries & Visual Boards:** Generates `Overview.md`, `Tables/*.md`, `Collections/*.md` (including inferred MongoDB relationships), `Views/*.md`, `Queries/*.md` with `[[wikilinks]]`, Mermaid `erDiagram` (`Diagrams/schema-mermaid.md`), and native Obsidian `Diagrams/schema.canvas` boards mapped from saved ER diagram positions.
- **Schema-Diff Runbooks & Diagnostics:** Detects schema drift since the last export to generate `Migrations/*-schema-diff.md` runbooks without deleting removed-object notes, optionally exports `Diagnostics/index-health.md`, and supports opt-in AI schema summaries (`Diagnostics/ai-schema-summary.md`) gated behind explicit preview approval.

---

### Redis (Key-Value Engine #8)

- **Connection & Discovery:** Supports host/port (`6379`), ACL username/password, `redis://` / `rediss://` URLs, TLS, logical DB index (`0–15`), Read-Only mode, SSH tunneling, and local/Docker auto-discovery (`discoveryService.ts`), with AES-256-CBC credential storage and `redactRedisUri` / `safeRedisError` sanitization.
- **Non-Blocking Key Browser & Value Editors:** Cursor-paginated `SCAN` key explorer with `:`-delimited namespace tree/flat views, type filter pills, TTL inspector (`EXPIRE`/`PERSIST`), memory usage badge, and inline editors for `string` (raw + JSON pretty-print), `hash`, `list`, `set`, `zset`, and `stream` (read-only view).
- **Interactive CLI Console:** Tokenized Redis command runner (`redis.executeCommand`) with `db0`–`db15` selector, command history, tab autocomplete, RESP formatting, Read-Only enforcement, and explicit confirmation prompts for destructive commands (`FLUSHDB`, `FLUSHALL`, `DEL`, `UNLINK`, `CONFIG`, `EVAL`, `SHUTDOWN`).
- **Live Telemetry, Slowlog & Pub/Sub Inspector:** `INFO` metrics and `SLOWLOG GET` viewer (`RedisSlowlogPanel.tsx`), plus live `SUBSCRIBE`/`PSUBSCRIBE` message streaming and `PUBLISH` testing (`RedisPubSubPanel.tsx`) with clean subscriber teardown.

---

**Last Updated:** December 2026 (Post-v1.5.5)

This document is maintained alongside the application and updated with each release.
