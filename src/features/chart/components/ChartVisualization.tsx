import { Button } from "@/components/ui/button";
import {
  Loader2,
  BarChart3,
  Download,
  ChevronDown,
  Sparkles,
  AlertCircle,
  Bot,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { ChartConfigPanel } from "./ChartConfigPanel";
import ChartRenderer from "./ChartRenderer";
import { useChartVisualization } from "../hooks/useChartVisualization";
import { SelectedTable } from "@/features/database/types";
import { cn } from "@/lib/utils";
import { useState } from "react";
import { useAISettings } from "@/features/ai/hooks/useAISettings";
import { aiService } from "@/services/bridge/ai";
import { toast } from "sonner";

interface ChartVisualizationProps {
  selectedTable: SelectedTable;
  dbId?: string;
}

export const ChartVisualization = ({ selectedTable, dbId }: ChartVisualizationProps) => {
  const { settings: aiSettings } = useAISettings();
  const [aiLoading, setAiLoading] = useState(false);

  const {
    handleExport,
    chartType,
    chartTitle,
    setChartTitle,
    setChartType,
    xAxis,
    yAxis,
    setXAxis,
    setYAxis,
    columnData,
    isExecuting,
    errorMessage,
    rowData,
  } = useChartVisualization(selectedTable, dbId);

  const handleAISuggest = async () => {
    if (!columnData.length) return;
    setAiLoading(true);
    try {
      const rec = await aiService.recommendChart(
        aiSettings,
        {
          tableName: selectedTable?.name ?? "table",
          columns: columnData.map((c) => ({
            name: c.name,
            type: c.type,
            isPrimaryKey: c.isPrimaryKey,
          })),
        },
        { datasourceName: dbId },
      );
      setChartType(rec.chartType);
      setXAxis(rec.xAxis);
      setYAxis(rec.yAxis);
      toast.success("AI suggestion applied", { description: rec.reasoning });
    } catch (err: any) {
      toast.error("AI suggestion failed", { description: err?.message ?? String(err) });
    } finally {
      setAiLoading(false);
    }
  };

  const hasData = rowData.length > 0;
  const isReady = !isExecuting && !errorMessage && hasData;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* ── Header toolbar ─────────────────────────────────────────────── */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-background px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="rounded-md border border-border bg-card p-1.5">
            <BarChart3 className="h-3.5 w-3.5 text-primary" />
          </div>
          <div className="flex min-w-0 items-baseline gap-2">
            <p className="text-sm font-semibold text-foreground">Visualize</p>
            <p className="truncate text-metadata text-muted-foreground">
              {selectedTable?.name ?? "Select a table"}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Row count badge */}
          {isReady && (
            <span className="font-mono text-metadata text-muted-foreground tabular-nums">
              {rowData.length} rows
            </span>
          )}

          {/* AI Suggest button */}
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-ui"
            onClick={handleAISuggest}
            disabled={aiLoading || !columnData.length}
          >
            {aiLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Bot className="h-3.5 w-3.5" />
            )}
            AI Suggest
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="default"
                size="sm"
                className="h-7 gap-1.5 bg-action text-action-foreground text-ui"
                disabled={!isReady}
              >
                <Download className="h-3.5 w-3.5" />
                Export
                <ChevronDown className="h-3.5 w-3.5 opacity-75" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="text-ui">
              <DropdownMenuItem onClick={() => handleExport("png")} className="gap-2">
                Export as PNG
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => handleExport("svg")} className="gap-2">
                Export as SVG
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* ── Config sidebar ───────────────────────────────────────────── */}
        <aside className="w-64 shrink-0 overflow-y-auto border-r border-border bg-sidebar p-4">
          <ChartConfigPanel
            chartType={chartType}
            setChartType={setChartType}
            xAxis={xAxis}
            setXAxis={setXAxis}
            yAxis={yAxis}
            setYAxis={setYAxis}
            chartTitle={chartTitle}
            setChartTitle={setChartTitle}
            columns={columnData}
          />
        </aside>

        {/* ── Chart canvas ─────────────────────────────────────────────── */}
        <div
          id="chart-container"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-background px-4 py-4"
        >
          {/* Title */}
          {chartTitle && isReady && (
            <p className="mb-4 text-center text-ui font-medium tracking-wide text-muted-foreground">
              {chartTitle}
            </p>
          )}

          {/* States */}
          {isExecuting ? (
            <EmptyState
              icon={<Loader2 className="h-5 w-5 animate-spin text-primary" />}
              title="Processing…"
              subtitle="Querying data"
            />
          ) : errorMessage ? (
            <EmptyState
              icon={<AlertCircle className="h-5 w-5 text-destructive" />}
              title="Query error"
              subtitle={errorMessage}
              variant="error"
            />
          ) : !xAxis || !yAxis ? (
            <EmptyState
              icon={<Sparkles className="h-5 w-5 text-muted-foreground" />}
              title="Configure axes"
              subtitle="Select X and Y columns in the sidebar to render the chart"
            />
          ) : !hasData ? (
            <EmptyState
              icon={<BarChart3 className="h-5 w-5 text-muted-foreground" />}
              title="No data returned"
              subtitle="The query returned no rows for these axes"
            />
          ) : (
            <ChartRenderer chartType={chartType} xAxis={xAxis} yAxis={yAxis} data={rowData} />
          )}

          {/* Summary stats strip — shown only when data is ready */}
          {isReady && (
            <>
              <Separator className="my-4" />
              <div className="flex items-center justify-center gap-8">
                <Stat label="Rows" value={rowData.length} />
                <Stat label="Max" value={Math.max(...rowData.map((r) => Number(r.count ?? 0)))} />
                <Stat
                  label="Avg"
                  value={(
                    rowData.reduce((s, r) => s + Number(r.count ?? 0), 0) / rowData.length
                  ).toFixed(1)}
                />
                <Stat label="Total" value={rowData.reduce((s, r) => s + Number(r.count ?? 0), 0)} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/* ── Small helpers ──────────────────────────────────────────────────────── */

function EmptyState({
  icon,
  title,
  subtitle,
  variant = "default",
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  variant?: "default" | "error";
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 py-20 select-none">
      <div
        className={cn(
          "rounded-xl border p-3.5",
          variant === "error" ? "border-destructive/30 bg-destructive/10" : "border-border bg-card",
        )}
      >
        {icon}
      </div>
      <p
        className={cn(
          "text-ui font-semibold",
          variant === "error" ? "text-destructive" : "text-foreground",
        )}
      >
        {title}
      </p>
      {subtitle && (
        <p className="max-w-xs text-center text-metadata leading-relaxed text-muted-foreground">
          {subtitle}
        </p>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col items-center gap-0.5">
      <span className="font-mono text-ui font-semibold text-foreground tabular-nums">
        {typeof value === "number" && value >= 1000 ? `${(value / 1000).toFixed(1)}k` : value}
      </span>
      <span className="text-metadata font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
    </div>
  );
}
