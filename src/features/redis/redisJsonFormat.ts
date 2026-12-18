const MAX_INDENT_DEPTH = 32;
const MAX_FORMATTED_OUTPUT_CHARS = 512_000;

/**
 * Pretty-print a valid JSON string without parsing numbers into IEEE-754 floats,
 * preserving large integers (e.g. > Number.MAX_SAFE_INTEGER) and exact numeric tokens.
 * Bounds indentation depth and total formatted output size to avoid excessive memory allocation.
 * Throws if `raw` is not valid JSON.
 */
export function formatJsonLossless(raw: string, indentSize = 2): string {
  JSON.parse(raw);

  const tokens: string[] = [];
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i];

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }

    if (ch === "{" || ch === "}" || ch === "[" || ch === "]" || ch === ":" || ch === ",") {
      tokens.push(ch);
      i++;
      continue;
    }

    if (ch === '"') {
      let end = i + 1;
      while (end < len) {
        if (raw[end] === "\\") {
          end += 2;
        } else if (raw[end] === '"') {
          end++;
          break;
        } else {
          end++;
        }
      }
      tokens.push(raw.slice(i, end));
      i = end;
      continue;
    }

    let end = i + 1;
    while (
      end < len &&
      raw[end] !== " " &&
      raw[end] !== "\t" &&
      raw[end] !== "\n" &&
      raw[end] !== "\r" &&
      raw[end] !== "," &&
      raw[end] !== "}" &&
      raw[end] !== "]" &&
      raw[end] !== ":"
    ) {
      end++;
    }
    tokens.push(raw.slice(i, end));
    i = end;
  }

  const out: string[] = [];
  let totalChars = 0;
  let depth = 0;
  const indent = (d: number) => " ".repeat(Math.min(d, MAX_INDENT_DEPTH) * indentSize);

  const append = (...parts: string[]): boolean => {
    for (const part of parts) {
      totalChars += part.length;
      if (totalChars > MAX_FORMATTED_OUTPUT_CHARS) {
        return false;
      }
      out.push(part);
    }
    return true;
  };

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    const next = tokens[t + 1];

    if (tok === "{" && next === "}") {
      if (!append("{}")) return raw;
      t++;
      continue;
    }
    if (tok === "[" && next === "]") {
      if (!append("[]")) return raw;
      t++;
      continue;
    }

    if (tok === "{" || tok === "[") {
      depth++;
      if (!append(tok, "\n", indent(depth))) return raw;
    } else if (tok === "}" || tok === "]") {
      depth = Math.max(0, depth - 1);
      if (!append("\n", indent(depth), tok)) return raw;
    } else if (tok === ":") {
      if (!append(": ")) return raw;
    } else if (tok === ",") {
      if (!append(",\n", indent(depth))) return raw;
    } else {
      if (!append(tok)) return raw;
    }
  }

  return out.join("");
}
