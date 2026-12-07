// features/schema-explorer/components/tree/ColumnTreeItem.tsx

import { Copy, Key, Link2 } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ForeignKeyInfo } from "@/features/database/types";
import { Column } from "../er-diagram/types";

interface ColumnTreeItemProps {
  column: Column;
  isSelected: boolean;
  fkInfo?: ForeignKeyInfo;
  isIndexed: boolean;
  isUnique: boolean;
  onSelect: () => void;
  onCopy: (value: string, label: string) => void;
}

export const ColumnTreeItem = ({
  column,
  isSelected,
  fkInfo,
  isIndexed,
  isUnique,
  onSelect,
  onCopy,
}: ColumnTreeItemProps) => (
  <ContextMenu>
    <ContextMenuTrigger>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="mb-0.5">
            <div
              className={`flex items-center justify-between gap-2 px-2 py-1 rounded-md cursor-pointer text-ui
                                transition-colors
                                ${isSelected ? "bg-selection text-foreground" : "hover:bg-accent"}`}
              onClick={onSelect}
            >
              <div className="flex items-center gap-1.5 flex-1 min-w-0">
                {column.isPrimaryKey && <Key className="h-3.5 w-3.5 text-warning shrink-0" />}
                {column.isForeignKey && <Link2 className="h-3.5 w-3.5 text-primary shrink-0" />}
                <span
                  className={`truncate font-mono text-ui ${
                    column.isPrimaryKey
                      ? "text-foreground font-medium"
                      : column.isForeignKey
                        ? "text-primary"
                        : "text-foreground"
                  }`}
                >
                  {column.name}
                </span>
                {isUnique && (
                  <span className="text-metadata px-1 py-0.5 bg-muted text-muted-foreground border border-border rounded shrink-0">
                    UQ
                  </span>
                )}
                {isIndexed && (
                  <span className="text-metadata px-1 py-0.5 bg-muted text-muted-foreground border border-border rounded shrink-0">
                    IDX
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-muted-foreground text-metadata font-mono">{column.type}</span>
                {!column.nullable && (
                  <span className="text-destructive font-bold text-metadata">*</span>
                )}
              </div>
            </div>
          </div>
        </TooltipTrigger>
        <TooltipContent side="right" className="max-w-62.5">
          <div className="text-xs space-y-1">
            <div className="font-semibold">{column.name}</div>
            <div>Type: {column.type}</div>
            <div>Nullable: {column.nullable ? "Yes" : "No"}</div>
            {column.defaultValue && <div>Default: {column.defaultValue}</div>}
            {fkInfo && (
              <div className="text-primary pt-1 border-t border-border font-mono">
                → {fkInfo.target_table}.{fkInfo.target_column}
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </ContextMenuTrigger>
    <ContextMenuContent className="bg-popover border-border">
      <ContextMenuItem
        onClick={() => onCopy(column.name, "Column name")}
        className="hover:bg-accent"
      >
        <Copy className="h-4 w-4 mr-2" />
        Copy Column Name
      </ContextMenuItem>
      <ContextMenuItem
        onClick={() => onCopy(column.type, "Column type")}
        className="hover:bg-accent"
      >
        <Copy className="h-4 w-4 mr-2" />
        Copy Type
      </ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
);
