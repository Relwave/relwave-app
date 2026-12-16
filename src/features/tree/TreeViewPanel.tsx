// features/schema-explorer/components/TreeViewPanel.tsx

import { ChevronDown, ChevronRight, Database, Layers } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DatabaseSchema } from "../schema-explorer/types";
import { TableTreeItem } from "./TableTreeItem";
import { EnumSection, SequenceSection } from "./SchemaExtras";

export interface TreeViewPanelProps {
  database: DatabaseSchema;
  expandedSchemas: Set<string>;
  expandedTables: Set<string>;
  toggleSchema: (schemaName: string) => void;
  toggleTable: (tableName: string) => void;
  selectedItem: string | null;
  setSelectedItem: (itemPath: string) => void;
  handlePreviewRows: (tableName: string) => void;
  handleShowDDL: (tableName: string) => void;
  handleCopy: (name: string, type: string) => void;
  handleExport: (tableName: string) => void;
}

const TreeViewPanel = ({
  database,
  expandedSchemas,
  expandedTables,
  toggleSchema,
  toggleTable,
  selectedItem,
  setSelectedItem,
  handlePreviewRows,
  handleShowDDL,
  handleCopy,
  handleExport,
}: TreeViewPanelProps) => {
  return (
    <TooltipProvider delayDuration={300}>
      <div className="w-80 border-r border-border bg-sidebar shrink-0 overflow-hidden">
        <div className="h-full overflow-y-auto overflow-x-hidden">
          <div className="p-2.5 min-w-0">
            {/* Database */}
            <div className="mb-2 min-w-0">
              <div
                className={`flex items-center gap-2 px-2 py-1.5 rounded-md font-semibold text-ui min-w-0
                                    text-primary cursor-pointer transition-colors
                                    ${selectedItem === database.name ? "bg-selection" : "hover:bg-accent"}`}
                onClick={() => setSelectedItem(database.name)}
              >
                <Database className="h-4 w-4 shrink-0" />
                <span className="truncate flex-1 min-w-0" title={database.name}>
                  {database.name}
                </span>
                <Badge
                  variant="outline"
                  className="ml-auto shrink-0 text-metadata tabular-nums border-border"
                >
                  {database.schemas.length} schemas
                </Badge>
              </div>

              {/* Schemas */}
              <div className="ml-3 mt-1 min-w-0">
                {database.schemas.map((schema) => {
                  const schemaKey = `${database.name}:::${schema.name}`;
                  const isSchemaExpanded = expandedSchemas.has(schema.name);
                  const enumCount = schema.enumTypes?.length || 0;
                  const seqCount = schema.sequences?.length || 0;

                  return (
                    <div key={schema.name} className="mb-1 min-w-0">
                      {/* Schema Row */}
                      <div
                        className={`flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer min-w-0
                                                    transition-colors
                                                    ${selectedItem === schemaKey ? "bg-selection" : "hover:bg-accent"}`}
                        onClick={() => {
                          toggleSchema(schema.name);
                          setSelectedItem(schemaKey);
                        }}
                      >
                        {isSchemaExpanded ? (
                          <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                        )}
                        <Layers className="h-4 w-4 text-muted-foreground shrink-0" />
                        <span
                          className="font-medium text-ui text-foreground font-mono truncate flex-1 min-w-0"
                          title={schema.name}
                        >
                          {schema.name}
                        </span>
                        <div className="ml-auto flex items-center gap-1 shrink-0">
                          <Badge
                            variant="outline"
                            className="text-metadata tabular-nums border-border"
                          >
                            {schema.tables.length}
                          </Badge>
                          {enumCount > 0 && (
                            <Tooltip>
                              <TooltipTrigger>
                                <Badge
                                  variant="outline"
                                  className="text-metadata tabular-nums text-muted-foreground border-border"
                                >
                                  {enumCount} E
                                </Badge>
                              </TooltipTrigger>
                              <TooltipContent>Enum Types</TooltipContent>
                            </Tooltip>
                          )}
                          {seqCount > 0 && (
                            <Tooltip>
                              <TooltipTrigger>
                                <Badge
                                  variant="outline"
                                  className="text-metadata tabular-nums text-muted-foreground border-border"
                                >
                                  {seqCount} S
                                </Badge>
                              </TooltipTrigger>
                              <TooltipContent>Sequences</TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                      </div>

                      {/* Schema Contents */}
                      {isSchemaExpanded && (
                        <div className="ml-4 mt-1 min-w-0">
                          {schema.tables.map((table) => (
                            <TableTreeItem
                              key={table.name}
                              table={table}
                              dbName={database.name}
                              schemaName={schema.name}
                              isExpanded={expandedTables.has(table.name)}
                              isSelected={
                                selectedItem === `${database.name}:::${schema.name}:::${table.name}`
                              }
                              selectedItem={selectedItem}
                              onToggle={() => toggleTable(table.name)}
                              onSelect={() =>
                                setSelectedItem(`${database.name}:::${schema.name}:::${table.name}`)
                              }
                              onSelectItem={setSelectedItem}
                              onPreviewRows={handlePreviewRows}
                              onShowDDL={handleShowDDL}
                              onCopy={handleCopy}
                              onExport={handleExport}
                            />
                          ))}

                          {schema.enumTypes && schema.enumTypes.length > 0 && (
                            <EnumSection
                              dbName={database.name}
                              schemaName={schema.name}
                              enumTypes={schema.enumTypes}
                              selectedItem={selectedItem}
                              onSelect={setSelectedItem}
                            />
                          )}

                          {schema.sequences && schema.sequences.length > 0 && (
                            <SequenceSection
                              dbName={database.name}
                              schemaName={schema.name}
                              sequences={schema.sequences}
                              selectedItem={selectedItem}
                              onSelect={setSelectedItem}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
};

export default TreeViewPanel;
