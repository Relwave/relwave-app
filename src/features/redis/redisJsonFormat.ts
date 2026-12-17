/**
 * Pretty-print a valid JSON string without parsing numbers into IEEE-754 floats,
 * preserving large integers (e.g. > Number.MAX_SAFE_INTEGER) and exact numeric tokens.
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
  let depth = 0;
  const indent = (d: number) => " ".repeat(d * indentSize);

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    const next = tokens[t + 1];

    if (tok === "{" && next === "}") {
      out.push("{}");
      t++;
      continue;
    }
    if (tok === "[" && next === "]") {
      out.push("[]");
      t++;
      continue;
    }

    if (tok === "{" || tok === "[") {
      depth++;
      out.push(tok, "\n", indent(depth));
    } else if (tok === "}" || tok === "]") {
      depth = Math.max(0, depth - 1);
      out.push("\n", indent(depth), tok);
    } else if (tok === ":") {
      out.push(": ");
    } else if (tok === ",") {
      out.push(",\n", indent(depth));
    } else {
      out.push(tok);
    }
  }

  return out.join("");
}
