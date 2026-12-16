import type { IndexHealthReport } from "../../types/performance";
import type { CanonicalDialect } from "../../types/schemaDiff";
import { getEngineLabel } from "./markdownGenerator";
import {
  buildKnownObjectLookup,
  resolveKnownCandidate,
  type KnownObsidianObjects,
} from "./queryExporter";
import type { ObsidianGeneratedNote } from "./types";

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function normalizeEngineLabel(dialect: string): string {
  const normalized = dialect === "postgres" ? "postgresql" : dialect;
  return getEngineLabel(normalized as CanonicalDialect);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  if (idx === 0) return `${bytes} B`;
  const value = bytes / Math.pow(1024, idx);
  return `${value.toFixed(2)} ${units[idx]}`;
}

function resolveObjectLink(
  schema: string | undefined,
  tableOrCollection: string,
  lookup: ReturnType<typeof buildKnownObjectLookup>,
): string {
  const qualified = schema ? `${schema}.${tableOrCollection}` : tableOrCollection;
  const stems = resolveKnownCandidate(qualified, lookup);
  if (stems.length > 0) {
    return `[[${stems[0]}]]`;
  }
  if (schema) {
    const bareStems = resolveKnownCandidate(tableOrCollection, lookup);
    if (bareStems.length > 0) {
      return `[[${bareStems[0]}]]`;
    }
  }
  return `\`${qualified}\``;
}

/**
 * Pure Markdown generator producing an Index Health Audit note
 * under `Diagnostics/index-health.md` with `[[wikilinks]]` to known tables/collections.
 */
export function generateIndexHealthNote(
  dbId: string,
  dbName: string,
  report: IndexHealthReport,
  knownObjects: KnownObsidianObjects,
  timestamp: string,
): ObsidianGeneratedNote {
  const engineLabel = normalizeEngineLabel(report.dialect);
  const lookup = buildKnownObjectLookup(knownObjects);
  const { total, unusedCount, duplicateCount, totalSizeBytes } = report.summary;

  const sections: string[] = [
    [
      `- **Database:** ${dbName}`,
      `- **Engine:** ${engineLabel}`,
      `- **Generated:** ${timestamp}`,
    ].join("\n"),
    [
      "## Summary",
      "",
      "| Metric | Value |",
      "|---|---|",
      `| Total Indexes | ${total} |`,
      `| Unused Indexes | ${unusedCount} |`,
      `| Duplicate / Redundant Indexes | ${duplicateCount} |`,
      `| Total Index Size | ${formatBytes(totalSizeBytes)} (${totalSizeBytes} bytes) |`,
    ].join("\n"),
  ];

  const unusedLines: string[] = ["## Unused Indexes", ""];
  if (report.unusedIndexes.length === 0) {
    unusedLines.push("_No unused indexes detected._");
  } else {
    unusedLines.push(
      "| Table / Collection | Index | Columns | Scans | Size |",
      "|---|---|---|---|---|",
    );
    for (const idx of report.unusedIndexes) {
      const targetRef = resolveObjectLink(idx.schema, idx.tableOrCollection, lookup);
      const cols = idx.columns.length > 0 ? idx.columns.join(", ") : "—";
      const scansText = idx.scans !== null ? String(idx.scans) : "—";
      const sizeText = idx.sizeBytes !== null ? formatBytes(idx.sizeBytes) : "—";
      unusedLines.push(
        `| ${targetRef} | \`${escapeTableCell(idx.indexName)}\` | ${escapeTableCell(cols)} | ${scansText} | ${sizeText} |`,
      );
    }
  }
  sections.push(unusedLines.join("\n"));

  const dupLines: string[] = ["## Duplicate / Redundant Indexes", ""];
  if (report.duplicateIndexes.length === 0) {
    dupLines.push("_No duplicate or redundant indexes detected._");
  } else {
    dupLines.push(
      "| Table / Collection | Index | Redundant With | Reason |",
      "|---|---|---|---|",
    );
    for (const pair of report.duplicateIndexes) {
      const targetRef = resolveObjectLink(pair.schema, pair.tableOrCollection, lookup);
      dupLines.push(
        `| ${targetRef} | \`${escapeTableCell(pair.indexName)}\` | \`${escapeTableCell(pair.redundantWith)}\` | ${escapeTableCell(pair.reason)} |`,
      );
    }
  }
  sections.push(dupLines.join("\n"));

  return {
    objectId: "diagnostics:index-health",
    relativePath: "Diagnostics/index-health.md",
    title: "Index Health",
    frontmatter: {
      type: "relwave-diagnostics",
      "relwave-db-id": dbId,
      engine: engineLabel,
      "managed-by": "RelWave",
      "unused-count": unusedCount,
      "duplicate-count": duplicateCount,
    },
    generatedBody: sections.join("\n\n"),
  };
}
