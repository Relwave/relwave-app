import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  migrationService,
  type DiffSeverity,
  type GeneratedMigrationResult,
  type SchemaDiffItem,
  type SchemaDiffMode,
  type SchemaDiffResult,
} from "@/services/bridge/migration";
import { gitService } from "@/services/bridge/git";
import { gitKeys } from "@/features/git/hooks/useGitQueries";
import { useInvalidateCache } from "@/features/project/hooks/useDbQueries";

export type DiffSeverityFilter = "all" | DiffSeverity;

export interface GroupedDiffItems {
  target: string;
  items: SchemaDiffItem[];
}

/**
 * Filter diff items by severity level.
 */
export function filterDiffItems(
  items: SchemaDiffItem[],
  severityFilter: DiffSeverityFilter,
): SchemaDiffItem[] {
  if (severityFilter === "all") return items;
  return items.filter((item) => item.severity === severityFilter);
}

/**
 * Group diff items by `schema.tableOrCollection` (or `tableOrCollection`).
 */
export function groupDiffItemsByTarget(items: SchemaDiffItem[]): GroupedDiffItems[] {
  const groups = new Map<string, SchemaDiffItem[]>();
  for (const item of items) {
    const key = item.schema ? `${item.schema}.${item.tableOrCollection}` : item.tableOrCollection;
    const list = groups.get(key);
    if (list) {
      list.push(item);
    } else {
      groups.set(key, [item]);
    }
  }
  return Array.from(groups.entries()).map(([target, groupItems]) => ({
    target,
    items: groupItems,
  }));
}

/**
 * Toggle a rename candidate item ID in the accepted rename list.
 */
export function toggleRenameCandidateId(currentIds: string[], itemId: string): string[] {
  if (currentIds.includes(itemId)) {
    return currentIds.filter((id) => id !== itemId);
  }
  return [...currentIds, itemId];
}

/**
 * Determine whether saving the generated migration is allowed.
 */
export function canSaveGeneratedMigration(params: {
  generated: GeneratedMigrationResult | null;
  confirmDestructive: boolean;
  isSaving: boolean;
}): boolean {
  const { generated, confirmDestructive, isSaving } = params;
  if (!generated || isSaving) return false;
  if (!generated.diff.hasChanges) return false;
  if (generated.hasDestructive && !confirmDestructive) return false;
  return true;
}

/**
 * Determine whether the selected diff mode has all required Git refs.
 */
export function hasRequiredRefs(
  mode: SchemaDiffMode,
  sourceRef: string,
  targetRef: string,
): boolean {
  if (mode === "live-vs-snapshot") return true;
  if (mode === "live-vs-ref") return targetRef.trim().length > 0;
  return sourceRef.trim().length > 0 && targetRef.trim().length > 0;
}

export interface UseSchemaDiffMigrationOptions {
  projectId?: string;
  dbId?: string;
  projectDir?: string | null;
  open?: boolean;
  onSaved?: () => void;
}

/**
 * Manage schema diff scanning, migration preview generation, rename acceptance,
 * destructive confirmation gating, and saving/staging migrations.
 */
export function useSchemaDiffMigration({
  projectId,
  dbId,
  projectDir,
  open = false,
  onSaved,
}: UseSchemaDiffMigrationOptions) {
  const queryClient = useQueryClient();
  const { invalidateDatabase } = useInvalidateCache();

  const [mode, setMode] = useState<SchemaDiffMode>("live-vs-snapshot");
  const [sourceRef, setSourceRef] = useState("");
  const [targetRef, setTargetRef] = useState("");
  const [migrationName, setMigrationName] = useState("");
  const [acceptRenameIds, setAcceptRenameIds] = useState<string[]>([]);
  const [confirmDestructive, setConfirmDestructive] = useState(false);
  const [concurrentIndexes, setConcurrentIndexes] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<DiffSeverityFilter>("all");

  const [diffResult, setDiffResult] = useState<SchemaDiffResult | null>(null);
  const [generated, setGenerated] = useState<GeneratedMigrationResult | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isGeneratingPreview, setIsGeneratingPreview] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const migrationNameRef = useRef(migrationName);
  migrationNameRef.current = migrationName;
  const acceptRenameIdsRef = useRef(acceptRenameIds);
  acceptRenameIdsRef.current = acceptRenameIds;
  const concurrentIndexesRef = useRef(concurrentIndexes);
  concurrentIndexesRef.current = concurrentIndexes;

  const generatePreview = useCallback(
    async (opts?: {
      mode?: SchemaDiffMode;
      sourceRef?: string;
      targetRef?: string;
      name?: string;
      renameIds?: string[];
      concurrent?: boolean;
    }) => {
      if (!projectId) return;
      const activeMode = opts?.mode ?? mode;
      const activeSource = opts?.sourceRef ?? sourceRef;
      const activeTarget = opts?.targetRef ?? targetRef;
      if (!hasRequiredRefs(activeMode, activeSource, activeTarget)) return;

      setIsGeneratingPreview(true);
      setError(null);
      try {
        const preview = await migrationService.generateFromDiff({
          projectId,
          mode: activeMode,
          sourceRef: activeMode === "ref-vs-ref" ? activeSource.trim() : undefined,
          targetRef: activeMode !== "live-vs-snapshot" ? activeTarget.trim() : undefined,
          name: (opts?.name ?? migrationNameRef.current).trim() || undefined,
          save: false,
          acceptRenameIds: opts?.renameIds ?? acceptRenameIdsRef.current,
          confirmDestructive: true,
          concurrentIndexes: opts?.concurrent ?? concurrentIndexesRef.current,
        });
        setGenerated(preview);
      } catch (err: any) {
        setError(err?.message ?? "Failed to generate migration preview");
      } finally {
        setIsGeneratingPreview(false);
      }
    },
    [projectId, mode, sourceRef, targetRef],
  );

  const runDiff = useCallback(
    async (opts?: { mode?: SchemaDiffMode; sourceRef?: string; targetRef?: string }) => {
      if (!projectId) return;
      const activeMode = opts?.mode ?? mode;
      const activeSource = opts?.sourceRef ?? sourceRef;
      const activeTarget = opts?.targetRef ?? targetRef;

      if (!hasRequiredRefs(activeMode, activeSource, activeTarget)) {
        setDiffResult(null);
        setGenerated(null);
        return;
      }

      setIsScanning(true);
      setError(null);
      setConfirmDestructive(false);
      setAcceptRenameIds([]);

      try {
        const diff = await migrationService.diffSchema({
          projectId,
          mode: activeMode,
          sourceRef: activeMode === "ref-vs-ref" ? activeSource.trim() : undefined,
          targetRef: activeMode !== "live-vs-snapshot" ? activeTarget.trim() : undefined,
          detectRenames: true,
        });
        setDiffResult(diff);

        if (diff.hasChanges) {
          await generatePreview({
            mode: activeMode,
            sourceRef: activeSource,
            targetRef: activeTarget,
            renameIds: [],
          });
        } else {
          setGenerated(null);
        }
      } catch (err: any) {
        setDiffResult(null);
        setGenerated(null);
        setError(err?.message ?? "Failed to diff schema");
      } finally {
        setIsScanning(false);
      }
    },
    [projectId, mode, sourceRef, targetRef, generatePreview],
  );

  // Auto-scan when dialog opens in live-vs-snapshot mode (or when refs are already set)
  useEffect(() => {
    if (!open || !projectId) return;
    if (hasRequiredRefs(mode, sourceRef, targetRef)) {
      void runDiff();
    }
    // Intentionally trigger on dialog open or mode/ref changes
  }, [open, projectId, mode, sourceRef, targetRef, runDiff]);

  const toggleRenameId = useCallback(
    (itemId: string) => {
      const nextIds = toggleRenameCandidateId(acceptRenameIds, itemId);
      setAcceptRenameIds(nextIds);
      void generatePreview({ renameIds: nextIds });
    },
    [acceptRenameIds, generatePreview],
  );

  const toggleConcurrentIndexes = useCallback(
    (checked: boolean) => {
      setConcurrentIndexes(checked);
      if (diffResult?.hasChanges) {
        void generatePreview({ concurrent: checked });
      }
    },
    [diffResult?.hasChanges, generatePreview],
  );

  const filteredItems = useMemo(
    () => filterDiffItems(diffResult?.items ?? [], severityFilter),
    [diffResult?.items, severityFilter],
  );

  const groupedItems = useMemo(() => groupDiffItemsByTarget(filteredItems), [filteredItems]);

  const canSave = useMemo(
    () =>
      canSaveGeneratedMigration({
        generated,
        confirmDestructive,
        isSaving,
      }),
    [generated, confirmDestructive, isSaving],
  );

  const saveMigration = useCallback(
    async (stageInGit = false) => {
      if (!projectId || !canSave) return;

      setIsSaving(true);
      setError(null);
      try {
        const saved = await migrationService.generateFromDiff({
          projectId,
          mode,
          sourceRef: mode === "ref-vs-ref" ? sourceRef.trim() : undefined,
          targetRef: mode !== "live-vs-snapshot" ? targetRef.trim() : undefined,
          name: migrationName.trim() || undefined,
          save: true,
          acceptRenameIds,
          confirmDestructive,
          concurrentIndexes,
        });

        if (stageInGit && projectDir && saved.filepath) {
          await gitService.gitStage(projectDir, [saved.filepath]);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: gitKeys.status(projectDir) }),
            queryClient.invalidateQueries({ queryKey: gitKeys.changes(projectDir) }),
          ]);
        }

        if (dbId) {
          await invalidateDatabase(dbId);
          await queryClient.invalidateQueries({ queryKey: ["mongoMigrations", dbId] });
        } else {
          await queryClient.invalidateQueries({ queryKey: ["projects"] });
        }

        toast.success(
          stageInGit ? "Migration saved & staged in Git" : "Migration saved successfully",
          {
            description: saved.filename,
          },
        );
        onSaved?.();
      } catch (err: any) {
        const message = err?.message ?? "Failed to save migration";
        setError(message);
        toast.error("Failed to save migration", { description: message });
      } finally {
        setIsSaving(false);
      }
    },
    [
      projectId,
      canSave,
      mode,
      sourceRef,
      targetRef,
      migrationName,
      acceptRenameIds,
      confirmDestructive,
      concurrentIndexes,
      projectDir,
      dbId,
      queryClient,
      invalidateDatabase,
      onSaved,
    ],
  );

  return {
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
    filteredItems,
    groupedItems,
    generated,
    isScanning,
    isGeneratingPreview,
    isSaving,
    error,
    canSave,
    runDiff,
    generatePreview,
    saveMigration,
  };
}
