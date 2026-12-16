import type { CanonicalDialect } from "../../types/schemaDiff";
import type { SavedQuery } from "../projectStore";
import { sha256 } from "./frontmatter";
import { getEngineLabel } from "./markdownGenerator";
import { sanitizeFileSegment } from "./pathGuard";
import type { ObsidianGeneratedNote, ObsidianManifest } from "./types";

export type KnownObsidianObjects =
  | readonly string[]
  | ReadonlySet<string>
  | ReadonlyMap<string, string>;

interface KnownObjectLookup {
  exact: Map<string, string>;
  unqualified: Map<string, string[]>;
}

export function buildKnownObjectLookup(knownObjects: KnownObsidianObjects): KnownObjectLookup {
  const exact = new Map<string, string>();
  const unqualified = new Map<string, string[]>();

  const register = (rawKey: string, stem: string) => {
    const key = rawKey.trim().toLowerCase();
    if (!key) return;
    exact.set(key, stem);

    const dotIdx = key.lastIndexOf(".");
    const bare = dotIdx >= 0 ? key.slice(dotIdx + 1) : key;
    if (bare) {
      const list = unqualified.get(bare) ?? [];
      if (!list.includes(stem)) {
        list.push(stem);
        unqualified.set(bare, list);
      }
    }
  };

  if (Array.isArray(knownObjects) || knownObjects instanceof Set) {
    for (const name of knownObjects) {
      register(name, sanitizeFileSegment(name));
    }
  } else {
    for (const [key, stem] of (knownObjects as ReadonlyMap<string, string>).entries()) {
      register(key, stem);
    }
  }

  return { exact, unqualified };
}

export function resolveKnownCandidate(candidate: string, lookup: KnownObjectLookup): string[] {
  const cleaned = candidate.trim().toLowerCase();
  if (!cleaned) return [];

  const exactMatch = lookup.exact.get(cleaned);
  if (exactMatch) {
    return [exactMatch];
  }

  const dotIdx = cleaned.lastIndexOf(".");
  const bare = dotIdx >= 0 ? cleaned.slice(dotIdx + 1) : cleaned;
  return lookup.unqualified.get(bare) ?? [];
}

function stripIdentifierQuotes(raw: string): string {
  return raw
    .split(".")
    .map((part) => part.trim().replace(/^[`"\[]+|[`"\]]+$/g, ""))
    .filter(Boolean)
    .join(".");
}

function extractSqlReferencedStems(sql: string, lookup: KnownObjectLookup): string[] {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, " ")
    .replace(/'(?:''|[^'])*'/g, " '' ");

  const matched = new Set<string>();
  const keywordPattern =
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|TRUNCATE)\b\s+([A-Za-z0-9_."`\[\]-]+(?:\s*,\s*[A-Za-z0-9_."`\[\]-]+)*)/gi;

  let match: RegExpExecArray | null;
  while ((match = keywordPattern.exec(stripped)) !== null) {
    const clause = match[1];
    for (const segment of clause.split(",")) {
      const token = segment.trim().split(/\s+/)[0];
      if (!token || token.startsWith("(")) continue;
      const normalized = stripIdentifierQuotes(token);
      for (const stem of resolveKnownCandidate(normalized, lookup)) {
        matched.add(stem);
      }
    }
  }

  return Array.from(matched).sort((a, b) => a.localeCompare(b));
}

function extractMongoReferencedStems(script: string, lookup: KnownObjectLookup): string[] {
  const matched = new Set<string>();

  const getColPattern = /\bdb\.getCollection\s*\(\s*["']([^"']+)["']\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = getColPattern.exec(script)) !== null) {
    for (const stem of resolveKnownCandidate(match[1], lookup)) {
      matched.add(stem);
    }
  }

  const stripped = script
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\r\n]*/g, " ")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, " ");

  const dbPropPattern = /\bdb\.([A-Za-z0-9_$-]+)/g;
  while ((match = dbPropPattern.exec(stripped)) !== null) {
    const prop = match[1];
    if (prop === "getCollection") continue;
    for (const stem of resolveKnownCandidate(prop, lookup)) {
      matched.add(stem);
    }
  }

  return Array.from(matched).sort((a, b) => a.localeCompare(b));
}

function allocateQueryPath(
  query: SavedQuery,
  usedPathsLower: Set<string>,
): string {
  const baseSlug = sanitizeFileSegment(query.name || "query");
  const primaryPath = `Queries/${baseSlug}.md`;
  if (!usedPathsLower.has(primaryPath.toLowerCase())) {
    usedPathsLower.add(primaryPath.toLowerCase());
    return primaryPath;
  }

  const shortIdHash = sha256(query.id).slice(0, 6);
  let candidate = `Queries/${baseSlug}-${shortIdHash}.md`;
  let counter = 2;
  while (usedPathsLower.has(candidate.toLowerCase())) {
    candidate = `Queries/${baseSlug}-${shortIdHash}-${counter}.md`;
    counter++;
  }
  usedPathsLower.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Pure Markdown generator converting saved project queries into Obsidian notes
 * under `Queries/<slug>.md`, linking referenced tables/collections via `[[wikilinks]]`.
 * Reuses existing manifest paths by `query:<id>` and disambiguates collisions with a
 * deterministic `query.id` hash suffix so deleting an earlier query never shifts another's path.
 */
export function generateQueryNotes(
  dbId: string,
  dbName: string,
  dialect: CanonicalDialect,
  queries: SavedQuery[],
  knownObjects: KnownObsidianObjects,
  existingManifest?: ObsidianManifest | null,
): ObsidianGeneratedNote[] {
  if (queries.length === 0) return [];

  const lookup = buildKnownObjectLookup(knownObjects);
  const engineLabel = getEngineLabel(dialect);
  const lang = dialect === "mongodb" ? "javascript" : "sql";

  const manifestPathByObjectId = new Map<string, string>();
  if (existingManifest?.entries) {
    for (const entry of Object.values(existingManifest.entries)) {
      if (entry.objectId.startsWith("query:") && entry.relativePath) {
        manifestPathByObjectId.set(entry.objectId, entry.relativePath);
      }
    }
  }

  const usedPathsLower = new Set<string>();
  const assignedPathById = new Map<string, string>();

  // Reserve existing manifest paths first so new queries never steal an established path.
  for (const query of queries) {
    const existingPath = manifestPathByObjectId.get(`query:${query.id}`);
    if (existingPath && !usedPathsLower.has(existingPath.toLowerCase())) {
      usedPathsLower.add(existingPath.toLowerCase());
      assignedPathById.set(query.id, existingPath);
    }
  }

  for (const query of queries) {
    if (!assignedPathById.has(query.id)) {
      assignedPathById.set(query.id, allocateQueryPath(query, usedPathsLower));
    }
  }

  const notes: ObsidianGeneratedNote[] = [];

  for (const query of queries) {
    const relativePath = assignedPathById.get(query.id)!;
    const baseSlug = sanitizeFileSegment(query.name || "query");
    const title = query.name?.trim() || baseSlug;
    const code = query.sql?.trim() || (dialect === "mongodb" ? "// Empty query" : "-- Empty query");

    const referencedStems =
      dialect === "mongodb"
        ? extractMongoReferencedStems(query.sql || "", lookup)
        : extractSqlReferencedStems(query.sql || "", lookup);

    const sections: string[] = [];
    if (query.description?.trim()) {
      sections.push(`## Description\n\n${query.description.trim()}`);
    }

    sections.push(`## Query\n\n\`\`\`${lang}\n${code}\n\`\`\``);

    if (referencedStems.length > 0) {
      sections.push(
        `## Referenced Objects\n\n${referencedStems.map((stem) => `- [[${stem}]]`).join("\n")}`,
      );
    }

    notes.push({
      objectId: `query:${query.id}`,
      relativePath,
      title,
      frontmatter: {
        type: "relwave-query",
        "relwave-db-id": dbId,
        "relwave-query-id": query.id,
        database: dbName,
        engine: engineLabel,
        "managed-by": "RelWave",
      },
      generatedBody: sections.join("\n\n"),
    });
  }

  return notes;
}
