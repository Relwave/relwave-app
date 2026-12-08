import { useMemo, useState, useCallback, useRef, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Copy,
  Database,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { IndexHealthEntry, IndexHealthStatus } from "@/services/bridge/indexHealth";
import {
  migrationService,
  type ScaffoldIndexMigrationParams,
  type ScaffoldIndexMigrationResult,
} from "@/services/bridge/migration";
import { indexHealthKeys, useIndexHealth } from "../hooks/useIndexHealth";
import { useProjectByDatabaseId } from "@/features/project/hooks/useProjectQueries";
import { useInvalidateCache } from "@/features/project/hooks/useDbQueries";

export type IndexHealthFilter = "all" | IndexHealthStatus;
export type IndexSortKey = "name" | "tableOrCollection" | "scans" | "sizeBytes" | "status";
export type SortDirection = "asc" | "desc";

/**
 * Filters index health entries by status pill and case-insensitive search term
 * matching index name, table/collection, schema, or indexed columns.
 */
export function filterIndexHealthEntries(
  entries: IndexHealthEntry[],
  statusFilter: IndexHealthFilter,
  searchTerm: string,
): IndexHealthEntry[] {
  const query = searchTerm.trim().toLowerCase();

  return entries.filter((entry) => {
    if (statusFilter !== "all" && entry.status !== statusFilter) {
      return false;
    }
    if (!query) {
      return true;
    }

    const haystack = [entry.name, entry.tableOrCollection, entry.schema ?? "", ...entry.columns]
      .join(" ")
      .toLowerCase();

    return haystack.includes(query);
  });
}

/**
 * Formats a byte count into a human-readable size string (e.g. `0 B`, `12.5 KB`, `4.2 MB`).
 * Returns `"—"` when the value is missing or negative.
 */
export function formatIndexBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes === 0) return "0 B";

  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  if (exponent === 0) {
    return `${Math.round(value)} B`;
  }
  return `${value.toFixed(1)} ${units[exponent]}`;
}

/**
 * Computes a stable unique selection key for an index health entry.
 */
export function getIndexSelectionKey(
  entry: Pick<IndexHealthEntry, "schema" | "tableOrCollection" | "name">,
): string {
  return `${entry.schema ?? ""}::${entry.tableOrCollection}::${entry.name}`;
}

/**
 * Toggles an index selection key in a list of selected keys.
 */
export function toggleSelectedIndexKey(selected: string[], key: string): string[] {
  if (selected.includes(key)) {
    return selected.filter((k) => k !== key);
  }
  return [...selected, key];
}

/**
 * Returns true if the index entry is eligible for drop migration scaffolding
 * (must be `unused` or `duplicate` and not a primary key index).
 */
export function isDroppableIndexEntry(entry: IndexHealthEntry): boolean {
  return (entry.status === "unused" || entry.status === "duplicate") && !entry.primary;
}

/**
 * Builds the `migration.scaffoldIndexMigration` RPC payload for dropping selected indexes.
 */
export function buildScaffoldDropPayload(
  projectId: string,
  entries: IndexHealthEntry[],
  options?: {
    save?: boolean;
    confirmDestructive?: boolean;
    concurrentIndexes?: boolean;
    name?: string;
  },
): ScaffoldIndexMigrationParams {
  return {
    projectId,
    name: options?.name ?? `drop_${entries.length}_indexes`,
    save: options?.save ?? false,
    confirmDestructive: options?.confirmDestructive ?? false,
    concurrentIndexes: options?.concurrentIndexes ?? false,
    dropIndexes: entries.map((entry) => ({
      schema: entry.schema,
      tableOrCollection: entry.tableOrCollection,
      indexName: entry.name,
      columns: entry.columns,
      ...(entry.unique !== undefined ? { unique: entry.unique } : {}),
      ...(entry.indexType !== undefined ? { indexType: entry.indexType } : {}),
      ...(entry.sqlDefinition !== undefined ? { sqlDefinition: entry.sqlDefinition } : {}),
      ...(entry.predicate !== undefined ? { predicate: entry.predicate } : {}),
      ...(entry.isPartial !== undefined ? { isPartial: entry.isPartial } : {}),
    })),
  };
}

interface IndexHealthPanelProps {
  dbId: string;
  projectId?: string;
  enabled?: boolean;
  tableOrCollection?: string;
}

const FILTER_OPTIONS: Array<{ value: IndexHealthFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "unused", label: "Unused" },
  { value: "duplicate", label: "Duplicate" },
  { value: "healthy", label: "Healthy" },
];

/**
 * Interactive Index Health diagnostics panel showing summary metrics,
 * status filter pills, search, and a sortable table with redundancy tooltips.
 */
export function IndexHealthPanel({
  dbId,
  projectId,
  enabled = true,
  tableOrCollection,
}: IndexHealthPanelProps) {
  const queryClient = useQueryClient();
  const { invalidateDatabase } = useInvalidateCache();
  const { data: resolvedProject } = useProjectByDatabaseId(projectId ? undefined : dbId);
  const effectiveProjectId = projectId ?? resolvedProject?.id;

  const { data, isLoading, isFetching, error, refetch } = useIndexHealth(
    dbId,
    enabled,
    tableOrCollection,
  );

  const [statusFilter, setStatusFilter] = useState<IndexHealthFilter>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [sortKey, setSortKey] = useState<IndexSortKey>("status");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  const [dropDialogOpen, setDropDialogOpen] = useState(false);
  const [dropPreview, setDropPreview] = useState<ScaffoldIndexMigrationResult | null>(null);
  const [previewedEntries, setPreviewedEntries] = useState<IndexHealthEntry[]>([]);
  const [isPreviewingDrop, setIsPreviewingDrop] = useState(false);
  const [isSavingDrop, setIsSavingDrop] = useState(false);
  const [confirmDestructive, setConfirmDestructive] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const dropPreviewRequestIdRef = useRef(0);
  const [previewProjectId, setPreviewProjectId] = useState<string | null>(null);

  const handleSort = (key: IndexSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "sizeBytes" || key === "scans" ? "desc" : "asc");
    }
  };

  const duplicateMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!data?.duplicateIndexes) return map;
    for (const pair of data.duplicateIndexes) {
      const key = `${pair.tableOrCollection}:${pair.indexName}`;
      map.set(key, pair.redundantWith);
    }
    return map;
  }, [data?.duplicateIndexes]);

  const filteredAndSorted = useMemo(() => {
    const entries = data?.indexes ?? [];
    const filtered = filterIndexHealthEntries(entries, statusFilter, searchTerm);
    const statusWeight: Record<IndexHealthStatus, number> = {
      duplicate: 3,
      unused: 2,
      healthy: 1,
    };

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = a.name.localeCompare(b.name);
          break;
        case "tableOrCollection":
          cmp = a.tableOrCollection.localeCompare(b.tableOrCollection);
          break;
        case "scans":
          cmp = (a.scans ?? -1) - (b.scans ?? -1);
          break;
        case "sizeBytes":
          cmp = (a.sizeBytes ?? -1) - (b.sizeBytes ?? -1);
          break;
        case "status":
          cmp = statusWeight[a.status] - statusWeight[b.status];
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [data?.indexes, statusFilter, searchTerm, sortKey, sortDir]);

  const selectedEntries = useMemo(() => {
    const entries = data?.indexes ?? [];
    const selectedSet = new Set(selectedKeys);
    return entries.filter(
      (entry) => isDroppableIndexEntry(entry) && selectedSet.has(getIndexSelectionKey(entry)),
    );
  }, [data?.indexes, selectedKeys]);

  const visibleDroppableKeys = useMemo(
    () => filteredAndSorted.filter(isDroppableIndexEntry).map(getIndexSelectionKey),
    [filteredAndSorted],
  );

  const allVisibleDroppableSelected =
    visibleDroppableKeys.length > 0 &&
    visibleDroppableKeys.every((key) => selectedKeys.includes(key));

  const toggleAllVisibleDroppable = () => {
    if (allVisibleDroppableSelected) {
      const visibleSet = new Set(visibleDroppableKeys);
      setSelectedKeys((prev) => prev.filter((k) => !visibleSet.has(k)));
    } else {
      setSelectedKeys((prev) => Array.from(new Set([...prev, ...visibleDroppableKeys])));
    }
  };

  const closeDropDialog = useCallback(() => {
    dropPreviewRequestIdRef.current += 1;
    setIsPreviewingDrop(false);
    setDropDialogOpen(false);
    setDropPreview(null);
    setPreviewedEntries([]);
    setDropError(null);
    setConfirmDestructive(false);
    setPreviewProjectId(null);
  }, []);

  const handleOpenDropScaffold = useCallback(async () => {
    if (selectedEntries.length === 0 || isSavingDrop) return;
    if (!effectiveProjectId) {
      toast.error("No project linked", {
        description: "Link this database to a project to scaffold drop migrations.",
      });
      return;
    }
    const requestId = ++dropPreviewRequestIdRef.current;
    const snapshot = [...selectedEntries];
    setPreviewProjectId(effectiveProjectId);
    setPreviewedEntries(snapshot);
    setDropPreview(null);
    setDropDialogOpen(true);
    setConfirmDestructive(false);
    setDropError(null);
    setIsPreviewingDrop(true);
    try {
      const preview = await migrationService.scaffoldIndexMigration(
        buildScaffoldDropPayload(effectiveProjectId, snapshot, {
          save: false,
          confirmDestructive: false,
        }),
      );
      if (dropPreviewRequestIdRef.current !== requestId) return;
      setDropPreview(preview);
    } catch (err: any) {
      if (dropPreviewRequestIdRef.current !== requestId) return;
      setDropPreview(null);
      setDropError(err?.message ?? "Failed to preview drop migration");
    } finally {
      if (dropPreviewRequestIdRef.current === requestId) {
        setIsPreviewingDrop(false);
      }
    }
  }, [effectiveProjectId, selectedEntries, isSavingDrop]);

  useEffect(() => {
    if (
      dropPreview &&
      previewProjectId &&
      previewProjectId !== effectiveProjectId &&
      !isSavingDrop
    ) {
      closeDropDialog();
    }
  }, [effectiveProjectId, previewProjectId, dropPreview, isSavingDrop, closeDropDialog]);

  const handleConfirmSaveDrop = useCallback(async () => {
    if (
      !effectiveProjectId ||
      !previewProjectId ||
      effectiveProjectId !== previewProjectId ||
      previewedEntries.length === 0 ||
      !dropPreview ||
      !confirmDestructive ||
      isSavingDrop
    ) {
      return;
    }
    const saveSessionId = dropPreviewRequestIdRef.current;
    setIsSavingDrop(true);
    setDropError(null);
    try {
      const saved = await migrationService.scaffoldIndexMigration(
        buildScaffoldDropPayload(previewProjectId, previewedEntries, {
          save: true,
          confirmDestructive: true,
        }),
      );
      await invalidateDatabase(dbId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["mongoMigrations", dbId] }),
        queryClient.invalidateQueries({
          queryKey: indexHealthKeys.detail(dbId, tableOrCollection),
        }),
      ]);
      toast.success("Drop migration saved", { description: saved.filename });
      if (dropPreviewRequestIdRef.current === saveSessionId) {
        setSelectedKeys([]);
        closeDropDialog();
      }
    } catch (err: any) {
      if (dropPreviewRequestIdRef.current === saveSessionId) {
        const msg = err?.message ?? "Failed to save drop migration";
        setDropError(msg);
        toast.error("Failed to save drop migration", { description: msg });
      }
    } finally {
      setIsSavingDrop(false);
    }
  }, [
    effectiveProjectId,
    previewProjectId,
    previewedEntries,
    dropPreview,
    confirmDestructive,
    isSavingDrop,
    invalidateDatabase,
    dbId,
    queryClient,
    tableOrCollection,
    closeDropDialog,
  ]);

  const renderSortIcon = (key: IndexSortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 ml-1 opacity-40" />;
    }
    return sortDir === "asc" ? (
      <ArrowUp className="h-3 w-3 ml-1 text-primary" />
    ) : (
      <ArrowDown className="h-3 w-3 ml-1 text-primary" />
    );
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted-foreground">
        <Spinner className="h-6 w-6" />
        <p className="text-xs">Analyzing database index health…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">Failed to load index health</p>
            <p className="font-mono break-all opacity-90">{(error as Error).message}</p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => refetch()}
          className="h-7 text-xs shrink-0"
        >
          Retry
        </Button>
      </div>
    );
  }

  const summary = data?.summary ?? {
    total: 0,
    unusedCount: 0,
    duplicateCount: 0,
    totalSizeBytes: 0,
  };

  return (
    <TooltipProvider>
      <div className="space-y-4">
        {/* Header Bar */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {data?.dialect && (
              <Badge variant="outline" className="text-metadata font-mono uppercase">
                {data.dialect}
              </Badge>
            )}
            <span className="text-xs text-muted-foreground tabular-nums">
              {filteredAndSorted.length} of {summary.total} indexes shown
            </span>
          </div>

          <div className="flex items-center gap-2">
            {selectedEntries.length > 0 && (
              <Button
                size="sm"
                variant="default"
                onClick={handleOpenDropScaffold}
                disabled={!effectiveProjectId || isSavingDrop}
                title={
                  effectiveProjectId
                    ? "Preview and scaffold a migration to drop selected unused/duplicate indexes"
                    : "Link this database to a project to scaffold migrations"
                }
                className="h-7 text-ui gap-1.5 bg-action text-action-foreground hover:bg-[var(--action-hover)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Scaffold Drop Migration ({selectedEntries.length})
              </Button>
            )}

            <Button
              size="sm"
              variant="outline"
              onClick={() => refetch()}
              disabled={isFetching}
              className="h-7 text-ui gap-1.5"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Card className="border-border bg-card">
            <CardContent className="p-3">
              <div className="text-metadata text-muted-foreground flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5" />
                Total Indexes
              </div>
              <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.total}</div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card">
            <CardContent className="p-3">
              <div className="text-metadata text-muted-foreground flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                Unused Indexes
              </div>
              <div className="text-xl font-bold font-mono tabular-nums mt-1 text-warning">
                {summary.unusedCount}
              </div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card">
            <CardContent className="p-3">
              <div className="text-metadata text-muted-foreground flex items-center gap-1.5">
                <Copy className="h-3.5 w-3.5 text-destructive" />
                Duplicate Indexes
              </div>
              <div className="text-xl font-bold font-mono tabular-nums mt-1 text-destructive">
                {summary.duplicateCount}
              </div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card">
            <CardContent className="p-3">
              <div className="text-metadata text-muted-foreground flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                Total Size
              </div>
              <div className="text-xl font-bold font-mono tabular-nums mt-1">
                {formatIndexBytes(summary.totalSizeBytes)}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Filter Pills & Search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {FILTER_OPTIONS.map((opt) => {
              const active = statusFilter === opt.value;
              return (
                <Button
                  key={opt.value}
                  size="sm"
                  variant="outline"
                  onClick={() => setStatusFilter(opt.value)}
                  className={cn(
                    "h-7 text-metadata px-2.5 rounded-full",
                    active
                      ? "bg-selection text-foreground border-border hover:bg-selection"
                      : "bg-transparent text-muted-foreground border-border hover:bg-accent hover:text-foreground",
                  )}
                >
                  {opt.label}
                </Button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
            <Input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search index, table, column…"
              className="h-7 pl-8 text-xs"
            />
          </div>
        </div>

        {/* Sortable Table */}
        {filteredAndSorted.length === 0 ? (
          <div className="rounded-lg border border-border bg-card py-12 text-center text-muted-foreground">
            <KeyRound className="h-8 w-8 mx-auto mb-2 opacity-30" />
            <p className="text-xs">No indexes match the current filter.</p>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-card overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="bg-grid-header hover:bg-grid-header">
                  <TableHead className="w-9">
                    <Checkbox
                      checked={allVisibleDroppableSelected}
                      onCheckedChange={toggleAllVisibleDroppable}
                      disabled={visibleDroppableKeys.length === 0}
                      aria-label="Select all unused or duplicate indexes"
                    />
                  </TableHead>
                  <TableHead>
                    <button
                      type="button"
                      onClick={() => handleSort("name")}
                      className="flex items-center text-xs font-medium hover:text-foreground"
                    >
                      Index
                      {renderSortIcon("name")}
                    </button>
                  </TableHead>
                  <TableHead>
                    <button
                      type="button"
                      onClick={() => handleSort("tableOrCollection")}
                      className="flex items-center text-xs font-medium hover:text-foreground"
                    >
                      Table / Collection
                      {renderSortIcon("tableOrCollection")}
                    </button>
                  </TableHead>
                  <TableHead className="text-xs font-medium">Columns</TableHead>
                  <TableHead>
                    <button
                      type="button"
                      onClick={() => handleSort("scans")}
                      className="flex items-center text-xs font-medium hover:text-foreground"
                    >
                      Scans
                      {renderSortIcon("scans")}
                    </button>
                  </TableHead>
                  <TableHead>
                    <button
                      type="button"
                      onClick={() => handleSort("sizeBytes")}
                      className="flex items-center text-xs font-medium hover:text-foreground"
                    >
                      Size
                      {renderSortIcon("sizeBytes")}
                    </button>
                  </TableHead>
                  <TableHead>
                    <button
                      type="button"
                      onClick={() => handleSort("status")}
                      className="flex items-center text-xs font-medium hover:text-foreground"
                    >
                      Status
                      {renderSortIcon("status")}
                    </button>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredAndSorted.map((entry) => {
                  const redundantTarget =
                    entry.redundantWith ??
                    duplicateMap.get(`${entry.tableOrCollection}:${entry.name}`);
                  const selectionKey = getIndexSelectionKey(entry);
                  const droppable = isDroppableIndexEntry(entry);
                  const isSelected = selectedKeys.includes(selectionKey);

                  return (
                    <TableRow
                      key={selectionKey}
                      data-state={isSelected ? "selected" : undefined}
                      className="hover:bg-accent/50 data-[state=selected]:bg-selection"
                    >
                      <TableCell>
                        {droppable ? (
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={() =>
                              setSelectedKeys((prev) => toggleSelectedIndexKey(prev, selectionKey))
                            }
                            aria-label={`Select ${entry.name} for drop migration`}
                          />
                        ) : null}
                      </TableCell>
                      <TableCell className="font-mono text-xs font-medium whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{entry.name}</span>
                          {entry.primary && (
                            <Badge variant="secondary" className="text-[10px] px-1 py-0">
                              PK
                            </Badge>
                          )}
                          {entry.unique && !entry.primary && (
                            <Badge variant="outline" className="text-[10px] px-1 py-0">
                              UQ
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs font-mono text-muted-foreground whitespace-nowrap">
                        {entry.schema
                          ? `${entry.schema}.${entry.tableOrCollection}`
                          : entry.tableOrCollection}
                      </TableCell>
                      <TableCell className="text-xs font-mono whitespace-nowrap">
                        {entry.columns.join(", ") || "—"}
                      </TableCell>
                      <TableCell className="text-xs font-mono tabular-nums">
                        {entry.scans !== undefined ? entry.scans.toLocaleString() : "—"}
                      </TableCell>
                      <TableCell className="text-xs font-mono tabular-nums">
                        {formatIndexBytes(entry.sizeBytes)}
                      </TableCell>
                      <TableCell>
                        {entry.status === "duplicate" ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Badge
                                variant="destructive"
                                className="text-[10px] gap-1 cursor-help"
                              >
                                <Copy className="h-2.5 w-2.5" />
                                Duplicate
                              </Badge>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p className="text-xs">
                                {redundantTarget
                                  ? `Redundant with ${redundantTarget}`
                                  : entry.reason || "Duplicate index definition"}
                              </p>
                            </TooltipContent>
                          </Tooltip>
                        ) : entry.status === "unused" ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Badge
                                variant="outline"
                                className="text-metadata gap-1 border-warning/40 bg-warning/10 text-warning cursor-help"
                              >
                                <AlertTriangle className="h-2.5 w-2.5" />
                                Unused
                              </Badge>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p className="text-xs">{entry.reason || "0 index scans recorded"}</p>
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-metadata gap-1 border-success/40 bg-success/10 text-success"
                          >
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            Healthy
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {/* Drop Index Migration Preview & Destructive Confirmation Dialog */}
      <Dialog
        open={dropDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isSavingDrop) {
            closeDropDialog();
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-destructive">
              <ShieldAlert className="h-4 w-4" />
              Scaffold Drop Index Migration
            </DialogTitle>
            <DialogDescription className="text-xs">
              Review the generated migration to drop {previewedEntries.length}{" "}
              {previewedEntries.length === 1 ? "index" : "indexes"}
              {dropPreview?.filename ? ` (${dropPreview.filename})` : ""}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Destructive operation</p>
                <p className="opacity-90 mt-0.5">
                  Dropping indexes can degrade query performance if an index is still needed by
                  infrequent workloads or reporting queries.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {previewedEntries.map((e) => (
                <Badge
                  key={getIndexSelectionKey(e)}
                  variant="outline"
                  className="text-[11px] font-mono"
                >
                  {e.schema ? `${e.schema}.${e.tableOrCollection}` : e.tableOrCollection}.{e.name}
                </Badge>
              ))}
            </div>

            {isPreviewingDrop ? (
              <div className="flex items-center justify-center py-8 gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                Generating drop migration preview…
              </div>
            ) : dropError ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                {dropError}
              </div>
            ) : dropPreview ? (
              <>
                {dropPreview.warnings.length > 0 && (
                  <div className="space-y-1">
                    {dropPreview.warnings.map((w, idx) => (
                      <div
                        key={idx}
                        className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning flex items-start gap-2"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                <ScrollArea className="max-h-60 rounded-md border border-border bg-card">
                  <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words">
                    {dropPreview.content}
                  </pre>
                </ScrollArea>
              </>
            ) : null}

            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="confirm-drop-indexes"
                checked={confirmDestructive}
                onCheckedChange={(checked) => setConfirmDestructive(Boolean(checked))}
                disabled={isPreviewingDrop || isSavingDrop}
              />
              <Label htmlFor="confirm-drop-indexes" className="text-xs cursor-pointer">
                I confirm dropping these selected indexes and want to save this migration.
              </Label>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={closeDropDialog} disabled={isSavingDrop}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleConfirmSaveDrop}
              disabled={isPreviewingDrop || isSavingDrop || !dropPreview || !confirmDestructive}
              className="gap-1.5"
            >
              {isSavingDrop ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save Drop Migration
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
