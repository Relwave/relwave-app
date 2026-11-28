import { useState, useEffect, useCallback } from "react";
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
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  queryService,
  type ExplainBottleneck,
  type ExplainPlanNode,
  type NormalizedExplainPlan,
} from "@/services/bridge/query";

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
  sql?: string;
  collection?: string;
  filter?: unknown;
  pipeline?: unknown[];
}

/**
 * Modal dialog displaying a normalized query execution plan, summary metrics,
 * detected bottlenecks, recursive plan tree, and raw JSON output.
 */
export function ExplainPlanDialog({
  open,
  onOpenChange,
  dbId,
  sql,
  collection,
  filter,
  pipeline,
}: ExplainPlanDialogProps) {
  const [analyze, setAnalyze] = useState(false);
  const [plan, setPlan] = useState<NormalizedExplainPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"tree" | "raw">("tree");
  const [copied, setCopied] = useState(false);

  const runExplain = useCallback(
    async (useAnalyze: boolean) => {
      if (!dbId || (!sql?.trim() && !collection)) return;
      setLoading(true);
      setError(null);
      try {
        const result = await queryService.explainPlan({
          dbId,
          sql: sql?.trim(),
          collection,
          filter,
          pipeline,
          analyze: useAnalyze,
        });
        setPlan(result);
      } catch (err: any) {
        setError(err?.message ?? String(err));
        setPlan(null);
      } finally {
        setLoading(false);
      }
    },
    [dbId, sql, collection, filter, pipeline],
  );

  useEffect(() => {
    if (open) {
      runExplain(analyze);
    }
  }, [open, analyze, runExplain]);

  const handleCopyRaw = async () => {
    if (!plan) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(plan.rawPlan, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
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
                    {formatMetricCount(plan.rowsExamined)} / {formatMetricCount(plan.rowsReturned)}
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

              {/* Plan Tree vs Raw JSON Tabs */}
              <Tabs
                value={activeTab}
                onValueChange={(v) => setActiveTab(v as "tree" | "raw")}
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
                    onClick={handleCopyRaw}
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
              </Tabs>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ExplainPlanButtonProps {
  dbId: string;
  sql: string;
  disabled?: boolean;
}

/**
 * Toolbar button that opens the `ExplainPlanDialog` for the active SQL query.
 */
export function ExplainPlanButton({ dbId, sql, disabled }: ExplainPlanButtonProps) {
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

      <ExplainPlanDialog open={open} onOpenChange={setOpen} dbId={dbId} sql={sql} />
    </>
  );
}
