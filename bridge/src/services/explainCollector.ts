import mysql from "mysql2/promise";
import { DBType } from "../types";
import { ExplainBottleneck, ExplainPlanNode, NormalizedExplainPlan } from "../types/performance";
import { getPool as getPgPool } from "../connectors/postgres";
import { createPoolConfig as createMysqlPoolConfig } from "../connectors/mysql";
import { createPoolConfig as createMariaPoolConfig } from "../connectors/mariadb";
import { openSQLiteDB } from "../connectors/sqlite";
import { runQuery as runDuckDBQuery } from "../connectors/duckdb";
import { getClient as getClickHouseClient } from "../connectors/clickhouse";
import { explainMql } from "../connectors/mongo";
import { PGConfig } from "../types/postgres";
import { MySQLConfig } from "../types/mysql";
import { SQLiteConfig } from "../types/sqlite";
import { DuckDBConfig } from "../types/duckdb";
import { ClickHouseConfig } from "../types/clickhouse";
import { MongoConfig } from "../types/mongo";

export interface CollectExplainParams {
  sql?: string;
  collection?: string;
  filter?: unknown;
  pipeline?: unknown[];
  analyze?: boolean;
}

const MUTATING_KEYWORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "DROP",
  "ALTER",
  "TRUNCATE",
  "CREATE",
  "REPLACE",
  "MERGE",
  "GRANT",
  "REVOKE",
]);

function createValidationError(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = "VALIDATION_ERROR";
  return err;
}

/**
 * Strip comments and quoted literals from SQL, returning unquoted tokens
 * and whether any multi-statement `;` chain is present.
 */
function scanSqlTokens(sql: string): {
  strippedSql: string;
  hasMultiStatement: boolean;
} {
  let i = 0;
  const len = sql.length;
  const out: string[] = [];
  let sawSemicolon = false;
  let hasMultiStatement = false;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment: -- ...
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") i++;
      out.push(" ");
      continue;
    }

    // Block comment: /* ... */
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i += 2;
      out.push(" ");
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      if (sawSemicolon) hasMultiStatement = true;
      i++;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      out.push(" '' ");
      continue;
    }

    // PostgreSQL dollar-quoted string literal: $$...$$ or $tag$...$tag$
    if (
      ch === "$" &&
      (i === 0 || !/[\p{L}\p{N}\p{M}_$]$/u.test(sql.slice(Math.max(0, i - 2), i)))
    ) {
      const dollarMatch = sql.slice(i).match(/^\$(?:[\p{L}_][\p{L}\p{N}\p{M}_]*)?\$/u);
      if (dollarMatch) {
        const delim = dollarMatch[0];
        const closeIdx = sql.indexOf(delim, i + delim.length);
        if (closeIdx !== -1) {
          if (sawSemicolon) hasMultiStatement = true;
          out.push(" '' ");
          i = closeIdx + delim.length;
          continue;
        }
      }
    }

    // Double-quoted or backtick-quoted identifier
    if (ch === '"' || ch === "`") {
      if (sawSemicolon) hasMultiStatement = true;
      const quote = ch;
      i++;
      while (i < len) {
        if (sql[i] === quote && sql[i + 1] === quote) {
          i += 2;
        } else if (sql[i] === quote) {
          i++;
          break;
        } else {
          i++;
        }
      }
      out.push(" IDENT ");
      continue;
    }

    if (ch === ";") {
      sawSemicolon = true;
      i++;
      continue;
    }

    if (!/\s/.test(ch) && sawSemicolon) {
      hasMultiStatement = true;
    }

    out.push(ch);
    i++;
  }

  return { strippedSql: out.join("").trim(), hasMultiStatement };
}

/**
 * Returns true only if `sql` is a single read-only SELECT / WITH / VALUES statement
 * with no mutating DML/DDL keywords or multi-statement `;` chains.
 */
export function isReadOnlySelectSql(sql: string): boolean {
  if (typeof sql !== "string" || !sql.trim()) {
    return false;
  }

  const { strippedSql, hasMultiStatement } = scanSqlTokens(sql);
  if (!strippedSql || hasMultiStatement) {
    return false;
  }

  const firstMatch = strippedSql.match(/^([A-Za-z_]+)/);
  if (!firstMatch) {
    return false;
  }

  const firstKeyword = firstMatch[1].toUpperCase();
  if (firstKeyword !== "SELECT" && firstKeyword !== "WITH" && firstKeyword !== "VALUES") {
    return false;
  }

  // Block writable CTEs or embedded mutating statements outside quotes/comments
  const upperSql = strippedSql.toUpperCase();
  const wordRegex = /\b[A-Z_]+\b/g;
  let match: RegExpExecArray | null;
  while ((match = wordRegex.exec(upperSql)) !== null) {
    const w = match[0];
    if (!MUTATING_KEYWORDS.has(w)) continue;
    if (w === "REPLACE") {
      // Allow read-only REPLACE(...) string function calls
      const after = upperSql.slice(match.index + w.length).trimStart();
      if (after.startsWith("(")) {
        continue;
      }
    }
    return false;
  }

  return true;
}

/**
 * Normalize a PostgreSQL EXPLAIN (FORMAT JSON) payload into a NormalizedExplainPlan.
 */
export function normalizePostgresExplain(
  rawPlan: unknown,
  query: string,
  analyzed: boolean,
): NormalizedExplainPlan {
  let rootObj: any = rawPlan;
  if (Array.isArray(rawPlan)) {
    rootObj = rawPlan[0];
  }
  if (rootObj && typeof rootObj === "object" && "QUERY PLAN" in rootObj) {
    const qp = rootObj["QUERY PLAN"];
    rootObj = Array.isArray(qp) ? qp[0] : qp;
  }

  const bottlenecks: ExplainBottleneck[] = [];
  let rowsExamined = 0;

  const mapNode = (node: any): ExplainPlanNode => {
    if (!node || typeof node !== "object") {
      return { nodeType: "Unknown", children: [] };
    }

    const nodeType = String(node["Node Type"] || "Unknown");
    const relation = node["Relation Name"] ? String(node["Relation Name"]) : undefined;
    const indexName = node["Index Name"] ? String(node["Index Name"]) : undefined;
    const cost = typeof node["Total Cost"] === "number" ? node["Total Cost"] : undefined;
    const rows = typeof node["Plan Rows"] === "number" ? node["Plan Rows"] : undefined;
    const actualRows = typeof node["Actual Rows"] === "number" ? node["Actual Rows"] : undefined;
    const actualTimeMs =
      typeof node["Actual Total Time"] === "number" ? node["Actual Total Time"] : undefined;
    const filter =
      node["Filter"] || node["Index Cond"] || node["Hash Cond"] || node["Join Cond"] || undefined;
    const removedByFilter =
      typeof node["Rows Removed by Filter"] === "number" ? node["Rows Removed by Filter"] : 0;
    const actualLoops = typeof node["Actual Loops"] === "number" ? node["Actual Loops"] : 1;

    if (nodeType === "Seq Scan") {
      const estRows = actualRows ?? rows ?? 0;
      bottlenecks.push({
        type: "FULL_SCAN",
        target: relation,
        details: `Sequential scan on ${relation || "table"} (${estRows} rows)`,
        severity: estRows > 1000 ? "critical" : "warning",
      });
    }

    if (nodeType === "Sort") {
      const sortMethod = String(node["Sort Method"] || "");
      const isDisk =
        sortMethod.toLowerCase().includes("external") ||
        String(node["Sort Space Type"] || "").toLowerCase() === "disk";
      if (isDisk || (actualRows ?? rows ?? 0) > 1000) {
        bottlenecks.push({
          type: "FILESORT",
          target: relation,
          details: isDisk
            ? `Disk-based sort (${sortMethod})`
            : `In-memory sort on ${actualRows ?? rows ?? 0} rows`,
          severity: isDisk ? "critical" : "warning",
        });
      }
    }

    if (
      nodeType === "Materialize" ||
      (nodeType === "Hash" && typeof node["Hash Batches"] === "number" && node["Hash Batches"] > 1)
    ) {
      bottlenecks.push({
        type: "TEMP_TABLE",
        target: relation,
        details:
          nodeType === "Materialize"
            ? "Materialize node buffers intermediate rows"
            : `Hash spilled to ${node["Hash Batches"]} batches`,
        severity: "warning",
      });
    }

    if (cost !== undefined && cost > 10000) {
      bottlenecks.push({
        type: "HIGH_COST",
        target: relation || nodeType,
        details: `${nodeType} estimated cost ${cost.toFixed(1)}`,
        severity: cost > 100000 ? "critical" : "warning",
      });
    }

    if (analyzed && removedByFilter > 100) {
      const returned = actualRows ?? 0;
      if (returned === 0 || removedByFilter > returned * 10) {
        bottlenecks.push({
          type: "LOW_SELECTIVITY",
          target: relation || nodeType,
          details: `Filter removed ${removedByFilter} rows while returning ${returned}`,
          severity: removedByFilter > 10000 ? "critical" : "warning",
        });
      }
    }

    const childPlans = Array.isArray(node["Plans"]) ? node["Plans"].map(mapNode) : [];
    if (childPlans.length === 0) {
      if (actualRows !== undefined) {
        rowsExamined += (actualRows + removedByFilter) * actualLoops;
      } else {
        rowsExamined += rows ?? 0;
      }
    }

    return {
      nodeType,
      relation,
      indexName,
      cost,
      rows,
      actualRows,
      actualTimeMs,
      filter: filter ? String(filter) : undefined,
      children: childPlans,
    };
  };

  const planTree = mapNode(rootObj?.Plan ?? rootObj);

  return {
    dialect: DBType.POSTGRES,
    query,
    analyzed,
    executionTimeMs:
      typeof rootObj?.["Execution Time"] === "number" ? rootObj["Execution Time"] : undefined,
    planningTimeMs:
      typeof rootObj?.["Planning Time"] === "number" ? rootObj["Planning Time"] : undefined,
    totalCost: planTree.cost,
    rowsExamined: rowsExamined || undefined,
    rowsReturned: planTree.actualRows ?? planTree.rows,
    bottlenecks,
    planTree,
    rawPlan,
  };
}

/**
 * Normalize a MySQL / MariaDB EXPLAIN (FORMAT=JSON or EXPLAIN ANALYZE text) payload.
 */
export function normalizeMysqlExplain(
  rawPlan: unknown,
  query: string,
  analyzed: boolean,
  dialect: string = DBType.MYSQL,
): NormalizedExplainPlan {
  let parsed: any = rawPlan;

  if (Array.isArray(rawPlan) && rawPlan.length > 0) {
    const first = rawPlan[0];
    if (first && typeof first === "object" && "EXPLAIN" in first) {
      parsed = first.EXPLAIN;
    }
  } else if (rawPlan && typeof rawPlan === "object" && "EXPLAIN" in (rawPlan as any)) {
    parsed = (rawPlan as any).EXPLAIN;
  }

  if (typeof parsed === "string") {
    const trimmed = parsed.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        // Fall through to text parser
      }
    }
  }

  const bottlenecks: ExplainBottleneck[] = [];

  // Handle MySQL 8 EXPLAIN ANALYZE text output
  if (typeof parsed === "string") {
    const planTree = parseIndentedTextPlan(parsed, bottlenecks);
    return {
      dialect,
      query,
      analyzed,
      executionTimeMs: planTree.actualTimeMs,
      totalCost: planTree.cost,
      rowsReturned: planTree.actualRows ?? planTree.rows,
      bottlenecks,
      planTree,
      rawPlan,
    };
  }

  const qb = parsed?.query_block ?? parsed;
  const totalCost =
    qb?.cost_info?.query_cost !== undefined ? Number(qb.cost_info.query_cost) : undefined;
  const executionTimeMs = typeof qb?.r_total_time_ms === "number" ? qb.r_total_time_ms : undefined;

  let rowsExamined = 0;
  let hasRowsExamined = false;

  const mapTableNode = (tbl: any): ExplainPlanNode => {
    const accessType = String(tbl?.access_type || "UNKNOWN");
    const tableName = tbl?.table_name ? String(tbl.table_name) : undefined;
    const key = tbl?.key ? String(tbl.key) : undefined;
    const rows =
      typeof tbl?.rows_examined_per_scan === "number"
        ? tbl.rows_examined_per_scan
        : typeof tbl?.rows_produced_per_join === "number"
          ? tbl.rows_produced_per_join
          : typeof tbl?.rows === "number"
            ? tbl.rows
            : undefined;
    const rLoops = typeof tbl?.r_loops === "number" ? tbl.r_loops : 1;
    const rowsRead =
      tbl?.r_loops === 0 ? 0 : typeof tbl?.r_rows === "number" ? tbl.r_rows * rLoops : undefined;
    const rFiltered = typeof tbl?.r_filtered === "number" ? tbl.r_filtered : undefined;
    const actualRows =
      rowsRead !== undefined
        ? rFiltered !== undefined
          ? (rowsRead * rFiltered) / 100
          : rowsRead
        : undefined;
    const actualTimeMs = typeof tbl?.r_total_time_ms === "number" ? tbl.r_total_time_ms : undefined;
    const readCost =
      tbl?.cost_info?.read_cost !== undefined ? Number(tbl.cost_info.read_cost) : undefined;
    const evalCost = tbl?.cost_info?.eval_cost !== undefined ? Number(tbl.cost_info.eval_cost) : 0;
    const cost = readCost !== undefined ? readCost + evalCost : undefined;
    const filter = tbl?.attached_condition ? String(tbl.attached_condition) : undefined;

    let nodeType = `Scan (${accessType})`;
    if (accessType === "ALL") {
      nodeType = "Full Table Scan (ALL)";
      bottlenecks.push({
        type: "FULL_SCAN",
        target: tableName,
        details: `Full table scan on ${tableName || "table"} (~${rows ?? 0} rows)`,
        severity: (rows ?? 0) > 1000 ? "critical" : "warning",
      });
    } else if (accessType === "index") {
      nodeType = "Full Index Scan (index)";
    } else if (key) {
      nodeType = `Index Scan (${accessType})`;
    }

    if (tbl?.using_filesort) {
      bottlenecks.push({
        type: "FILESORT",
        target: tableName,
        details: `Using filesort on ${tableName || "table"}`,
        severity: "warning",
      });
    }
    if (tbl?.using_temporary_table) {
      bottlenecks.push({
        type: "TEMP_TABLE",
        target: tableName,
        details: `Using temporary table for ${tableName || "table"}`,
        severity: "warning",
      });
    }

    const nodeRowsExamined = rowsRead ?? rows;
    if (nodeRowsExamined !== undefined) {
      rowsExamined += nodeRowsExamined;
      hasRowsExamined = true;
    }

    return {
      nodeType,
      relation: tableName,
      indexName: key,
      cost,
      rows,
      actualRows,
      actualTimeMs,
      filter,
      children: [],
    };
  };

  const mapBlock = (block: any): ExplainPlanNode => {
    if (!block || typeof block !== "object") {
      return { nodeType: "Query Block", children: [] };
    }

    const children: ExplainPlanNode[] = [];

    if (block.table) {
      children.push(mapTableNode(block.table));
    }

    if (Array.isArray(block.nested_loop)) {
      for (const item of block.nested_loop) {
        if (item?.table) {
          children.push(mapTableNode(item.table));
        } else {
          children.push(mapBlock(item));
        }
      }
    }

    if (block.ordering_operation) {
      if (block.ordering_operation.using_filesort) {
        bottlenecks.push({
          type: "FILESORT",
          details: "Ordering operation requires filesort",
          severity: "warning",
        });
      }
      if (block.ordering_operation.using_temporary_table) {
        bottlenecks.push({
          type: "TEMP_TABLE",
          details: "Ordering operation uses temporary table",
          severity: "warning",
        });
      }
      const orderedChild = mapBlock(block.ordering_operation);
      children.push({
        nodeType: "Sort (ordering_operation)",
        ...(orderedChild.actualRows !== undefined ? { actualRows: orderedChild.actualRows } : {}),
        children: [orderedChild],
      });
    }

    if (block.grouping_operation) {
      if (block.grouping_operation.using_temporary_table) {
        bottlenecks.push({
          type: "TEMP_TABLE",
          details: "Grouping operation uses temporary table",
          severity: "warning",
        });
      }
      if (block.grouping_operation.using_filesort) {
        bottlenecks.push({
          type: "FILESORT",
          details: "Grouping operation requires filesort",
          severity: "warning",
        });
      }
      children.push({
        nodeType: "Group (grouping_operation)",
        children: [mapBlock(block.grouping_operation)],
      });
    }

    if (block.materialized_from_subquery) {
      bottlenecks.push({
        type: "TEMP_TABLE",
        details: "Materialized subquery creates temporary table",
        severity: "warning",
      });
      children.push({
        nodeType: "Materialized Subquery",
        children: [
          mapBlock(
            block.materialized_from_subquery.query_block ?? block.materialized_from_subquery,
          ),
        ],
      });
    }

    if (children.length === 1) {
      return children[0];
    }

    const directActualRows = typeof block.r_rows === "number" ? block.r_rows : undefined;

    return {
      nodeType: "Query Block",
      cost: totalCost,
      ...(directActualRows !== undefined ? { actualRows: directActualRows } : {}),
      children,
    };
  };

  const planTree = mapBlock(qb);
  if (totalCost !== undefined && !Number.isNaN(totalCost) && totalCost > 10000) {
    bottlenecks.push({
      type: "HIGH_COST",
      details: `Query cost estimated at ${totalCost.toFixed(1)}`,
      severity: totalCost > 100000 ? "critical" : "warning",
    });
  }

  return {
    dialect,
    query,
    analyzed,
    executionTimeMs,
    totalCost: Number.isNaN(totalCost) ? undefined : totalCost,
    rowsExamined: hasRowsExamined ? rowsExamined : undefined,
    rowsReturned: planTree.actualRows ?? planTree.rows,
    bottlenecks,
    planTree,
    rawPlan,
  };
}

/**
 * Normalize SQLite EXPLAIN QUERY PLAN rows into a NormalizedExplainPlan.
 */
export function normalizeSqliteExplain(
  rows: Array<{ id?: number; parent?: number; notused?: number; detail?: string }>,
  query: string,
): NormalizedExplainPlan {
  const bottlenecks: ExplainBottleneck[] = [];
  const nodeMap = new Map<number, ExplainPlanNode>();
  const roots: ExplainPlanNode[] = [];

  for (const row of rows) {
    const id = typeof row.id === "number" ? row.id : roots.length + 1;
    const detail = String(row.detail || "").trim();

    let nodeType = detail || "STEP";
    let relation: string | undefined;
    let indexName: string | undefined;

    const scanMatch = detail.match(/^SCAN\s+(?:TABLE\s+)?([^\s(]+)/i);
    const searchIndexMatch = detail.match(
      /^SEARCH\s+(?:TABLE\s+)?([^\s]+)\s+USING\s+(?:COVERING\s+)?INDEX\s+([^\s(]+)/i,
    );
    const searchPkMatch = detail.match(
      /^SEARCH\s+(?:TABLE\s+)?([^\s]+)\s+USING\s+INTEGER\s+PRIMARY\s+KEY/i,
    );

    if (scanMatch) {
      nodeType = "SCAN";
      relation = scanMatch[1];
      bottlenecks.push({
        type: "FULL_SCAN",
        target: relation,
        details: detail,
        severity: "warning",
      });
    } else if (searchIndexMatch) {
      nodeType = detail.toUpperCase().includes("COVERING INDEX")
        ? "SEARCH USING COVERING INDEX"
        : "SEARCH USING INDEX";
      relation = searchIndexMatch[1];
      indexName = searchIndexMatch[2];
    } else if (searchPkMatch) {
      nodeType = "SEARCH USING PRIMARY KEY";
      relation = searchPkMatch[1];
    } else if (/TEMP B-TREE FOR ORDER BY/i.test(detail)) {
      nodeType = "TEMP B-TREE (ORDER BY)";
      bottlenecks.push({
        type: "FILESORT",
        details: detail,
        severity: "warning",
      });
    } else if (/TEMP B-TREE/i.test(detail)) {
      nodeType = "TEMP B-TREE";
      bottlenecks.push({
        type: "TEMP_TABLE",
        details: detail,
        severity: "warning",
      });
    }

    const node: ExplainPlanNode = {
      nodeType,
      relation,
      indexName,
      filter: detail,
      children: [],
    };
    nodeMap.set(id, node);

    const parentId = typeof row.parent === "number" ? row.parent : 0;
    const parentNode = parentId > 0 ? nodeMap.get(parentId) : undefined;
    if (parentNode) {
      parentNode.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const planTree: ExplainPlanNode =
    roots.length === 1
      ? roots[0]
      : {
          nodeType: "SQLite Query Plan",
          children: roots,
        };

  return {
    dialect: DBType.SQLITE,
    query,
    analyzed: false,
    bottlenecks,
    planTree,
    rawPlan: rows,
  };
}

/**
 * Normalize a MongoDB explain() result into a NormalizedExplainPlan.
 */
export function normalizeMongoExplain(
  rawExplain: any,
  query: string,
  _analyzed: boolean,
): NormalizedExplainPlan {
  const bottlenecks: ExplainBottleneck[] = [];
  const execStats = rawExplain?.executionStats;
  const queryPlanner = rawExplain?.queryPlanner;
  const pipelineStages: any[] | undefined = Array.isArray(rawExplain?.stages)
    ? rawExplain.stages
    : Array.isArray(queryPlanner?.winningPlan?.stages)
      ? queryPlanner.winningPlan.stages
      : undefined;
  const cursorStage = pipelineStages?.find((s: any) => s && typeof s === "object" && s.$cursor);
  const cursorExecStats = cursorStage?.$cursor?.executionStats;
  const effectiveExecStats = execStats ?? cursorExecStats;

  const mapStage = (stageObj: any): ExplainPlanNode => {
    if (!stageObj || typeof stageObj !== "object") {
      return { nodeType: "Unknown", children: [] };
    }

    // Handle aggregation pipeline $cursor wrapper
    if (stageObj.$cursor) {
      const cursorExec = stageObj.$cursor.executionStats?.executionStages;
      const cursorPlan = stageObj.$cursor.queryPlanner?.winningPlan;
      return mapStage(cursorExec || cursorPlan);
    }

    const stageName = String(stageObj.stage || stageObj.type || "STAGE");
    const indexName = stageObj.indexName ? String(stageObj.indexName) : undefined;
    const nReturned = typeof stageObj.nReturned === "number" ? stageObj.nReturned : undefined;
    const actualTimeMs =
      typeof stageObj.executionTimeMillisEstimate === "number"
        ? stageObj.executionTimeMillisEstimate
        : undefined;
    const filter = stageObj.filter ? JSON.stringify(stageObj.filter) : undefined;

    if (stageName === "COLLSCAN") {
      const docs =
        typeof effectiveExecStats?.totalDocsExamined === "number"
          ? effectiveExecStats.totalDocsExamined
          : (nReturned ?? 0);
      bottlenecks.push({
        type: "FULL_SCAN",
        details: `Collection scan (COLLSCAN) examined ${docs} documents`,
        severity: docs > 1000 ? "critical" : "warning",
      });
    }

    if (stageName === "SORT") {
      bottlenecks.push({
        type: "FILESORT",
        details: "In-memory SORT stage (no supporting index for sort order)",
        severity: "warning",
      });
    }

    const children: ExplainPlanNode[] = [];
    if (stageObj.inputStage) {
      children.push(mapStage(stageObj.inputStage));
    }
    if (Array.isArray(stageObj.inputStages)) {
      for (const s of stageObj.inputStages) {
        children.push(mapStage(s));
      }
    }
    if (Array.isArray(stageObj.shards)) {
      for (const shard of stageObj.shards) {
        children.push(mapStage(shard.executionStages || shard.winningPlan));
      }
    }

    return {
      nodeType: stageName,
      indexName,
      rows: nReturned,
      actualRows: nReturned,
      actualTimeMs,
      filter,
      children,
    };
  };

  let planTree: ExplainPlanNode;
  if (execStats?.executionStages && Object.keys(execStats.executionStages).length > 0) {
    planTree = mapStage(execStats.executionStages);
  } else if (pipelineStages) {
    const stageNodes = pipelineStages.map((s: any) => {
      if (s.$cursor) return mapStage(s);
      const opName = Object.keys(s)[0] || "STAGE";
      return {
        nodeType: opName,
        actualRows: typeof s?.nReturned === "number" ? s.nReturned : undefined,
        filter: JSON.stringify(s[opName]),
        children: [],
      };
    });
    planTree =
      stageNodes.length === 1
        ? stageNodes[0]
        : { nodeType: "Aggregation Pipeline", children: stageNodes };
  } else {
    planTree = mapStage(queryPlanner?.winningPlan || rawExplain);
  }

  const rowsExamined =
    typeof effectiveExecStats?.totalDocsExamined === "number"
      ? effectiveExecStats.totalDocsExamined
      : undefined;
  let rowsReturned: number | undefined;
  if (typeof execStats?.nReturned === "number") {
    rowsReturned = execStats.nReturned;
  } else if (pipelineStages && pipelineStages.length > 0) {
    const lastStage = pipelineStages[pipelineStages.length - 1];
    if (lastStage?.$cursor) {
      rowsReturned =
        typeof cursorExecStats?.nReturned === "number" ? cursorExecStats.nReturned : undefined;
    } else if (typeof lastStage?.nReturned === "number") {
      rowsReturned = lastStage.nReturned;
    }
  }

  if (
    rowsExamined !== undefined &&
    rowsReturned !== undefined &&
    rowsExamined > 100 &&
    (rowsReturned === 0 || rowsExamined > rowsReturned * 10)
  ) {
    bottlenecks.push({
      type: "LOW_SELECTIVITY",
      details: `Examined ${rowsExamined} documents to return ${rowsReturned}`,
      severity: rowsExamined > 10000 ? "critical" : "warning",
    });
  }

  return {
    dialect: DBType.MONGODB,
    query,
    analyzed: Boolean(effectiveExecStats),
    executionTimeMs:
      typeof effectiveExecStats?.executionTimeMillis === "number"
        ? effectiveExecStats.executionTimeMillis
        : undefined,
    rowsExamined,
    rowsReturned,
    bottlenecks,
    planTree,
    rawPlan: rawExplain,
  };
}

/** Parse generic indented text EXPLAIN output (MySQL EXPLAIN ANALYZE / DuckDB / ClickHouse). */
function parseIndentedTextPlan(text: string, bottlenecks: ExplainBottleneck[]): ExplainPlanNode {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) {
    return { nodeType: "Empty Plan", children: [] };
  }

  const stack: Array<{ indent: number; node: ExplainPlanNode }> = [];
  const roots: ExplainPlanNode[] = [];

  for (const line of lines) {
    const indent = line.search(/\S/);
    const clean = line.trim().replace(/^->\s*/, "");

    const costMatch = clean.match(/cost=([0-9.]+)/i);
    const actualRowsMatch = clean.match(/\(actual\b[^)]*\brows=([0-9.]+)/i);
    const withoutActual = clean.replace(/\(actual\b[^)]*\)/gi, "");
    const rowsMatch = withoutActual.match(/\brows=([0-9.]+)/i);
    const actualTimeMatch = clean.match(/actual time=[0-9.]+\.\.([0-9.]+)/i);

    if (/table scan|seq_scan|full scan/i.test(clean)) {
      bottlenecks.push({
        type: "FULL_SCAN",
        details: clean,
        severity: "warning",
      });
    }
    if (/\bsort\b|filesort/i.test(clean)) {
      bottlenecks.push({
        type: "FILESORT",
        details: clean,
        severity: "warning",
      });
    }
    if (/temporary table|temp_table/i.test(clean)) {
      bottlenecks.push({
        type: "TEMP_TABLE",
        details: clean,
        severity: "warning",
      });
    }

    const node: ExplainPlanNode = {
      nodeType: clean.split(/\s+\(/)[0] || clean,
      cost: costMatch ? Number(costMatch[1]) : undefined,
      rows: rowsMatch ? Number(rowsMatch[1]) : undefined,
      actualRows: actualRowsMatch ? Number(actualRowsMatch[1]) : undefined,
      actualTimeMs: actualTimeMatch ? Number(actualTimeMatch[1]) : undefined,
      children: [],
    };

    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    if (stack.length > 0) {
      stack[stack.length - 1].node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ indent, node });
  }

  return roots.length === 1 ? roots[0] : { nodeType: "Execution Plan", children: roots };
}

export function normalizeDuckdbExplain(
  rawPlan: unknown,
  query: string,
  analyzed: boolean,
): NormalizedExplainPlan {
  const bottlenecks: ExplainBottleneck[] = [];
  const rows = Array.isArray(rawPlan) ? rawPlan : [];

  const jsonRow = rows.find((r: any) => {
    const val = String(r?.explain_value || "");
    return val.trim().startsWith("[") || val.trim().startsWith("{");
  });

  if (jsonRow) {
    try {
      const parsed = JSON.parse(String(jsonRow.explain_value));
      const rootRaw = Array.isArray(parsed) ? parsed[0] : parsed;

      const isProfilerPayload = (node: any): boolean =>
        Boolean(
          node &&
          typeof node === "object" &&
          ("operator_name" in node ||
            "operator_type" in node ||
            "latency" in node ||
            "cumulative_rows_scanned" in node ||
            "operator_timing" in node ||
            "operator_cardinality" in node ||
            "operator_rows_scanned" in node ||
            (Array.isArray(node.children) && node.children.some(isProfilerPayload))),
        );

      const parseEstimatedRows = (n: any): number | undefined => {
        const rawEst = n?.extra_info?.["Estimated Cardinality"];
        if (rawEst === undefined || rawEst === null) return undefined;
        const num = Number(rawEst);
        return Number.isFinite(num) ? num : undefined;
      };

      const extractFilter = (n: any): string | undefined => {
        const filters = n?.extra_info?.Filters;
        if (!filters) return undefined;
        return Array.isArray(filters) ? filters.map(String).join(" AND ") : String(filters);
      };

      if (isProfilerPayload(rootRaw)) {
        let totalRowsScanned = 0;
        let hasScannedCount = false;
        const executionTimeMs =
          typeof rootRaw?.latency === "number" ? rootRaw.latency * 1000 : undefined;

        let effectiveRoot = rootRaw;
        if (
          !effectiveRoot?.operator_name &&
          !effectiveRoot?.operator_type &&
          Array.isArray(effectiveRoot?.children) &&
          effectiveRoot.children.length === 1
        ) {
          effectiveRoot = effectiveRoot.children[0];
        }
        if (
          effectiveRoot?.operator_name === "EXPLAIN_ANALYZE" &&
          Array.isArray(effectiveRoot?.children) &&
          effectiveRoot.children.length === 1
        ) {
          effectiveRoot = effectiveRoot.children[0];
        }

        const mapProfilerNode = (n: any): ExplainPlanNode => {
          const name = String(n?.operator_name || n?.operator_type || "Operator");
          const relation = n?.extra_info?.Table ? String(n.extra_info.Table) : undefined;
          const rowsScanned =
            typeof n?.operator_rows_scanned === "number" && Number.isFinite(n.operator_rows_scanned)
              ? n.operator_rows_scanned
              : undefined;
          if (rowsScanned !== undefined) {
            totalRowsScanned += rowsScanned;
            hasScannedCount = true;
          }
          const actualRows =
            typeof n?.operator_cardinality === "number"
              ? n.operator_cardinality
              : typeof n?.rows_returned === "number"
                ? n.rows_returned
                : undefined;
          const actualTimeMs =
            typeof n?.operator_timing === "number"
              ? n.operator_timing * 1000
              : typeof n?.latency === "number"
                ? n.latency * 1000
                : undefined;

          if (name === "SEQ_SCAN") {
            const scannedCount = rowsScanned ?? actualRows;
            bottlenecks.push({
              type: "FULL_SCAN",
              target: relation,
              details:
                scannedCount !== undefined
                  ? `Sequential scan in DuckDB (${relation || "table"}, ${scannedCount} rows)`
                  : `Sequential scan in DuckDB (${relation || "table"})`,
              severity: scannedCount !== undefined && scannedCount > 1000 ? "critical" : "warning",
            });
          }

          return {
            nodeType: name,
            relation,
            rows: parseEstimatedRows(n),
            actualRows,
            actualTimeMs,
            filter: extractFilter(n),
            children: Array.isArray(n?.children) ? n.children.map(mapProfilerNode) : [],
          };
        };

        const planTree = mapProfilerNode(effectiveRoot);
        const rowsExamined =
          typeof rootRaw?.cumulative_rows_scanned === "number" &&
          Number.isFinite(rootRaw.cumulative_rows_scanned)
            ? rootRaw.cumulative_rows_scanned
            : hasScannedCount
              ? totalRowsScanned
              : undefined;

        return {
          dialect: DBType.DUCKDB,
          query,
          analyzed,
          executionTimeMs: executionTimeMs ?? planTree.actualTimeMs,
          rowsExamined,
          rowsReturned: planTree.actualRows,
          bottlenecks,
          planTree,
          rawPlan,
        };
      }

      const mapDuckNode = (n: any): ExplainPlanNode => {
        const name = String(n?.name || "Operator");
        const relation = n?.extra_info?.Table ? String(n.extra_info.Table) : undefined;
        if (name === "SEQ_SCAN") {
          bottlenecks.push({
            type: "FULL_SCAN",
            target: relation,
            details: `Sequential scan in DuckDB (${relation || "table"})`,
            severity: "warning",
          });
        }
        return {
          nodeType: name,
          relation,
          rows: parseEstimatedRows(n),
          filter: extractFilter(n),
          children: Array.isArray(n?.children) ? n.children.map(mapDuckNode) : [],
        };
      };
      const planTree = mapDuckNode(rootRaw);
      return {
        dialect: DBType.DUCKDB,
        query,
        analyzed,
        rowsReturned: planTree.rows,
        bottlenecks,
        planTree,
        rawPlan,
      };
    } catch {
      // Fallback to text parsing below
    }
  }

  const text = rows
    .map((r: any) => r?.explain_value ?? r?.explain ?? Object.values(r || {}).join(" "))
    .join("\n");
  const planTree = parseIndentedTextPlan(text, bottlenecks);

  return {
    dialect: DBType.DUCKDB,
    query,
    analyzed,
    bottlenecks,
    planTree,
    rawPlan,
  };
}

function normalizeClickhouseExplain(
  rawPlan: unknown,
  query: string,
  analyzed: boolean,
): NormalizedExplainPlan {
  const bottlenecks: ExplainBottleneck[] = [];
  const rows = Array.isArray(rawPlan) ? rawPlan : [];
  const text = rows
    .map((r: any) => (typeof r === "string" ? r : (r?.explain ?? Object.values(r || {}).join(" "))))
    .join("\n");
  const planTree = parseIndentedTextPlan(text, bottlenecks);

  return {
    dialect: DBType.CLICKHOUSE,
    query,
    analyzed,
    bottlenecks,
    planTree,
    rawPlan,
  };
}

/**
 * Collect and normalize an EXPLAIN plan for the given database connection and dialect.
 * Enforces read-only SQL validation when `analyze: true`.
 */
export async function collectExplainPlan(
  conn: unknown,
  dbType: DBType,
  params: CollectExplainParams,
): Promise<NormalizedExplainPlan> {
  const analyze = Boolean(params.analyze);

  if (dbType === DBType.MONGODB) {
    if (!params.collection) {
      throw createValidationError("Missing collection for MongoDB explain");
    }
    const target = params.pipeline
      ? { operation: "aggregate" as const, pipeline: params.pipeline as any[] }
      : { operation: "find" as const, filter: (params.filter as any) ?? {} };
    const queryLabel = params.pipeline
      ? `db.${params.collection}.aggregate(${JSON.stringify(params.pipeline)})`
      : `db.${params.collection}.find(${JSON.stringify(params.filter ?? {})})`;

    const raw = await explainMql(conn as MongoConfig, {
      collection: params.collection,
      target,
      verbosity: analyze ? "executionStats" : "queryPlanner",
    });
    return normalizeMongoExplain(raw, queryLabel, analyze);
  }

  if (typeof params.sql !== "string" || !params.sql.trim()) {
    throw createValidationError("Missing SQL query for explain");
  }
  const sql = params.sql.trim();
  const { strippedSql, hasMultiStatement } = scanSqlTokens(sql);
  if (!strippedSql) {
    throw createValidationError("Missing SQL query for explain");
  }
  if (hasMultiStatement) {
    throw createValidationError("Multi-statement SQL is not allowed in EXPLAIN");
  }
  if (analyze && !isReadOnlySelectSql(sql)) {
    throw createValidationError(
      "EXPLAIN ANALYZE is only allowed for read-only SELECT, WITH, or VALUES statements",
    );
  }

  if (dbType === DBType.POSTGRES) {
    const pool = getPgPool(conn as PGConfig);
    const client = await pool.connect();
    try {
      const cleanSql = sql.replace(/;\s*$/, "");
      if (analyze) {
        await client.query("BEGIN READ ONLY");
        try {
          const res = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cleanSql}`);
          await client.query("ROLLBACK");
          return normalizePostgresExplain(res.rows, sql, true);
        } catch (err) {
          try {
            await client.query("ROLLBACK");
          } catch {}
          throw err;
        }
      } else {
        const res = await client.query(`EXPLAIN (FORMAT JSON) ${cleanSql}`);
        return normalizePostgresExplain(res.rows, sql, false);
      }
    } finally {
      client.release();
    }
  }

  if (dbType === DBType.MYSQL || dbType === DBType.MARIADB) {
    const poolConfig =
      dbType === DBType.MARIADB
        ? createMariaPoolConfig(conn as MySQLConfig)
        : createMysqlPoolConfig(conn as MySQLConfig);
    const pool = mysql.createPool(poolConfig);
    let connection: mysql.PoolConnection | null = null;
    try {
      connection = await pool.getConnection();
      const cleanSql = sql.replace(/;\s*$/, "");
      const explainSql = analyze
        ? dbType === DBType.MARIADB
          ? `ANALYZE FORMAT=JSON ${cleanSql}`
          : `EXPLAIN ANALYZE ${cleanSql}`
        : `EXPLAIN FORMAT=JSON ${cleanSql}`;
      const [rows] = await connection.query(explainSql);
      return normalizeMysqlExplain(rows, sql, analyze, dbType);
    } finally {
      if (connection) connection.release();
      await pool.end();
    }
  }

  if (dbType === DBType.SQLITE) {
    const db = openSQLiteDB(conn as SQLiteConfig, { readonly: true });
    try {
      const cleanSql = sql.replace(/;\s*$/, "");
      const rows = db.prepare(`EXPLAIN QUERY PLAN ${cleanSql}`).all() as Array<{
        id?: number;
        parent?: number;
        notused?: number;
        detail?: string;
      }>;
      return normalizeSqliteExplain(rows, sql);
    } finally {
      db.close();
    }
  }

  if (dbType === DBType.DUCKDB) {
    const cleanSql = sql.replace(/;\s*$/, "");
    if (analyze) {
      try {
        const rows = await runDuckDBQuery(
          conn as DuckDBConfig,
          `EXPLAIN (ANALYZE, FORMAT JSON) ${cleanSql}`,
        );
        return normalizeDuckdbExplain(rows, sql, true);
      } catch {
        const rows = await runDuckDBQuery(conn as DuckDBConfig, `EXPLAIN ANALYZE ${cleanSql}`);
        return normalizeDuckdbExplain(rows, sql, true);
      }
    }
    try {
      const rows = await runDuckDBQuery(conn as DuckDBConfig, `EXPLAIN (FORMAT JSON) ${cleanSql}`);
      return normalizeDuckdbExplain(rows, sql, false);
    } catch {
      const rows = await runDuckDBQuery(conn as DuckDBConfig, `EXPLAIN ${cleanSql}`);
      return normalizeDuckdbExplain(rows, sql, false);
    }
  }

  if (dbType === DBType.CLICKHOUSE) {
    const client = getClickHouseClient(conn as ClickHouseConfig);
    const cleanSql = sql.replace(/;\s*$/, "");
    const res = await client.query({
      query: `EXPLAIN PLAN ${cleanSql}`,
      format: "JSONEachRow",
    });
    const rows = await res.json();
    return normalizeClickhouseExplain(rows, sql, false);
  }

  throw createValidationError(`Explain plan is not supported for dialect '${dbType}'`);
}
