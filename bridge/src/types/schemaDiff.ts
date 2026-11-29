/**
 * Canonical Schema AST & Schema Diff Types
 *
 * Engine-agnostic AST representation for SQL and MongoDB schemas,
 * along with structured diff result types.
 */

export type CanonicalDialect =
  "postgresql" | "mysql" | "mariadb" | "sqlite" | "duckdb" | "clickhouse" | "mongodb";

export interface CanonicalColumn {
  name: string;
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  defaultValue: string | null;
  isUnique: boolean;
  isSerial: boolean;
  ordinalPosition: number;
  comment?: string | null;
}

export interface CanonicalIndex {
  name: string;
  columns: string[];
  unique: boolean;
  partial?: string | null;
  indexType?: string;
}

export interface CanonicalForeignKey {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
  onDelete: string;
  onUpdate: string;
}

export interface CanonicalCheck {
  name: string;
  expression: string;
}

export interface CanonicalTable {
  name: string;
  type: string;
  columns: CanonicalColumn[];
  primaryKeyColumns?: string[];
  indexes: CanonicalIndex[];
  foreignKeys: CanonicalForeignKey[];
  checks: CanonicalCheck[];
  comment?: string | null;
}

export interface CanonicalEnum {
  name: string;
  values: string[];
}

export interface CanonicalView {
  name: string;
  definition: string;
  columns?: string[];
}

export interface CanonicalSchema {
  name: string;
  tables: CanonicalTable[];
  enums: CanonicalEnum[];
  views: CanonicalView[];
}

export interface CanonicalMongoIndex {
  name: string;
  key: Record<string, number | string>;
  unique: boolean;
  sparse: boolean;
  expireAfterSeconds?: number;
  partialFilterExpression?: Record<string, unknown> | null;
}

export interface CanonicalCollection {
  name: string;
  type: "collection" | "view";
  indexes: CanonicalMongoIndex[];
  validator?: Record<string, unknown> | null;
  validationLevel?: string | null;
  validationAction?: string | null;
}

export interface CanonicalSchemaAST {
  dialect: CanonicalDialect;
  schemas: CanonicalSchema[];
  collections?: CanonicalCollection[];
}

export type DiffSeverity = "safe" | "warning" | "destructive";

export type DiffOperationType =
  | "SCHEMA_ADDED"
  | "SCHEMA_DROPPED"
  | "TABLE_ADDED"
  | "TABLE_DROPPED"
  | "TABLE_MODIFIED"
  | "COLUMN_ADDED"
  | "COLUMN_DROPPED"
  | "COLUMN_MODIFIED"
  | "INDEX_ADDED"
  | "INDEX_DROPPED"
  | "INDEX_MODIFIED"
  | "FK_ADDED"
  | "FK_DROPPED"
  | "FK_MODIFIED"
  | "CHECK_ADDED"
  | "CHECK_DROPPED"
  | "CHECK_MODIFIED"
  | "ENUM_ADDED"
  | "ENUM_DROPPED"
  | "ENUM_MODIFIED"
  | "VIEW_ADDED"
  | "VIEW_DROPPED"
  | "VIEW_MODIFIED"
  | "COLLECTION_ADDED"
  | "COLLECTION_DROPPED"
  | "MONGO_INDEX_ADDED"
  | "MONGO_INDEX_DROPPED"
  | "MONGO_INDEX_MODIFIED"
  | "VALIDATOR_ADDED"
  | "VALIDATOR_DROPPED"
  | "VALIDATOR_MODIFIED";

export interface SchemaDiffItem {
  id: string;
  type: DiffOperationType;
  severity: DiffSeverity;
  schema?: string;
  tableOrCollection: string;
  objectName?: string;
  before?: unknown;
  after?: unknown;
  details: string;
  renameCandidate?: string;
}

export interface SchemaDiffSummary {
  total: number;
  safe: number;
  warning: number;
  destructive: number;
}

export interface SchemaDiffResult {
  hasChanges: boolean;
  sourceLabel: string;
  targetLabel: string;
  dialect: CanonicalDialect;
  summary: SchemaDiffSummary;
  items: SchemaDiffItem[];
  coverageWarnings?: string[];
}
