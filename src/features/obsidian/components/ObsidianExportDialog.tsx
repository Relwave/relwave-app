import { useCallback, useEffect, useMemo, useState } from "react";
import { open as openDirectoryDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  GitCompareArrows,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { ObsidianIcon } from "@/features/obsidian/components/ObsidianIcon";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  loadObsidianSettings,
  openNoteInObsidian,
  resolveVaultForDatabase,
  saveObsidianSettings,
  setDatabaseVaultOverride,
} from "@/features/obsidian/obsidianSettingsStore";
import {
  previewObsidianExport,
  runObsidianExport,
  type ObsidianExportResult,
  type ObsidianFileAction,
  type ObsidianPreviewResult,
} from "@/services/bridge/obsidian";

export interface ObsidianExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dbId: string;
  dbName: string;
  selectedObjects?: string[];
  projectId?: string;
}

const ACTION_BADGE_CLASS: Record<ObsidianFileAction, string> = {
  create: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  update: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  skip: "border-border bg-secondary text-muted-foreground",
  conflict: "border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400",
};

function joinNotePath(exportRoot: string, relativePath: string): string {
  const sep = exportRoot.includes("\\") ? "\\" : "/";
  const trimmedRoot = exportRoot.replace(/[\\/]+$/, "");
  const trimmedRel = relativePath.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  return `${trimmedRoot}${sep}${trimmedRel}`;
}

export function ObsidianExportDialog({
  open: isOpen,
  onOpenChange,
  dbId,
  dbName,
  selectedObjects,
  projectId,
}: ObsidianExportDialogProps) {
  const hasSelection = Boolean(selectedObjects && selectedObjects.length > 0);

  const [vaultPath, setVaultPath] = useState("");
  const [rootFolder, setRootFolder] = useState("RelWave");
  const [includeViews, setIncludeViews] = useState(true);
  const [includeIndexes, setIncludeIndexes] = useState(true);
  const [includeQueries, setIncludeQueries] = useState(true);
  const [includeDiagrams, setIncludeDiagrams] = useState(true);
  const [includeMigrations, setIncludeMigrations] = useState(true);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [includeAiDocs, setIncludeAiDocs] = useState(false);
  const [approvedAiDraft, setApprovedAiDraft] = useState<string | null>(null);
  const [overwriteConflicts, setOverwriteConflicts] = useState(false);
  const [scopeToSelection, setScopeToSelection] = useState(hasSelection);

  const [preview, setPreview] = useState<ObsidianPreviewResult | null>(null);
  const [exportResult, setExportResult] = useState<ObsidianExportResult | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const aiDraftApproved = Boolean(
    preview?.aiDraftMarkdown && approvedAiDraft === preview.aiDraftMarkdown,
  );

  useEffect(() => {
    if (!isOpen) return;
    const settings = loadObsidianSettings();
    const scoped = Boolean(selectedObjects && selectedObjects.length > 0);
    setVaultPath(resolveVaultForDatabase(dbId));
    setRootFolder(settings.rootFolder);
    setIncludeViews(settings.includeViews);
    setIncludeIndexes(settings.includeIndexes);
    setIncludeQueries(scoped ? false : settings.includeQueries);
    setIncludeDiagrams(scoped ? false : settings.includeDiagrams);
    setIncludeMigrations(scoped ? false : settings.includeMigrations);
    setIncludeDiagnostics(scoped ? false : settings.includeDiagnostics);
    setIncludeAiDocs(scoped ? false : settings.includeAiDocs);
    setApprovedAiDraft(null);
    setOverwriteConflicts(false);
    setScopeToSelection(scoped);
    setPreview(null);
    setExportResult(null);
    setError(null);
  }, [isOpen, dbId, selectedObjects]);

  const effectiveSelectedObjects = useMemo(() => {
    if (scopeToSelection && selectedObjects && selectedObjects.length > 0) {
      return selectedObjects;
    }
    return undefined;
  }, [scopeToSelection, selectedObjects]);

  const refreshPreview = useCallback(async () => {
    if (!isOpen || !dbId || !vaultPath.trim()) {
      setPreview(null);
      return;
    }

    setIsPreviewLoading(true);
    setApprovedAiDraft(null);
    setError(null);
    try {
      const result = await previewObsidianExport({
        dbId,
        vaultPath: vaultPath.trim(),
        rootFolder: rootFolder.trim() || "RelWave",
        selectedObjects: effectiveSelectedObjects,
        includeViews,
        includeIndexes,
        includeQueries,
        includeDiagrams,
        includeMigrations,
        includeDiagnostics,
        includeAiDocs,
        overwriteConflicts,
        ...(projectId ? { projectId } : {}),
      });
      setPreview(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setPreview(null);
    } finally {
      setIsPreviewLoading(false);
    }
  }, [
    isOpen,
    dbId,
    vaultPath,
    rootFolder,
    effectiveSelectedObjects,
    includeViews,
    includeIndexes,
    includeQueries,
    includeDiagrams,
    includeMigrations,
    includeDiagnostics,
    includeAiDocs,
    overwriteConflicts,
    projectId,
  ]);

  useEffect(() => {
    if (isOpen && vaultPath.trim()) {
      void refreshPreview();
    }
  }, [isOpen, vaultPath, refreshPreview]);

  const handlePickVault = async () => {
    try {
      const selected = await openDirectoryDialog({
        directory: true,
        multiple: false,
        title: "Select Obsidian Vault Folder",
      });
      if (typeof selected === "string" && selected.trim().length > 0) {
        const trimmed = selected.trim();
        const current = loadObsidianSettings();
        if (!current.vaultPath) {
          saveObsidianSettings({ vaultPath: trimmed });
        } else {
          setDatabaseVaultOverride(dbId, trimmed);
        }
        setVaultPath(trimmed);
        setExportResult(null);
      }
    } catch {
      // User cancelled
    }
  };

  const handleRunExport = async () => {
    if (!vaultPath.trim()) {
      setError("Select an Obsidian vault folder first.");
      return;
    }

    setIsExporting(true);
    setError(null);
    try {
      const result = await runObsidianExport({
        dbId,
        vaultPath: vaultPath.trim(),
        rootFolder: rootFolder.trim() || "RelWave",
        selectedObjects: effectiveSelectedObjects,
        includeViews,
        includeIndexes,
        includeQueries,
        includeDiagrams,
        includeMigrations,
        includeDiagnostics,
        includeAiDocs,
        ...(includeAiDocs && aiDraftApproved && preview?.aiDraftMarkdown
          ? { approvedAiMarkdown: preview.aiDraftMarkdown }
          : {}),
        overwriteConflicts,
        ...(projectId ? { projectId } : {}),
      });
      setExportResult(result);
      toast.success(`Exported ${result.written.length} note(s) to Obsidian.`);
      await refreshPreview();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      toast.error(`Obsidian export failed: ${message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleOpenInObsidian = async () => {
    if (!exportResult) return;
    const overviewPath = joinNotePath(exportResult.exportRoot, "Overview.md");
    try {
      await openNoteInObsidian(overviewPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error(`Could not open Obsidian: ${message}`);
    }
  };

  const conflictCount = preview?.summary.conflict ?? 0;
  const requiresAiApproval = Boolean(includeAiDocs && preview?.aiDraftMarkdown);

  const warnings = useMemo(() => {
    const combined = [...(exportResult?.warnings ?? []), ...(preview?.warnings ?? [])];
    return Array.from(new Set(combined.filter((w) => Boolean(w && w.trim()))));
  }, [exportResult?.warnings, preview?.warnings]);

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="top-[calc(50%+var(--title-bar-height)/2)] sm:max-w-[700px] max-h-[min(700px,calc(100dvh-var(--title-bar-height)-2rem))] p-0 gap-0 overflow-hidden flex flex-col">
        <DialogHeader className="px-6 py-4 border-b border-border shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <ObsidianIcon className="h-4 w-4" />
            Export to Obsidian
          </DialogTitle>
          <DialogDescription>
            Generate linked Markdown documentation for{" "}
            <span className="font-medium text-foreground">{dbName || "this database"}</span> without
            overwriting manual edits.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          {/* Vault Path Picker */}
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Target Vault</Label>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={vaultPath}
                placeholder="No Obsidian vault configured — choose a folder"
                className="flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handlePickVault()}
                className="gap-1.5 shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {vaultPath ? "Override" : "Choose Vault"}
              </Button>
            </div>
          </div>

          {/* Options */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2.5 rounded-md border border-border bg-card px-3.5 py-3">
            <div className="flex items-center gap-2">
              <Switch
                id="export-include-views"
                checked={includeViews}
                onCheckedChange={setIncludeViews}
              />
              <Label htmlFor="export-include-views" className="text-xs cursor-pointer">
                Include Views
              </Label>
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="export-include-indexes"
                checked={includeIndexes}
                onCheckedChange={setIncludeIndexes}
              />
              <Label htmlFor="export-include-indexes" className="text-xs cursor-pointer">
                Include Indexes
              </Label>
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="export-include-queries"
                checked={includeQueries}
                onCheckedChange={setIncludeQueries}
              />
              <Label htmlFor="export-include-queries" className="text-xs cursor-pointer">
                Include Queries
              </Label>
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="export-include-diagrams"
                checked={includeDiagrams}
                onCheckedChange={setIncludeDiagrams}
              />
              <Label htmlFor="export-include-diagrams" className="text-xs cursor-pointer">
                Include ER Diagrams
              </Label>
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="export-include-migrations"
                checked={includeMigrations}
                onCheckedChange={setIncludeMigrations}
              />
              <Label htmlFor="export-include-migrations" className="text-xs cursor-pointer">
                Include Runbooks
              </Label>
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="export-include-diagnostics"
                checked={includeDiagnostics}
                onCheckedChange={setIncludeDiagnostics}
              />
              <Label htmlFor="export-include-diagnostics" className="text-xs cursor-pointer">
                Include Index Health
              </Label>
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="export-include-ai-docs"
                checked={includeAiDocs}
                onCheckedChange={setIncludeAiDocs}
              />
              <Label htmlFor="export-include-ai-docs" className="text-xs cursor-pointer">
                Include AI Summary
              </Label>
            </div>

            {hasSelection && (
              <div className="flex items-center gap-2 col-span-2 sm:col-span-3 pt-1 border-t border-border/60">
                <Switch
                  id="export-selected-only"
                  checked={scopeToSelection}
                  onCheckedChange={setScopeToSelection}
                />
                <Label htmlFor="export-selected-only" className="text-xs cursor-pointer truncate">
                  Selected Only ({selectedObjects?.join(", ")})
                </Label>
              </div>
            )}

            {(conflictCount > 0 || overwriteConflicts) && (
              <div className="flex items-center gap-2">
                <Switch
                  id="export-overwrite-conflicts"
                  checked={overwriteConflicts}
                  onCheckedChange={setOverwriteConflicts}
                />
                <Label
                  htmlFor="export-overwrite-conflicts"
                  className="text-xs cursor-pointer text-amber-600 dark:text-amber-400"
                >
                  Overwrite Conflicts
                </Label>
              </div>
            )}
          </div>

          {/* Error Banner */}
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Warnings Banner */}
          {warnings.length > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                {warnings.map((warning) => (
                  <div key={warning}>{warning}</div>
                ))}
              </div>
            </div>
          )}

          {/* Schema Diff Banner */}
          {preview?.schemaDiff && preview.schemaDiff.total > 0 && (
            <div className="flex flex-col gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 font-medium text-sky-700 dark:text-sky-300">
                  <GitCompareArrows className="h-3.5 w-3.5 shrink-0" />
                  <span>Schema changes since last export ({preview.schemaDiff.total})</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                  {preview.schemaDiff.safe > 0 && (
                    <Badge
                      variant="outline"
                      className="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    >
                      {preview.schemaDiff.safe} safe
                    </Badge>
                  )}
                  {preview.schemaDiff.warning > 0 && (
                    <Badge
                      variant="outline"
                      className="border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    >
                      {preview.schemaDiff.warning} warning
                    </Badge>
                  )}
                  {preview.schemaDiff.destructive > 0 && (
                    <Badge
                      variant="outline"
                      className="border-destructive/40 bg-destructive/15 text-destructive"
                    >
                      {preview.schemaDiff.destructive} destructive
                    </Badge>
                  )}
                </div>
              </div>
              <div className="text-[11px] text-muted-foreground">
                {preview.schemaDiff.added} added · {preview.schemaDiff.modified} modified ·{" "}
                {preview.schemaDiff.removed} removed · {preview.schemaDiff.renamed} renamed
              </div>
              {preview.removedObjects && preview.removedObjects.length > 0 && (
                <div className="text-[11px] text-amber-700 dark:text-amber-300">
                  {preview.removedObjects.length} removed object(s) (
                  {preview.removedObjects.join(", ")}) — existing user notes in your vault are
                  preserved and never auto-deleted.
                </div>
              )}
            </div>
          )}

          {/* Export Result Banner */}
          {exportResult && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Exported {exportResult.written.length} written, {exportResult.skipped.length}{" "}
                  skipped, {exportResult.conflicts.length} conflict(s).
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleOpenInObsidian()}
                className="gap-1.5 h-7 shrink-0"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open in Obsidian
              </Button>
            </div>
          )}

          {/* AI Draft Review */}
          {requiresAiApproval && preview?.aiDraftMarkdown && (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  AI-Generated Summary Draft
                </span>
                <span className="text-[11px] text-muted-foreground">Review before exporting</span>
              </div>
              <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-2.5 font-mono text-xs text-foreground">
                {preview.aiDraftMarkdown}
              </pre>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="export-ai-draft-approved"
                  checked={aiDraftApproved}
                  onCheckedChange={(checked) =>
                    setApprovedAiDraft(
                      checked === true && preview?.aiDraftMarkdown ? preview.aiDraftMarkdown : null,
                    )
                  }
                />
                <Label
                  htmlFor="export-ai-draft-approved"
                  className="text-xs cursor-pointer leading-snug"
                >
                  I have reviewed the AI-generated summary and want to include it in this export
                </Label>
              </div>
            </div>
          )}

          {/* Preview Summary + File List */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-medium text-muted-foreground mr-1">Preview:</span>
                {preview ? (
                  <>
                    <Badge variant="outline" className={ACTION_BADGE_CLASS.create}>
                      {preview.summary.create} create
                    </Badge>
                    <Badge variant="outline" className={ACTION_BADGE_CLASS.update}>
                      {preview.summary.update} update
                    </Badge>
                    <Badge variant="outline" className={ACTION_BADGE_CLASS.skip}>
                      {preview.summary.skip} skip
                    </Badge>
                    <Badge variant="outline" className={ACTION_BADGE_CLASS.conflict}>
                      {preview.summary.conflict} conflict
                    </Badge>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {vaultPath ? "Waiting for preview…" : "Select a vault to preview changes."}
                  </span>
                )}
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!vaultPath || isPreviewLoading}
                onClick={() => void refreshPreview()}
                className="h-7 gap-1.5 text-xs"
              >
                <RefreshCw className={`h-3 w-3 ${isPreviewLoading ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            </div>

            <div className="max-h-[240px] min-h-[120px] overflow-y-auto rounded-md border border-border bg-background divide-y divide-border">
              {isPreviewLoading && !preview ? (
                <div className="flex items-center justify-center h-32 gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Scanning vault and schema…
                </div>
              ) : preview && preview.items.length > 0 ? (
                preview.items.map((item) => (
                  <div
                    key={`${item.objectId}:${item.relativePath}`}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono truncate text-foreground">
                        {item.vaultRelativePath || item.relativePath}
                      </div>
                      {item.reason && (
                        <div className="text-[11px] text-muted-foreground truncate">
                          {item.reason}
                        </div>
                      )}
                    </div>
                    <Badge
                      variant="outline"
                      className={`shrink-0 ${ACTION_BADGE_CLASS[item.action]}`}
                    >
                      {item.action}
                    </Badge>
                  </div>
                ))
              ) : (
                <div className="flex items-center justify-center h-32 text-xs text-muted-foreground">
                  {vaultPath ? "No notes to display." : "No vault selected."}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-6 py-3.5 border-t border-border bg-background shrink-0">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            type="button"
            disabled={
              !vaultPath.trim() ||
              isPreviewLoading ||
              isExporting ||
              (requiresAiApproval && !aiDraftApproved)
            }
            onClick={() => void handleRunExport()}
            className="gap-1.5 bg-action text-action-foreground"
          >
            {isExporting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Exporting…
              </>
            ) : (
              <>
                <ObsidianIcon className="h-3.5 w-3.5" />
                Export Notes
              </>
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
