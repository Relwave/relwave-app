import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  clearObsidianVault,
  loadObsidianSettings,
  saveObsidianSettings,
  type ObsidianSettings,
} from "@/features/obsidian/obsidianSettingsStore";

export default function ObsidianSettingsSection() {
  const [settings, setSettings] = useState<ObsidianSettings>(() => loadObsidianSettings());

  const handleChooseVault = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Select Obsidian Vault Folder",
      });
      if (typeof selected === "string" && selected.trim().length > 0) {
        const updated = saveObsidianSettings({ vaultPath: selected.trim() });
        setSettings(updated);
        toast.success("Obsidian vault connected.");
      }
    } catch {
      // User cancelled or dialog unavailable outside Tauri
    }
  };

  const handleDisconnectVault = () => {
    const updated = clearObsidianVault();
    setSettings(updated);
    toast.info("Obsidian vault disconnected.");
  };

  const handleRootFolderChange = (value: string) => {
    setSettings((prev) => ({ ...prev, rootFolder: value }));
  };

  const handleRootFolderBlur = () => {
    const updated = saveObsidianSettings({
      rootFolder: settings.rootFolder.trim() || "RelWave",
    });
    setSettings(updated);
  };

  const handleToggleViews = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeViews: checked });
    setSettings(updated);
  };

  const handleToggleIndexes = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeIndexes: checked });
    setSettings(updated);
  };

  const handleToggleQueries = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeQueries: checked });
    setSettings(updated);
  };

  const handleToggleDiagrams = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeDiagrams: checked });
    setSettings(updated);
  };

  const handleToggleMigrations = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeMigrations: checked });
    setSettings(updated);
  };

  const handleToggleDiagnostics = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeDiagnostics: checked });
    setSettings(updated);
  };

  const handleToggleAiDocs = (checked: boolean) => {
    const updated = saveObsidianSettings({ includeAiDocs: checked });
    setSettings(updated);
  };

  const hasVaultOrOverrides =
    settings.vaultPath.length > 0 || Object.keys(settings.dbVaultOverrides).length > 0;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div>
        <h3 className="text-sm font-semibold text-foreground tracking-tight">Obsidian</h3>
        <p className="text-metadata text-muted-foreground mt-1">
          Export database schemas, table documentation, and ER links into an existing Obsidian vault
          without overwriting your manual notes.
        </p>
      </div>

      <div className="space-y-6 bg-card border border-border rounded-lg p-5">
        {/* Vault Directory */}
        <div className="space-y-2">
          <Label className="text-ui font-medium">Vault Directory</Label>
          <p className="text-metadata text-muted-foreground">
            Choose the root folder of your Obsidian vault. Exports are written into a dedicated
            subfolder inside this vault.
          </p>
          <div className="flex items-center gap-2 pt-1">
            <Input
              readOnly
              value={settings.vaultPath}
              placeholder="No Obsidian vault selected"
              className="flex-1 font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleChooseVault()}
              className="gap-1.5 shrink-0"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Choose Vault
            </Button>
            {hasVaultOrOverrides && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleDisconnectVault}
                className="gap-1.5 shrink-0 text-muted-foreground hover:text-destructive"
              >
                <Unlink className="h-3.5 w-3.5" />
                Disconnect
              </Button>
            )}
          </div>
        </div>

        {/* Subfolder */}
        <div className="space-y-2 pt-4 border-t border-border">
          <Label htmlFor="obsidian-root-folder" className="text-ui font-medium">
            Vault Subfolder
          </Label>
          <p className="text-metadata text-muted-foreground">
            Notes for each database are organized under this folder inside your vault.
          </p>
          <Input
            id="obsidian-root-folder"
            value={settings.rootFolder}
            onChange={(e) => handleRootFolderChange(e.target.value)}
            onBlur={handleRootFolderBlur}
            placeholder="RelWave"
            className="max-w-xs"
          />
        </div>

        {/* Include Views */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-views" className="text-ui font-medium">
              Include Views
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Generate Markdown notes for database views alongside tables and collections.
            </p>
          </div>
          <Switch
            id="obsidian-include-views"
            checked={settings.includeViews}
            onCheckedChange={handleToggleViews}
            className="mt-1"
          />
        </div>

        {/* Include Indexes */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-indexes" className="text-ui font-medium">
              Include Indexes
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Include index definitions and column lists inside each table or collection note.
            </p>
          </div>
          <Switch
            id="obsidian-include-indexes"
            checked={settings.includeIndexes}
            onCheckedChange={handleToggleIndexes}
            className="mt-1"
          />
        </div>

        {/* Include Saved Queries */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-queries" className="text-ui font-medium">
              Include saved queries
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Export saved project SQL and MongoDB queries as Markdown notes with wikilinks to
              referenced tables.
            </p>
          </div>
          <Switch
            id="obsidian-include-queries"
            checked={settings.includeQueries}
            onCheckedChange={handleToggleQueries}
            className="mt-1"
          />
        </div>

        {/* Include ER Diagrams */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-diagrams" className="text-ui font-medium">
              Include ER diagrams (Mermaid + Canvas)
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Generate Mermaid ER diagrams and native Obsidian .canvas boards from your schema and
              saved diagram layout.
            </p>
          </div>
          <Switch
            id="obsidian-include-diagrams"
            checked={settings.includeDiagrams}
            onCheckedChange={handleToggleDiagrams}
            className="mt-1"
          />
        </div>

        {/* Include Schema-Diff Runbooks */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-migrations" className="text-ui font-medium">
              Include schema-diff runbooks
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Generate timestamped migration and schema-diff runbook notes whenever schema changes
              are detected since the previous export.
            </p>
          </div>
          <Switch
            id="obsidian-include-migrations"
            checked={settings.includeMigrations}
            onCheckedChange={handleToggleMigrations}
            className="mt-1"
          />
        </div>

        {/* Include Index Health Report */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-diagnostics" className="text-ui font-medium">
              Include Index Health report
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Generate a Diagnostics/index-health.md report highlighting unused and duplicate
              indexes with links back to your tables and collections.
            </p>
          </div>
          <Switch
            id="obsidian-include-diagnostics"
            checked={settings.includeDiagnostics}
            onCheckedChange={handleToggleDiagnostics}
            className="mt-1"
          />
        </div>

        {/* Include AI Schema Summary */}
        <div className="flex items-start justify-between gap-4 pt-4 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="obsidian-include-ai-docs" className="text-ui font-medium">
              Include AI schema summary
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Use your configured AI provider to generate an optional schema overview note
              (Diagnostics/ai-schema-summary.md) from metadata only.
            </p>
          </div>
          <Switch
            id="obsidian-include-ai-docs"
            checked={settings.includeAiDocs}
            onCheckedChange={handleToggleAiDocs}
            className="mt-1"
          />
        </div>
      </div>
    </div>
  );
}
