interface StatusBarProps {
  databaseName: string;
  databaseType?: string;
  tableCount: number;
  lineCount: number;
  isExecuting?: boolean;
}

export function StatusBar({
  databaseName,
  databaseType,
  tableCount,
  lineCount,
  isExecuting,
}: StatusBarProps) {
  return (
    <footer className="h-6 border-t border-border bg-sidebar px-4 flex items-center justify-between text-metadata text-muted-foreground tabular-nums shrink-0">
      <div className="flex items-center gap-4">
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-success" />
          {isExecuting ? "Running" : "Connected"}
        </span>
        <span>{databaseName}</span>
        <span>{tableCount} tables</span>
      </div>
      <div className="flex items-center gap-4">
        <span>{databaseType || "SQL"}</span>
        <span>Ln {lineCount}</span>
      </div>
    </footer>
  );
}
