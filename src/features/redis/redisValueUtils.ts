export interface HashEntry {
  field: string;
  value: string;
}

export interface ZSetEntry {
  member: string;
  score: number;
}

export interface StreamEntry {
  id: string;
  fields: Record<string, unknown>;
}

export function normalizeHashValue(value: unknown): HashEntry[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (Array.isArray(item) && item.length >= 2) {
          return { field: String(item[0]), value: String(item[1]) };
        }
        if (item && typeof item === "object" && "field" in item && "value" in item) {
          const rec = item as { field: unknown; value: unknown };
          return { field: String(rec.field), value: String(rec.value) };
        }
        return null;
      })
      .filter((entry): entry is HashEntry => entry !== null);
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).map(([field, val]) => ({
      field,
      value: val === null || val === undefined ? "" : String(val),
    }));
  }
  return [];
}

export function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (item === null || item === undefined ? "" : String(item)));
}

export function normalizeZSetValue(value: unknown): ZSetEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: ZSetEntry[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as { member?: unknown; value?: unknown; score?: unknown };
      const member = rec.member ?? rec.value;
      if (member !== undefined) {
        entries.push({ member: String(member), score: Number(rec.score ?? 0) });
      }
    } else if (Array.isArray(item) && item.length >= 2) {
      entries.push({ member: String(item[0]), score: Number(item[1]) });
    } else if (typeof item === "string" && i + 1 < value.length) {
      entries.push({ member: item, score: Number(value[i + 1]) });
      i++;
    }
  }
  return entries;
}

export function normalizeStreamValue(value: unknown): StreamEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as { id?: unknown; fields?: unknown };
        return {
          id: String(rec.id ?? ""),
          fields:
            rec.fields && typeof rec.fields === "object"
              ? (rec.fields as Record<string, unknown>)
              : {},
        };
      }
      if (Array.isArray(item) && item.length >= 2) {
        const rawFields = item[1];
        const fields: Record<string, unknown> = {};
        if (Array.isArray(rawFields)) {
          for (let i = 0; i < rawFields.length; i += 2) {
            fields[String(rawFields[i])] = rawFields[i + 1];
          }
        } else if (rawFields && typeof rawFields === "object") {
          Object.assign(fields, rawFields);
        }
        return { id: String(item[0]), fields };
      }
      return null;
    })
    .filter((entry): entry is StreamEntry => entry !== null);
}

export function unwrapListValue(value: unknown): { items: string[]; totalLength: number } {
  if (Array.isArray(value)) {
    const items = normalizeStringArray(value);
    return { items, totalLength: items.length };
  }
  if (value && typeof value === "object" && "items" in value) {
    const rec = value as { items?: unknown; totalLength?: unknown };
    const items = normalizeStringArray(rec.items);
    const totalLength = typeof rec.totalLength === "number" ? rec.totalLength : items.length;
    return { items, totalLength };
  }
  return { items: [], totalLength: 0 };
}

export function unwrapZSetValue(value: unknown): { entries: ZSetEntry[]; totalLength: number } {
  if (Array.isArray(value)) {
    const entries = normalizeZSetValue(value);
    return { entries, totalLength: entries.length };
  }
  if (value && typeof value === "object" && "members" in value) {
    const rec = value as { members?: unknown; totalLength?: unknown };
    const entries = normalizeZSetValue(rec.members);
    const totalLength = typeof rec.totalLength === "number" ? rec.totalLength : entries.length;
    return { entries, totalLength };
  }
  return { entries: [], totalLength: 0 };
}

export function unwrapStreamValue(value: unknown): {
  entries: StreamEntry[];
  totalLength: number;
} {
  if (Array.isArray(value)) {
    const entries = normalizeStreamValue(value);
    return { entries, totalLength: entries.length };
  }
  if (value && typeof value === "object" && "entries" in value) {
    const rec = value as { entries?: unknown; totalLength?: unknown };
    const entries = normalizeStreamValue(rec.entries);
    const totalLength = typeof rec.totalLength === "number" ? rec.totalLength : entries.length;
    return { entries, totalLength };
  }
  return { entries: [], totalLength: 0 };
}
