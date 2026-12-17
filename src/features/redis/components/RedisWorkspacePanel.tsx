import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Database,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DatabaseLogo } from "@/lib/databases";
import { useDatabase } from "@/features/project/hooks/useDbQueries";
import { databaseService } from "@/services/bridge/database";
import type { DatabaseStats } from "@/features/database/types";

interface RedisWorkspacePanelProps {
  dbId: string;
  databaseName: string;
  isReadOnly?: boolean;
}

interface RedisStatsPayload extends DatabaseStats {
  version?: string;
  dbSizeFormatted?: string;
  opsPerSec?: number;
  connectedClients?: number;
  usedMemoryBytes?: number;
  keyCount?: number;
  isOffline?: boolean;
}

export function RedisWorkspacePanel({
  dbId,
  databaseName,
  isReadOnly = false,
}: RedisWorkspacePanelProps) {
  const { data: dbConn } = useDatabase(dbId);

  const {
    data: stats,
    isLoading: statsLoading,
    isFetching: statsFetching,
    refetch: refetchStats,
  } = useQuery({
    queryKey: ["redisStats", dbId],
    queryFn: () => databaseService.getDataBaseStats(dbId) as Promise<RedisStatsPayload>,
    enabled: !!dbId,
    retry: false,
  });

  const {
    data: logicalDbs = [],
    isLoading: dbsLoading,
    isFetching: dbsFetching,
    refetch: refetchDbs,
  } = useQuery({
    queryKey: ["redisLogicalDbs", dbId],
    queryFn: () => databaseService.listTables(dbId),
    enabled: !!dbId,
    retry: false,
  });

  const isOffline = Boolean(stats?.isOffline || (logicalDbs as { isOffline?: boolean }).isOffline);
  const isRefreshing = statsFetching || dbsFetching;
  const dbIndex = dbConn?.db ?? (dbConn?.database ? Number(dbConn.database) || 0 : 0);
  const hasTls = Boolean(dbConn?.tls);

  const handleRefresh = () => {
    void refetchStats();
    void refetchDbs();
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-background p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card p-1.5">
            <DatabaseLogo type="redis" className="h-7 w-7" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="truncate text-lg font-semibold text-foreground">
                {databaseName || dbConn?.name || "Redis"}
              </h1>
              <Badge variant={isOffline ? "destructive" : "secondary"} className="text-[11px]">
                {statsLoading ? "Checking…" : isOffline ? "Offline" : "Connected"}
              </Badge>
              <Badge variant="outline" className="font-mono text-[11px]">
                db{dbIndex}
              </Badge>
              {hasTls && (
                <Badge variant="outline" className="gap-1 text-[11px]">
                  <ShieldCheck className="h-3 w-3 text-emerald-500" />
                  TLS
                </Badge>
              )}
              {isReadOnly && (
                <Badge variant="outline" className="gap-1 text-[11px] text-amber-500">
                  <Lock className="h-3 w-3" />
                  Read-Only
                </Badge>
              )}
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
              {dbConn?.host ? `${dbConn.host}:${dbConn.port || 6379}` : "Redis Key-Value Store"}
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="gap-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Server Stats */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <Server className="h-3.5 w-3.5" /> Version
            </CardDescription>
            <CardTitle className="font-mono text-lg">
              {statsLoading ? "…" : stats?.version || "—"}
            </CardTitle>
          </CardHeader>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <KeyRound className="h-3.5 w-3.5" /> Total Keys
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {statsLoading ? "…" : (stats?.keyCount ?? 0).toLocaleString()}
            </CardTitle>
          </CardHeader>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <HardDrive className="h-3.5 w-3.5" /> Used Memory
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {statsLoading ? "…" : stats?.dbSizeFormatted || "0 B"}
            </CardTitle>
          </CardHeader>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <Activity className="h-3.5 w-3.5" /> Ops / sec
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {statsLoading ? "…" : (stats?.opsPerSec ?? 0).toLocaleString()}
            </CardTitle>
          </CardHeader>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5 text-xs">
              <Users className="h-3.5 w-3.5" /> Clients
            </CardDescription>
            <CardTitle className="font-mono text-lg tabular-nums">
              {statsLoading ? "…" : (stats?.connectedClients ?? 0).toLocaleString()}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {/* Logical Databases */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <Database className="h-4 w-4 text-muted-foreground" />
            Logical Databases
          </CardTitle>
          <CardDescription className="text-xs">
            Redis keyspaces reported by this server instance.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {dbsLoading ? (
            <p className="text-xs text-muted-foreground">Loading logical databases…</p>
          ) : logicalDbs.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {isOffline
                ? "Redis server is currently offline or unreachable."
                : "No logical databases reported."}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {logicalDbs.map((item: { name?: string; schema?: string; rowCount?: number }) => {
                const name = item.name || "db0";
                const isSelected = name === `db${dbIndex}`;
                return (
                  <div
                    key={name}
                    className={`flex items-center gap-2 rounded-md border px-3 py-1.5 font-mono text-xs ${
                      isSelected
                        ? "border-primary/50 bg-primary/10 text-foreground"
                        : "border-border bg-muted/30 text-muted-foreground"
                    }`}
                  >
                    <span className="font-medium">{name}</span>
                    {typeof item.rowCount === "number" && (
                      <span className="text-[11px] opacity-80">
                        ({item.rowCount.toLocaleString()} keys)
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Upcoming Workspace Tabs Preview */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="border-dashed">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <KeyRound className="h-4 w-4 text-primary" />
              Key Browser &amp; Value Editor
            </CardTitle>
            <CardDescription className="text-xs">
              Non-blocking SCAN pagination, namespace grouping, TTL inspector, and type-aware
              editors for Strings, Hashes, Lists, Sets, Sorted Sets, and Streams.
            </CardDescription>
          </CardHeader>
        </Card>

        <Card className="border-dashed">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Terminal className="h-4 w-4 text-primary" />
              Interactive Redis CLI
            </CardTitle>
            <CardDescription className="text-xs">
              Command console with history, RESP output formatting, read-only enforcement, and
              destructive command guardrails.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    </div>
  );
}
