import { useState, useEffect, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Check,
  Database,
  FileCode2,
  Gauge,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import {
  queryService,
  type ExplainBottleneck,
  type ExplainPlanNode,
  type NormalizedExplainPlan,
} from "@/services/bridge/query";
import {
  aiService,
  type AIPerformanceResult,
  type AIProviderName,
  type AIRecommendedIndex,
} from "@/services/bridge/ai";
import {
  migrationService,
  type ScaffoldIndexMigrationParams,
  type ScaffoldIndexMigrationResult,
} from "@/services/bridge/migration";
import { useAISettings } from "@/features/ai/hooks/useAISettings";
import { useProjectByDatabaseId } from "@/features/project/hooks/useProjectQueries";
import { useDatabase, useInvalidateCache } from "@/features/project/hooks/useDbQueries";

/**
 * Computes the selectivity ratio (`rowsReturned / rowsExamined`) for an execution plan.
 * Returns `null` when inputs are missing, non-finite, or `rowsExamined <= 0`.
 */
export function computeSelectivityRatio(
  rowsExamined?: number,
  rowsReturned?: number,
): number | null {
  if (
    rowsExamined === undefined ||
    rowsReturned === undefined ||
    !Number.isFinite(rowsExamined) ||
    !Number.isFinite(rowsReturned) ||
    rowsExamined <= 0 ||
    rowsReturned < 0
  ) {
    return null;
  }
  return rowsReturned / rowsExamined;
}

/**
 * Recursively counts the total number of operator nodes in an execution plan tree.
 */
export function countPlanNodes(node: ExplainPlanNode | null | undefined): number {
  if (!node) return 0;
  let total = 1;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      total += countPlanNodes(child);
    }
  }
  return total;
}

/**
 * Returns the highest severity level across a list of detected bottlenecks.
 */
export function getWorstSeverity(
  bottlenecks: ExplainBottleneck[],
): "critical" | "warning" | "none" {
  let worst: "critical" | "warning" | "none" = "none";
  for (const b of bottlenecks) {
    if (b.severity === "critical") return "critical";
    if (b.severity === "warning") worst = "warning";
  }
  return worst;
}

/**
 * Returns whether SQL/MQL literals should be redacted by default before sending
 * query plans to the AI provider (`false` for local `ollama`, `true` for cloud providers).
 */
export function shouldDefaultRedactLiterals(provider?: AIProviderName): boolean {
  return provider !== "ollama";
}

/**
 * Builds the `migration.scaffoldIndexMigration` RPC payload for an AI-recommended index.
 */
export function buildScaffoldCreatePayload(
  projectId: string,
  rec: AIRecommendedIndex,
  concurrent = false,
  save = false,
): ScaffoldIndexMigrationParams {
  return {
    projectId,
    name: `add_${rec.indexName}`,
    save,
    concurrentIndexes: concurrent,
    createIndexes: [
      {
        schema: rec.schema,
        tableOrCollection: rec.tableOrCollection,
        indexName: rec.indexName,
        columns: rec.columns,
        unique: rec.unique,
      },
    ],
  };
}

function formatMetricMs(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)} ms`;
}

function formatMetricCount(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString();
}

function formatSelectivity(ratio: number | null): string {
  if (ratio === null) return "—";
  return `${(ratio * 100).toFixed(1)}%`;
}

interface PlanTreeNodeViewProps {
  node: ExplainPlanNode;
  depth?: number;
}

function PlanTreeNodeView({ node, depth = 0 }: PlanTreeNodeViewProps) {
  const [expanded, setExpanded] = useState(true);
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  const isSeqScan = /seq\s*scan|collscan|full\s*scan|table\s*scan/i.test(node.nodeType);

  return (
    <div className={cn("select-text", depth > 0 && "ml-5 border-l border-border/50 pl-3")}>
      <div className="my-1.5 rounded-md border border-border/50 bg-muted/25 p-2.5 hover:bg-muted/40 transition-colors">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            {hasChildren ? (
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="p-0.5 rounded hover:bg-muted text-muted-foreground"
                aria-label={expanded ? "Collapse node" : "Expand node"}
              >
                {expanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="w-4 inline-block" />
            )}

            <Badge
              variant={isSeqScan ? "destructive" : "secondary"}
              className="text-[11px] font-mono"
            >
              {node.nodeType}
            </Badge>

            {node.relation && (
              <span className="text-xs font-medium text-foreground flex items-center gap-1">
                <Database className="h-3 w-3 text-muted-foreground" />
                {node.relation}
              </span>
            )}

            {node.indexName && (
              <Badge
                variant="outline"
                className="text-[11px] font-mono text-emerald-500 border-emerald-500/30"
              >
                idx: {node.indexName}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-3 text-[11px] font-mono text-muted-foreground shrink-0">
            {node.cost !== undefined && (
              <span title="Estimated Cost">cost: {node.cost.toFixed(1)}</span>
            )}
            {node.rows !== undefined && (
              <span title="Estimated Rows">est: {node.rows.toLocaleString()}</span>
            )}
            {node.actualRows !== undefined && (
              <span title="Actual Rows" className="text-foreground">
                act: {node.actualRows.toLocaleString()}
              </span>
            )}
            {node.actualTimeMs !== undefined && (
              <span title="Actual Time" className="text-primary">
                {node.actualTimeMs.toFixed(2)} ms
              </span>
            )}
          </div>
        </div>

        {node.filter && (
          <div className="mt-1.5 pl-5 text-[11px] font-mono text-muted-foreground break-all">
            <span className="text-foreground/70">Filter:</span> {node.filter}
          </div>
        )}
      </div>

      {hasChildren && expanded && (
        <div>
          {node.children.map((child, idx) => (
            <PlanTreeNodeView
              key={`${child.nodeType}-${depth}-${idx}`}
              node={child}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export interface ExplainPlanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dbId: string;
  projectId?: string;
  sql?: string;
  collection?: string;
  filter?: unknown;
  pipeline?: unknown[];
}

const IMPACT_BADGE_STYLES: Record<"high" | "medium" | "low", string> = {
  high: "bg-destructive/15 text-destructive border-destructive/40",
  medium: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/40",
  low: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40",
};

/**
 * Modal dialog displaying a normalized query execution plan, summary metrics,
 * detected bottlenecks, recursive plan tree, raw JSON output, and AI Performance Copilot.
 */
export function ExplainPlanDialog({
  open,
  onOpenChange,
  dbId,
  projectId,
  sql,
  collection,
  filter,
  pipeline,
}: ExplainPlanDialogProps) {
  const queryClient = useQueryClient();
  const { invalidateDatabase } = useInvalidateCache();
  const { settings } = useAISettings();
  const { data: database } = useDatabase(dbId);
  const { data: resolvedProject } = useProjectByDatabaseId(projectId ? undefined : dbId);
  const effectiveProjectId = projectId ?? resolvedProject?.id;

  const [analyze, setAnalyze] = useState(false);
  const [plan, setPlan] = useState<NormalizedExplainPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"tree" | "raw" | "copilot">("tree");
  const [copied, setCopied] = useState(false);
  const [copiedRewrite, setCopiedRewrite] = useState(false);

  const hasToggledRedactRef = useRef(false);
  const [redactLiterals, setRedactLiterals] = useState(() =>
    shouldDefaultRedactLiterals(settings.defaultProvider),
  );
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AIPerformanceResult | null>(null);

  const [scaffoldRec, setScaffoldRec] = useState<AIRecommendedIndex | null>(null);
  const [scaffoldPreview, setScaffoldPreview] = useState<ScaffoldIndexMigrationResult | null>(null);
  const [scaffoldPreviewMeta, setScaffoldPreviewMeta] = useState<{
    projectId: string;
    rec: AIRecommendedIndex;
    concurrent: boolean;
  } | null>(null);
  const [concurrentIndexes, setConcurrentIndexes] = useState(false);
  const [isScaffolding, setIsScaffolding] = useState(false);
  const [isSavingMigration, setIsSavingMigration] = useState(false);
  const [scaffoldError, setScaffoldError] = useState<string | null>(null);

  const explainRequestIdRef = useRef(0);
  const planGenerationRef = useRef(0);
  const copilotRequestIdRef = useRef(0);
  const scaffoldRequestIdRef = useRef(0);

  useEffect(() => {
    if (!hasToggledRedactRef.current) {
      setRedactLiterals(shouldDefaultRedactLiterals(settings.defaultProvider));
    }
  }, [settings.defaultProvider]);

  const runExplain = useCallback(
    async (useAnalyze: boolean) => {
      if (!dbId || (!sql?.trim() && !collection)) return;
      const requestId = ++explainRequestIdRef.current;
      planGenerationRef.current += 1;
      copilotRequestIdRef.current += 1;
      setLoading(true);
      setError(null);
      setAiResult(null);
      setAiError(null);
      setAiLoading(false);
      try {
        const result = await queryService.explainPlan({
          dbId,
          sql: sql?.trim(),
          collection,
          filter,
          pipeline,
          analyze: useAnalyze,
        });
        if (explainRequestIdRef.current !== requestId) return;
        setPlan(result);
      } catch (err: any) {
        if (explainRequestIdRef.current !== requestId) return;
        setError(err?.message ?? String(err));
        setPlan(null);
      } finally {
        if (explainRequestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [dbId, sql, collection, filter, pipeline],
  );

  useEffect(() => {
    if (!open) {
      explainRequestIdRef.current += 1;
      planGenerationRef.current += 1;
      copilotRequestIdRef.current += 1;
      setLoading(false);
      setAiLoading(false);
      return;
    }
    void runExplain(analyze);
    return () => {
      explainRequestIdRef.current += 1;
      planGenerationRef.current += 1;
      copilotRequestIdRef.current += 1;
      setLoading(false);
      setAiLoading(false);
    };
  }, [open, analyze, runExplain]);

  const runAICopilot = useCallback(
    async (skipCache = false) => {
      if (!plan) return;
      const requestId = ++copilotRequestIdRef.current;
      const expectedPlanGen = planGenerationRef.current;
      setAiLoading(true);
      setAiError(null);
      setActiveTab("copilot");
      try {
        const queryText = plan.query || sql?.trim() || collection || "";
        const res = await aiService.analyzePerformance(
          settings,
          {
            dialect: plan.dialect,
            query: queryText,
            plan,
            redactLiterals,
          },
          {
            skipCache,
            datasourceName: database?.name,
          },
        );
        if (
          copilotRequestIdRef.current !== requestId ||
          planGenerationRef.current !== expectedPlanGen
        ) {
          return;
        }
        setAiResult(res);
      } catch (err: any) {
        if (
          copilotRequestIdRef.current !== requestId ||
          planGenerationRef.current !== expectedPlanGen
        ) {
          return;
        }
        setAiError(err?.message ?? String(err));
      } finally {
        if (
          copilotRequestIdRef.current === requestId &&
          planGenerationRef.current === expectedPlanGen
        ) {
          setAiLoading(false);
        }
      }
    },
    [plan, sql, collection, settings, redactLiterals, database?.name],
  );

  const closeScaffoldDialog = useCallback(() => {
    scaffoldRequestIdRef.current += 1;
    setIsScaffolding(false);
    setScaffoldRec(null);
    setScaffoldPreview(null);
    setScaffoldPreviewMeta(null);
    setScaffoldError(null);
  }, []);

  const openScaffoldPreview = useCallback(
    async (rec: AIRecommendedIndex, concurrent = concurrentIndexes) => {
      if (!effectiveProjectId) {
        toast.error("No project linked", {
          description: "Link this database to a project to scaffold index migrations.",
        });
        return;
      }
      const requestId = ++scaffoldRequestIdRef.current;
      const targetProjectId = effectiveProjectId;
      setScaffoldRec(rec);
      setScaffoldPreview(null);
      setScaffoldPreviewMeta(null);
      setScaffoldError(null);
      setIsScaffolding(true);
      try {
        const preview = await migrationService.scaffoldIndexMigration(
          buildScaffoldCreatePayload(targetProjectId, rec, concurrent, false),
        );
        if (scaffoldRequestIdRef.current !== requestId) return;
        setScaffoldPreview(preview);
        setScaffoldPreviewMeta({ projectId: targetProjectId, rec, concurrent });
      } catch (err: any) {
        if (scaffoldRequestIdRef.current !== requestId) return;
        setScaffoldPreview(null);
        setScaffoldPreviewMeta(null);
        setScaffoldError(err?.message ?? "Failed to preview index migration");
      } finally {
        if (scaffoldRequestIdRef.current === requestId) {
          setIsScaffolding(false);
        }
      }
    },
    [effectiveProjectId, concurrentIndexes],
  );

  const handleSaveScaffoldedMigration = useCallback(async () => {
    if (!scaffoldPreview || !scaffoldPreviewMeta) return;
    setIsSavingMigration(true);
    setScaffoldError(null);
    try {
      const saved = await migrationService.scaffoldIndexMigration(
        buildScaffoldCreatePayload(
          scaffoldPreviewMeta.projectId,
          scaffoldPreviewMeta.rec,
          scaffoldPreviewMeta.concurrent,
          true,
        ),
      );
      await invalidateDatabase(dbId);
      await queryClient.invalidateQueries({ queryKey: ["mongoMigrations", dbId] });
      toast.success("Index migration saved", { description: saved.filename });
      closeScaffoldDialog();
    } catch (err: any) {
      const msg = err?.message ?? "Failed to save index migration";
      setScaffoldError(msg);
      toast.error("Failed to save migration", { description: msg });
    } finally {
      setIsSavingMigration(false);
    }
  }, [
    scaffoldPreview,
    scaffoldPreviewMeta,
    invalidateDatabase,
    dbId,
    queryClient,
    closeScaffoldDialog,
  ]);

  const handleCopyText = async (text: string, onCopied: (val: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onCopied(true);
      setTimeout(() => onCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const selectivity = plan ? computeSelectivityRatio(plan.rowsExamined, plan.rowsReturned) : null;
  const nodeCount = plan ? countPlanNodes(plan.planTree) : 0;
  const worstSeverity = plan ? getWorstSeverity(plan.bottlenecks) : "none";

  const shortQuery =
    (sql?.trim() || collection || "").length > 90
      ? (sql?.trim() || collection || "").slice(0, 90).replace(/\s+/g, " ") + "…"
      : (sql?.trim() || collection || "").replace(/\s+/g, " ");

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-4xl max-w-4xl max-h-[85vh] flex flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <div className="flex items-center justify-between gap-4 pr-6">
              <div className="min-w-0">
                <DialogTitle className="flex items-center gap-2 text-base">
                  <Activity className="h-4 w-4 text-primary" />
                  Execution Plan
                  {plan?.dialect && (
                    <Badge variant="outline" className="text-[11px] font-mono uppercase">
                      {plan.dialect}
                    </Badge>
                  )}
                </DialogTitle>
                <DialogDescription className="mt-1 font-mono text-xs truncate">
                  {shortQuery || "No query selected"}
                </DialogDescription>
              </div>
            </div>

            {/* Controls Bar: EXPLAIN vs EXPLAIN ANALYZE + Re-run */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/30 px-3 py-2">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <Switch
                    id="explain-analyze-toggle"
                    checked={analyze}
                    onCheckedChange={setAnalyze}
                    disabled={loading}
                  />
                  <Label
                    htmlFor="explain-analyze-toggle"
                    className="text-xs font-medium cursor-pointer"
                  >
                    {analyze ? "EXPLAIN ANALYZE" : "EXPLAIN (Estimate)"}
                  </Label>
                </div>
                {analyze && (
                  <span className="text-[11px] text-amber-500 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Executes read-only SELECT queries to measure actual timings
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 mr-1">
                  <Switch
                    id="copilot-redact-toggle"
                    checked={redactLiterals}
                    onCheckedChange={(checked) => {
                      hasToggledRedactRef.current = true;
                      setRedactLiterals(checked);
                    }}
                    disabled={aiLoading}
                  />
                  <Label
                    htmlFor="copilot-redact-toggle"
                    className="text-xs text-muted-foreground cursor-pointer"
                    title="Strip literal values from query & plan before sending to AI"
                  >
                    Redact literals
                  </Label>
                </div>

                <Button
                  size="sm"
                  variant="default"
                  onClick={() => runAICopilot(false)}
                  disabled={loading || aiLoading || !plan}
                  className="h-7 text-xs gap-1.5"
                >
                  {aiLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Analyze with AI Copilot
                </Button>

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => runExplain(analyze)}
                  disabled={loading || (!sql?.trim() && !collection)}
                  className="h-7 text-xs gap-1.5"
                >
                  {loading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Re-run
                </Button>
              </div>
            </div>
          </DialogHeader>

          {/* Body */}
          <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
            {loading ? (
              <div className="flex-1 flex flex-col items-center justify-center py-12 text-muted-foreground gap-2">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <span className="text-xs">
                  {analyze ? "Running EXPLAIN ANALYZE…" : "Computing execution plan…"}
                </span>
              </div>
            ) : error ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold">Failed to compute execution plan</p>
                  <p className="font-mono break-all opacity-90">{error}</p>
                </div>
              </div>
            ) : plan ? (
              <>
                {/* Summary Metrics Bar */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 shrink-0">
                  <div className="rounded-md border border-border/40 bg-muted/20 p-2.5">
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      Execution Time
                    </div>
                    <div className="text-sm font-semibold font-mono mt-0.5">
                      {formatMetricMs(plan.executionTimeMs)}
                    </div>
                  </div>

                  <div className="rounded-md border border-border/40 bg-muted/20 p-2.5">
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      Planning Time
                    </div>
                    <div className="text-sm font-semibold font-mono mt-0.5">
                      {formatMetricMs(plan.planningTimeMs)}
                    </div>
                  </div>

                  <div className="rounded-md border border-border/40 bg-muted/20 p-2.5">
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <Gauge className="h-3 w-3" />
                      Total Cost
                    </div>
                    <div className="text-sm font-semibold font-mono mt-0.5">
                      {plan.totalCost !== undefined ? plan.totalCost.toFixed(2) : "—"}
                    </div>
                  </div>

                  <div className="rounded-md border border-border/40 bg-muted/20 p-2.5">
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <Layers className="h-3 w-3" />
                      Examined / Returned
                    </div>
                    <div className="text-sm font-semibold font-mono mt-0.5">
                      {formatMetricCount(plan.rowsExamined)} /{" "}
                      {formatMetricCount(plan.rowsReturned)}
                    </div>
                  </div>

                  <div className="rounded-md border border-border/40 bg-muted/20 p-2.5">
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <Activity className="h-3 w-3" />
                      Selectivity
                    </div>
                    <div className="text-sm font-semibold font-mono mt-0.5">
                      {formatSelectivity(selectivity)}
                    </div>
                  </div>
                </div>

                {/* Bottleneck Alerts */}
                {plan.bottlenecks.length > 0 ? (
                  <div className="space-y-1.5 shrink-0 max-h-36 overflow-y-auto pr-1">
                    {plan.bottlenecks.map((b, idx) => {
                      const isCritical = b.severity === "critical";
                      return (
                        <div
                          key={`${b.type}-${idx}`}
                          className={cn(
                            "rounded-md border px-3 py-2 text-xs flex items-start gap-2.5",
                            isCritical
                              ? "border-destructive/50 bg-destructive/10 text-destructive"
                              : "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
                          )}
                        >
                          {isCritical ? (
                            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge
                                variant={isCritical ? "destructive" : "outline"}
                                className="text-[10px] font-mono uppercase"
                              >
                                {b.type}
                              </Badge>
                              {b.target && (
                                <span className="font-mono font-semibold">{b.target}</span>
                              )}
                            </div>
                            <p className="mt-1 text-foreground/90">{b.details}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-2 shrink-0">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>No execution bottlenecks detected.</span>
                  </div>
                )}

                {/* Plan Tree, Raw JSON, & Copilot Insights Tabs */}
                <Tabs
                  value={activeTab}
                  onValueChange={(v) => setActiveTab(v as "tree" | "raw" | "copilot")}
                  className="flex-1 min-h-0 flex flex-col"
                >
                  <div className="flex items-center justify-between gap-2 shrink-0">
                    <TabsList className="h-8">
                      <TabsTrigger value="tree" className="text-xs gap-1.5">
                        <Layers className="h-3.5 w-3.5" />
                        Plan Tree ({nodeCount} {nodeCount === 1 ? "node" : "nodes"})
                      </TabsTrigger>
                      <TabsTrigger value="raw" className="text-xs gap-1.5">
                        <FileCode2 className="h-3.5 w-3.5" />
                        Raw JSON
                      </TabsTrigger>
                      <TabsTrigger value="copilot" className="text-xs gap-1.5">
                        <Sparkles className="h-3.5 w-3.5" />
                        Copilot Insights
                        {aiResult && aiResult.recommendedIndexes.length > 0 && (
                          <Badge variant="secondary" className="ml-0.5 h-4 px-1 text-[10px]">
                            {aiResult.recommendedIndexes.length}
                          </Badge>
                        )}
                      </TabsTrigger>
                    </TabsList>

                    {worstSeverity !== "none" && (
                      <Badge
                        variant={worstSeverity === "critical" ? "destructive" : "secondary"}
                        className="text-[10px]"
                      >
                        {plan.bottlenecks.length}{" "}
                        {plan.bottlenecks.length === 1 ? "bottleneck" : "bottlenecks"}
                      </Badge>
                    )}
                  </div>

                  <TabsContent value="tree" className="flex-1 min-h-0 mt-2">
                    <ScrollArea className="h-full max-h-[38vh] pr-3">
                      <PlanTreeNodeView node={plan.planTree} />
                    </ScrollArea>
                  </TabsContent>

                  <TabsContent value="raw" className="flex-1 min-h-0 mt-2 relative">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        handleCopyText(JSON.stringify(plan.rawPlan, null, 2), setCopied)
                      }
                      className="absolute top-2 right-4 z-10 h-7 text-xs gap-1"
                    >
                      {copied ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </>
                      )}
                    </Button>
                    <ScrollArea className="h-full max-h-[38vh] rounded-md border border-border/50 bg-muted/30">
                      <pre className="p-3 text-xs font-mono text-foreground/90 whitespace-pre-wrap break-words">
                        {JSON.stringify(plan.rawPlan, null, 2)}
                      </pre>
                    </ScrollArea>
                  </TabsContent>

                  <TabsContent value="copilot" className="flex-1 min-h-0 mt-2">
                    <ScrollArea className="h-full max-h-[38vh] pr-3">
                      {aiLoading ? (
                        <div className="flex flex-col items-center justify-center py-10 text-muted-foreground gap-2">
                          <Loader2 className="h-5 w-5 animate-spin text-primary" />
                          <span className="text-xs">Analyzing execution plan with AI Copilot…</span>
                        </div>
                      ) : aiError ? (
                        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2">
                            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                            <div className="space-y-1">
                              <p className="font-semibold">AI Copilot analysis failed</p>
                              <p className="font-mono break-all opacity-90">{aiError}</p>
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => runAICopilot(true)}
                            className="h-7 text-xs shrink-0"
                          >
                            Retry
                          </Button>
                        </div>
                      ) : !aiResult ? (
                        <div className="rounded-lg border border-dashed border-border/60 py-10 text-center text-muted-foreground space-y-2">
                          <Sparkles className="h-6 w-6 mx-auto opacity-40" />
                          <p className="text-xs">
                            Click <strong>Analyze with AI Copilot</strong> to get query rewrite and
                            index recommendations.
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-3 pb-2">
                          {/* Summary Header */}
                          <div className="rounded-lg border border-border/50 bg-muted/25 p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    "text-[11px] uppercase font-mono",
                                    IMPACT_BADGE_STYLES[aiResult.estimatedImpact],
                                  )}
                                >
                                  {aiResult.estimatedImpact} impact
                                </Badge>
                                {aiResult.redacted && (
                                  <Badge
                                    variant="outline"
                                    className="text-[11px] gap-1 border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                                  >
                                    <ShieldCheck className="h-3 w-3" />
                                    Redacted
                                  </Badge>
                                )}
                                {aiResult.cached && (
                                  <Badge variant="secondary" className="text-[11px]">
                                    Cached
                                  </Badge>
                                )}
                              </div>

                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => runAICopilot(true)}
                                className="h-6 text-[11px] gap-1 text-muted-foreground"
                                title="Re-analyze bypassing cache"
                              >
                                <RefreshCw className="h-3 w-3" />
                                Refresh
                              </Button>
                            </div>

                            <p className="text-xs text-foreground/90 leading-relaxed">
                              {aiResult.summary}
                            </p>
                          </div>

                          {/* Warnings */}
                          {aiResult.warnings.length > 0 && (
                            <div className="space-y-1.5">
                              {aiResult.warnings.map((w, idx) => (
                                <div
                                  key={idx}
                                  className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400 flex items-start gap-2"
                                >
                                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Rewritten Query */}
                          {aiResult.rewrittenQuery && (
                            <div className="rounded-lg border border-border/50 bg-muted/20 p-3 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold flex items-center gap-1.5">
                                  <FileCode2 className="h-3.5 w-3.5 text-primary" />
                                  Suggested Query Rewrite
                                </span>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    handleCopyText(aiResult.rewrittenQuery!, setCopiedRewrite)
                                  }
                                  className="h-6 text-[11px] gap-1"
                                >
                                  {copiedRewrite ? (
                                    <>
                                      <Check className="h-3 w-3 text-emerald-500" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" />
                                      Copy
                                    </>
                                  )}
                                </Button>
                              </div>
                              <pre className="rounded bg-background/70 border border-border/40 p-2.5 text-xs font-mono whitespace-pre-wrap break-words">
                                {aiResult.rewrittenQuery}
                              </pre>
                            </div>
                          )}

                          {/* Recommended Indexes */}
                          {aiResult.recommendedIndexes.length > 0 && (
                            <div className="space-y-2">
                              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                Recommended Indexes ({aiResult.recommendedIndexes.length})
                              </h4>
                              {aiResult.recommendedIndexes.map((rec, idx) => (
                                <div
                                  key={`${rec.indexName}-${idx}`}
                                  className="rounded-lg border border-border/50 bg-muted/20 p-3 space-y-2"
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-xs font-mono font-semibold">
                                          {rec.indexName}
                                        </span>
                                        <Badge variant="outline" className="text-[10px] font-mono">
                                          {rec.schema
                                            ? `${rec.schema}.${rec.tableOrCollection}`
                                            : rec.tableOrCollection}
                                        </Badge>
                                        {rec.unique && (
                                          <Badge variant="secondary" className="text-[10px]">
                                            UNIQUE
                                          </Badge>
                                        )}
                                      </div>
                                      <p className="mt-1 text-xs text-muted-foreground">
                                        {rec.reason}
                                      </p>
                                    </div>

                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => openScaffoldPreview(rec)}
                                      disabled={!effectiveProjectId}
                                      title={
                                        effectiveProjectId
                                          ? "Preview and save migration for this index"
                                          : "Link this database to a project to scaffold migrations"
                                      }
                                      className="h-7 text-xs gap-1.5 shrink-0"
                                    >
                                      <Wrench className="h-3 w-3" />
                                      Scaffold Migration
                                    </Button>
                                  </div>

                                  <pre className="rounded bg-background/70 border border-border/40 p-2 text-[11px] font-mono whitespace-pre-wrap break-all">
                                    {rec.ddlPreview}
                                  </pre>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Drop Candidates */}
                          {aiResult.dropCandidates.length > 0 && (
                            <div className="space-y-1.5">
                              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                Drop Candidates ({aiResult.dropCandidates.length})
                              </h4>
                              {aiResult.dropCandidates.map((cand, idx) => (
                                <div
                                  key={`${cand.indexName}-${idx}`}
                                  className="rounded-md border border-border/40 bg-muted/15 px-3 py-2 text-xs flex items-start justify-between gap-2"
                                >
                                  <div>
                                    <span className="font-mono font-semibold">
                                      {cand.indexName}
                                    </span>
                                    <span className="text-muted-foreground ml-1.5 font-mono">
                                      on{" "}
                                      {cand.schema
                                        ? `${cand.schema}.${cand.tableOrCollection}`
                                        : cand.tableOrCollection}
                                    </span>
                                    <p className="text-muted-foreground mt-0.5">{cand.reason}</p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </ScrollArea>
                  </TabsContent>
                </Tabs>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      {/* Index Migration Scaffold Preview Dialog */}
      <Dialog
        open={Boolean(scaffoldRec)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isSavingMigration) {
            closeScaffoldDialog();
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Wrench className="h-4 w-4 text-primary" />
              Scaffold Index Migration
            </DialogTitle>
            <DialogDescription className="text-xs font-mono">
              {scaffoldPreview?.filename ?? scaffoldRec?.indexName}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {scaffoldPreview?.format === "sql" && (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="scaffold-concurrent-idx"
                  checked={concurrentIndexes}
                  onCheckedChange={(checked) => {
                    const next = Boolean(checked);
                    setConcurrentIndexes(next);
                    if (scaffoldRec) {
                      void openScaffoldPreview(scaffoldRec, next);
                    }
                  }}
                  disabled={isScaffolding || isSavingMigration}
                />
                <Label htmlFor="scaffold-concurrent-idx" className="text-xs cursor-pointer">
                  Use concurrent index creation where supported (CONCURRENTLY)
                </Label>
              </div>
            )}

            {isScaffolding ? (
              <div className="flex items-center justify-center py-8 gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                Generating migration preview…
              </div>
            ) : scaffoldError ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                {scaffoldError}
              </div>
            ) : scaffoldPreview ? (
              <>
                {scaffoldPreview.warnings.length > 0 && (
                  <div className="space-y-1">
                    {scaffoldPreview.warnings.map((w, idx) => (
                      <div
                        key={idx}
                        className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400 flex items-start gap-2"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                <ScrollArea className="max-h-64 rounded-md border border-border/50 bg-muted/30">
                  <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words">
                    {scaffoldPreview.content}
                  </pre>
                </ScrollArea>
              </>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={closeScaffoldDialog}
              disabled={isSavingMigration}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleSaveScaffoldedMigration}
              disabled={
                isScaffolding || isSavingMigration || !scaffoldPreview || !scaffoldPreviewMeta
              }
              className="gap-1.5"
            >
              {isSavingMigration ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save Migration
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

interface ExplainPlanButtonProps {
  dbId: string;
  projectId?: string;
  sql: string;
  disabled?: boolean;
}

/**
 * Toolbar button that opens the `ExplainPlanDialog` for the active SQL query.
 */
export function ExplainPlanButton({ dbId, projectId, sql, disabled }: ExplainPlanButtonProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5 h-8 text-xs border-border/40"
        onClick={() => setOpen(true)}
        disabled={disabled || !sql.trim()}
        title="Inspect SQL execution plan and bottlenecks"
      >
        <Play className="h-3.5 w-3.5 text-primary" />
        Execution Plan
      </Button>

      <ExplainPlanDialog
        open={open}
        onOpenChange={setOpen}
        dbId={dbId}
        projectId={projectId}
        sql={sql}
      />
    </>
  );
}
