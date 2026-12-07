import { Play, Square, Database, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BuilderHeaderProps } from "../types";

export function BuilderHeader({
  databaseName,
  isExecuting,
  queryProgress,
  canGenerate,
  canExecute,
  onGenerate,
  onExecute,
  onCancel,
}: BuilderHeaderProps) {
  return (
    <header className="h-11 border-b border-border bg-background flex items-center justify-between px-4 shrink-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <Database className="h-4 w-4 text-muted-foreground shrink-0" />
        <span className="text-ui font-medium truncate">{databaseName}</span>
        <span className="text-muted-foreground/50">•</span>
        <span className="text-ui font-medium text-foreground truncate">Query Builder</span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {isExecuting && (
          <div className="flex items-center gap-2 text-muted-foreground bg-card border border-border text-metadata font-mono tabular-nums px-2.5 py-1 rounded-md">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            <span>{queryProgress?.rows || 0} rows</span>
            <span className="text-muted-foreground/50">•</span>
            <span>{queryProgress?.elapsed || 0}s</span>
          </div>
        )}

        <Button
          size="sm"
          variant="outline"
          onClick={onGenerate}
          disabled={!canGenerate}
          className="h-7 text-ui gap-1.5"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Generate
        </Button>

        {isExecuting ? (
          <Button
            size="sm"
            variant="destructive"
            onClick={onCancel}
            className="h-7 text-ui gap-1.5"
          >
            <Square className="h-3.5 w-3.5" />
            Stop
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={onExecute}
            disabled={!canExecute}
            className="h-7 text-ui gap-1.5 bg-action text-action-foreground hover:bg-[var(--action-hover)]"
          >
            <Play className="h-3.5 w-3.5" />
            Execute
          </Button>
        )}
      </div>
    </header>
  );
}
