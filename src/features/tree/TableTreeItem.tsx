// features/schema-explorer/components/tree/TableTreeItem.tsx

import { ChevronDown, ChevronRight, Copy, Download, Eye, FileCode, Table } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ForeignKeyInfo } from "@/features/database/types";
import { Column } from "../er-diagram/types";
import { ColumnTreeItem } from "./ColumnTreeItem";

interface TableTreeItemProps {
  table: any;
  dbName: string;
  schemaName: string;
  isExpanded: boolean;
  isSelected: boolean;
  selectedItem: string | null;
  onToggle: () => void;
  onSelect: () => void;
  onSelectItem: (key: string) => void;
  onPreviewRows: (tableName: string) => void;
  onShowDDL: (tableName: string) => void;
  onCopy: (value: string, label: string) => void;
  onExport: (tableName: string) => void;
}

const getFkInfo = (column: Column, foreignKeys?: ForeignKeyInfo[]) =>
  foreignKeys?.find((fk) => fk.source_column === column.name);

export const TableTreeItem = ({
  table,
  dbName,
  schemaName,
  isExpanded,
  isSelected,
  selectedItem,
  onToggle,
  onSelect,
  onSelectItem,
  onPreviewRows,
  onShowDDL,
  onCopy,
  onExport,
}: TableTreeItemProps) => {
  const fkCount = table.foreignKeys?.length || 0;

  return (
    <ContextMenu>
      <ContextMenuTrigger>
        <div className="mb-0.5 min-w-0">
          {/* Table Row */}
          <div
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md cursor-pointer min-w-0
                            transition-colors
                            ${isSelected ? "bg-selection text-foreground" : "hover:bg-accent"}`}
            onClick={() => {
              onToggle();
              onSelect();
            }}
          >
            {isExpanded ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
            )}
            <Table className="h-4 w-4 text-muted-foreground shrink-0" />
            <span
              className="text-ui text-foreground font-mono truncate flex-1 min-w-0"
              title={table.name}
            >
              {table.name}
            </span>
            <div className="ml-auto flex items-center gap-1 shrink-0">
              {table.type !== "BASE TABLE" && (
                <Badge variant="outline" className="text-metadata text-primary border-border">
                  VIEW
                </Badge>
              )}
              {fkCount > 0 && (
                <Tooltip>
                  <TooltipTrigger>
                    <Badge
                      variant="outline"
                      className="text-metadata tabular-nums text-muted-foreground border-border"
                    >
                      {fkCount} FK
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent>Foreign Keys</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>

          {/* Columns */}
          {isExpanded && (
            <div className="ml-6 mt-1">
              {table.columns.map((column: Column) => (
                <ColumnTreeItem
                  key={column.name}
                  column={column}
                  isSelected={
                    selectedItem === `${dbName}:::${schemaName}:::${table.name}:::${column.name}`
                  }
                  fkInfo={getFkInfo(column, table.foreignKeys)}
                  isIndexed={
                    !!table.indexes?.some(
                      (idx: any) => idx.column_name === column.name && !idx.is_primary,
                    )
                  }
                  isUnique={
                    !!table.uniqueConstraints?.some((uc: any) => uc.column_name === column.name)
                  }
                  onSelect={() =>
                    onSelectItem(`${dbName}:::${schemaName}:::${table.name}:::${column.name}`)
                  }
                  onCopy={onCopy}
                />
              ))}
            </div>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="bg-popover border-border">
        <ContextMenuItem onClick={() => onPreviewRows(table.name)} className="hover:bg-accent">
          <Eye className="h-4 w-4 mr-2" />
          Preview Rows
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onShowDDL(table.name)} className="hover:bg-accent">
          <FileCode className="h-4 w-4 mr-2" />
          Show DDL
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => onCopy(table.name, "Table name")}
          className="hover:bg-accent"
        >
          <Copy className="h-4 w-4 mr-2" />
          Copy Table Name
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onExport(table.name)} className="hover:bg-accent">
          <Download className="h-4 w-4 mr-2" />
          Export Table
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
};
