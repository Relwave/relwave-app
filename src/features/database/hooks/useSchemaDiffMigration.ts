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

export interface PreviewInputSnapshot {
  projectId: string;
  mode: SchemaDiffMode;
  sourceRef: string;
  targetRef: string;
  migrationName: string;
  acceptRenameIds: string[];
  concurrentIndexes: boolean;
}

/**
 * Normalizes diff/preview inputs into a canonical snapshot for comparison.
 */
export function normalizePreviewInputs(params: {
  projectId: string;
  mode: SchemaDiffMode;
  sourceRef: string;
  targetRef: string;
  migrationName?: string;
  acceptRenameIds: string[];
  concurrentIndexes: boolean;
}): PreviewInputSnapshot {
  return {
    projectId: params.projectId,
    mode: params.mode,
    sourceRef: params.mode === "ref-vs-ref" ? params.sourceRef.trim() : "",
    targetRef: params.mode !== "live-vs-snapshot" ? params.targetRef.trim() : "",
    migrationName: (params.migrationName ?? "").trim(),
    acceptRenameIds: [...params.acceptRenameIds].sort(),
    concurrentIndexes: params.concurrentIndexes,
  };
}

/**
 * Returns true when the current inputs match the last successfully previewed inputs.
 */
export function doPreviewInputsMatch(
  snapshot: PreviewInputSnapshot | null,
  current: PreviewInputSnapshot,
): boolean {
  if (!snapshot) return false;
  if (
    snapshot.projectId !== current.projectId ||
    snapshot.mode !== current.mode ||
    snapshot.sourceRef !== current.sourceRef ||
    snapshot.targetRef !== current.targetRef ||
    snapshot.migrationName !== current.migrationName ||
    snapshot.concurrentIndexes !== current.concurrentIndexes ||
    snapshot.acceptRenameIds.length !== current.acceptRenameIds.length
  ) {
    return false;
  }
  return snapshot.acceptRenameIds.every((id, idx) => id === current.acceptRenameIds[idx]);
}

/**
 * Determine whether saving the generated migration is allowed.
 */
export function canSaveGeneratedMigration(params: {
  generated: GeneratedMigrationResult | null;
  confirmDestructive: boolean;
  isSaving: boolean;
  isScanning?: boolean;
  isGeneratingPreview?: boolean;
  hasRequiredRefs?: boolean;
  previewMatchesInputs?: boolean;
}): boolean {
  const {
    generated,
    confirmDestructive,
    isSaving,
    isScanning = false,
    isGeneratingPreview = false,
    hasRequiredRefs: refsValid = true,
    previewMatchesInputs = true,
  } = params;
  if (!generated || isSaving || isScanning || isGeneratingPreview) return false;
  if (!refsValid || !previewMatchesInputs) return false;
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

export interface PendingStageFile {
  filepath: string;
  filename: string;
}

export type StageRecoveryEvent =
  | { type: "stage_failed"; file: PendingStageFile }
  | { type: "stage_succeeded" }
  | { type: "scan_started" }
  | { type: "preview_updated" }
  | { type: "options_changed" }
  | { type: "dismissed" }
  | { type: "dialog_closed" };

/**
 * Reduces Git-staging recovery state independently from schema scans and preview updates.
 * Recovery state is only cleared when staging succeeds, is explicitly dismissed, or the dialog closes.
 */
export function reducePendingStageFile(
  current: PendingStageFile | null,
  event: StageRecoveryEvent,
): PendingStageFile | null {
  switch (event.type) {
    case "stage_failed":
      return event.file;
    case "stage_succeeded":
    case "dismissed":
    case "dialog_closed":
      return null;
    case "scan_started":
    case "preview_updated":
    case "options_changed":
      return current;
  }
}

/**
 * Computes a lowercase SHA-256 hex digest of migration content with CRLF normalized to LF.
 */
export async function computeMigrationContentHash(content: string): Promise<string> {
  const normalized = content.replace(/\r\n/g, "\n");
  const encoded = new TextEncoder().encode(normalized);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto subtle.digest is unavailable for migration content hashing");
  }
  const digestBuffer = await subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digestBuffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export interface UseSchemaDiffMigrationOptions {
  projectId?: string;
  dbId?: string;
  projectDir?: string | null;
  open?: boolean;
  onSaved?: (meta?: { stagingFailed?: boolean }) => void;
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
  const [previewedInputs, setPreviewedInputs] = useState<PreviewInputSnapshot | null>(null);
  const [pendingStageFile, setPendingStageFile] = useState<PendingStageFile | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isGeneratingPreview, setIsGeneratingPreview] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const diffRequestIdRef = useRef(0);
  const previewRequestIdRef = useRef(0);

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

      const activeRenameIds = opts?.renameIds ?? acceptRenameIdsRef.current;
      const activeConcurrent = opts?.concurrent ?? concurrentIndexesRef.current;
      const activeMigrationName = opts?.name ?? migrationNameRef.current;
      const snapshot = normalizePreviewInputs({
        projectId,
        mode: activeMode,
        sourceRef: activeSource,
        targetRef: activeTarget,
        migrationName: activeMigrationName,
        acceptRenameIds: activeRenameIds,
        concurrentIndexes: activeConcurrent,
      });

      const requestId = ++previewRequestIdRef.current;
      setIsGeneratingPreview(true);
      setPreviewedInputs(null);
      setError(null);
      try {
        const preview = await migrationService.generateFromDiff({
          projectId,
          mode: activeMode,
          sourceRef: snapshot.sourceRef || undefined,
          targetRef: snapshot.targetRef || undefined,
          name: snapshot.migrationName || undefined,
          save: false,
          acceptRenameIds: activeRenameIds,
          confirmDestructive: true,
          concurrentIndexes: activeConcurrent,
        });
        if (previewRequestIdRef.current !== requestId) return;
        setConfirmDestructive(false);
        setGenerated(preview);
        setPreviewedInputs(snapshot);
      } catch (err: any) {
        if (previewRequestIdRef.current !== requestId) return;
        setConfirmDestructive(false);
        setGenerated(null);
        setPreviewedInputs(null);
        setError(err?.message ?? "Failed to generate migration preview");
      } finally {
        if (previewRequestIdRef.current === requestId) {
          setIsGeneratingPreview(false);
        }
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

      const scanId = ++diffRequestIdRef.current;
      previewRequestIdRef.current += 1;
      setIsGeneratingPreview(false);
      setPreviewedInputs(null);

      if (!hasRequiredRefs(activeMode, activeSource, activeTarget)) {
        setIsScanning(false);
        setConfirmDestructive(false);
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
        if (diffRequestIdRef.current !== scanId) return;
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
          setPreviewedInputs(null);
        }
      } catch (err: any) {
        if (diffRequestIdRef.current !== scanId) return;
        setDiffResult(null);
        setGenerated(null);
        setPreviewedInputs(null);
        setError(err?.message ?? "Failed to diff schema");
      } finally {
        if (diffRequestIdRef.current === scanId) {
          setIsScanning(false);
        }
      }
    },
    [projectId, mode, sourceRef, targetRef, generatePreview],
  );

  // Auto-scan when dialog opens in live-vs-snapshot mode (or when refs are already set)
  useEffect(() => {
    if (!open || !projectId) {
      setPendingStageFile((prev) => reducePendingStageFile(prev, { type: "dialog_closed" }));
      return;
    }
    if (hasRequiredRefs(mode, sourceRef, targetRef)) {
      void runDiff();
    }
    return () => {
      diffRequestIdRef.current += 1;
      previewRequestIdRef.current += 1;
      setIsScanning(false);
      setIsGeneratingPreview(false);
    };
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

  const currentPreviewInputs = useMemo(
    () =>
      projectId
        ? normalizePreviewInputs({
            projectId,
            mode,
            sourceRef,
            targetRef,
            migrationName,
            acceptRenameIds,
            concurrentIndexes,
          })
        : null,
    [projectId, mode, sourceRef, targetRef, migrationName, acceptRenameIds, concurrentIndexes],
  );

  const previewMatchesInputs = useMemo(
    () =>
      currentPreviewInputs !== null && doPreviewInputsMatch(previewedInputs, currentPreviewInputs),
    [previewedInputs, currentPreviewInputs],
  );

  const refsValid = useMemo(
    () => hasRequiredRefs(mode, sourceRef, targetRef),
    [mode, sourceRef, targetRef],
  );

  const canSave = useMemo(
    () =>
      canSaveGeneratedMigration({
        generated,
        confirmDestructive,
        isSaving,
        isScanning,
        isGeneratingPreview,
        hasRequiredRefs: refsValid,
        previewMatchesInputs,
      }),
    [
      generated,
      confirmDestructive,
      isSaving,
      isScanning,
      isGeneratingPreview,
      refsValid,
      previewMatchesInputs,
    ],
  );

  const dismissPendingStageRetry = useCallback(() => {
    setPendingStageFile((prev) => reducePendingStageFile(prev, { type: "dismissed" }));
  }, []);

  const saveMigration = useCallback(
    async (stageInGit = false) => {
      if (stageInGit && pendingStageFile && projectDir) {
        setIsSaving(true);
        setError(null);
        try {
          await gitService.gitStage(projectDir, [pendingStageFile.filepath]);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: gitKeys.status(projectDir) }),
            queryClient.invalidateQueries({ queryKey: gitKeys.changes(projectDir) }),
          ]);
          const stagedFilename = pendingStageFile.filename;
          setPendingStageFile((prev) => reducePendingStageFile(prev, { type: "stage_succeeded" }));
          toast.success("Migration staged in Git", { description: stagedFilename });
          onSaved?.();
        } catch (stageErr: any) {
          const stageMsg = stageErr?.message ?? "Failed to stage migration in Git";
          setError(
            `Migration saved (${pendingStageFile.filename}), but Git staging failed: ${stageMsg}`,
          );
          toast.warning("Migration saved, but Git staging failed", {
            description: stageMsg,
          });
        } finally {
          setIsSaving(false);
        }
        return;
      }

      if (!projectId || !canSave || !previewedInputs || !generated) return;

      setIsSaving(true);
      setError(null);
      let saved: GeneratedMigrationResult;
      try {
        const expectedContentHash = await computeMigrationContentHash(generated.content);
        saved = await migrationService.generateFromDiff({
          projectId: previewedInputs.projectId,
          mode: previewedInputs.mode,
          sourceRef: previewedInputs.sourceRef || undefined,
          targetRef: previewedInputs.targetRef || undefined,
          name: previewedInputs.migrationName || undefined,
          version: generated.version,
          save: true,
          acceptRenameIds: previewedInputs.acceptRenameIds,
          confirmDestructive,
          concurrentIndexes: previewedInputs.concurrentIndexes,
          expectedContentHash,
        });
      } catch (err: any) {
        const message = err?.message ?? "Failed to save migration";
        setError(message);
        toast.error("Failed to save migration", { description: message });
        setIsSaving(false);
        return;
      }

      if (dbId) {
        await invalidateDatabase(dbId);
        await queryClient.invalidateQueries({ queryKey: ["mongoMigrations", dbId] });
      } else {
        await queryClient.invalidateQueries({ queryKey: ["projects"] });
      }

      if (stageInGit && projectDir && saved.filepath) {
        try {
          await gitService.gitStage(projectDir, [saved.filepath]);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: gitKeys.status(projectDir) }),
            queryClient.invalidateQueries({ queryKey: gitKeys.changes(projectDir) }),
          ]);
          setPendingStageFile((prev) => reducePendingStageFile(prev, { type: "stage_succeeded" }));
          toast.success("Migration saved & staged in Git", {
            description: saved.filename,
          });
          onSaved?.();
        } catch (stageErr: any) {
          const stageMsg = stageErr?.message ?? "Failed to stage migration in Git";
          setPendingStageFile((prev) =>
            reducePendingStageFile(prev, {
              type: "stage_failed",
              file: { filepath: saved.filepath!, filename: saved.filename },
            }),
          );
          setError(`Migration saved (${saved.filename}), but Git staging failed: ${stageMsg}`);
          toast.warning("Migration saved, but Git staging failed", {
            description: stageMsg,
          });
          onSaved?.({ stagingFailed: true });
        } finally {
          setIsSaving(false);
        }
        return;
      }

      toast.success("Migration saved successfully", {
        description: saved.filename,
      });
      onSaved?.();
      setIsSaving(false);
    },
    [
      projectId,
      canSave,
      previewedInputs,
      generated,
      pendingStageFile,
      confirmDestructive,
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
    previewMatchesInputs,
    stagingFailed: Boolean(pendingStageFile),
    hasPendingStageRetry: Boolean(pendingStageFile),
    dismissPendingStageRetry,
    runDiff,
    generatePreview,
    saveMigration,
  };
}
