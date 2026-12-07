import { useState } from "react";
import { Plus, Search, Star, Table, ChevronDown, ChevronRight, Folder } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SelectedTable, TableInfo } from "@/features/database/types";
import { CreateTableDialog } from "@/features/schema-explorer/components";
import { useTableExplorerPanel } from "../hooks/useTableExplorerPanel";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import InsertDataDialog from "@/features/database/components/InsertDataDialog";
import DropTableDialog from "@/features/schema-explorer/components/DropTableDialog";

interface TablesExplorerPanelProps {
  error?: string;
  onRetry?: () => void;
  readOnly?: boolean;
  schemas?: string[];
  onSchemaChange?: (schema: string) => void;
  dbId: string;
  tables: TableInfo[];
  selectedTable: SelectedTable | null;
  selectedSchema: string;
  onSelectTable: (tableName: string, schemaName: string) => void;
  loading?: boolean;
}

export default function TablesExplorerPanel({
  dbId,
  schemas = [],
  readOnly = false,
  error,
  onRetry,
  onSchemaChange,
  tables,
  selectedTable,
  selectedSchema,
  onSelectTable,
  loading = false,
}: TablesExplorerPanelProps) {
  const {
    searchQuery,
    setSearchQuery,
    createTableOpen,
    setCreateTableOpen,
    favorites,
    filter,
    setFilter,
    toggleFavorite,
    filteredTables,
    isSelected,
    insertTableData,
    setInsertTableData,
    dropTableData,
    setDropTableData,
  } = useTableExplorerPanel({
    dbId,
    tables,
    selectedTable,
    selectedSchema,
    loading,
    onSelectTable,
  });

  const [closed, setClosed] = useState<string[]>([]);
  const groups = [...new Set([...schemas, ...filteredTables.map((t) => t.schema)])];
  return (
    <div className="h-full min-h-0 w-full flex flex-col bg-transparent overflow-hidden">
      {/* Header */}
      <div className="p-3 border-b border-border shrink-0 bg-transparent">
        <h2 className="text-sm font-semibold mb-2 flex items-center gap-2">
          <Table className="h-4 w-4" />
          Schema explorer
        </h2>

        {/* Search */}
        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search tables..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Find table"
            className="pl-8 h-7 text-xs bg-card"
          />
        </div>

        {/* Filters */}
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFilter("all")}
            aria-pressed={filter === "all"}
            className={`flex-1 h-6 text-xs ${filter === "all" ? "bg-selection" : ""}`}
          >
            All
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFilter("system")}
            aria-pressed={filter === "system"}
            className={`flex-1 h-6 text-xs ${filter === "system" ? "bg-selection" : ""}`}
          >
            System
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFilter("favorites")}
            aria-label="Favorite tables"
            aria-pressed={filter === "favorites"}
            className={`h-6 text-xs px-2 ${filter === "favorites" ? "bg-selection" : ""}`}
          >
            <Star className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Tables List */}
      <ScrollArea className="viewer-explorer-scroll flex-1 min-h-0 overflow-hidden">
        <div className="p-2 space-y-1">
          {error ? (
            <div className="p-2 text-xs text-muted-foreground space-y-2" role="alert">
              <p>{error}</p>
              <Button size="sm" variant="outline" onClick={onRetry}>
                Retry
              </Button>
            </div>
          ) : loading ? (
            <div className="text-center py-8 text-sm text-muted-foreground">Loading tables...</div>
          ) : filteredTables.length === 0 ? (
            <div className="text-center py-8 text-sm text-muted-foreground">No tables found</div>
          ) : (
            groups.map((schema) => {
              const items = filteredTables.filter((t) => t.schema === schema);
              const expanded = !!searchQuery || !closed.includes(schema);
              return (
                <section key={schema}>
                  <button
                    className="control-focus flex w-full h-7 items-center gap-1.5 px-2 text-xs text-muted-foreground hover:bg-accent rounded"
                    aria-expanded={expanded}
                    title={schema}
                    onClick={() => {
                      setClosed(
                        expanded ? [...closed, schema] : closed.filter((s) => s !== schema),
                      );
                      onSchemaChange?.(schema);
                    }}
                  >
                    {expanded ? (
                      <ChevronDown className="size-3 shrink-0" />
                    ) : (
                      <ChevronRight className="size-3 shrink-0" />
                    )}
                    <Folder className="size-3 shrink-0" />
                    <span className="truncate">{schema}</span>
                    <span className="ml-auto tabular-nums">{items.length}</span>
                  </button>
                  {expanded &&
                    items.map((table) => (
                      <ContextMenu key={table.name}>
                        <ContextMenuTrigger asChild>
                          <div
                            className={
                              "group flex items-center rounded " +
                              (isSelected(table)
                                ? "bg-selection text-foreground"
                                : "text-secondary-text hover:bg-accent")
                            }
                          >
                            <button
                              className="control-focus flex items-center gap-2 h-7 pl-6 min-w-0 flex-1 text-left text-xs rounded"
                              title={schema + "." + table.name}
                              aria-current={isSelected(table) ? "page" : undefined}
                              onClick={() => onSelectTable(table.name, table.schema)}
                            >
                              <Table className="size-3 shrink-0 text-muted-foreground" />
                              <span className="truncate">{table.name}</span>
                            </button>
                            <button
                              aria-label={`Favorite ${schema}.${table.name}`}
                              aria-pressed={favorites.has(table.name)}
                              onClick={() => toggleFavorite(table.name)}
                              className="control-focus p-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100"
                            >
                              <Star
                                className={
                                  "size-3 " +
                                  (favorites.has(table.name)
                                    ? "fill-current text-warning"
                                    : "text-muted-foreground")
                                }
                              />
                            </button>
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem onClick={() => toggleFavorite(table.name)}>
                            Toggle favorite
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={readOnly}
                            onClick={() => setInsertTableData(table)}
                          >
                            Insert data
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={readOnly}
                            onClick={() => setDropTableData(table)}
                            className="text-destructive"
                          >
                            Delete table
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    ))}
                </section>
              );
            })
          )}
        </div>
      </ScrollArea>

      {/* Footer */}
      <div className="shrink-0 p-3 border-t border-border/30 bg-transparent">
        <Button
          variant="outline"
          size="sm"
          className="w-full text-xs"
          disabled={readOnly}
          onClick={() => setCreateTableOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" />
          Create Table
        </Button>
        <CreateTableDialog
          dbId={dbId}
          open={createTableOpen}
          onOpenChange={setCreateTableOpen}
          schemaName={selectedSchema}
        />

        {insertTableData && (
          <InsertDataDialog
            open={!!insertTableData}
            onOpenChange={(open) => !open && setInsertTableData(null)}
            dbId={dbId}
            schemaName={insertTableData.schema || "public"}
            tableName={insertTableData.name}
          />
        )}

        {dropTableData && (
          <DropTableDialog
            open={!!dropTableData}
            onOpenChange={(open) => !open && setDropTableData(null)}
            dbId={dbId}
            schemaName={dropTableData.schema || "public"}
            tableName={dropTableData.name}
          />
        )}
      </div>
    </div>
  );
}
