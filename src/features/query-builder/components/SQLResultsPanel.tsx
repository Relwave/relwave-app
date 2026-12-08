import "@/features/database/components/tableViewer.css";
import { Code } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { DataTable } from "@/components/shared/DataTable";
import { TableRow } from "@/features/database/types";

interface SQLResultsPanelProps {
  generatedSQL: string;
  tableData: TableRow[];
  rowCount: number;
}

export function SQLResultsPanel({ generatedSQL, tableData, rowCount }: SQLResultsPanelProps) {
  return (
    <div className="h-[45%] border-t border-border flex flex-col min-h-0 bg-background">
      {/* Tabs */}
      <div className="h-9 border-b border-border flex items-center justify-between px-3 shrink-0 bg-sidebar">
        <div className="flex items-center gap-2 h-full">
          <div className="h-full flex items-center gap-1.5 px-3 text-ui font-medium border-b-2 border-primary text-foreground">
            <Code className="h-3.5 w-3.5" />
            SQL
          </div>
          {tableData.length > 0 && (
            <span className="text-metadata text-muted-foreground font-mono tabular-nums px-2">
              {rowCount.toLocaleString()} rows
            </span>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
        {/* SQL Preview */}
        <div className="w-1/3 border-r border-border flex flex-col min-h-0 bg-background">
          <ScrollArea className="flex-1">
            {generatedSQL ? (
              <pre className="p-3 text-metadata font-mono text-muted-foreground whitespace-pre-wrap select-text">
                {generatedSQL}
              </pre>
            ) : (
              <div className="flex items-center justify-center h-full p-4 text-ui text-muted-foreground/60">
                Generate SQL to preview
              </div>
            )}
          </ScrollArea>
        </div>

        {/* Results */}
        <div className="flex-1 min-w-0 min-h-0 overflow-hidden">
          {tableData.length > 0 ? (
            <div className="min-w-0 max-w-full h-full">
              <DataTable data={tableData} maxHeight="none" workspace />
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-ui text-muted-foreground/60">
              Execute query to see results
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
