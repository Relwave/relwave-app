import { useState, useMemo } from "react";
import {
  RefreshCw,
  Plus,
  TrendingUp,
  Search,
  X,
  Loader2,
  Table,
  Copy,
  PanelRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable } from "@/components/shared/DataTable";
import { TableRow } from "@/features/database/types";
import { toast } from "sonner";

interface ContentViewerPanelProps {
  error?: string | null;
  readOnly?: boolean;
  selectedTable: string | null;
  tableData: TableRow[];
  tableColumns?: Array<{ name: string; type?: string } | string>;
  totalRows: number;
  currentPage: number;
  pageSize: number;
  isLoading?: boolean;
  onRefresh: () => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onInsert?: () => void;
  onChart?: () => void;
  onEditRow?: (row: Record<string, any>) => void;
  onDeleteRow?: (row: Record<string, any>) => void;
  searchTerm?: string;
  onSearchChange?: (term: string) => void;
  onSearch?: () => void;
  isSearching?: boolean;
  searchResultCount?: number;
}

export default function ContentViewerPanel({
  selectedTable,
  readOnly = false,
  error,
  tableData,
  tableColumns,
  totalRows,
  currentPage,
  pageSize,
  isLoading,
  onRefresh,
  onPageChange,
  onPageSizeChange,
  onInsert,
  onChart,
  onEditRow,
  onDeleteRow,
  searchTerm,
  onSearchChange,
  onSearch,
  isSearching,
  searchResultCount,
}: ContentViewerPanelProps) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [sortColumn, setSortColumn] = useState<string | undefined>();
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");

  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));

  const handleSort = (column: string) => {
    if (sortColumn === column) {
      if (sortDirection === "asc") {
        setSortDirection("desc");
      } else {
        setSortColumn(undefined);
        setSortDirection("asc");
      }
    } else {
      setSortColumn(column);
      setSortDirection("asc");
    }
  };

  const sortedData = useMemo(() => {
    if (!sortColumn || !tableData || tableData.length === 0) return tableData;
    return [...tableData].sort((a, b) => {
      const valA = a[sortColumn];
      const valB = b[sortColumn];
      if (valA === valB) return 0;
      if (valA === null || valA === undefined) return 1;
      if (valB === null || valB === undefined) return -1;
      if (typeof valA === "number" && typeof valB === "number") {
        return sortDirection === "asc" ? valA - valB : valB - valA;
      }
      const cmp = String(valA).localeCompare(String(valB));
      return sortDirection === "asc" ? cmp : -cmp;
    });
  }, [tableData, sortColumn, sortDirection]);

  const handleCopyTableJSON = () => {
    if (!tableData || tableData.length === 0) return;
    navigator.clipboard.writeText(JSON.stringify(sortedData, null, 2));
    toast.success(`Copied ${sortedData.length} rows as JSON`, { duration: 1500 });
  };

  if (!selectedTable) {
    return (
      <div className="h-full min-h-0 min-w-0 flex items-center justify-center bg-background">
        <div className="text-center">
          <Table className="mx-auto h-12 w-12 text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">Select a table to view data</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 min-w-0 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="viewer-toolbar shrink-0 px-3 py-1.5 border-b border-border bg-card">
        <div className="flex items-center justify-end gap-2 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Record details"
              disabled={!tableData.length}
              onClick={() => setInspectorOpen(true)}
            >
              <PanelRight className="size-4" />
            </Button>
            {tableData && tableData.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={handleCopyTableJSON}
                className="h-7 text-xs gap-1.5"
                title="Copy current page as JSON"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy JSON
              </Button>
            )}
            {onInsert && (
              <Button size="sm" variant="outline" onClick={onInsert} className="h-8 text-xs">
                <Plus className="h-3.5 w-3.5 mr-1" />
                Insert
              </Button>
            )}
            {onChart && (
              <Button size="sm" variant="outline" onClick={onChart} className="h-8 text-xs">
                <TrendingUp className="h-3.5 w-3.5 mr-1" />
                Chart
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={onRefresh}
              className="h-7 w-7 p-0"
              title="Refresh table data"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Search Bar */}
        {onSearchChange && (
          <div className="flex items-center gap-2 mt-1">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                type="text"
                aria-label="Filter records"
                placeholder="Filter records…"
                value={searchTerm || ""}
                onChange={(e) => onSearchChange(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && onSearch?.()}
                className="pl-8 pr-8 h-7 text-xs bg-background"
              />
              {searchTerm && (
                <button
                  aria-label="Clear filter"
                  onClick={() => onSearchChange("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={onSearch}
              disabled={!searchTerm || isSearching}
              className="h-8 text-xs"
            >
              {isSearching ? "..." : "Search"}
            </Button>
            {typeof searchResultCount === "number" && searchTerm && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {searchResultCount} found
              </span>
            )}
          </div>
        )}
      </div>

      {/* Data Table with Scroll */}
      <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
        {error ? (
          <div role="alert" className="p-4 text-sm">
            <p>Could not load table data.</p>
            <p className="text-muted-foreground break-words">{error}</p>
            <Button variant="outline" onClick={onRefresh}>
              Retry
            </Button>
          </div>
        ) : isLoading ? (
          <div className="flex flex-col items-center justify-center h-full gap-2">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : tableData.length === 0 && (!tableColumns || tableColumns.length === 0) ? (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-muted-foreground">No data</p>
          </div>
        ) : (
          <div className="min-w-0 max-w-full h-full">
            <DataTable
              data={sortedData}
              columns={tableColumns}
              maxHeight="none"
              workspace
              inspectorOpen={inspectorOpen}
              onInspectorOpenChange={setInspectorOpen}
              sortColumn={sortColumn}
              sortDirection={sortDirection}
              onSort={handleSort}
              onEditRow={onEditRow}
              onDeleteRow={onDeleteRow}
            />
          </div>
        )}
      </div>

      {/* Pagination */}
      {
        <div className="shrink-0 px-3 py-1 border-t border-border bg-card flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="text-xs text-muted-foreground">
              {readOnly ? "Read only" : "Editing enabled"}
            </span>
            <span className="text-xs text-muted-foreground">
              {totalRows ? (currentPage - 1) * pageSize + 1 : 0}-
              {Math.min(currentPage * pageSize, totalRows)} of {totalRows.toLocaleString()}
            </span>
            {sortColumn && (
              <span
                className="text-xs text-muted-foreground truncate"
                title={`Current page sorted by ${sortColumn} (${sortDirection})`}
              >
                Page sorted
              </span>
            )}
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="text-xs border border-border/60 rounded-md px-2 py-1 bg-background h-7"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onPageChange(1)}
              disabled={currentPage === 1}
              className="h-7 px-2 text-xs"
            >
              First
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onPageChange(currentPage - 1)}
              disabled={currentPage === 1}
              className="h-7 px-2 text-xs"
            >
              Prev
            </Button>
            <span className="text-xs text-muted-foreground px-2">
              {currentPage}/{totalPages}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onPageChange(currentPage + 1)}
              disabled={currentPage === totalPages}
              className="h-7 px-2 text-xs"
            >
              Next
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onPageChange(totalPages)}
              disabled={currentPage === totalPages}
              className="h-7 px-2 text-xs"
            >
              Last
            </Button>
          </div>
        </div>
      }
    </div>
  );
}
