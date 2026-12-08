import { ColumnDetails, ForeignKeyInfo, TableSchemaDetails } from "@/features/database/types";
import { ChevronDown, ChevronRight, Table2 } from "lucide-react";
import React, { useState } from "react";
import { Handle, Position } from "reactflow";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

interface Column extends ColumnDetails {
  fkRef?: string;
}

interface TableNodeData {
  label: string;
  schema: string;
  columns: Column[];
  foreignKeys?: ForeignKeyInfo[];
  indexes?: TableSchemaDetails["indexes"];
  uniqueConstraints?: TableSchemaDetails["uniqueConstraints"];
  checkConstraints?: TableSchemaDetails["checkConstraints"];
  isHighlighted?: boolean;
}

const TableNode: React.FC<{ data: TableNodeData }> = ({ data }) => {
  const [isCollapsed, setIsCollapsed] = useState(false);

  // Build a set of unique columns for quick lookup
  const uniqueColumns = new Set(data.uniqueConstraints?.map((uc) => uc.column_name) || []);

  // Build a set of indexed columns
  const indexedColumns = new Set(
    data.indexes?.filter((idx) => !idx.is_primary).map((idx) => idx.column_name) || [],
  );

  // Build sets for FK source and target columns
  const fkSourceColumns = new Set(data.foreignKeys?.map((fk) => fk.source_column) || []);

  // Map FK source to target info for tooltips
  const fkTargetMap = new Map(data.foreignKeys?.map((fk) => [fk.source_column, fk]) || []);

  // Columns that are referenced by other tables (targets of FKs)
  const pkColumns = new Set(data.columns.filter((col) => col.isPrimaryKey).map((col) => col.name));

  // Filter columns based on collapse state
  const visibleColumns = isCollapsed
    ? data.columns.filter((col) => col.isPrimaryKey || col.isForeignKey)
    : data.columns;

  const highlightClass = data.isHighlighted
    ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
    : "";

  return (
    <TooltipProvider delayDuration={200}>
      <div
        className={`min-w-56 shadow-md border border-border rounded-lg bg-card relative ${highlightClass} transition-all duration-200 overflow-hidden`}
      >
        {/* Header */}
        <div className="px-3 py-2 bg-grid-header border-b border-border flex justify-between items-center">
          <div className="flex items-center gap-2 text-ui font-semibold font-mono">
            <button
              type="button"
              onClick={() => setIsCollapsed(!isCollapsed)}
              aria-label={isCollapsed ? `Expand ${data.label}` : `Collapse ${data.label}`}
              className="control-focus p-0.5 hover:bg-accent rounded transition-colors mr-0.5"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
              )}
            </button>
            <Table2 className="h-3.5 w-3.5 text-primary shrink-0" />
            <span className="text-foreground">{data.label}</span>
          </div>
          {data.schema !== "public" && (
            <span className="text-metadata font-mono text-muted-foreground ml-2 px-1.5 py-0.5 bg-background border border-border rounded uppercase tracking-wider">
              {data.schema}
            </span>
          )}
        </div>

        {/* Columns */}
        <div className="p-2 space-y-1 bg-card">
          {visibleColumns.map((col) => {
            const isUnique = uniqueColumns.has(col.name);
            const isIndexed = indexedColumns.has(col.name);
            const isFkSource = fkSourceColumns.has(col.name);
            const isPkTarget = pkColumns.has(col.name);
            const handleId = `${data.label}-${col.name}`;
            const fkInfo = fkTargetMap.get(col.name);

            // Build tooltip content
            const tooltipContent = (
              <div className="text-ui space-y-1 max-w-62.5">
                <div className="font-semibold font-mono border-b border-border pb-1 mb-1 text-popover-foreground">
                  {col.name}
                </div>
                <div className="text-metadata text-muted-foreground">
                  <span>Type:</span> <span className="font-mono text-foreground">{col.type}</span>
                </div>
                <div className="text-metadata text-muted-foreground">
                  <span>Nullable:</span> {col.nullable ? "Yes" : "No"}
                </div>
                {col.defaultValue && (
                  <div className="text-metadata text-muted-foreground">
                    <span>Default:</span>{" "}
                    <span className="font-mono text-foreground">{col.defaultValue}</span>
                  </div>
                )}
                {col.isPrimaryKey && (
                  <div className="text-metadata font-medium text-warning">Primary Key</div>
                )}
                {fkInfo && (
                  <div className="text-primary border-t border-border pt-1 mt-1">
                    <div className="text-metadata font-mono">
                      → References: {fkInfo.target_table}.{fkInfo.target_column}
                    </div>
                    <div className="text-metadata text-muted-foreground">
                      ON DELETE: {fkInfo.delete_rule} | ON UPDATE: {fkInfo.update_rule}
                    </div>
                  </div>
                )}
                {isUnique && (
                  <div className="text-metadata text-muted-foreground">Unique constraint</div>
                )}
                {isIndexed && <div className="text-metadata text-muted-foreground">Indexed</div>}
              </div>
            );

            return (
              <Tooltip key={handleId}>
                <TooltipTrigger asChild>
                  <div
                    id={handleId}
                    className={`flex justify-between items-center text-metadata px-1.5 py-0.5 font-mono relative cursor-default rounded transition-colors ${isFkSource ? "bg-selection" : "hover:bg-accent"}`}
                  >
                    {/* Left handle for incoming connections (target) - for PK/unique columns */}
                    {(isPkTarget || isUnique) && (
                      <Handle
                        type="target"
                        position={Position.Left}
                        id={handleId}
                        className="w-1! h-1! opacity-0 pointer-events-none"
                        style={{ left: "-8px" }}
                      />
                    )}

                    {/* Right handle for outgoing connections (source) - for FK columns */}
                    {isFkSource && (
                      <Handle
                        type="source"
                        position={Position.Right}
                        id={handleId}
                        className="w-1! h-1! opacity-0 pointer-events-none"
                        style={{ right: "-8px" }}
                      />
                    )}

                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {col.isPrimaryKey ? (
                        <span className="w-2.5 h-2.5 bg-warning rounded-full shrink-0" />
                      ) : col.isForeignKey ? (
                        <span className="w-2.5 h-2.5 bg-primary rounded-full shrink-0" />
                      ) : (
                        <span className="w-2.5 h-2.5 shrink-0" />
                      )}

                      <span
                        className={`truncate ${col.isPrimaryKey ? "font-medium text-warning" : col.isForeignKey ? "text-primary font-medium" : "text-foreground"}`}
                      >
                        {col.name}
                      </span>

                      {!col.nullable && (
                        <span className="text-metadata text-destructive font-bold shrink-0">*</span>
                      )}
                      {col.isPrimaryKey && (
                        <span className="text-metadata font-semibold text-warning shrink-0">
                          PK
                        </span>
                      )}
                      {col.isForeignKey && (
                        <span className="text-metadata font-semibold text-primary shrink-0">
                          FK
                        </span>
                      )}
                      {!col.isPrimaryKey && isUnique && (
                        <span className="text-metadata text-muted-foreground border border-border rounded px-1 leading-tight shrink-0">
                          UQ
                        </span>
                      )}
                      {!col.isPrimaryKey && isIndexed && (
                        <span className="text-metadata text-muted-foreground border border-border rounded px-1 leading-tight shrink-0">
                          IDX
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 ml-4">
                      <span className="text-muted-foreground font-mono">{col.type}</span>
                    </div>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="right" className="bg-popover border border-border shadow-lg">
                  {tooltipContent}
                </TooltipContent>
              </Tooltip>
            );
          })}

          {/* Collapsed indicator */}
          {isCollapsed && data.columns.length > visibleColumns.length && (
            <div className="px-3 py-1 text-metadata text-muted-foreground text-center bg-muted border border-border-subtle rounded-md mt-1">
              +{data.columns.length - visibleColumns.length} more columns
            </div>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
};

export default TableNode;
