import { useMemo } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  GitCommitHorizontal,
  Info,
  Loader2,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useGitBranches } from "@/features/git/hooks/useGitQueries";
import type { DiffSeverity, SchemaDiffMode, SchemaDiffResult } from "@/services/bridge/migration";
import {
  useSchemaDiffMigration,
  type DiffSeverityFilter,
} from "@/features/database/hooks/useSchemaDiffMigration";
import { cn } from "@/lib/utils";

export interface SchemaDiffMigrationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  dbId?: string;
  projectDir?: string | null;
  onSaved?: () => void;
}

const SEVERITY_BADGE_STYLES: Record<DiffSeverity, string> = {
  safe: "bg-success/10 text-success border-success/30",
  warning: "bg-warning/10 text-warning border-warning/30",
  destructive: "bg-destructive/10 text-destructive border-destructive/30",
};

function SeverityIcon({ severity }: { severity: DiffSeverity }) {
  if (severity === "safe") {
    return <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />;
  }
  if (severity === "warning") {
    return <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" />;
  }
  return <ShieldAlert className="h-3.5 w-3.5 text-destructive shrink-0" />;
}

export interface NoChangesStatusCopy {
  hasCoverageWarnings: boolean;
  inspectorTitle: string;
  inspectorDescription: string;
  previewMessage: string;
}

/**
 * Returns inspector and preview copy when a schema diff reports `hasChanges: false`,
 * avoiding "in sync" / "no migration needed" claims when schema coverage is incomplete.
 */
export function getNoChangesStatusCopy(
  diffResult: Pick<SchemaDiffResult, "sourceLabel" | "targetLabel" | "coverageWarnings">,
): NoChangesStatusCopy {
  const hasCoverageWarnings = Boolean(
    diffResult.coverageWarnings && diffResult.coverageWarnings.length > 0,
  );
  if (hasCoverageWarnings) {
    return {
      hasCoverageWarnings: true,
      inspectorTitle: "No differences confirmed in comparable objects",
      inspectorDescription: `No differences were detected among comparable objects between ${diffResult.sourceLabel} and ${diffResult.targetLabel}. Coverage is incomplete — review warnings above.`,
      previewMessage: "Coverage is incomplete — review warnings above.",
    };
  }
  return {
    hasCoverageWarnings: false,
    inspectorTitle: "Schemas are in sync",
    inspectorDescription: `No differences detected between ${diffResult.sourceLabel} and ${diffResult.targetLabel}.`,
    previewMessage: "No migration needed.",
  };
}

/**
 * Interactive dialog for inspecting schema diffs and previewing/saving generated SQL or MQL migrations.
 */
export function SchemaDiffMigrationDialog({
  open,
  onOpenChange,
  projectId,
  dbId,
  projectDir,
  onSaved,
}: SchemaDiffMigrationDialogProps) {
  const { data: branches } = useGitBranches(open && projectDir ? projectDir : undefined);
  const branchNames = useMemo(() => (branches ?? []).map((b) => b.name), [branches]);

  const {
    mode,
    setMode,
    sourceRef,
    setSourceRef,
    targetRef,
    setTargetRef,
    migrationName,
    setMigrationName,
    acceptRenameIds,
    toggleRenameId,
    confirmDestructive,
    setConfirmDestructive,
    concurrentIndexes,
    toggleConcurrentIndexes,
    severityFilter,
    setSeverityFilter,
    diffResult,
    groupedItems,
    generated,
    isScanning,
    isGeneratingPreview,
    isSaving,
    error,
    canSave,
    previewMatchesInputs,
    hasPendingStageRetry,
    runDiff,
    generatePreview,
    saveMigration,
  } = useSchemaDiffMigration({
    projectId,
    dbId,
    projectDir,
    open,
    onSaved: (meta) => {
      onSaved?.();
      if (!meta?.stagingFailed) {
        onOpenChange(false);
      }
    },
  });

  const handleModeChange = (nextMode: SchemaDiffMode) => {
    setMode(nextMode);
    if (nextMode === "live-vs-ref" && !targetRef && branchNames.length > 0) {
      const current = branches?.find((b) => b.current)?.name ?? branchNames[0];
      setTargetRef(current);
    }
    if (nextMode === "ref-vs-ref" && branchNames.length > 0) {
      if (!sourceRef) setSourceRef(branchNames[0]);
      if (!targetRef) {
        const current = branches?.find((b) => b.current)?.name ?? branchNames[0];
        setTargetRef(current);
      }
    }
  };

  const renderRefSelector = (
    inputId: string,
    label: string,
    value: string,
    onChange: (val: string) => void,
    placeholder: string,
  ) => {
    const datalistId = `${inputId}-datalist`;

    return (
      <div className="flex flex-col gap-1 min-w-[180px]">
        <Label htmlFor={inputId} className="text-[11px] text-muted-foreground">
          {label}
        </Label>
        <div className="flex items-center gap-1">
          <Input
            id={inputId}
            aria-label={label}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            list={branchNames.length > 0 ? datalistId : undefined}
            className="h-8 text-xs font-mono flex-1 min-w-0"
          />
          {branchNames.length > 0 && (
            <>
              <datalist id={datalistId}>
                {branchNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <Select value={branchNames.includes(value) ? value : ""} onValueChange={onChange}>
                <SelectTrigger
                  className="h-8 w-8 px-0 justify-center shrink-0"
                  aria-label={`Select branch for ${label}`}
                  title="Pick a branch"
                >
                  <span className="sr-only">Pick branch</span>
                </SelectTrigger>
                <SelectContent>
                  {branchNames.map((name) => (
                    <SelectItem key={name} value={name} className="text-xs font-mono">
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          )}
        </div>
      </div>
    );
  };

  const formattedManifest = useMemo(() => {
    if (!generated) return "";
    if (generated.manifest) {
      return JSON.stringify(generated.manifest, null, 2);
    }
    return generated.content;
  }, [generated]);

  const noChangesCopy = useMemo(
    () => (diffResult && !diffResult.hasChanges ? getNoChangesStatusCopy(diffResult) : null),
    [diffResult],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[92vw] max-w-[92vw] sm:max-w-[92vw] lg:max-w-6xl h-[85vh] max-h-[85vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 py-4 border-b border-border bg-background shrink-0">
          <DialogTitle className="text-base font-semibold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            Generate Migration from Schema Diff
            {diffResult?.dialect && (
              <Badge variant="outline" className="font-mono text-metadata ml-1">
                {diffResult.dialect}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Compare schemas, review change severity and rename suggestions, and preview the
            generated migration before saving.
          </DialogDescription>
        </DialogHeader>

        {/* Top Configuration Bar */}
        <div className="px-5 py-3 border-b border-border bg-sidebar flex flex-wrap items-end gap-3 shrink-0">
          <div className="flex flex-col gap-1 min-w-[180px]">
            <Label className="text-[11px] text-muted-foreground">Comparison Mode</Label>
            <Select value={mode} onValueChange={(v) => handleModeChange(v as SchemaDiffMode)}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="live-vs-snapshot" className="text-xs">
                  Live ↔ Snapshot
                </SelectItem>
                <SelectItem value="live-vs-ref" className="text-xs" disabled={!projectDir}>
                  Live ↔ Git Branch
                </SelectItem>
                <SelectItem value="ref-vs-ref" className="text-xs" disabled={!projectDir}>
                  Git Ref ↔ Git Ref
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {mode === "ref-vs-ref" &&
            renderRefSelector(
              "schema-diff-source-ref",
              "Source Ref",
              sourceRef,
              setSourceRef,
              "e.g. main",
            )}

          {mode !== "live-vs-snapshot" &&
            renderRefSelector(
              "schema-diff-target-ref",
              mode === "live-vs-ref" ? "Target Branch / Ref" : "Target Ref",
              targetRef,
              setTargetRef,
              "e.g. HEAD",
            )}

          <div className="flex flex-col gap-1 flex-1 min-w-[180px]">
            <Label className="text-[11px] text-muted-foreground">Migration Name (optional)</Label>
            <Input
              value={migrationName}
              onChange={(e) => setMigrationName(e.target.value)}
              placeholder="e.g. add_user_profile_index"
              className="h-8 text-xs"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-ui gap-1.5"
            onClick={() => void runDiff()}
            disabled={!projectId || isScanning}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isScanning && "animate-spin")} />
            Re-scan
          </Button>
        </div>

        {/* Error Banner */}
        {error && (
          <div className="px-5 pt-3 shrink-0">
            <Alert variant="destructive" className="py-2.5">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="text-xs font-semibold">Diff / Generation Error</AlertTitle>
              <AlertDescription className="text-xs">{error}</AlertDescription>
            </Alert>
          </div>
        )}

        {/* Coverage Warnings Banner */}
        {diffResult?.coverageWarnings && diffResult.coverageWarnings.length > 0 && (
          <div className="px-5 pt-3 shrink-0">
            <Alert className="py-2.5 border-warning/40 bg-warning/10">
              <Info className="h-4 w-4 text-warning" />
              <AlertTitle className="text-xs font-semibold">Coverage Notice</AlertTitle>
              <AlertDescription className="text-xs space-y-1">
                {diffResult.coverageWarnings.map((warning, idx) => (
                  <div key={idx}>• {warning}</div>
                ))}
              </AlertDescription>
            </Alert>
          </div>
        )}

        {/* Main Split Inspector & Preview */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(360px,44%)_1fr] divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden">
          {/* Left Pane: Diff Inspector */}
          <div className="flex flex-col min-h-0 overflow-hidden bg-background">
            <div className="px-4 py-2.5 border-b border-border flex flex-wrap items-center justify-between gap-2 bg-grid-header shrink-0">
              <div className="flex items-center gap-1.5">
                <Badge
                  variant="outline"
                  className={cn("text-metadata font-mono tabular-nums", SEVERITY_BADGE_STYLES.safe)}
                >
                  Safe: {diffResult?.summary.safe ?? 0}
                </Badge>
                <Badge
                  variant="outline"
                  className={cn(
                    "text-metadata font-mono tabular-nums",
                    SEVERITY_BADGE_STYLES.warning,
                  )}
                >
                  Warning: {diffResult?.summary.warning ?? 0}
                </Badge>
                <Badge
                  variant="outline"
                  className={cn(
                    "text-metadata font-mono tabular-nums",
                    SEVERITY_BADGE_STYLES.destructive,
                  )}
                >
                  Destructive: {diffResult?.summary.destructive ?? 0}
                </Badge>
              </div>

              <div className="flex items-center gap-1">
                {(["all", "safe", "warning", "destructive"] as DiffSeverityFilter[]).map((f) => {
                  const active = severityFilter === f;
                  return (
                    <Button
                      key={f}
                      type="button"
                      size="sm"
                      variant="ghost"
                      className={cn(
                        "h-7 px-2 text-metadata capitalize",
                        active
                          ? "bg-selection text-foreground hover:bg-selection"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                      onClick={() => setSeverityFilter(f)}
                    >
                      {f}
                    </Button>
                  );
                })}
              </div>
            </div>

            <ScrollArea className="flex-1 min-h-0">
              <div className="p-4 space-y-3">
                {!projectId ? (
                  <div className="text-xs text-muted-foreground py-8 text-center">
                    No project linked to this database connection.
                  </div>
                ) : isScanning ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Scanning schema differences...
                  </div>
                ) : !diffResult ? (
                  <div className="text-xs text-muted-foreground py-12 text-center">
                    Select comparison targets and click Re-scan to inspect schema differences.
                  </div>
                ) : noChangesCopy ? (
                  <div className="flex flex-col items-center justify-center py-12 text-center gap-2">
                    {noChangesCopy.hasCoverageWarnings ? (
                      <Info className="h-8 w-8 text-warning" />
                    ) : (
                      <CheckCircle2 className="h-8 w-8 text-success" />
                    )}
                    <p className="text-sm font-medium">{noChangesCopy.inspectorTitle}</p>
                    <p className="text-xs text-muted-foreground">
                      {noChangesCopy.inspectorDescription}
                    </p>
                  </div>
                ) : groupedItems.length === 0 ? (
                  <div className="text-xs text-muted-foreground py-8 text-center">
                    No diff items match the "{severityFilter}" severity filter.
                  </div>
                ) : (
                  groupedItems.map((group) => (
                    <div
                      key={group.target}
                      className="border border-border rounded-md overflow-hidden bg-card"
                    >
                      <div className="px-3 py-1.5 bg-grid-header border-b border-border flex items-center justify-between">
                        <span className="font-mono text-xs font-semibold truncate">
                          {group.target}
                        </span>
                        <Badge variant="outline" className="text-metadata font-mono tabular-nums">
                          {group.items.length}
                        </Badge>
                      </div>
                      <div className="divide-y divide-border">
                        {group.items.map((item) => {
                          const isRenameAccepted = acceptRenameIds.includes(item.id);
                          return (
                            <div key={item.id} className="p-2.5 space-y-1.5 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                  <SeverityIcon severity={item.severity} />
                                  <span className="font-mono font-medium truncate">
                                    {item.objectName ?? item.tableOrCollection}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] font-mono px-1.5 py-0"
                                  >
                                    {item.type}
                                  </Badge>
                                  <Badge
                                    variant="outline"
                                    className={cn(
                                      "text-[10px] capitalize",
                                      SEVERITY_BADGE_STYLES[item.severity],
                                    )}
                                  >
                                    {item.severity}
                                  </Badge>
                                </div>
                              </div>

                              <p className="text-[11px] text-muted-foreground leading-relaxed">
                                {item.details}
                              </p>

                              {item.renameCandidate && (
                                <label className="flex items-center gap-2 pt-1 text-[11px] text-primary cursor-pointer select-none">
                                  <Checkbox
                                    checked={isRenameAccepted}
                                    onCheckedChange={() => toggleRenameId(item.id)}
                                  />
                                  <span>
                                    Treat as rename:{" "}
                                    <code className="font-mono bg-muted px-1 py-0.5 rounded">
                                      {item.renameCandidate}
                                    </code>
                                  </span>
                                </label>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </ScrollArea>
          </div>

          {/* Right Pane: Migration Preview */}
          <div className="flex flex-col min-h-0 overflow-hidden bg-background">
            <div className="px-4 py-2.5 border-b border-border bg-grid-header flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <FileCode2 className="h-4 w-4 text-muted-foreground shrink-0" />
                <span className="text-xs font-mono truncate">
                  {generated?.filename ?? "Migration Preview"}
                </span>
              </div>

              {generated?.format === "sql" && (
                <label className="flex items-center gap-1.5 text-metadata text-muted-foreground cursor-pointer select-none shrink-0">
                  <Checkbox
                    checked={concurrentIndexes}
                    onCheckedChange={(checked) => toggleConcurrentIndexes(checked === true)}
                  />
                  <span>Concurrent Indexes</span>
                </label>
              )}
            </div>

            {generated &&
              !previewMatchesInputs &&
              !isGeneratingPreview &&
              !isScanning &&
              diffResult?.hasChanges && (
                <div className="px-4 pt-3 shrink-0">
                  <Alert className="py-2 border-warning/40 bg-warning/10">
                    <Info className="h-4 w-4 text-warning" />
                    <AlertTitle className="text-xs font-semibold">Preview Out of Date</AlertTitle>
                    <AlertDescription className="text-metadata flex items-center justify-between gap-3 w-full">
                      <span>
                        Migration inputs changed since the last preview. Regenerate preview before
                        saving.
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-metadata shrink-0"
                        onClick={() => void generatePreview()}
                      >
                        Regenerate Preview
                      </Button>
                    </AlertDescription>
                  </Alert>
                </div>
              )}

            {generated && generated.warnings.length > 0 && (
              <div className="px-4 pt-3 shrink-0 space-y-2">
                <Alert className="py-2 border-warning/40 bg-warning/10">
                  <Info className="h-4 w-4 text-warning" />
                  <AlertTitle className="text-xs font-semibold">Warnings</AlertTitle>
                  <AlertDescription className="text-metadata space-y-1">
                    {generated.warnings.map((w, idx) => (
                      <div key={idx}>• {w}</div>
                    ))}
                  </AlertDescription>
                </Alert>
              </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col p-4 overflow-hidden">
              {isGeneratingPreview ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Generating migration preview...
                </div>
              ) : !generated ? (
                <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground text-center">
                  {noChangesCopy
                    ? noChangesCopy.previewMessage
                    : "Migration SQL / MQL preview will appear here."}
                </div>
              ) : generated.format === "sql" ? (
                <Tabs defaultValue="up" className="flex-1 flex flex-col min-h-0">
                  <TabsList className="w-full justify-start h-8 mb-2 shrink-0 bg-transparent border-b border-border rounded-none gap-3">
                    <TabsTrigger
                      value="up"
                      className="text-ui h-8 border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-foreground rounded-none bg-transparent shadow-none"
                    >
                      +up SQL
                    </TabsTrigger>
                    <TabsTrigger
                      value="down"
                      className="text-ui h-8 border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-foreground rounded-none bg-transparent shadow-none"
                    >
                      +down SQL
                    </TabsTrigger>
                    <TabsTrigger
                      value="full"
                      className="text-ui h-8 border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-foreground rounded-none bg-transparent shadow-none"
                    >
                      Full File
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="up" className="flex-1 min-h-0 mt-0">
                    <ScrollArea className="h-full border border-border rounded-md bg-card">
                      <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words">
                        {generated.upSql ?? generated.content}
                      </pre>
                    </ScrollArea>
                  </TabsContent>

                  <TabsContent value="down" className="flex-1 min-h-0 mt-0">
                    <ScrollArea className="h-full border border-border rounded-md bg-card">
                      <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words">
                        {generated.downSql ?? "-- No down SQL generated"}
                      </pre>
                    </ScrollArea>
                  </TabsContent>

                  <TabsContent value="full" className="flex-1 min-h-0 mt-0">
                    <ScrollArea className="h-full border border-border rounded-md bg-card">
                      <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words">
                        {generated.content}
                      </pre>
                    </ScrollArea>
                  </TabsContent>
                </Tabs>
              ) : (
                <ScrollArea className="flex-1 min-h-0 border border-border rounded-md bg-card">
                  <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words">
                    {formattedManifest}
                  </pre>
                </ScrollArea>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="px-5 py-3 border-t border-border bg-sidebar flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            {generated?.hasDestructive && (
              <label className="flex items-center gap-2 text-xs text-destructive cursor-pointer select-none">
                <Checkbox
                  checked={confirmDestructive}
                  onCheckedChange={(checked) => setConfirmDestructive(checked === true)}
                />
                <span className="font-medium">
                  I confirm this migration contains destructive changes
                </span>
              </label>
            )}
          </div>

          <div className="flex items-center gap-2 justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-ui"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              Cancel
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 text-ui gap-1.5"
              onClick={() => void saveMigration(false)}
              disabled={!canSave}
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save Migration
            </Button>

            {projectDir && (
              <Button
                type="button"
                size="sm"
                className="h-7 text-ui gap-1.5 bg-action text-action-foreground hover:bg-[var(--action-hover)]"
                onClick={() => void saveMigration(true)}
                disabled={isSaving || (!canSave && !hasPendingStageRetry)}
              >
                {isSaving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitCommitHorizontal className="h-3.5 w-3.5" />
                )}
                {hasPendingStageRetry ? "Retry Git Staging" : "Save & Stage in Git"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
