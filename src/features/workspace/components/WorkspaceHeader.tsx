import { Play, Square, Database, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExplainQueryButton } from "./ExplainQueryButton";
import { ExplainPlanButton } from "./ExplainPlanDialog";

interface WorkspaceHeaderProps {
  dbId: string;
  databaseName: string;
  isExecuting: boolean;
  queryProgress: { rows: number; elapsed: number } | null;
  canExecute: boolean;
  activeQuery?: string;
  hasSelection?: boolean;
  elapsedMs?: number;
  onExecute: () => void;
  onCancel: () => void;
  onNLQueryClick: () => void;
}

export function WorkspaceHeader({
  dbId,
  databaseName,
  isExecuting,
  queryProgress,
  canExecute,
  activeQuery,
  hasSelection = false,
  elapsedMs = 0,
  onExecute,
  onCancel,
  onNLQueryClick,
}: WorkspaceHeaderProps) {
  return (
    <header className="h-11 border-b border-border bg-background flex items-center justify-between px-4 shrink-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <Database className="h-4 w-4 text-muted-foreground shrink-0" />
        <span className="text-ui font-medium truncate">{databaseName || "Database"}</span>
        <span className="text-muted-foreground/50">•</span>
        <span className="text-ui font-medium text-foreground truncate">SQL Workspace</span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {/* Execution status */}
        {isExecuting && (
          <div className="flex items-center gap-2 text-muted-foreground bg-card border border-border text-metadata font-mono tabular-nums px-2.5 py-1 rounded-md">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            <span>{queryProgress?.rows || 0} rows</span>
            <span className="text-muted-foreground/50">•</span>
            <span>{(elapsedMs / 1000).toFixed(1)}s</span>
          </div>
        )}

        {/* AI Explain Query */}
        <ExplainQueryButton
          sql={activeQuery ?? ""}
          disabled={isExecuting || !activeQuery?.trim()}
          dbId={dbId}
        />

        {/* Execution Plan */}
        <ExplainPlanButton
          sql={activeQuery ?? ""}
          disabled={isExecuting || !activeQuery?.trim()}
          dbId={dbId}
        />

        {/* NL to SQL Query */}
        <Button
          size="sm"
          variant="outline"
          onClick={onNLQueryClick}
          disabled={isExecuting}
          className="h-7 text-ui gap-1.5 border-primary/20 hover:border-primary/50 text-primary hover:text-primary"
        >
          <Sparkles className="h-3.5 w-3.5" />
          AI Query
        </Button>

        {/* Run/Stop buttons */}
        {isExecuting ? (
          <Button
            size="sm"
            variant="destructive"
            onClick={onCancel}
            className="h-7 text-ui gap-1.5 font-mono tabular-nums"
          >
            <Square className="h-3.5 w-3.5" />
            Stop ({(elapsedMs / 1000).toFixed(1)}s)
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={onExecute}
            disabled={!canExecute}
            className="h-7 text-ui gap-1.5 bg-action text-action-foreground hover:bg-[var(--action-hover)]"
            title="Press Ctrl+Enter or Cmd+Enter to execute"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {hasSelection ? "Run Selection" : "Run Query"}
            <kbd className="hidden sm:inline-flex ml-1 px-1 py-0.2 text-metadata bg-action-foreground/20 rounded text-action-foreground">
              Ctrl+↵
            </kbd>
          </Button>
        )}
      </div>
    </header>
  );
}
