# RelWave + Obsidian Integration
## Architecture, Scope, and Phased Implementation Plan

**Status:** Approved Plan / Ready for Phased Implementation  
**Working name:** RelWave for Obsidian  
**Target release track:** Post-v1.5.5  
**Principle:** Keep RelWave's existing local-first storage as the source of truth. Obsidian is an optional documentation and knowledge layer managed through the RelWave bridge.

---

## 1. Overview

RelWave and Obsidian have complementary strengths:

- **RelWave** manages database connections, normalized schema metadata, saved queries, ER diagrams, migrations, Git schema diffs, index diagnostics, and query execution plans.
- **Obsidian** manages a user's local Markdown knowledge base using wikilinks, frontmatter, backlinks, graph view, and `.canvas` boards.

The goal is to let developers turn the databases they work on in RelWave into an interconnected, human-readable knowledge base in Obsidian—without replacing RelWave's persistence layer or cluttering the primary database workflow.

### Architecture Alignment (RelWave Tri-Layer Boundary)

RelWave's tri-layer architecture strictly separates responsibilities:

| Layer | Responsibility in Obsidian Integration |
|---|---|
| **Frontend (`src/`)** | UI only: `Settings → Integrations → Obsidian`, vault/folder display, export options, diff/file preview modal, context-menu triggers. Zero direct filesystem access. |
| **Desktop Shell (`src-tauri/`)** | Native folder picker dialog for selecting the Obsidian vault path and `obsidian://` URI launch to open exported notes. |
| **Bridge (`bridge/`)** | Canonical DB/project lookup (`dbStore.ts`, `projectStore.ts`), schema/diff/diagram reuse (`liveSchemaIntrospector.ts`, `schemaSnapshotNormalizer.ts`, `schemaDiffEngine.ts`, `migrationGenerator.ts`, `mongoRelationshipEngine.ts`), Markdown & `.canvas` generation, manifest tracking, path-traversal validation, atomic file writes, and `obsidian.*` JSON-RPC handlers. |

> **Security invariant:** Never export database passwords, SSH passphrases, connection strings with credentials, or `.credentials` secrets into Obsidian notes.

---

## 2. Scope Split: Now vs. Future

### What We Will Implement (Core Roadmap: M1–M4)

1. **Bridge-owned one-way export (`RelWave → Obsidian`)** with path-safety validation inside the selected vault.
2. **Non-destructive Markdown updates** using YAML frontmatter + `<!-- RELWAVE:GENERATED:START -->` / `<!-- RELWAVE:GENERATED:END -->` markers so user-authored sections below are preserved.
3. **Export manifest (`.relwave-manifest.json`)** tracking exported object IDs, file paths, and content hashes for safe refresh and conflict detection.
4. **Database Overview + Table/Collection Notes** with `[[wikilinks]]` for foreign keys, MongoDB inferred relationships, and related queries.
5. **Settings & Context-Menu UI** (`Settings → Integrations → Obsidian`, per-database vault override, preview-before-write modal, and `Open in Obsidian`).
6. **Saved Query Notes** (SQL & MQL) linked to referenced tables/collections, with optional `EXPLAIN` summaries.
7. **ER Diagram Export** as both Mermaid `erDiagram` Markdown and native Obsidian JSON `.canvas` (mapped from RelWave's React Flow nodes/edges).
8. **Migration & Schema-Diff Runbooks** powered by `schemaDiffEngine.ts` and `migrationGenerator.ts`, plus incremental manifest-backed refresh.

### What We Will Implement in the Future (M5 & Deferred)

1. **AI-assisted documentation (M5):** Optional `aiService.ts` summaries for tables, relationships, and queries, clearly marked as AI-generated and gated behind user review before writing.
2. **Diagnostics & Index Health Snapshots (M5):** Exportable `IndexHealth` (`indexStatsService.ts`) and slow-query `EXPLAIN` audit notes linked to `[[table]]` notes.
3. **Obsidian Community Plugin (Deferred):** Command-palette refresh and deep-link navigation from Obsidian back into RelWave.
4. **Localhost Capability-Token IPC (Deferred):** Only if a companion Obsidian plugin is built later—explicit opt-in, `127.0.0.1` binding, per-session token, zero credential exposure.
5. **Selective Bidirectional Sync (Deferred):** Narrowly scoped import of user-authored table/column descriptions from Obsidian back into RelWave after conflict rules are proven.

---

## 3. Vault Output Structure & Note Format

Default export layout inside the user's chosen vault:

```text
My Vault/
└── RelWave/
    └── <database-slug>/
        ├── .relwave-manifest.json
        ├── Overview.md
        ├── Tables/
        │   ├── users.md
        │   └── orders.md
        ├── Queries/
        │   └── monthly-revenue.md
        ├── Migrations/
        │   └── 2026-12-15-add-orders-index.md
        └── Diagrams/
            ├── schema-mermaid.md
            └── schema.canvas
```

### Non-Destructive Table/Collection Note Example

```markdown
---
type: relwave-table
relwave-db-id: <databaseId>
relwave-object-id: <schema.table>
engine: PostgreSQL
managed-by: RelWave
---

# orders

<!-- RELWAVE:GENERATED:START -->
## Columns

| Column | Type | Nullable | Key | Default |
|---|---|---|---|---|
| id | uuid | No | PK | gen_random_uuid() |
| user_id | uuid | No | FK → [[users]] | — |
| total | numeric(12,2) | No | — | 0 |

## Relationships

- Belongs to [[users]] (`orders.user_id → users.id`)
- Referenced by [[order_items]]

## Related Queries

- [[monthly-revenue]]
<!-- RELWAVE:GENERATED:END -->

## Personal Notes

Add business rules, ownership, or migration context here. RelWave never overwrites content outside the generated block.
```

---

## 4. Phased Implementation Plan

### Phase M1 — Bridge Core, Manifest & Schema-to-Markdown Export
**Goal:** Safe, testable one-way schema export from `bridge/` with preview and non-destructive updates.

- **Scope & Services (`bridge/`):**
  - `bridge/src/services/obsidian/types.ts`: Vault config, export options, preview diff entries (`create` | `update` | `skip` | `conflict`), and manifest types.
  - `bridge/src/services/obsidian/pathGuard.ts`: Canonical path resolution ensuring every write stays strictly inside the configured vault root (prevents path traversal and symlink escapes).
  - `bridge/src/services/obsidian/frontmatter.ts`: YAML frontmatter builder/parser and `<!-- RELWAVE:GENERATED:START/END -->` section splicer that preserves user notes.
  - `bridge/src/services/obsidian/markdownGenerator.ts`: Generates `Overview.md` and per-table/collection Markdown from normalized `SchemaSnapshot` (`schemaSnapshotNormalizer.ts`) + `mongoRelationshipEngine.ts`, with `[[wikilinks]]`.
  - `bridge/src/services/obsidian/manifestStore.ts`: Reads/writes `.relwave-manifest.json` per exported database folder to detect external edits, renames, and removals.
  - `bridge/src/services/obsidian/obsidianExportService.ts`: Orchestrates `previewExport()` and `runExport()` using existing `dbStore.ts` + `liveSchemaIntrospector.ts` (never duplicating introspection or exporting credentials).
  - `bridge/src/handlers/obsidianHandlers.ts` + `jsonRpcHandler.ts`: Expose `obsidian.previewExport`, `obsidian.export`, and `obsidian.getStatus`.
- **Verification:**
  - Jest unit tests in `bridge/__tests__/obsidian/` covering path traversal rejection, generated-block preservation, wikilink generation, credential redaction, and manifest conflict detection.

---

### Phase M2 — Frontend Settings, Preview Modal & Entry Points
**Goal:** Native RelWave UI to configure vaults, preview exports, and open notes in Obsidian without cluttering core workspaces.

- **Scope & Components (`src/` & `src-tauri/`):**
  - `src/services/bridge/obsidian.ts`: Typed JSON-RPC wrappers for `obsidian.*` methods.
  - `src/features/settings/components/ObsidianSettingsSection.tsx`: Added under **Settings → Integrations → Obsidian** (global vault path via Tauri folder dialog, subfolder name, default export toggles, disconnect vault, plus optional per-database vault override).
  - `src/features/obsidian/components/ObsidianExportDialog.tsx`: Shows preview list (files to create / update / skip / conflict) before writing, progress state, and **Open in Obsidian** button (`obsidian://open?vault=...&file=...`).
  - Context-menu / toolbar triggers in Schema Explorer (export database or selected table/collection).
- **Verification:**
  - Frontend tests (`pnpm test`), `npx tsc --noEmit`, `pnpm lint`, and `pnpm format:check` with zero warnings/errors.

---

### Phase M3 — Saved Queries, Mermaid ER & Native `.canvas` Export
**Goal:** Turn the vault into a complete database-workflow knowledge graph beyond static table schemas.

- **Scope:**
  - **Query Exporter (`bridge/src/services/obsidian/queryExporter.ts`):** Export saved SQL/MQL queries from `projectStore.ts` into `Queries/*.md` with frontmatter, formatted code block, optional `EXPLAIN` summary (`explainCollector.ts`), and `[[table]]` wikilinks.
  - **ER Diagram Exporter (`bridge/src/services/obsidian/diagramExporter.ts`):**
    - Generate `Diagrams/schema-mermaid.md` (`erDiagram` syntax) for supported relational/document schemas.
    - Generate native Obsidian `Diagrams/schema.canvas` JSON directly from RelWave's React Flow node coordinates and FK/relationship edges so users get an interactive board inside Obsidian.
    - Optional PNG snapshot embed when triggered from `ERDiagramPanel.tsx`.
  - **UI hooks:** "Save query to Obsidian" action in SQL/Mongo workspaces and "Export to Obsidian" action in `ERDiagramPanel.tsx`.
- **Verification:**
  - Bridge Jest tests validating generated Mermaid syntax, valid Obsidian `.canvas` JSON schema, and query-to-table wikilinks.

---

### Phase M4 — Schema Diffs, Migration Runbooks & Incremental Refresh
**Goal:** Connect RelWave's Git & migration workflows to Obsidian documentation and keep notes in sync safely.

- **Scope:**
  - **Migration & Diff Runbooks (`bridge/src/services/obsidian/migrationExporter.ts`):** Reuse `schemaDiffEngine.ts` and `migrationGenerator.ts` to export structured `Migrations/*.md` notes containing the SQL/Mongo migration steps, affected `[[table]]` links, and rollback notes.
  - **Incremental Refresh & Rename Handling:** Compare current `SchemaSnapshot` against `.relwave-manifest.json` to detect added, modified, renamed, and removed objects; preview exact affected notes before updating; never auto-delete notes containing user-authored text.
  - **Optional Post-Migration Prompt:** Offer a non-intrusive prompt to refresh affected Obsidian notes after applying a migration or pulling schema changes.
- **Verification:**
  - Jest tests for rename tracking, deleted-object safety (user notes preserved), and migration runbook generation.

---

### Phase M5 — Future Enhancements (AI Docs, Diagnostics & Companion Plugin)
**Goal:** Optional intelligence and deeper two-way workflows once M1–M4 are proven in real use.

- **M5.1 — AI-Assisted Documentation:**
  - Reuse `aiService.ts` to draft table/column descriptions, relationship summaries, and query explanations.
  - Clearly label AI-generated blocks and require explicit user review in `ObsidianExportDialog` before writing to the vault.
- **M5.2 — Index Health & Performance Audit Notes:**
  - Export `IndexHealth` findings (`indexStatsService.ts`) and slow-query `EXPLAIN` snapshots linked to `[[table]]` notes.
- **M5.3 — Deferred Companion Plugin & Selective Sync:**
  - Evaluate an Obsidian community plugin + authenticated `127.0.0.1` IPC only if users need live Obsidian-to-RelWave commands.
  - Explore narrowly scoped import of user-authored descriptions back into RelWave metadata.

---

## 5. Prioritization Summary

| Milestone | Scope | Priority |
|---|---|---|
| **M1** | Bridge core, path guard, manifest, frontmatter, schema-to-Markdown + wikilinks | **P0 (MVP)** |
| **M2** | Settings UI, Tauri vault picker, preview dialog, `obsidian://` open | **P0 (MVP)** |
| **M3** | Saved query notes, Mermaid `erDiagram`, native Obsidian `.canvas` | **P1** |
| **M4** | Migration/schema-diff runbooks & incremental manifest refresh | **P1** |
| **M5** | AI documentation drafts & Index Health / `EXPLAIN` snapshots | **P2 (Future)** |
| **Deferred** | Obsidian community plugin, localhost IPC, bidirectional description sync | **P3 (Future)** |

---

## 6. Design Invariants

1. **Local-first & optional:** RelWave works identically when Obsidian is not installed or no vault is connected.
2. **Non-invasive:** Existing `dbStore.ts` and `projectStore.ts` JSON storage remains untouched.
3. **Bridge owns filesystem I/O:** `src/` never reads/writes the vault directly.
4. **Non-destructive:** Never overwrite user-authored Markdown outside `<!-- RELWAVE:GENERATED:START/END -->`.
5. **Privacy-conscious:** Never export credentials, connection URIs with secrets, or SSH passphrases.
6. **Engine-aware:** Preserve PostgreSQL, MySQL/MariaDB, SQLite, DuckDB, ClickHouse, and MongoDB nuances cleanly.
