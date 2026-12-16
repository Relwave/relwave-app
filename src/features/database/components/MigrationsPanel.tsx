import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  AlertCircle,
  Database,
  Play,
  Undo2,
  Trash2,
  Eye,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MigrationsData } from "@/features/database/types";
import { useMigrationsPanel } from "../hooks/useMigrationsPanel";
import { cn } from "@/lib/utils";
import { formatTimestamp } from "@/lib/utils";
import { MigrationsPanelLoadingState } from "@/features/database/components/MigrationsPanelLoadingState";
import { useProjectByDatabaseId, useProjectDir } from "@/features/project/hooks/useProjectQueries";
import { SchemaDiffMigrationDialog } from "./SchemaDiffMigrationDialog";

interface MigrationsPanelProps {
  migrations: MigrationsData;
  baselined: boolean;
  dbId: string;
  projectId?: string;
}

export default function MigrationsPanel({
  migrations,
  baselined,
  dbId,
  projectId: projectIdProp,
}: MigrationsPanelProps) {
  const [diffDialogOpen, setDiffDialogOpen] = useState(false);
  const { data: project } = useProjectByDatabaseId(projectIdProp ? undefined : dbId);
  const effectiveProjectId = projectIdProp ?? project?.id;
  const { data: projectDir } = useProjectDir(effectiveProjectId);

  const {
    allMigrations,
    applied,
    selectedMigration,
    showSQLDialog,
    sqlContent,
    isRefreshing,
    handleRefresh,
    handleApply,
    handleRollback,
    handleDelete,
    handleViewSQL,
    setShowSQLDialog,
  } = useMigrationsPanel({ migrations, baselined, dbId, projectId: effectiveProjectId });

  if (isRefreshing) {
    return <MigrationsPanelLoadingState />;
  }

  return (
    <>
      <div className="h-full flex flex-col bg-background overflow-hidden">
        <header className="border-b border-border bg-background px-4 py-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Database className="h-4 w-4 text-muted-foreground shrink-0" />
              <h2 className="text-sm font-semibold tracking-tight text-foreground truncate">
                Migrations
              </h2>
              <Badge
                variant={baselined ? "default" : "secondary"}
                className="text-metadata shrink-0"
              >
                {baselined ? "Baselined" : "Not Baselined"}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-ui gap-1.5"
                onClick={() => setDiffDialogOpen(true)}
                disabled={!effectiveProjectId}
                title={
                  effectiveProjectId
                    ? "Inspect schema diff and generate migration"
                    : "Link a project to generate migrations from schema diff"
                }
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>Generate from Diff</span>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                onClick={handleRefresh}
                disabled={isRefreshing}
                aria-label="Refresh migrations"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")} />
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Schema version control and migration status
          </p>
        </header>

        <div className="flex-1 min-h-0 overflow-hidden bg-background">
          <ScrollArea className="h-full">
            <div className="p-4 space-y-3">
              {/* Summary Stats */}
              <div className="grid grid-cols-2 gap-3 mb-4">
                <div className="bg-card rounded-lg p-3 border border-border">
                  <div className="text-metadata text-muted-foreground mb-1">Applied</div>
                  <div className="text-2xl font-bold tabular-nums text-foreground">
                    {applied.length}
                  </div>
                </div>
                <div className="bg-card rounded-lg p-3 border border-border">
                  <div className="text-metadata text-muted-foreground mb-1">Pending</div>
                  <div className="text-2xl font-bold tabular-nums text-foreground">
                    {allMigrations.filter((m) => m.status === "pending").length}
                  </div>
                </div>
              </div>

              {/* Migrations List */}
              {allMigrations.length === 0 ? (
                <div className="text-center py-12">
                  <Database className="h-12 w-12 mx-auto mb-3 text-muted-foreground/30" />
                  <p className="text-sm text-muted-foreground">No migrations found</p>
                  <p className="text-xs text-muted-foreground/70 mt-1">
                    {baselined ? "Database has been baselined" : "Create your first migration"}
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {allMigrations.map((migration) => (
                    <MigrationItem
                      key={migration.version}
                      migration={migration}
                      onApply={handleApply}
                      onRollback={handleRollback}
                      onDelete={handleDelete}
                      onViewSQL={handleViewSQL}
                    />
                  ))}
                </div>
              )}
            </div>
          </ScrollArea>
        </div>
      </div>

      {/* SQL View Dialog - Simple for now */}
      {showSQLDialog && sqlContent && selectedMigration && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
          onClick={() => setShowSQLDialog(false)}
        >
          <div
            className="bg-background border border-border rounded-lg p-6 max-w-3xl w-full mx-4 max-h-[80vh] overflow-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold mb-4">Migration SQL: {selectedMigration.name}</h3>
            <div className="space-y-4">
              <div>
                <h4 className="text-ui font-medium mb-2 text-success">↑ UP (Apply)</h4>
                <pre className="bg-card border border-border p-3 rounded text-xs font-mono overflow-auto">
                  {sqlContent.up}
                </pre>
              </div>
              <div>
                <h4 className="text-ui font-medium mb-2 text-warning">↓ DOWN (Rollback)</h4>
                <pre className="bg-card border border-border p-3 rounded text-xs font-mono overflow-auto">
                  {sqlContent.down}
                </pre>
              </div>
            </div>
            <Button size="sm" className="mt-4 h-7" onClick={() => setShowSQLDialog(false)}>
              Close
            </Button>
          </div>
        </div>
      )}
      <SchemaDiffMigrationDialog
        open={diffDialogOpen}
        onOpenChange={setDiffDialogOpen}
        projectId={effectiveProjectId}
        dbId={dbId}
        projectDir={projectDir}
      />
    </>
  );
}

// Migration Item Component
interface MigrationItemProps {
  migration: {
    version: string;
    name: string;
    status: "applied" | "pending";
    appliedAt?: string;
    checksum?: string;
  };
  onApply: (version: string, name: string) => void;
  onRollback: (version: string, name: string) => void;
  onDelete: (version: string, name: string) => void;
  onViewSQL: (version: string, name: string) => void;
}

function MigrationItem({
  migration,
  onApply,
  onRollback,
  onDelete,
  onViewSQL,
}: MigrationItemProps) {
  const isBaseline = migration.name?.includes("baseline");

  return (
    <div
      className={cn(
        "border rounded-lg p-3 transition-colors bg-card",
        migration.status === "applied" ? "border-success/30" : "border-warning/30",
      )}
    >
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="flex items-start gap-2 flex-1 min-w-0">
          {/* Status Icon */}
          <div className="mt-0.5 shrink-0">
            {migration.status === "applied" ? (
              <CheckCircle2 className="h-4 w-4 text-success" />
            ) : (
              <Clock className="h-4 w-4 text-warning" />
            )}
          </div>

          {/* Migration Info */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="font-mono text-ui font-semibold text-foreground">
                {migration.version}
              </span>
              {isBaseline && (
                <Badge variant="outline" className="text-metadata px-1.5 py-0">
                  <AlertCircle className="h-3 w-3 mr-1" />
                  Baseline
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground truncate">{migration.name}</p>
            {migration.appliedAt && (
              <p className="text-metadata tabular-nums text-muted-foreground mt-1">
                Applied: {formatTimestamp(migration.appliedAt)}
              </p>
            )}
          </div>
        </div>

        {/* Status Badge */}
        <Badge
          variant="outline"
          className={cn(
            "text-metadata shrink-0",
            migration.status === "applied"
              ? "border-success/30 bg-success/10 text-success"
              : "border-warning/30 bg-warning/10 text-warning",
          )}
        >
          {migration.status === "applied" ? "Applied" : "Pending"}
        </Badge>
      </div>

      {/* Action Buttons */}
      <div className="flex gap-2 mt-2">
        {migration.status === "pending" ? (
          <>
            <Button
              size="sm"
              variant="default"
              className="h-7 text-ui gap-1 bg-action text-action-foreground hover:bg-[var(--action-hover)]"
              onClick={() => onApply(migration.version, migration.name)}
            >
              <Play className="h-3 w-3" />
              Apply
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-ui gap-1"
              onClick={() => onViewSQL(migration.version, migration.name)}
            >
              <Eye className="h-3 w-3" />
              View SQL
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className="h-7 text-ui gap-1"
              onClick={() => onDelete(migration.version, migration.name)}
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-ui gap-1"
              onClick={() => onViewSQL(migration.version, migration.name)}
            >
              <Eye className="h-3 w-3" />
              View SQL
            </Button>
            {!isBaseline && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-ui gap-1 text-warning border-warning/40 hover:bg-warning/10 hover:text-warning"
                onClick={() => onRollback(migration.version, migration.name)}
              >
                <Undo2 className="h-3 w-3" />
                Rollback
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
