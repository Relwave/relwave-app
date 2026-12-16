import { openUrl } from "@tauri-apps/plugin-opener";

export const OBSIDIAN_SETTINGS_KEY = "relwave:obsidian:settings";

export interface ObsidianSettings {
  vaultPath: string;
  rootFolder: string;
  includeViews: boolean;
  includeIndexes: boolean;
  includeQueries: boolean;
  includeDiagrams: boolean;
  includeMigrations: boolean;
  includeDiagnostics: boolean;
  includeAiDocs: boolean;
  dbVaultOverrides: Record<string, string>;
}

export const DEFAULT_OBSIDIAN_SETTINGS: ObsidianSettings = {
  vaultPath: "",
  rootFolder: "RelWave",
  includeViews: true,
  includeIndexes: true,
  includeQueries: true,
  includeDiagrams: true,
  includeMigrations: true,
  includeDiagnostics: false,
  includeAiDocs: false,
  dbVaultOverrides: {},
};

function getStorage(): Storage | null {
  if (
    typeof globalThis !== "undefined" &&
    "localStorage" in globalThis &&
    globalThis.localStorage
  ) {
    return globalThis.localStorage;
  }
  return null;
}

function sanitizeOverrides(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value.trim().length > 0) {
      result[key] = value.trim();
    }
  }
  return result;
}

function normalizeSettings(raw: Partial<ObsidianSettings> | null | undefined): ObsidianSettings {
  const rootFolder =
    typeof raw?.rootFolder === "string" && raw.rootFolder.trim().length > 0
      ? raw.rootFolder.trim()
      : DEFAULT_OBSIDIAN_SETTINGS.rootFolder;

  return {
    vaultPath: typeof raw?.vaultPath === "string" ? raw.vaultPath.trim() : "",
    rootFolder,
    includeViews:
      typeof raw?.includeViews === "boolean"
        ? raw.includeViews
        : DEFAULT_OBSIDIAN_SETTINGS.includeViews,
    includeIndexes:
      typeof raw?.includeIndexes === "boolean"
        ? raw.includeIndexes
        : DEFAULT_OBSIDIAN_SETTINGS.includeIndexes,
    includeQueries:
      typeof raw?.includeQueries === "boolean"
        ? raw.includeQueries
        : DEFAULT_OBSIDIAN_SETTINGS.includeQueries,
    includeDiagrams:
      typeof raw?.includeDiagrams === "boolean"
        ? raw.includeDiagrams
        : DEFAULT_OBSIDIAN_SETTINGS.includeDiagrams,
    includeMigrations:
      typeof raw?.includeMigrations === "boolean"
        ? raw.includeMigrations
        : DEFAULT_OBSIDIAN_SETTINGS.includeMigrations,
    includeDiagnostics:
      typeof raw?.includeDiagnostics === "boolean"
        ? raw.includeDiagnostics
        : DEFAULT_OBSIDIAN_SETTINGS.includeDiagnostics,
    includeAiDocs:
      typeof raw?.includeAiDocs === "boolean"
        ? raw.includeAiDocs
        : DEFAULT_OBSIDIAN_SETTINGS.includeAiDocs,
    dbVaultOverrides: sanitizeOverrides(raw?.dbVaultOverrides),
  };
}

function persistSettings(settings: ObsidianSettings): ObsidianSettings {
  const normalized = normalizeSettings(settings);
  const storage = getStorage();
  if (storage) {
    storage.setItem(OBSIDIAN_SETTINGS_KEY, JSON.stringify(normalized));
  }
  return normalized;
}

/**
 * Load persisted Obsidian export settings from localStorage.
 */
export function loadObsidianSettings(): ObsidianSettings {
  const storage = getStorage();
  if (!storage) {
    return { ...DEFAULT_OBSIDIAN_SETTINGS, dbVaultOverrides: {} };
  }

  try {
    const raw = storage.getItem(OBSIDIAN_SETTINGS_KEY);
    if (!raw) {
      return { ...DEFAULT_OBSIDIAN_SETTINGS, dbVaultOverrides: {} };
    }
    const parsed = JSON.parse(raw) as Partial<ObsidianSettings>;
    return normalizeSettings(parsed);
  } catch {
    return { ...DEFAULT_OBSIDIAN_SETTINGS, dbVaultOverrides: {} };
  }
}

/**
 * Merge and persist partial Obsidian settings updates.
 */
export function saveObsidianSettings(partial: Partial<ObsidianSettings>): ObsidianSettings {
  const current = loadObsidianSettings();
  return persistSettings({
    ...current,
    ...partial,
    dbVaultOverrides:
      partial.dbVaultOverrides !== undefined
        ? sanitizeOverrides(partial.dbVaultOverrides)
        : current.dbVaultOverrides,
  });
}

/**
 * Resolve the effective Obsidian vault path for a specific database,
 * preferring a per-database override over the global vault path.
 */
export function resolveVaultForDatabase(dbId: string): string {
  const settings = loadObsidianSettings();
  const override = dbId ? settings.dbVaultOverrides[dbId] : undefined;
  return (override && override.trim()) || settings.vaultPath;
}

/**
 * Set or clear a per-database Obsidian vault path override.
 */
export function setDatabaseVaultOverride(dbId: string, vaultPath: string | null): ObsidianSettings {
  const current = loadObsidianSettings();
  const nextOverrides = { ...current.dbVaultOverrides };
  if (!vaultPath || vaultPath.trim().length === 0) {
    delete nextOverrides[dbId];
  } else {
    nextOverrides[dbId] = vaultPath.trim();
  }
  return persistSettings({
    ...current,
    dbVaultOverrides: nextOverrides,
  });
}

/**
 * Disconnect the configured global vault and clear per-database overrides
 * while preserving export preferences.
 */
export function clearObsidianVault(): ObsidianSettings {
  const current = loadObsidianSettings();
  return persistSettings({
    ...current,
    vaultPath: "",
    dbVaultOverrides: {},
  });
}

/**
 * Build an `obsidian://open?path=...` URI for opening a note by absolute file path.
 */
export function buildObsidianOpenUri(filePath: string): string {
  return `obsidian://open?path=${encodeURIComponent(filePath)}`;
}

/**
 * Open an exported Markdown note directly in Obsidian via the system URI handler.
 */
export async function openNoteInObsidian(filePath: string): Promise<void> {
  await openUrl(buildObsidianOpenUri(filePath));
}
