import type { CanonicalDialect } from "../../types/schemaDiff";
import type { SavedQuery } from "../projectStore";
import { getEngineLabel } from "./markdownGenerator";
import { sanitizeFileSegment } from "./pathGuard";
import type { ObsidianGeneratedNote } from "./types";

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

function allocateUniqueSlug(name: string, usedLower: Set<string>): string {
  const baseSlug = sanitizeFileSegment(name || "query");
  if (!usedLower.has(baseSlug.toLowerCase())) {
    usedLower.add(baseSlug.toLowerCase());
    return baseSlug;
  }

  let counter = 2;
  while (usedLower.has(`${baseSlug}-${counter}`.toLowerCase())) {
    counter++;
  }
  const uniqueSlug = `${baseSlug}-${counter}`;
  usedLower.add(uniqueSlug.toLowerCase());
  return uniqueSlug;
}

/**
 * Pure Markdown generator converting saved project queries into Obsidian notes
 * under `Queries/<slug>.md`, linking referenced tables/collections via `[[wikilinks]]`.
 */
export function generateQueryNotes(
  dbId: string,
  dbName: string,
  dialect: CanonicalDialect,
  queries: SavedQuery[],
  knownObjects: KnownObsidianObjects,
): ObsidianGeneratedNote[] {
  if (queries.length === 0) return [];

  const lookup = buildKnownObjectLookup(knownObjects);
  const engineLabel = getEngineLabel(dialect);
  const lang = dialect === "mongodb" ? "javascript" : "sql";
  const usedSlugs = new Set<string>();
  const notes: ObsidianGeneratedNote[] = [];

  for (const query of queries) {
    const slug = allocateUniqueSlug(query.name, usedSlugs);
    const title = query.name?.trim() || slug;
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
      relativePath: `Queries/${slug}.md`,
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
