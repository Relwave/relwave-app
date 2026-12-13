import { useState } from "react";
import {
  GitBranch,
  GitCommitHorizontal,
  FileEdit,
  FilePlus2,
  FileX2,
  FileQuestion,
  FileDiff,
  Clock,
  ArrowUp,
  ArrowDown,
  Eye,
  RotateCcw,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  useGitStatus,
  useGitChanges,
  useGitLogGraph,
  useGitBranches,
} from "@/features/git/hooks/useGitQueries";
import { useGitRevert } from "@/features/git/hooks/useGitAdvanced";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import type { GitFileChange } from "@/features/git/types";
import { gitService } from "@/services/bridge/git";
import { projectService } from "@/services/bridge/project";
import { useProject } from "@/features/project/hooks/useProjectQueries";
import { SchemaDiffMigrationDialog } from "@/features/database/components/SchemaDiffMigrationDialog";
import { GitHistoryGraph } from "./GitHistoryGraph";
import { GitStatusPanelLoadingState } from "./GitStatusPanelLoadingState";

// ─── Helpers ──────────────────────────────────────────

function statusIcon(status: string, staged: boolean) {
  const color = staged ? "text-success" : "text-warning";
  switch (status) {
    case "M":
      return <FileEdit className={`h-4 w-4 ${color}`} />;
    case "A":
      return <FilePlus2 className={`h-4 w-4 ${color}`} />;
    case "D":
      return <FileX2 className="h-4 w-4 text-destructive" />;
    case "R":
      return <FileDiff className={`h-4 w-4 ${color}`} />;
    case "?":
      return <FileQuestion className="h-4 w-4 text-muted-foreground" />;
    default:
      return <FileEdit className={`h-4 w-4 ${color}`} />;
  }
}

function statusLabel(status: string) {
  switch (status) {
    case "M":
      return "Modified";
    case "A":
      return "Added";
    case "D":
      return "Deleted";
    case "R":
      return "Renamed";
    case "?":
      return "Untracked";
    case "C":
      return "Copied";
    case "U":
      return "Unmerged";
    default:
      return status;
  }
}

// ─── Component ────────────────────────────────────────

interface GitStatusPanelProps {
  projectDir: string | null | undefined;
  projectId?: string;
}

export default function GitStatusPanel({ projectDir, projectId }: GitStatusPanelProps) {
  const {
    data: status,
    isLoading: statusLoading,
    refetch: refetchStatus,
  } = useGitStatus(projectDir);
  const { data: changes, refetch: refetchChanges } = useGitChanges(
    status?.isGitRepo ? projectDir : undefined,
  );
  const { data: logGraph } = useGitLogGraph(status?.isGitRepo ? projectDir : undefined, 100);
  const { data: branches } = useGitBranches(status?.isGitRepo ? projectDir : undefined);
  const revertMutation = useGitRevert(projectDir);

  const [diffDialogOpen, setDiffDialogOpen] = useState(false);
  const [diffContent, setDiffContent] = useState("");
  const [diffFile, setDiffFile] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);

  const [syncing, setSyncing] = useState(false);
  const [schemaDiffDialogOpen, setSchemaDiffDialogOpen] = useState(false);
  const { data: project } = useProject(projectId || undefined);

  if (!projectDir) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
        No project directory available.
      </div>
    );
  }

  if (statusLoading && projectDir) {
    return <GitStatusPanelLoadingState />;
  }

  if (!status?.isGitRepo) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
        <GitBranch className="h-5 w-5 mr-2 opacity-50" />
        Not a git repository. Initialize git from the status bar below.
      </div>
    );
  }

  // Split changes into staged / unstaged
  const staged = (changes ?? []).filter((c) => c.staged);
  const unstaged = (changes ?? []).filter((c) => !c.staged);

  const viewDiff = async (file: string, isStaged: boolean) => {
    setDiffFile(file);
    setDiffLoading(true);
    setDiffDialogOpen(true);
    try {
      const diff = await gitService.gitDiff(projectDir!, file, isStaged);
      setDiffContent(diff || "(no diff available)");
    } catch {
      setDiffContent("Failed to load diff.");
    } finally {
      setDiffLoading(false);
    }
  };

  const handleRevert = (hash: string, subject: string) => {
    revertMutation.mutate(
      { hash },
      {
        onSuccess: () => toast.success(`Reverted: ${subject}`),
        onError: (err: any) => toast.error(`Revert failed: ${err?.message ?? "Unknown error"}`),
      },
    );
  };

  const handleSync = async () => {
    if (!projectId) return;
    setSyncing(true);
    try {
      await projectService.syncMigrations(projectId);
      toast.success("Migrations synced to git");
      refetchStatus();
      refetchChanges();
    } catch (err: any) {
      toast.error(`Failed to sync migrations: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleRevertLatest = () => {
    if (!logGraph || logGraph.length === 0) {
      toast.error("No commit to revert");
      return;
    }
    const latest = logGraph[0];
    handleRevert(latest.fullHash ?? latest.hash, latest.subject);
  };

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Header */}
      <header className="shrink-0 border-b border-border bg-background">
        <div className="px-6 py-3 flex items-center justify-between border-b border-border">
          <div className="flex items-center gap-3">
            <GitBranch className="h-5 w-5 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">Git Status</h2>
            <Badge variant="outline" className="font-mono text-metadata">
              {status.branch ?? "HEAD"}
            </Badge>
            {status.headCommit && (
              <span className="text-metadata text-muted-foreground font-mono">
                {status.headCommit}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-metadata tabular-nums text-muted-foreground">
            {status.ahead != null && status.ahead > 0 && (
              <span className="flex items-center gap-0.5">
                <ArrowUp className="h-3 w-3" />
                {status.ahead}
              </span>
            )}
            {status.behind != null && status.behind > 0 && (
              <span className="flex items-center gap-0.5">
                <ArrowDown className="h-3 w-3" />
                {status.behind}
              </span>
            )}
            {status.upstream && <span className="font-mono">{status.upstream}</span>}
          </div>
        </div>
        {projectId && (
          <div className="px-6 py-2 bg-sidebar flex items-center justify-between">
            <span className="text-metadata text-muted-foreground flex items-center gap-2">
              <ArrowUp className="h-3.5 w-3.5" /> Migration Sync
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSchemaDiffDialogOpen(true)}
                className="h-7 text-ui gap-1"
              >
                <Sparkles className="h-3 w-3" />
                Generate Migration from Diff
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleSync}
                disabled={syncing}
                className="h-7 text-ui"
              >
                {syncing ? (
                  <Spinner className="h-3 w-3 mr-1" />
                ) : (
                  <RefreshCw className="h-3 w-3 mr-1" />
                )}
                Sync to Git
              </Button>
              <Button
                size="sm"
                onClick={handleRevertLatest}
                disabled={revertMutation.isPending}
                variant="destructive"
                className="h-7 text-ui"
              >
                {revertMutation.isPending ? (
                  <Spinner className="h-3 w-3 mr-1" />
                ) : (
                  <RotateCcw className="h-3 w-3 mr-1" />
                )}
                Revert Last
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Tabs */}
      <Tabs defaultValue="changes" className="flex-1 flex flex-col min-h-0">
        <TabsList className="shrink-0 mx-4 mt-2 w-auto justify-start bg-transparent border-b border-border rounded-none h-8 gap-4">
          <TabsTrigger
            value="changes"
            className="text-ui gap-1.5 border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-foreground rounded-none bg-transparent shadow-none"
          >
            <FileDiff className="h-3.5 w-3.5" />
            Changes
            {(changes?.length ?? 0) > 0 && (
              <Badge
                variant="secondary"
                className="h-4 min-w-4 px-1 text-metadata tabular-nums ml-1"
              >
                {changes!.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger
            value="branches"
            className="text-ui gap-1.5 border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-foreground rounded-none bg-transparent shadow-none"
          >
            <GitBranch className="h-3.5 w-3.5" />
            Branches
            {branches && (
              <Badge
                variant="secondary"
                className="h-4 min-w-4 px-1 text-metadata tabular-nums ml-1"
              >
                {branches.length}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* ── Changes Tab (with Git History sidebar on the left) ── */}
        <TabsContent value="changes" className="flex-1 min-h-0 mt-0 flex overflow-hidden">
          {/* Left Sidebar: Git History */}
          <aside className="w-48 sm:w-52 shrink-0 border-r border-border flex flex-col min-h-0 overflow-hidden bg-sidebar/30">
            {!logGraph || logGraph.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 text-muted-foreground text-sm gap-2">
                <Clock className="h-8 w-8 opacity-30" />
                <span>No commits yet</span>
              </div>
            ) : (
              <GitHistoryGraph
                log={logGraph}
                compact={true}
                minimal={true}
                className="border-0 rounded-none"
                onRevert={handleRevert}
                reverting={revertMutation.isPending}
              />
            )}
          </aside>

          {/* Main Changes Area */}
          <div className="flex-1 min-w-0 min-h-0 px-2 overflow-hidden">
            <ScrollArea className="h-full">
              {!changes || changes.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-muted-foreground text-sm gap-2">
                  <GitCommitHorizontal className="h-8 w-8 opacity-30" />
                  <span>Working tree clean</span>
                </div>
              ) : (
                <div className="py-2 space-y-4">
                  {/* Staged */}
                  {staged.length > 0 && (
                    <section>
                      <h3 className="text-metadata font-semibold text-success uppercase tracking-wider px-3 mb-1.5 flex items-center gap-1.5">
                        Staged Changes
                        <Badge
                          variant="secondary"
                          className="h-4 min-w-4 px-1 text-metadata tabular-nums"
                        >
                          {staged.length}
                        </Badge>
                      </h3>
                      <div className="space-y-0.5">
                        {staged.map((f) => (
                          <FileRow
                            key={`s-${f.path}`}
                            file={f}
                            onViewDiff={() => viewDiff(f.path, true)}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Unstaged */}
                  {unstaged.length > 0 && (
                    <section>
                      <h3 className="text-metadata font-semibold text-warning uppercase tracking-wider px-3 mb-1.5 flex items-center gap-1.5">
                        Unstaged Changes
                        <Badge
                          variant="secondary"
                          className="h-4 min-w-4 px-1 text-metadata tabular-nums"
                        >
                          {unstaged.length}
                        </Badge>
                      </h3>
                      <div className="space-y-0.5">
                        {unstaged.map((f) => (
                          <FileRow
                            key={`u-${f.path}`}
                            file={f}
                            onViewDiff={() => viewDiff(f.path, false)}
                          />
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </ScrollArea>
          </div>
        </TabsContent>

        {/* ── Branches Tab ────────────────────────── */}
        <TabsContent value="branches" className="flex-1 min-h-0 mt-0 px-2">
          <ScrollArea className="h-full">
            {!branches || branches.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-muted-foreground text-sm gap-2">
                <GitBranch className="h-8 w-8 opacity-30" />
                <span>No branches</span>
              </div>
            ) : (
              <div className="py-2 space-y-0.5">
                {branches.map((b) => (
                  <div
                    key={b.name}
                    className={`flex items-center gap-3 px-3 py-2 rounded-md text-ui ${
                      b.current
                        ? "bg-selection text-foreground font-medium"
                        : "text-foreground hover:bg-accent"
                    }`}
                  >
                    <GitBranch
                      className={`h-4 w-4 shrink-0 ${b.current ? "text-primary" : "text-muted-foreground"}`}
                    />
                    <span className="font-mono text-ui truncate flex-1">{b.name}</span>
                    {b.current && (
                      <Badge variant="default" className="text-metadata h-4 px-1.5">
                        current
                      </Badge>
                    )}
                    {b.upstream && (
                      <span className="text-metadata text-muted-foreground font-mono truncate max-w-[150px]">
                        → {b.upstream}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>
        </TabsContent>
      </Tabs>

      {/* Diff Dialog */}
      <Dialog open={diffDialogOpen} onOpenChange={setDiffDialogOpen}>
        <DialogContent className="max-w-4xl h-[80vh] flex flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm flex items-center gap-2">
              <FileDiff className="h-4 w-4" />
              {diffFile}
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 min-h-0">
            {diffLoading ? (
              <div className="flex items-center justify-center h-full">
                <Spinner className="h-5 w-5" />
              </div>
            ) : (
              <ScrollArea className="h-full w-full rounded-md border border-border bg-card">
                <pre className="text-xs font-mono p-4 leading-relaxed whitespace-pre">
                  {diffContent.split("\n").map((line, i) => {
                    let color = "text-foreground/80";

                    if (line.startsWith("+") && !line.startsWith("+++")) color = "text-success";
                    else if (line.startsWith("-") && !line.startsWith("---"))
                      color = "text-destructive";
                    else if (line.startsWith("@@")) color = "text-primary";

                    return (
                      <div key={i} className={color}>
                        {line}
                      </div>
                    );
                  })}
                </pre>
              </ScrollArea>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {projectId && (
        <SchemaDiffMigrationDialog
          open={schemaDiffDialogOpen}
          onOpenChange={setSchemaDiffDialogOpen}
          projectId={projectId}
          dbId={project?.databaseId}
          projectDir={projectDir}
          onSaved={() => {
            refetchStatus();
            refetchChanges();
          }}
        />
      )}
    </div>
  );
}

// ─── File Row Sub-Component ───────────────────────────

function FileRow({ file, onViewDiff }: { file: GitFileChange; onViewDiff: () => void }) {
  // Extract filename from path
  const parts = file.path.split("/");
  const fileName = parts.pop() ?? file.path;
  const dir = parts.length > 0 ? parts.join("/") + "/" : "";

  return (
    <div className="group flex items-center gap-2 px-3 py-1.5 rounded-md hover:bg-accent transition-colors">
      {statusIcon(file.status, file.staged)}
      <div className="flex-1 min-w-0 flex items-center gap-1.5">
        <span className="text-ui font-mono truncate">{fileName}</span>
        {dir && (
          <span className="text-metadata text-muted-foreground font-mono truncate">{dir}</span>
        )}
      </div>
      <Badge
        variant="outline"
        className={`text-metadata h-4 px-1.5 shrink-0 ${
          file.staged ? "border-success/30 text-success" : "border-warning/30 text-warning"
        }`}
      >
        {statusLabel(file.status)}
      </Badge>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity"
            onClick={onViewDiff}
          >
            <Eye className="h-3.5 w-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="left">View Diff</TooltipContent>
      </Tooltip>
    </div>
  );
}
