import type {
  AIDropIndexCandidate,
  AIPerformanceAnalysisInput,
  AIPerformanceResult,
  AIRecommendedIndex,
} from "../../types/ai";
import type { ExplainPlanNode, NormalizedExplainPlan } from "../../types/performance";
import { SYSTEM_CONTEXT } from "./shared";

function isIdentChar(ch: string): boolean {
  return /[\p{L}\p{N}_$]/u.test(ch);
}

/**
 * Redact sensitive literal values in SQL and MQL queries before sending to cloud LLMs.
 * - Single-quoted strings `'...'` (with `''` / `\'` escapes) -> `'?'`
 * - Double-quoted JSON string values inside MQL filters (`{"email": "a@b.com"}` -> `{"email": "?"}`),
 *   while preserving JSON keys and SQL double-quoted identifiers
 * - Standalone numeric literals (`\b\d+(?:\.\d+)?\b` outside identifiers) -> `?`
 */
export function redactQueryLiterals(query: string): string {
  if (!query) return query;

  let out = "";
  let i = 0;
  let braceDepth = 0;
  const len = query.length;

  while (i < len) {
    const ch = query[i];

    // Track JSON/MQL object or array depth so we only redact double-quoted values inside filters
    if (ch === "{" || ch === "[") {
      braceDepth++;
      out += ch;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      braceDepth = Math.max(0, braceDepth - 1);
      out += ch;
      i++;
      continue;
    }

    // Single-quoted string literal: '...' with '' or \' escapes
    if (ch === "'") {
      i++;
      while (i < len) {
        if (query[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (query[i] === "'") {
          if (i + 1 < len && query[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += "'?'";
      continue;
    }

    // Double-quoted string: JSON key, JSON string value, or SQL quoted identifier
    if (ch === '"') {
      const start = i;
      i++;
      while (i < len) {
        if (query[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (query[i] === '"') {
          if (i + 1 < len && query[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      const literal = query.slice(start, i);

      // Look ahead past whitespace: if followed by ':', this is a JSON object key
      let lookahead = i;
      while (lookahead < len && /\s/.test(query[lookahead])) {
        lookahead++;
      }
      const isJsonKey = query[lookahead] === ":";

      if (braceDepth > 0 && !isJsonKey) {
        out += '"?"';
      } else {
        out += literal;
      }
      continue;
    }

    // PostgreSQL dollar-quoted string literals: $$...$$ or $tag$...$tag$
    if (ch === "$") {
      const dollarMatch = query.slice(i).match(/^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u);
      if (dollarMatch) {
        const delim = dollarMatch[0];
        const closeIdx = query.indexOf(delim, i + delim.length);
        if (closeIdx !== -1) {
          out += "'?'";
          i = closeIdx + delim.length;
          continue;
        }
      }
    }

    // Identifier starting with letter, underscore, or $: consume whole token without touching digits
    if (/[\p{L}_$]/u.test(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentChar(query[i])) {
        i++;
      }
      out += query.slice(start, i);
      continue;
    }

    // Standalone numeric literal (not preceded by identifier char)
    if (/[0-9]/.test(ch) && (i === 0 || !isIdentChar(query[i - 1]))) {
      let j = i;
      while (j < len && /[0-9]/.test(query[j])) {
        j++;
      }
      if (j < len && query[j] === "." && j + 1 < len && /[0-9]/.test(query[j + 1])) {
        j++;
        while (j < len && /[0-9]/.test(query[j])) {
          j++;
        }
      }
      // Only redact if not immediately followed by an identifier character (e.g. 123abc)
      if (j === len || !isIdentChar(query[j])) {
        out += "?";
        i = j;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

function redactPlanNodeLiterals(node: ExplainPlanNode): ExplainPlanNode {
  return {
    ...node,
    ...(node.filter !== undefined ? { filter: redactQueryLiterals(node.filter) } : {}),
    children: (node.children ?? []).map(redactPlanNodeLiterals),
  };
}

/**
 * Redact sensitive literal values inside an explain plan's tree filters and bottleneck details.
 */
export function redactExplainPlanLiterals(plan: NormalizedExplainPlan): NormalizedExplainPlan {
  return {
    ...plan,
    bottlenecks: (plan.bottlenecks ?? []).map((b) => ({
      ...b,
      details: redactQueryLiterals(b.details),
    })),
    ...(plan.planTree ? { planTree: redactPlanNodeLiterals(plan.planTree) } : {}),
  };
}

function serializePlanNode(node: ExplainPlanNode, depth = 0): string {
  const indent = "  ".repeat(depth);
  const parts: string[] = [node.nodeType];
  if (node.relation) parts.push(`on ${node.relation}`);
  if (node.indexName) parts.push(`using ${node.indexName}`);
  const metrics: string[] = [];
  if (node.cost !== undefined) metrics.push(`cost=${node.cost}`);
  if (node.rows !== undefined) metrics.push(`rows=${node.rows}`);
  if (node.actualRows !== undefined) metrics.push(`actualRows=${node.actualRows}`);
  if (node.actualTimeMs !== undefined) metrics.push(`timeMs=${node.actualTimeMs}`);
  if (node.filter) metrics.push(`filter=${node.filter}`);

  const line = `${indent}- ${parts.join(" ")}${metrics.length ? ` (${metrics.join(", ")})` : ""}`;
  const children = (node.children ?? []).map((child) => serializePlanNode(child, depth + 1));
  return [line, ...children].join("\n");
}

/**
 * Build the system and user prompts for AI Performance & Index Copilot analysis.
 */
export function buildPerformanceCopilotPrompt(input: AIPerformanceAnalysisInput): {
  system: string;
  user: string;
} {
  const system = `${SYSTEM_CONTEXT}
You are acting as a database Performance & Index Copilot.
Analyze the query, normalized EXPLAIN plan, and optional index health report, then respond ONLY with a valid JSON object matching the requested schema.`;

  const { plan, indexHealth } = input;
  const planStats: string[] = [];
  if (plan.totalCost !== undefined) planStats.push(`totalCost: ${plan.totalCost}`);
  if (plan.rowsExamined !== undefined) planStats.push(`rowsExamined: ${plan.rowsExamined}`);
  if (plan.rowsReturned !== undefined) planStats.push(`rowsReturned: ${plan.rowsReturned}`);
  if (plan.executionTimeMs !== undefined)
    planStats.push(`executionTimeMs: ${plan.executionTimeMs}`);
  if (plan.planningTimeMs !== undefined) planStats.push(`planningTimeMs: ${plan.planningTimeMs}`);

  const bottlenecksText =
    plan.bottlenecks && plan.bottlenecks.length > 0
      ? plan.bottlenecks
          .map(
            (b) =>
              `- [${b.severity.toUpperCase()}] ${b.type}${b.target ? ` (${b.target})` : ""}: ${b.details}`,
          )
          .join("\n")
      : "None detected.";

  const planTreeText = plan.planTree ? serializePlanNode(plan.planTree) : "No plan tree available.";

  let indexHealthSection = "";
  if (indexHealth) {
    const unusedLines = (indexHealth.unusedIndexes ?? [])
      .slice(0, 20)
      .map(
        (idx) =>
          `- ${idx.schema ? `${idx.schema}.` : ""}${idx.tableOrCollection}.${idx.indexName} (${idx.columns.join(", ")}) scans=${idx.scans ?? "unknown"} sizeBytes=${idx.sizeBytes ?? "unknown"}`,
      );
    const dupLines = (indexHealth.duplicateIndexes ?? [])
      .slice(0, 20)
      .map(
        (dup) =>
          `- ${dup.schema ? `${dup.schema}.` : ""}${dup.tableOrCollection}.${dup.indexName} redundantWith=${dup.redundantWith} (${dup.reason})`,
      );

    indexHealthSection = `
## Index Health Summary
Total indexes: ${indexHealth.summary.total}, Unused: ${indexHealth.summary.unusedCount}, Duplicate: ${indexHealth.summary.duplicateCount}, Total size (bytes): ${indexHealth.summary.totalSizeBytes}

### Unused Indexes
${unusedLines.length ? unusedLines.join("\n") : "None."}

### Duplicate Indexes
${dupLines.length ? dupLines.join("\n") : "None."}
`;
  }

  const user = `Analyze this ${input.dialect} query and execution plan.

## Dialect
${input.dialect}

## Query
\`\`\`
${input.query}
\`\`\`

## Execution Plan Metrics
${planStats.length ? planStats.join(" | ") : "No aggregate metrics reported."}

## Detected Bottlenecks
${bottlenecksText}

## Plan Tree
${planTreeText}
${indexHealthSection}
## Output Format
Respond ONLY with a valid JSON object (no markdown fences, no extra prose) matching this exact shape:
{
  "summary": "<concise diagnosis of bottlenecks and optimization strategy>",
  "estimatedImpact": "high" | "medium" | "low",
  "rewrittenQuery": "<optional optimized query string, omit if not needed>",
  "recommendedIndexes": [
    {
      "schema": "<optional schema name>",
      "tableOrCollection": "<table or collection name>",
      "indexName": "<concise index name>",
      "columns": ["<col1>", "<col2>"],
      "unique": false,
      "reason": "<why this index helps>",
      "ddlPreview": "<CREATE INDEX ... or db.collection.createIndex(...)>"
    }
  ],
  "dropCandidates": [
    {
      "schema": "<optional schema name>",
      "tableOrCollection": "<table or collection name>",
      "indexName": "<unused or duplicate index name>",
      "reason": "<why dropping is safe/beneficial>"
    }
  ],
  "warnings": ["<any caveats, write amplification notes, or lock warnings>"]
}`;

  return { system, user };
}

function normalizeEstimatedImpact(value: unknown): "high" | "medium" | "low" {
  if (typeof value === "string") {
    const lower = value.toLowerCase().trim();
    if (lower === "high" || lower === "medium" || lower === "low") {
      return lower;
    }
  }
  return "medium";
}

function normalizeRecommendedIndexes(items: unknown): AIRecommendedIndex[] {
  if (!Array.isArray(items)) return [];
  const result: AIRecommendedIndex[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const tableOrCollection = String(rec.tableOrCollection ?? "").trim();
    const indexName = String(rec.indexName ?? "").trim();
    const columns = Array.isArray(rec.columns)
      ? rec.columns.map((c) => String(c).trim()).filter(Boolean)
      : [];
    if (!tableOrCollection || !indexName) continue;
    result.push({
      ...(typeof rec.schema === "string" && rec.schema.trim() ? { schema: rec.schema.trim() } : {}),
      tableOrCollection,
      indexName,
      columns,
      ...(typeof rec.unique === "boolean" ? { unique: rec.unique } : {}),
      reason: String(rec.reason ?? ""),
      ddlPreview: String(rec.ddlPreview ?? ""),
    });
  }
  return result;
}

function normalizeDropCandidates(items: unknown): AIDropIndexCandidate[] {
  if (!Array.isArray(items)) return [];
  const result: AIDropIndexCandidate[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const tableOrCollection = String(rec.tableOrCollection ?? "").trim();
    const indexName = String(rec.indexName ?? "").trim();
    if (!tableOrCollection || !indexName) continue;
    result.push({
      ...(typeof rec.schema === "string" && rec.schema.trim() ? { schema: rec.schema.trim() } : {}),
      tableOrCollection,
      indexName,
      reason: String(rec.reason ?? ""),
    });
  }
  return result;
}

function extractJsonCandidate(rawText: string): string {
  const stripped = rawText
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();

  if (stripped.startsWith("{") && stripped.endsWith("}")) {
    return stripped;
  }

  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return stripped.slice(firstBrace, lastBrace + 1);
  }
  return stripped;
}

/**
 * Parse and normalize the LLM response into an `AIPerformanceResult`.
 * Strips markdown code fences if present and gracefully falls back on non-JSON responses.
 */
export function parsePerformanceCopilotResponse(rawText: string): AIPerformanceResult {
  const fallback: AIPerformanceResult = {
    summary: rawText,
    estimatedImpact: "medium",
    recommendedIndexes: [],
    dropCandidates: [],
    warnings: [],
  };

  if (!rawText || !rawText.trim()) {
    return fallback;
  }

  try {
    const candidate = extractJsonCandidate(rawText);
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }

    const summary =
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : rawText.trim();

    const rewrittenQuery =
      typeof parsed.rewrittenQuery === "string" && parsed.rewrittenQuery.trim()
        ? parsed.rewrittenQuery.trim()
        : undefined;

    const warnings = Array.isArray(parsed.warnings)
      ? parsed.warnings.map((w) => String(w).trim()).filter(Boolean)
      : [];

    return {
      summary,
      estimatedImpact: normalizeEstimatedImpact(parsed.estimatedImpact),
      ...(rewrittenQuery ? { rewrittenQuery } : {}),
      recommendedIndexes: normalizeRecommendedIndexes(parsed.recommendedIndexes),
      dropCandidates: normalizeDropCandidates(parsed.dropCandidates),
      warnings,
    };
  } catch {
    return fallback;
  }
}
