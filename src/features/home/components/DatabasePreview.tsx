import { Zap, ExternalLink, MoreHorizontal, Trash2, ArrowLeft, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConnectionStatus } from "./ConnectionStatus";
import { DatabasePreviewProps } from "../types";
import { DatabaseOverviewPanel } from "./DatabaseOverviewPanel";
import { DatabaseLogo } from "@/lib/databases";
import {
  useProjectByDatabaseId,
  useProjectSchema,
  useProjectERDiagram,
  useProjectQueries,
} from "@/features/project/hooks/useProjectQueries";
import { projectService } from "@/services/bridge/project";
import { toast } from "sonner";

export function DatabasePreview({
  database,
  connectionStatus,
  onTest,
  onOpen,
  onDelete,
  onBack,
  size,
  tables,
}: DatabasePreviewProps) {
  const isConnected = connectionStatus === "connected";
  // Fetch linked project and its sub-resources
  const { data: project } = useProjectByDatabaseId(database.id);
  const { data: schemaData } = useProjectSchema(project?.id);
  const { data: erData } = useProjectERDiagram(project?.id);
  const { data: queriesData } = useProjectQueries(project?.id);

  const handleExport = async () => {
    if (!project?.id) return;
    try {
      const bundle = await projectService.exportProject(project.id);
      if (!bundle) {
        toast.error("Project not found");
        return;
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${bundle.metadata.name.replace(/\s+/g, "-").toLowerCase()}-export.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast.success("Project exported");
    } catch (err: any) {
      toast.error("Export failed", { description: err.message });
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Detail Header */}
      <div className="p-6 border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 max-w-full flex items-center gap-3">
            <div className="shrink-0">
              <DatabaseLogo type={database.type} className="w-8 h-8" />
            </div>
            <div className="min-w-0">
              <div className="mb-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onBack}
                  className="h-8 px-2 text-muted-foreground -ml-2"
                >
                  <ArrowLeft className="h-4 w-4 mr-1.5" />
                  Back
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <h2 title={database.name} className="truncate text-xl font-semibold">
                  {database.name}
                </h2>
                <ConnectionStatus status={connectionStatus} />
              </div>
              <p className="break-all text-xs text-muted-foreground font-mono mt-0.5">
                {database.type === "sqlite" || database.type === "duckdb"
                  ? database.database
                  : `${database.host}:${database.port}/${database.database}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onTest} className="h-8 text-xs">
              <Zap className="h-3.5 w-3.5 mr-1.5" />
              Test
            </Button>
            <Button size="sm" onClick={onOpen} disabled={!isConnected} className="h-8 text-xs">
              <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
              Open
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label="Connection actions"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {project && (
                  <>
                    <DropdownMenuItem onClick={handleExport}>
                      <Download className="h-3.5 w-3.5 mr-2" />
                      Export Project
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem
                  onClick={onDelete}
                  className="text-destructive focus:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5 mr-2" />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {/* Detail Content */}
      <div>
        <DatabaseOverviewPanel
          database={database}
          projectId={project?.id}
          size={size}
          tables={tables}
          schemaCount={schemaData?.schemas?.length}
          hasERLayout={erData ? (erData.nodes?.length ?? 0) > 0 : undefined}
          queryCount={queriesData?.queries?.length}
        />
      </div>
    </div>
  );
}
