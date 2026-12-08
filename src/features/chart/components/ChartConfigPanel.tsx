import React, { useMemo } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { BarChart3, TrendingUp, PieChart, AreaChart } from "lucide-react";
import { ColumnDetails } from "@/features/database/types";
import { cn } from "@/lib/utils";

interface ChartConfigPanelProps {
  chartType: "bar" | "line" | "area" | "pie";
  setChartType: (type: "bar" | "line" | "area" | "pie") => void;
  xAxis: string;
  setXAxis: (axis: string) => void;
  yAxis: string;
  setYAxis: (axis: string) => void;
  chartTitle: string;
  setChartTitle: (title: string) => void;
  columns: ColumnDetails[];
}

const CHART_TYPES = [
  { value: "bar", label: "Bar", icon: BarChart3 },
  { value: "line", label: "Line", icon: TrendingUp },
  { value: "area", label: "Area", icon: AreaChart },
  { value: "pie", label: "Pie", icon: PieChart },
] as const;

export const ChartConfigPanel: React.FC<ChartConfigPanelProps> = ({
  chartType,
  setChartType,
  xAxis,
  setXAxis,
  yAxis,
  setYAxis,
  chartTitle,
  setChartTitle,
  columns,
}) => {
  // Non-PK columns → good grouping dimensions (X axis)
  const xAxisColumns = useMemo(() => columns.filter((col) => !col.isPrimaryKey), [columns]);
  // PK columns → good count targets (Y axis)
  const yAxisColumns = useMemo(() => columns.filter((col) => col.isPrimaryKey), [columns]);

  return (
    <div className="space-y-4">
      {/* Chart type toggle */}
      <div className="space-y-1.5">
        <span className="text-metadata font-medium text-muted-foreground">Chart type</span>
        <div
          role="tablist"
          className="grid grid-cols-2 gap-1 rounded-md border border-border bg-background p-1"
        >
          {CHART_TYPES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={chartType === value}
              onClick={() => setChartType(value)}
              className={cn(
                "control-focus flex h-7 items-center justify-center gap-1.5 rounded-sm px-2 text-ui font-medium transition-colors duration-150 select-none",
                chartType === value
                  ? "bg-selection text-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Axis + title controls */}
      <div className="space-y-3">
        {/* X Axis */}
        <div className="space-y-1.5">
          <label className="text-metadata font-medium text-muted-foreground">X — Group by</label>
          <Select value={xAxis} onValueChange={setXAxis}>
            <SelectTrigger size="sm" className="h-7 w-full border-border bg-background text-ui">
              <SelectValue placeholder="Select column" />
            </SelectTrigger>
            <SelectContent>
              {xAxisColumns.length > 0 ? (
                xAxisColumns.map((col) => (
                  <SelectItem key={col.name} value={col.name} className="font-mono text-ui">
                    {col.name}
                    <span className="ml-2 text-metadata text-muted-foreground">{col.type}</span>
                  </SelectItem>
                ))
              ) : (
                <SelectItem value="none" disabled className="text-ui italic text-muted-foreground">
                  No columns available
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>

        {/* Y Axis */}
        <div className="space-y-1.5">
          <label className="text-metadata font-medium text-muted-foreground">Y — Count of</label>
          <Select value={yAxis} onValueChange={setYAxis}>
            <SelectTrigger size="sm" className="h-7 w-full border-border bg-background text-ui">
              <SelectValue placeholder="Select column" />
            </SelectTrigger>
            <SelectContent>
              {yAxisColumns.length > 0 ? (
                yAxisColumns.map((col) => (
                  <SelectItem key={col.name} value={col.name} className="font-mono text-ui">
                    {col.name}
                    <span className="ml-2 text-metadata text-muted-foreground">{col.type}</span>
                  </SelectItem>
                ))
              ) : (
                <SelectItem value="none" disabled className="text-ui italic text-muted-foreground">
                  No columns available
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>

        {/* Title */}
        <div className="space-y-1.5">
          <label className="text-metadata font-medium text-muted-foreground">Title</label>
          <Input
            value={chartTitle}
            onChange={(e) => setChartTitle(e.target.value)}
            placeholder="Chart title…"
            className="h-7 border-border bg-background text-ui"
          />
        </div>
      </div>
    </div>
  );
};
