import type { DiffSeverity, SchemaDiffItem, SchemaDiffResult } from "../../types/schemaDiff";
import type { GeneratedMigrationResult } from "../migrationGenerator";
import { getEngineLabel } from "./markdownGenerator";
import { sanitizeFileSegment } from "./pathGuard";
import {
  buildKnownObjectLookup,
  resolveKnownCandidate,
  type KnownObsidianObjects,
} from "./queryExporter";
import type { ObsidianGeneratedNote, ObsidianSchemaDiffSummary } from "./types";

const SEVERITY_ORDER: readonly DiffSeverity[] = ["destructive", "warning", "safe"];

const SEVERITY_HEADINGS: Record<DiffSeverity, string> = {
  destructive: "### Destructive",
  warning: "### Warning",
  safe: "### Safe",
};

/**
 * Compute a compact summary of schema diff counts by severity and operation kind.
 */
export function summarizeSchemaDiff(diff: SchemaDiffResult): ObsidianSchemaDiffSummary {
  let added = 0;
  let modified = 0;
  let removed = 0;
  let renamed = 0;

  for (const item of diff.items) {
    if (item.type.endsWith("_ADDED")) {
      if (!item.renameCandidate) added++;
    } else if (item.type.endsWith("_DROPPED")) {
      if (item.renameCandidate) {
        renamed++;
      } else {
        removed++;
      }
    } else if (item.type.endsWith("_MODIFIED")) {
      modified++;
    }
  }

  return {
    total: diff.summary.total,
    safe: diff.summary.safe,
    warning: diff.summary.warning,
    destructive: diff.summary.destructive,
    added,
    modified,
    removed,
    renamed,
  };
}

function formatObjectRef(
  item: SchemaDiffItem,
  lookup: ReturnType<typeof buildKnownObjectLookup>,
): string {
  const qualified = item.schema
    ? `${item.schema}.${item.tableOrCollection}`
    : item.tableOrCollection;
  const stems = resolveKnownCandidate(qualified, lookup);
  const target = stems.length > 0 ? `[[${stems[0]}]]` : `\`${qualified}\``;
  const objSuffix = item.objectName ? ` (\`${item.objectName}\`)` : "";

  if (item.renameCandidate) {
    const candidateQualified = item.schema
      ? `${item.schema}.${item.renameCandidate}`
      : item.renameCandidate;
    const candidateStems = resolveKnownCandidate(candidateQualified, lookup);
    const candidateRef =
      candidateStems.length > 0 ? `[[${candidateStems[0]}]]` : `\`${candidateQualified}\``;
    return `${target}${objSuffix} ↔ ${candidateRef}`;
  }

  return `${target}${objSuffix}`;
}

function formatTimestampSlug(timestamp: string): string {
  const normalized = timestamp.trim().replace(/\.\d{3}Z$/, "Z");
  return sanitizeFileSegment(normalized || new Date().toISOString().replace(/\.\d{3}Z$/, "Z"));
}

function formatMigrationScriptSection(
  migrationResult: GeneratedMigrationResult | null,
  migrationError?: string,
): string {
  const lines: string[] = ["## Migration Script", ""];

  if (!migrationResult) {
    const reason = migrationError?.trim()
      ? `Automatic script generation was unavailable: ${migrationError.trim()}`
      : "Automatic script generation was unavailable for this diff.";
    lines.push(`> ${reason}`);
    return lines.join("\n");
  }

  if (migrationResult.warnings.length > 0) {
    lines.push("### Warnings", "");
    for (const warning of migrationResult.warnings) {
      lines.push(`- ${warning}`);
    }
    lines.push("");
  }

  if (migrationResult.format === "sql") {
    const upSql = migrationResult.upSql?.trim() || "-- No up statements";
    const downSql = migrationResult.downSql?.trim() || "-- No rollback statements";
    lines.push("### Up", "", "```sql", upSql, "```", "", "### Down", "", "```sql", downSql, "```");
  } else {
    const mqlContent = migrationResult.content.trim() || "{}";
    lines.push("### MQL Manifest", "", "```json", mqlContent, "```");
  }

  return lines.join("\n");
}

/**
 * Pure Markdown generator producing a migration & schema-diff runbook note
 * under `Migrations/<timestampSlug>-schema-diff.md`.
 */
export function generateMigrationRunbookNote(
  dbId: string,
  dbName: string,
  diff: SchemaDiffResult,
  migrationResult: GeneratedMigrationResult | null,
  knownObjects: KnownObsidianObjects,
  timestamp: string,
  migrationError?: string,
): ObsidianGeneratedNote {
  const timestampSlug = formatTimestampSlug(timestamp);
  const engineLabel = getEngineLabel(diff.dialect);
  const lookup = buildKnownObjectLookup(knownObjects);
  const diffSummary = summarizeSchemaDiff(diff);

  const sections: string[] = [
    [
      `- **Database:** ${dbName}`,
      `- **Generated:** ${timestamp}`,
      `- **Comparison:** \`${diff.sourceLabel}\` → \`${diff.targetLabel}\``,
    ].join("\n"),
    [
      "## Summary",
      "",
      "| Metric | Count |",
      "|---|---|",
      `| Total Changes | ${diffSummary.total} |`,
      `| Safe | ${diffSummary.safe} |`,
      `| Warning | ${diffSummary.warning} |`,
      `| Destructive | ${diffSummary.destructive} |`,
      `| Added | ${diffSummary.added} |`,
      `| Modified | ${diffSummary.modified} |`,
      `| Removed | ${diffSummary.removed} |`,
      `| Renamed | ${diffSummary.renamed} |`,
    ].join("\n"),
  ];

  const grouped = new Map<DiffSeverity, SchemaDiffItem[]>();
  for (const sev of SEVERITY_ORDER) {
    grouped.set(sev, []);
  }
  for (const item of diff.items) {
    grouped.get(item.severity)?.push(item);
  }

  const opsLines: string[] = ["## Operations"];
  if (diff.items.length === 0) {
    opsLines.push("", "_No schema changes detected._");
  } else {
    for (const sev of SEVERITY_ORDER) {
      const items = grouped.get(sev) || [];
      if (items.length === 0) continue;
      opsLines.push("", SEVERITY_HEADINGS[sev], "");
      for (const item of items) {
        const ref = formatObjectRef(item, lookup);
        opsLines.push(`- **${item.type}** (${ref}): ${item.details}`);
      }
    }
  }
  sections.push(opsLines.join("\n"));

  sections.push(formatMigrationScriptSection(migrationResult, migrationError));

  return {
    objectId: `migration:${timestampSlug}`,
    relativePath: `Migrations/${timestampSlug}-schema-diff.md`,
    title: `Schema Diff (${timestampSlug})`,
    frontmatter: {
      type: "relwave-migration",
      "relwave-db-id": dbId,
      engine: engineLabel,
      "managed-by": "RelWave",
      "diff-total": diffSummary.total,
      "has-destructive": diffSummary.destructive > 0,
    },
    generatedBody: sections.join("\n\n"),
  };
}
