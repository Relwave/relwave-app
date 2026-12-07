import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useState, useRef } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import {
  Database,
  Pencil,
  Trash2,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Copy,
  Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatTimestamp } from "@/lib/utils";
import { toast } from "sonner";

export interface DataTableColumnDef {
  name: string;
  type?: string;
}

interface DataTableProps {
  workspace?: boolean;
  inspectorOpen?: boolean;
  onInspectorOpenChange?: (open: boolean) => void;
  data: Array<Record<string, any>>;
  columns?: Array<DataTableColumnDef | string>;
  maxHeight?: string;
  showRowNumbers?: boolean;
  onEditRow?: (row: Record<string, any>) => void;
  onDeleteRow?: (row: Record<string, any>) => void;
  emptyMessage?: string;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSort?: (column: string) => void;
  renderCell?: (value: any, column: string, row: Record<string, any>) => React.ReactNode;
}

export const DataTable = ({
  data,
  workspace = false,
  inspectorOpen = false,
  onInspectorOpenChange,
  columns: propColumns,
  maxHeight = "100%",
  showRowNumbers = true,
  onEditRow,
  onDeleteRow,
  emptyMessage,
  sortColumn,
  sortDirection,
  onSort,
  renderCell,
}: DataTableProps) => {
  const [copiedCellKey, setCopiedCellKey] = useState<string | null>(null);

  const gridRoot = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<{ row: (typeof data)[number]; column: number } | null>(null);
  const selectedRow = active && data.includes(active.row) ? active.row : data[0];
  const selectedColumn = active?.column ?? 0;
  const GridTable = workspace ? "table" : Table;
  // Normalize columns from either props or first row of data
  const columns: DataTableColumnDef[] = (() => {
    if (propColumns && propColumns.length > 0) {
      return propColumns.map((col) => (typeof col === "string" ? { name: col } : col));
    }
    if (data && data.length > 0) {
      return Object.keys(data[0]).map((name) => ({ name }));
    }
    return [];
  })();

  const isEmpty = !data || data.length === 0;

  const handleCellCopy = (value: any, key: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (value === null || value === undefined) return;
    const str = typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
    navigator.clipboard.writeText(str);
    setCopiedCellKey(key);
    const preview = str.length > 25 ? `${str.slice(0, 25)}...` : str;
    toast.success(`Copied: ${preview}`, { duration: 1500 });
    setTimeout(() => {
      setCopiedCellKey((curr) => (curr === key ? null : curr));
    }, 1500);
  };

  // If there is no data AND no columns defined, show generic placeholder
  if (isEmpty && columns.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
        <div className="rounded-full bg-muted/30 p-3 mb-3">
          <Database className="h-6 w-6 text-muted-foreground/50" />
        </div>
        <p className="text-sm font-medium text-muted-foreground">No results found</p>
        <p className="text-xs text-muted-foreground/60 mt-1 max-w-55">
          {emptyMessage || "This table is empty or the query returned no data"}
        </p>
      </div>
    );
  }

  const columnNames = columns.map((col) => col.name);
  const hasRowActions = onEditRow || onDeleteRow;
  const colSpan = columnNames.length + (showRowNumbers ? 1 : 0) + (hasRowActions ? 1 : 0);

  const tableContent = (
    <GridTable
      role={workspace ? "grid" : undefined}
      aria-label={workspace ? "Records" : undefined}
      className={
        workspace
          ? "viewer-grid w-max min-w-full text-xs border-separate border-spacing-0"
          : undefined
      }
    >
      <TableHeader className="sticky top-0 z-10">
        <TableRow className="bg-grid-header hover:bg-grid-header border-b border-border">
          {showRowNumbers && (
            <TableHead className="w-12 text-center text-[11px] font-medium text-muted-foreground/60 px-3 py-2 select-none">
              #
            </TableHead>
          )}
          {columns.map((column) => {
            const isSorted = sortColumn === column.name;
            return (
              <TableHead
                key={column.name}
                className="text-xs font-[510] text-secondary-text whitespace-nowrap px-3 py-1.5 select-none"
              >
                <button
                  type="button"
                  disabled={!onSort}
                  title={workspace && onSort ? `Sort current page by ${column.name}` : undefined}
                  className={`control-focus flex items-center gap-1.5 ${
                    onSort
                      ? "cursor-pointer hover:text-foreground transition-colors group/header"
                      : ""
                  }`}
                  onClick={() => onSort?.(column.name)}
                >
                  <span className={isSorted ? "text-primary font-bold" : ""}>{column.name}</span>
                  {column.type && (
                    <span className="text-[11px] font-normal text-muted-foreground">
                      {column.type}
                    </span>
                  )}
                  {onSort && (
                    <span className="ml-1 text-muted-foreground/40 group-hover/header:text-foreground transition-colors">
                      {isSorted ? (
                        sortDirection === "asc" ? (
                          <ArrowUp className="h-3 w-3 text-primary stroke-[2.5]" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-primary stroke-[2.5]" />
                        )
                      ) : (
                        <ArrowUpDown className="h-2.5 w-2.5 opacity-0 group-hover/header:opacity-100 transition-opacity" />
                      )}
                    </span>
                  )}
                </button>
              </TableHead>
            );
          })}
          {hasRowActions && (
            <TableHead className="w-24 text-center text-[11px] font-medium text-muted-foreground/60 px-2 py-2 select-none">
              Actions
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {isEmpty ? (
          <TableRow className="hover:bg-transparent">
            <TableCell
              colSpan={colSpan}
              className="h-36 text-center text-muted-foreground text-xs select-none"
            >
              <div className="flex flex-col items-center justify-center gap-1.5 py-6">
                <Database className="h-5 w-5 text-muted-foreground/30 mb-1" />
                <span className="font-medium text-muted-foreground/80 text-sm">Table is empty</span>
                <span className="text-xs text-muted-foreground/60">
                  0 rows • Defined with {columns.length} columns ({columnNames.join(", ")})
                </span>
              </div>
            </TableCell>
          </TableRow>
        ) : (
          data.map((row, index) => (
            <TableRow
              key={index}
              data-state={workspace && selectedRow === row ? "selected" : undefined}
              className="group transition-colors hover:bg-accent/20 border-b border-border/10 last:border-0"
            >
              {showRowNumbers && (
                <TableCell className="w-12 text-center text-[11px] tabular-nums text-muted-foreground/40 px-3 py-2 font-normal">
                  {index + 1}
                </TableCell>
              )}
              {columnNames.map((column, columnIndex) => {
                const cellKey = `${index}-${column}`;
                const val = row[column];
                const isCopied = copiedCellKey === cellKey;
                const hasValue = val !== null && val !== undefined;

                return (
                  <TableCell
                    key={column}
                    role={workspace ? "gridcell" : undefined}
                    aria-selected={
                      workspace ? selectedRow === row && selectedColumn === columnIndex : undefined
                    }
                    data-numeric={workspace && typeof val === "number" ? true : undefined}
                    data-grid-cell={workspace ? `${index}-${columnIndex}` : undefined}
                    data-active={
                      workspace && selectedRow === row && selectedColumn === columnIndex
                        ? true
                        : undefined
                    }
                    tabIndex={
                      workspace
                        ? selectedRow === row && selectedColumn === columnIndex
                          ? 0
                          : -1
                        : undefined
                    }
                    onFocus={workspace ? () => setActive({ row, column: columnIndex }) : undefined}
                    onClick={
                      workspace
                        ? (e) => {
                            if (
                              e.target === e.currentTarget ||
                              (e.target instanceof HTMLElement && !e.target.closest("button"))
                            ) {
                              setActive({ row, column: columnIndex });
                              e.currentTarget.focus();
                            }
                          }
                        : undefined
                    }
                    onDoubleClick={workspace ? () => onInspectorOpenChange?.(true) : undefined}
                    onKeyDown={
                      workspace
                        ? (e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              onInspectorOpenChange?.(true);
                              return;
                            }
                            const offsets: Record<string, [number, number]> = {
                              ArrowDown: [1, 0],
                              ArrowUp: [-1, 0],
                              ArrowLeft: [0, -1],
                              ArrowRight: [0, 1],
                            };
                            const offset = offsets[e.key];
                            if (!offset) return;
                            e.preventDefault();
                            const r = Math.max(0, Math.min(data.length - 1, index + offset[0]));
                            const c = Math.max(
                              0,
                              Math.min(columnNames.length - 1, columnIndex + offset[1]),
                            );
                            gridRoot.current
                              ?.querySelector<HTMLElement>(`[data-grid-cell="${r}-${c}"]`)
                              ?.focus();
                          }
                        : undefined
                    }
                    className="group/cell relative text-xs whitespace-nowrap px-3 py-1 max-w-75 truncate transition-colors"
                    title={
                      hasValue
                        ? typeof val === "object"
                          ? JSON.stringify(val)
                          : String(val)
                        : "NULL"
                    }
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="truncate flex-1">
                        {renderCell ? renderCell(val, column, row) : formatCellValue(val, column)}
                      </div>
                      {hasValue && (
                        <button
                          onClick={(e) => handleCellCopy(val, cellKey, e)}
                          tabIndex={
                            workspace && !(selectedRow === row && selectedColumn === columnIndex)
                              ? -1
                              : undefined
                          }
                          className="opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100 p-1 rounded hover:bg-muted/80 text-muted-foreground hover:text-foreground transition-all shrink-0 ml-1"
                          title="Copy cell value"
                        >
                          {isCopied ? (
                            <Check className="h-3 w-3 text-emerald-500 stroke-[2.5]" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>
                  </TableCell>
                );
              })}
              {hasRowActions && (
                <TableCell className="w-24 px-2 py-1">
                  <div className="flex items-center justify-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                    {onEditRow && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 hover:bg-primary/10"
                        onClick={() => onEditRow(row)}
                        tabIndex={workspace && selectedRow !== row ? -1 : undefined}
                        title="Edit row"
                      >
                        <Pencil className="h-3.5 w-3.5 text-muted-foreground hover:text-primary" />
                      </Button>
                    )}
                    {onDeleteRow && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 hover:bg-destructive/10"
                        onClick={() => onDeleteRow(row)}
                        tabIndex={workspace && selectedRow !== row ? -1 : undefined}
                        title="Delete row"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                      </Button>
                    )}
                  </div>
                </TableCell>
              )}
            </TableRow>
          ))
        )}
      </TableBody>
    </GridTable>
  );

  if (workspace)
    return (
      <>
        <div ref={gridRoot} className="h-full min-h-0 overflow-auto" aria-label="Table data">
          {tableContent}
        </div>
        <Dialog open={inspectorOpen && !!selectedRow} onOpenChange={onInspectorOpenChange}>
          <DialogContent aria-describedby={undefined} className="max-h-[80dvh] overflow-auto">
            <DialogHeader>
              <DialogTitle>Record details</DialogTitle>
            </DialogHeader>
            <dl className="space-y-2 text-xs">
              {selectedRow &&
                Object.entries(selectedRow).map(([name, value]) => (
                  <div
                    key={name}
                    className="grid grid-cols-[minmax(80px,1fr)_2fr] gap-3 border-b border-border py-2"
                  >
                    <dt className="text-muted-foreground break-all">{name}</dt>
                    <dd className="select-text whitespace-pre-wrap break-all font-mono">
                      {value == null
                        ? "NULL"
                        : typeof value === "object"
                          ? JSON.stringify(value, null, 2)
                          : String(value)}
                    </dd>
                  </div>
                ))}
            </dl>
            <div className="flex justify-end gap-2">
              {onEditRow && selectedRow && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onInspectorOpenChange?.(false);
                    onEditRow(selectedRow);
                  }}
                >
                  Edit row
                </Button>
              )}
              {onDeleteRow && selectedRow && (
                <Button
                  variant="destructive"
                  onClick={() => {
                    onInspectorOpenChange?.(false);
                    onDeleteRow(selectedRow);
                  }}
                >
                  Delete row
                </Button>
              )}
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  // If maxHeight is "none", render table directly (parent handles scrolling)
  if (maxHeight === "none") {
    return (
      <div className="max-w-full min-w-0 rounded-lg border border-border/50 overflow-x-auto bg-background/70 shadow-sm">
        {tableContent}
      </div>
    );
  }

  // Otherwise use ScrollArea with maxHeight
  return (
    <div className="max-w-full min-w-0 rounded-lg border border-border/50 overflow-hidden bg-background/70 shadow-sm">
      <ScrollArea className="w-full" style={{ maxHeight }}>
        {tableContent}
        <ScrollBar orientation="horizontal" />
        <ScrollBar orientation="vertical" />
      </ScrollArea>
    </div>
  );
};

// Helper function to format cell values with improved styling
function formatCellValue(value: any, columnName?: string): React.ReactNode {
  if (value === null || value === undefined) {
    return <span className="text-[11.5px] text-muted-foreground select-none">NULL</span>;
  }

  if (typeof value === "boolean") {
    return <span className="text-secondary-text font-mono text-xs">{value.toString()}</span>;
  }

  if (typeof value === "number") {
    const isLikelyTimestampCol = columnName
      ?.toLowerCase()
      .match(/time|date|created|updated|deleted/);
    if (isLikelyTimestampCol) {
      if (value > 1e9 && value < 1e10) {
        // Seconds
        return (
          <span className="text-secondary-text font-mono tabular-nums">
            {formatTimestamp(new Date(value * 1000).toISOString())}
          </span>
        );
      } else if (value > 1e12 && value < 1e13) {
        // Milliseconds
        return (
          <span className="text-secondary-text font-mono tabular-nums">
            {formatTimestamp(new Date(value).toISOString())}
          </span>
        );
      }
    }
    return (
      <span className="text-secondary-text tabular-nums font-mono">{value.toLocaleString()}</span>
    );
  }

  if (value instanceof Date) {
    return (
      <span className="text-secondary-text font-mono tabular-nums">
        {formatTimestamp(value.toISOString())}
      </span>
    );
  }

  if (typeof value === "object") {
    try {
      const jsonStr = JSON.stringify(value);
      return (
        <span className="text-secondary-text text-xs font-mono">
          {jsonStr.slice(0, 80)}
          {jsonStr.length > 80 ? "…" : ""}
        </span>
      );
    } catch {
      return <span className="text-muted-foreground font-mono text-xs">[Object]</span>;
    }
  }

  const strValue = String(value);

  if (strValue === "") {
    return (
      <span className="text-muted-foreground/35 text-[10px] italic font-mono select-none">
        &lt;empty&gt;
      </span>
    );
  }

  // Check if it looks like a date string
  if (typeof strValue === "string" && /^\d{4}-\d{2}-\d{2}/.test(strValue)) {
    return (
      <span className="text-secondary-text font-mono tabular-nums">
        {formatTimestamp(strValue)}
      </span>
    );
  }

  // Check if it's a UNIX timestamp (seconds or ms) based on column name heuristic
  const isLikelyTimestampCol = columnName?.toLowerCase().match(/time|date|created|updated|deleted/);
  if (isLikelyTimestampCol) {
    // 10 digits (seconds) or 13 digits (ms)
    if (/^\d{10}$/.test(strValue)) {
      return (
        <span className="text-secondary-text font-mono tabular-nums">
          {formatTimestamp(new Date(Number(strValue) * 1000).toISOString())}
        </span>
      );
    }
    if (/^\d{13}$/.test(strValue)) {
      return (
        <span className="text-secondary-text font-mono tabular-nums">
          {formatTimestamp(new Date(Number(strValue)).toISOString())}
        </span>
      );
    }
  }

  // Check if it looks like an ID or UUID
  if (/^[a-f0-9-]{36}$/i.test(strValue)) {
    return <span className="text-muted-foreground text-xs font-mono">{strValue}</span>;
  }

  if (strValue.length > 80) {
    return (
      <span className="text-foreground/90">
        {strValue.slice(0, 80)}
        <span className="text-muted-foreground font-sans">…</span>
      </span>
    );
  }

  return <span className="text-foreground/90">{strValue}</span>;
}
