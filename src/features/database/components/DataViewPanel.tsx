import "./tableViewer.css";
import { useState } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useFullSchema, useDbStats } from "@/features/project/hooks/useDbQueries";
import { TableStructureView } from "./TableStructureView";
// features/database/components/DataViewPanel.tsx

import {
  RefreshCw,
  Download,
  FileText,
  ChevronDown,
  PanelLeftClose,
  PanelLeft,
  Activity,
  Table2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import TablesExplorerPanel from "./TablesExplorerPanel";
import ContentViewerPanel from "./ContentViewerPanel";
import { SelectedTable } from "../types";

interface DataViewPanelProps {
  dataError?: string | null;
  readOnly?: boolean;
  onManageStructure?: () => void;
  // Database info
  dbId: string;
  databaseName: string | undefined;
  tables: any[];
  selectedTable: SelectedTable | null;
  schemas: string[];
  selectedSchema: string;
  setSelectedSchema: (schema: string) => void;

  // Data
  tableData: any[];
  tableColumns?: Array<{ name: string; type?: string } | string>;
  totalRows: number;
  currentPage: number;
  pageSize: number;
  isLoadingData: boolean;
  loadingTables: boolean;

  // Sidebar
  sidebarOpen: boolean;
  onToggleSidebar: () => void;

  // Actions
  onRefresh: () => void;
  onMigrationsOpen: () => void;
  onIndexHealthOpen?: () => void;
  onExport: (format: "csv" | "json") => void;
  isExporting: boolean;
  onChart: () => void;
  onInsert: () => void;
  onTableSelect: (tableName: string, schemaName: string) => Promise<void>;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;

  // Search
  searchTerm: string;
  searchResults: Record<string, any>[] | null;
  searchResultCount: number | undefined;
  isSearching: boolean;
  searchPage: number;
  isSearchActive: boolean;
  onSearchChange: (term: string) => void;
  onSearch: () => void;
  onSearchPageChange: (page: number) => void;
  onSearchRefresh: () => void;

  // Row operations
  onEditRow: (row: Record<string, any>) => void;
  onDeleteRow: (row: Record<string, any>) => void;
}

export const DataViewPanel = ({
  dbId,
  readOnly = false,
  dataError,
  onManageStructure,
  databaseName,
  tables,
  selectedTable,
  schemas,
  selectedSchema,
  setSelectedSchema,
  tableData,
  tableColumns,
  totalRows,
  currentPage,
  pageSize,
  isLoadingData,
  loadingTables,
  sidebarOpen,
  onToggleSidebar,
  onRefresh,
  onMigrationsOpen,
  onIndexHealthOpen,
  onExport,
  isExporting,
  onChart,
  onInsert,
  onTableSelect,
  onPageChange,
  onPageSizeChange,
  searchTerm,
  searchResults,
  searchResultCount,
  isSearching,
  searchPage,
  isSearchActive,
  onSearchChange,
  onSearch,
  onSearchPageChange,
  onSearchRefresh,
  onEditRow,
  onDeleteRow,
}: DataViewPanelProps) => {
  const [view, setView] = useState("data");
  const schemaQuery = useFullSchema(dbId);
  const stats = useDbStats(dbId);
  const structure = schemaQuery.data?.schemas
    .find((s) => s.name === selectedTable?.schema)
    ?.tables.find((t) => t.name === selectedTable?.name);
  return (
    <div className="table-workspace flex flex-1 min-h-0 min-w-0 overflow-hidden">
      {/* Content */}
      <div className="flex-1 min-h-0 min-w-0 flex overflow-hidden">
        <div
          className={cn(
            "shrink-0 min-h-0 border-r border-border bg-sidebar overflow-hidden",
            sidebarOpen ? "w-[clamp(180px,16vw,242px)]" : "hidden",
          )}
        >
          <TablesExplorerPanel
            readOnly={readOnly}
            error={
              stats.data?.isOffline
                ? "Connection is offline."
                : (schemaQuery.isError || stats.isError) && tables.length === 0
                  ? "Could not load schema or verify this connection."
                  : undefined
            }
            onRetry={() => {
              schemaQuery.refetch();
              stats.refetch();
              onRefresh();
            }}
            schemas={schemas}
            onSchemaChange={setSelectedSchema}
            dbId={dbId}
            tables={
              schemaQuery.data?.schemas.flatMap((s) =>
                s.tables.map((t) => ({ name: t.name, schema: s.name, type: t.type })),
              ) ?? tables
            }
            selectedTable={selectedTable}
            selectedSchema={selectedSchema}
            onSelectTable={onTableSelect}
            loading={loadingTables}
          />
        </div>

        <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
          {/* Header */}
          <header className="shrink-0 border-b border-border/30 bg-background">
            <div className="px-4 py-2 flex items-center justify-between gap-4 min-w-0">
              <div className="flex items-center gap-3 min-w-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={onToggleSidebar}
                  aria-label={sidebarOpen ? "Collapse schema explorer" : "Expand schema explorer"}
                  title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
                >
                  {sidebarOpen ? (
                    <PanelLeftClose className="h-4 w-4" />
                  ) : (
                    <PanelLeft className="h-4 w-4" />
                  )}
                </Button>
                <div className="min-w-0">
                  <p
                    className="text-xs text-muted-foreground truncate mb-1"
                    title={`${databaseName} / ${selectedTable?.schema || selectedSchema}`}
                  >
                    {databaseName} / {selectedTable?.schema || selectedSchema}
                  </p>
                  <div className="flex items-center gap-2">
                    <h1 className="flex items-center gap-2 text-[21px] leading-7 font-[540] tracking-[-0.35px] truncate">
                      <Table2 className="size-[19px] shrink-0 text-muted-foreground" />
                      <span className="truncate" title={selectedTable?.name || databaseName}>
                        {selectedTable?.name || databaseName || "Database"}
                      </span>
                    </h1>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end flex-wrap gap-1 min-w-0">
                <span className="text-xs text-muted-foreground" role="status">
                  {stats.isPending
                    ? "Checking…"
                    : stats.isError
                      ? "Status unavailable"
                      : stats.data?.isOffline
                        ? "Offline"
                        : "Online"}
                </span>
                {onIndexHealthOpen && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={onIndexHealthOpen}
                    className="text-xs"
                  >
                    <Activity className="h-3.5 w-3.5 mr-1.5" />
                    Index Health
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={onMigrationsOpen} className="text-xs">
                  <FileText className="h-3.5 w-3.5 mr-1.5" />
                  Migrations
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="outline" disabled={isExporting} className="text-xs">
                      {isExporting ? (
                        <>
                          <Spinner className="h-3.5 w-3.5 mr-1.5" />
                          Exporting...
                        </>
                      ) : (
                        <>
                          <Download className="h-3.5 w-3.5 mr-1.5" />
                          Export
                          <ChevronDown className="h-3 w-3 ml-1" />
                        </>
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onExport("csv")}>
                      Export as CSV
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => onExport("json")}>
                      Export as JSON
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onRefresh}
                  aria-label="Refresh tables"
                  disabled={loadingTables}
                  className="h-8 w-8"
                >
                  {loadingTables ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>
          </header>

          <Tabs value={view} onValueChange={setView} className="flex-1 min-h-0 gap-0">
            <TabsList className="w-full justify-start px-4 shrink-0">
              <TabsTrigger value="data" className="flex-none">
                Data
              </TabsTrigger>
              <TabsTrigger value="structure" className="flex-none" disabled={!selectedTable}>
                Structure
              </TabsTrigger>
            </TabsList>
            <TabsContent value="structure" className="min-h-0 overflow-auto">
              <TableStructureView
                table={structure}
                loading={schemaQuery.isPending}
                error={schemaQuery.isError}
                onRetry={() => schemaQuery.refetch()}
                onManage={onManageStructure}
              />
            </TabsContent>
            <TabsContent value="data" className="min-h-0 overflow-hidden">
              <ContentViewerPanel
                key={`${dbId}:${selectedTable?.schema}:${selectedTable?.name}`}
                readOnly={readOnly}
                error={dataError}
                selectedTable={selectedTable?.name || null}
                tableColumns={tableColumns}
                tableData={isSearchActive ? searchResults! : tableData}
                totalRows={isSearchActive ? searchResultCount || 0 : totalRows}
                currentPage={isSearchActive ? searchPage : currentPage}
                pageSize={pageSize}
                isLoading={isLoadingData}
                onRefresh={isSearchActive ? onSearchRefresh : onRefresh}
                onPageChange={isSearchActive ? onSearchPageChange : onPageChange}
                onPageSizeChange={onPageSizeChange}
                onChart={onChart}
                onInsert={readOnly ? undefined : onInsert}
                searchTerm={searchTerm}
                onSearchChange={onSearchChange}
                onSearch={onSearch}
                isSearching={isSearching}
                searchResultCount={searchResultCount}
                onEditRow={readOnly ? undefined : onEditRow}
                onDeleteRow={readOnly ? undefined : onDeleteRow}
              />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
};
