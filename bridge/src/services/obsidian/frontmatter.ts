import { createHash } from "crypto";
import type { ObsidianFrontmatter, ObsidianFrontmatterValue } from "./types";

export const GENERATED_START = "<!-- RELWAVE:GENERATED:START -->";
export const GENERATED_END = "<!-- RELWAVE:GENERATED:END -->";

const DEFAULT_PERSONAL_NOTES =
  "Add business rules, ownership, or migration context here. RelWave never overwrites content outside the generated block.";

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/**
 * Compute SHA-256 hex digest with normalized LF line endings.
 */
export function sha256(content: string): string {
  return createHash("sha256").update(normalizeLineEndings(content), "utf8").digest("hex");
}

function formatYamlScalar(value: string | number | boolean): string {
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const str = String(value);
  const needsQuotes =
    str === "" ||
    str !== str.trim() ||
    /^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(str) ||
    /[:#[\]{}&*!|>'"%@`\n\r]/.test(str);

  if (!needsQuotes) {
    return str;
  }
  return `"${str.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

function serializeFrontmatterEntry(key: string, value: ObsidianFrontmatterValue): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return [`${key}: []`];
    }
    const lines = [`${key}:`];
    for (const item of value) {
      lines.push(`  - ${formatYamlScalar(item)}`);
    }
    return lines;
  }
  return [`${key}: ${formatYamlScalar(value)}`];
}

export function serializeFrontmatter(data: ObsidianFrontmatter): string {
  const lines: string[] = ["---"];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    lines.push(...serializeFrontmatterEntry(key, value));
  }
  lines.push("---");
  return lines.join("\n");
}

function parseYamlScalar(raw: string): ObsidianFrontmatterValue {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, (_match, ch: string) => {
      if (ch === "n") return "\n";
      if (ch === "r") return "\r";
      if (ch === "t") return "\t";
      if (ch === '"') return '"';
      if (ch === "\\") return "\\";
      return `\\${ch}`;
    });
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function splitInlineYamlArray(inner: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];

    if (quote === '"') {
      current += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        current += inner[++i];
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }

    if (quote === "'") {
      current += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        current += inner[++i];
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }

    if ((ch === '"' || ch === "'") && current.trim().length === 0) {
      quote = ch;
      current += ch;
    } else if (ch === ",") {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }

  parts.push(current);
  return parts;
}

function findUnquotedColonIndex(line: string): number {
  const first = line[0];
  if (first === '"' || first === "'") {
    let i = 1;
    while (i < line.length) {
      const ch = line[i];
      if (first === '"' && ch === "\\") {
        i += 2;
        continue;
      }
      if (first === "'" && ch === "'" && line[i + 1] === "'") {
        i += 2;
        continue;
      }
      if (ch === first) {
        i++;
        while (i < line.length && (line[i] === " " || line[i] === "\t")) {
          i++;
        }
        return line[i] === ":" ? i : -1;
      }
      i++;
    }
    return -1;
  }
  return line.indexOf(":");
}

function extractTopLevelYamlKey(line: string): { key: string; rest: string } | null {
  if (
    !line ||
    /^\s/.test(line) ||
    line.startsWith("#") ||
    line === "---" ||
    /^-(?:\s|$)/.test(line)
  ) {
    return null;
  }
  const colonIdx = findUnquotedColonIndex(line);
  if (colonIdx === -1) return null;
  const key = line.slice(0, colonIdx).trim();
  if (!key) return null;
  const rest = line.slice(colonIdx + 1).trim();
  return { key, rest };
}

interface FrontmatterBlock {
  key: string | null;
  lines: string[];
}

function splitFrontmatterBlocks(rawFrontmatter: string | null): FrontmatterBlock[] {
  if (!rawFrontmatter) return [];
  const lines = normalizeLineEndings(rawFrontmatter).split("\n");
  if (lines[0]?.trim() !== "---") return [];

  const blocks: FrontmatterBlock[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "---") break;

    const parsed = extractTopLevelYamlKey(line);
    if (parsed) {
      blocks.push({ key: parsed.key, lines: [line] });
    } else if (blocks.length > 0) {
      blocks[blocks.length - 1].lines.push(line);
    } else {
      blocks.push({ key: null, lines: [line] });
    }
  }
  return blocks;
}

function mergeFrontmatter(rawFrontmatter: string | null, owned: ObsidianFrontmatter): string {
  const blocks = splitFrontmatterBlocks(rawFrontmatter);
  if (blocks.length === 0) {
    return serializeFrontmatter(owned);
  }

  const ownedKeys = new Set(Object.keys(owned));
  const emitted = new Set<string>();
  const outLines: string[] = ["---"];

  for (const block of blocks) {
    if (block.key !== null && ownedKeys.has(block.key)) {
      const val = owned[block.key];
      if (val !== undefined) {
        outLines.push(...serializeFrontmatterEntry(block.key, val));
      }
      emitted.add(block.key);
    } else {
      outLines.push(...block.lines);
    }
  }

  for (const [key, val] of Object.entries(owned)) {
    if (val === undefined || emitted.has(key)) continue;
    outLines.push(...serializeFrontmatterEntry(key, val));
  }

  outLines.push("---");
  return outLines.join("\n");
}

/**
 * Parse a YAML frontmatter block (`---\n...\n---`) into a key-value map supporting
 * scalars, inline arrays (`[a, b]`), and multi-line YAML lists (`- item`).
 */
export function parseFrontmatterObject(rawFrontmatter: string | null): ObsidianFrontmatter {
  if (!rawFrontmatter) return {};
  const lines = normalizeLineEndings(rawFrontmatter).split("\n");
  if (lines[0]?.trim() !== "---") return {};

  const result: ObsidianFrontmatter = {};
  let currentListKey: string | null = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "---") break;
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentListKey) {
      const existing = result[currentListKey];
      const item = String(parseYamlScalar(listMatch[1]));
      if (Array.isArray(existing)) {
        existing.push(item);
      } else {
        result[currentListKey] = [item];
      }
      continue;
    }

    currentListKey = null;
    const kv = extractTopLevelYamlKey(line);
    if (!kv) continue;

    const { key, rest } = kv;

    if (rest === "") {
      result[key] = [];
      currentListKey = key;
    } else if (rest === "[]") {
      result[key] = [];
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      result[key] = inner
        ? splitInlineYamlArray(inner).map((part) => String(parseYamlScalar(part)))
        : [];
    } else {
      result[key] = parseYamlScalar(rest);
    }
  }

  return result;
}

export function parseFrontmatter(markdown: string): {
  rawFrontmatter: string | null;
  body: string;
} {
  const normalized = normalizeLineEndings(markdown);
  if (!normalized.startsWith("---\n")) {
    return { rawFrontmatter: null, body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    // Handle frontmatter at EOF without trailing newline
    if (normalized.endsWith("\n---")) {
      return {
        rawFrontmatter: normalized,
        body: "",
      };
    }
    return { rawFrontmatter: null, body: normalized };
  }
  const rawFrontmatter = normalized.slice(0, endIdx + 4);
  const body = normalized.slice(endIdx + 5);
  return { rawFrontmatter, body };
}

export interface BuildNoteContentOptions {
  frontmatter: ObsidianFrontmatter;
  title: string;
  generatedBody: string;
  personalNotes?: string;
}

export function buildNoteContent(options: BuildNoteContentOptions): {
  content: string;
  generatedHash: string;
} {
  const trimmedBody = normalizeLineEndings(options.generatedBody).trim();
  const generatedHash = sha256(trimmedBody);
  const fm = serializeFrontmatter(options.frontmatter);
  const notes = options.personalNotes?.trim() || DEFAULT_PERSONAL_NOTES;

  const content = [
    fm,
    "",
    `# ${options.title}`,
    "",
    GENERATED_START,
    trimmedBody,
    GENERATED_END,
    "",
    "## Personal Notes",
    "",
    notes,
    "",
  ].join("\n");

  return { content, generatedHash };
}

export interface SpliceGeneratedSectionOptions {
  existingContent: string;
  frontmatter: ObsidianFrontmatter;
  title: string;
  generatedBody: string;
  expectedHash?: string;
  overwriteConflicts?: boolean;
}

export interface SpliceGeneratedSectionResult {
  status: "unchanged" | "updated" | "conflict";
  content: string;
  generatedHash: string;
  reason?: string;
}

/**
 * Update frontmatter and the `RELWAVE:GENERATED` block in an existing note while preserving
 * all user-authored Markdown outside the markers. Flags a conflict if markers are missing/malformed
 * or if the generated block was edited outside RelWave (when `expectedHash` is provided).
 */
export function spliceGeneratedSection(
  options: SpliceGeneratedSectionOptions,
): SpliceGeneratedSectionResult {
  const normalizedExisting = normalizeLineEndings(options.existingContent);
  const newGenerated = normalizeLineEndings(options.generatedBody).trim();
  const newHash = sha256(newGenerated);
  const { rawFrontmatter, body: existingBody } = parseFrontmatter(normalizedExisting);
  const mergedFrontmatter = mergeFrontmatter(rawFrontmatter, options.frontmatter);

  const startIdx = normalizedExisting.indexOf(GENERATED_START);
  const endIdx = normalizedExisting.indexOf(GENERATED_END);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    if (!options.overwriteConflicts) {
      return {
        status: "conflict",
        content: options.existingContent,
        generatedHash: newHash,
        reason: "Missing or malformed RelWave generated markers",
      };
    }

    const trimmedExistingBody = existingBody.trim();
    const content = [
      mergedFrontmatter,
      "",
      `# ${options.title}`,
      "",
      GENERATED_START,
      newGenerated,
      GENERATED_END,
      ...(trimmedExistingBody
        ? ["", trimmedExistingBody]
        : ["", "## Personal Notes", "", DEFAULT_PERSONAL_NOTES]),
      "",
    ].join("\n");

    return {
      status: "updated",
      content,
      generatedHash: newHash,
    };
  }

  const currentGenerated = normalizedExisting
    .slice(startIdx + GENERATED_START.length, endIdx)
    .trim();
  const currentHash = sha256(currentGenerated);

  if (
    options.expectedHash &&
    currentHash !== options.expectedHash &&
    currentHash !== newHash &&
    !options.overwriteConflicts
  ) {
    return {
      status: "conflict",
      content: options.existingContent,
      generatedHash: newHash,
      reason: "Generated section was modified outside RelWave",
    };
  }

  const frontmatterChanged = rawFrontmatter !== mergedFrontmatter;

  if (currentHash === newHash && !frontmatterChanged) {
    return {
      status: "unchanged",
      content: options.existingContent,
      generatedHash: newHash,
    };
  }

  const bodyStartIdx = existingBody.indexOf(GENERATED_START);
  const bodyEndIdx = existingBody.indexOf(GENERATED_END);

  // Replace only between markers in `existingBody` so everything before and after markers is preserved verbatim.
  const beforeMarkers = existingBody.slice(0, bodyStartIdx);
  const afterMarkers = existingBody.slice(bodyEndIdx + GENERATED_END.length);

  const rebuiltBody = `${beforeMarkers}${GENERATED_START}\n${newGenerated}\n${GENERATED_END}${afterMarkers}`;
  const normalizedBody = rebuiltBody.startsWith("\n") ? rebuiltBody : `\n${rebuiltBody}`;
  const splicedContent = `${mergedFrontmatter}\n${normalizedBody}`;

  return {
    status: "updated",
    content: splicedContent.endsWith("\n") ? splicedContent : `${splicedContent}\n`,
    generatedHash: newHash,
  };
}
