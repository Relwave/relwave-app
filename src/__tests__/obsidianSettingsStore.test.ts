import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildObsidianOpenUri,
  clearObsidianVault,
  DEFAULT_OBSIDIAN_SETTINGS,
  loadObsidianSettings,
  OBSIDIAN_SETTINGS_KEY,
  resolveVaultForDatabase,
  saveObsidianSettings,
  setDatabaseVaultOverride,
} from "../features/obsidian/obsidianSettingsStore";

function createMockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("obsidianSettingsStore", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMockStorage(),
      configurable: true,
      writable: true,
    });
  });

  it("returns default settings when storage is empty or malformed", () => {
    const defaults = loadObsidianSettings();
    assert.deepEqual(defaults, DEFAULT_OBSIDIAN_SETTINGS);
    assert.equal(defaults.includeDiagnostics, false);
    assert.equal(defaults.includeAiDocs, false);

    globalThis.localStorage.setItem(OBSIDIAN_SETTINGS_KEY, "{invalid-json");
    assert.deepEqual(loadObsidianSettings(), DEFAULT_OBSIDIAN_SETTINGS);
  });

  it("persists partial updates and normalizes rootFolder", () => {
    const saved = saveObsidianSettings({
      vaultPath: "  /Users/dev/Notes  ",
      rootFolder: "  DatabaseDocs  ",
      includeViews: false,
      includeQueries: false,
      includeMigrations: false,
      includeDiagnostics: true,
      includeAiDocs: true,
    });

    assert.equal(saved.vaultPath, "/Users/dev/Notes");
    assert.equal(saved.rootFolder, "DatabaseDocs");
    assert.equal(saved.includeViews, false);
    assert.equal(saved.includeIndexes, true);
    assert.equal(saved.includeQueries, false);
    assert.equal(saved.includeDiagrams, true);
    assert.equal(saved.includeMigrations, false);
    assert.equal(saved.includeDiagnostics, true);
    assert.equal(saved.includeAiDocs, true);

    const reloaded = loadObsidianSettings();
    assert.deepEqual(reloaded, saved);
  });

  it("resolves per-database vault overrides with fallback to global vault", () => {
    saveObsidianSettings({ vaultPath: "/vault/global" });
    assert.equal(resolveVaultForDatabase("db-1"), "/vault/global");

    setDatabaseVaultOverride("db-1", "/vault/db1-override");
    assert.equal(resolveVaultForDatabase("db-1"), "/vault/db1-override");
    assert.equal(resolveVaultForDatabase("db-2"), "/vault/global");

    setDatabaseVaultOverride("db-1", null);
    assert.equal(resolveVaultForDatabase("db-1"), "/vault/global");
  });

  it("clears global vault and overrides on disconnect while preserving preferences", () => {
    saveObsidianSettings({
      vaultPath: "/vault/global",
      rootFolder: "CustomFolder",
      includeViews: false,
      includeIndexes: false,
      includeQueries: false,
      includeDiagrams: false,
      includeMigrations: false,
      includeDiagnostics: true,
      includeAiDocs: true,
    });
    setDatabaseVaultOverride("db-1", "/vault/db1");

    const cleared = clearObsidianVault();
    assert.equal(cleared.vaultPath, "");
    assert.deepEqual(cleared.dbVaultOverrides, {});
    assert.equal(cleared.rootFolder, "CustomFolder");
    assert.equal(cleared.includeViews, false);
    assert.equal(cleared.includeIndexes, false);
    assert.equal(cleared.includeQueries, false);
    assert.equal(cleared.includeDiagrams, false);
    assert.equal(cleared.includeMigrations, false);
    assert.equal(cleared.includeDiagnostics, true);
    assert.equal(cleared.includeAiDocs, true);
    assert.equal(resolveVaultForDatabase("db-1"), "");
  });

  it("builds properly encoded obsidian://open URIs", () => {
    assert.equal(
      buildObsidianOpenUri("C:\\Users\\Alice\\My Vault\\RelWave\\prod\\Overview.md"),
      "obsidian://open?path=C%3A%5CUsers%5CAlice%5CMy%20Vault%5CRelWave%5Cprod%5COverview.md",
    );
    assert.equal(
      buildObsidianOpenUri("/Users/alice/Vault/RelWave/prod/Tables/public.orders.md"),
      "obsidian://open?path=%2FUsers%2Falice%2FVault%2FRelWave%2Fprod%2FTables%2Fpublic.orders.md",
    );
  });
});
