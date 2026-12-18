# RelWave — Product & Engineering Roadmap

This document outlines the strategic vision, prioritized milestones, and architectural direction for the **RelWave** desktop database manager.

---

## 🧭 Core Architectural Pillars

1. **Local-First & Zero Telemetry:** RelWave operates directly on your workstation. Database connections and credentials never transit third-party cloud servers.
2. **True Engine-Native Ergonomics:** Polyglot support without least-common-denominator approximations. Document databases receive native BSON fidelity and visual aggregation builders; relational databases receive SQL query analyzers and transactional migrations.
3. **Tri-Layer Stability & Isolation:** The React frontend remains responsive while heavy I/O, native drivers, and stream processing run within the supervised Node.js bridge.
4. **Git-Native Versioning:** Database schemas, snapshots, and migration histories integrate seamlessly with Git workflows.

---

## 🎯 Current Status

- **Latest Stable Version:** `v1.4.0` (Git-Native Auto-Migration Generator & AI Performance Copilot)
- **Upcoming Target:** `v1.4.1` / `v1.5.0`
- **Active Focus:** MongoDB keyset pagination, visual JSON schema validator editor, and advanced aggregation pipeline stages.

---

## 🗺️ Roadmap Phases

### Phase 1: Near-Term Enhancements (v1.3.x - v1.4.x)

- [ ] **MongoDB Keyset (Cursor-Based) Pagination:**
  - Transition from offset-based windowing (`skip` / `limit`) to `_id > lastSeenId` keyset pagination in the document viewer.
  - Enables smooth $O(1)$ infinite-scroll browsing across massive collections without server-side scan degradation.
- [ ] **Visual Collection JSON Schema Validator Editor:**
  - Interactive visual composer for MongoDB collection `$jsonSchema` validation rules.
  - Schema rule linting, live document testing, and versioned migration generation.
- [x] **Index Access & Performance Analytics:**
  - Query `$indexStats` aggregation in MongoDB to inspect index access frequencies and identify unused or redundant indexes.
  - Cross-engine index health diagnostics in PostgreSQL (`pg_stat_user_indexes`), MySQL (`performance_schema`), and MongoDB.
  - Automatic detection of unused and duplicate/prefix-redundant indexes with one-click drop scaffolding (`v1.4.0`).

---

### Phase 2: Medium-Term Enhancements (v1.4.0 - v1.5.0)

- [x] **Git-Native Auto-Migration Generator & Schema Diff Engine:**
  - Canonical Schema AST (`CanonicalSchemaAST`) with deterministic normalization across SQL and NoSQL engines (`v1.4.0`).
  - Multi-target diffing (`live-vs-snapshot`, `live-vs-ref`, `ref-vs-ref`) with safety classification (`safe`, `warning`, `destructive`) and rename heuristics (`v1.4.0`).
  - Dialect-aware reversible `-- +up` / `-- +down` migration generation across Postgres (`CONCURRENTLY`), SQLite (12-step rebuild with `PRAGMA foreign_key_check`), MySQL, MariaDB, DuckDB, ClickHouse, and MongoDB (`v1.4.0`).
  - Mandatory confirmation guardrails for destructive schema migrations (`v1.4.0`).
- [x] **Execution Plan Profiling & AI Performance Copilot:**
  - Cross-engine query execution plan extraction (`EXPLAIN` / `EXPLAIN ANALYZE`) with strict read-only query safety enforcement (`v1.4.0`).
  - AI Performance Copilot analyzing real execution plan telemetry with client-side query literal privacy redaction (`v1.4.0`).
  - One-click migration scaffolding from AI recommendations into reversible project migration files (`v1.4.0`).
- [ ] **Advanced Visual Aggregation Stages:**
  - Expand the pipeline builder to support complex stages: `$facet`, `$bucketAuto`, `$graphLookup`, and correlated `$lookup` with nested pipelines.
  - Visual stage dependency graphs and sub-pipeline composers.
- [ ] **Unified Multi-Engine ER Diagrams:**
  - Enable visual cross-engine relationship mapping in hybrid projects combining relational databases (e.g. PostgreSQL) and document collections (MongoDB).
- [ ] **Custom Theme & Layout Presets:**
  - User-configurable workspace layouts, custom syntax themes, and detachable query editor windows.

---

### Phase 3: Exploratory & Long-Term (v2.0)

- [x] **Key-Value Engine Support (Redis Connector):**
  - Integrate Redis as an in-memory key-value database using the established `connectorRegistry` pattern (`ioredis`, `"kv"` `DatabaseKind`).
  - Dedicated non-blocking `SCAN` key explorer, type-aware value editors, TTL monitor, safe CLI console, Slowlog viewer, and Pub/Sub inspector.
- [ ] **WebAssembly (WASM) Embedded Connectors:**
  - Compile SQLite and DuckDB to WebAssembly to allow instant in-memory querying without spawning the sidecar bridge process.
- [x] **Bi-Directional Database Migrations Generator:**
  - Automatic migration script generation by computing the diff between live database schemas and target branch Git snapshots (delivered in `v1.4.0`).

---

## 🤝 Community Feedback & Contributions

Roadmap priorities are continuously calibrated based on real-world engineering workflows. If you would like to request an engine connector or suggest a feature, please open an issue or start a discussion on our GitHub repository.
