import { useEffect, useMemo, useState } from "react";
import { Activity, CircleAlert, RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useMonitoringStream } from "@/features/monitoring/hooks/useMonitoringStream";
import { cn, formatDbType } from "@/lib/utils";
import { MonitoringDashboard } from "./MonitoringDashboard";
import { MonitoringLoadingState } from "./MonitoringLoadingState";

interface MonitoringPanelProps {
  dbId: string;
  databaseName: string;
  databaseType?: string;
}

type ThroughputPoint = {
  time: string;
  qps: number;
  connections: number;
};

function isMonitoringSupported(databaseType?: string) {
  const type = databaseType?.toLowerCase();
  return (
    type === "postgres" ||
    type === "postgresql" ||
    type === "mysql" ||
    type === "mariadb" ||
    type === "clickhouse"
  );
}

export function MonitoringPanel({ dbId, databaseName, databaseType }: MonitoringPanelProps) {
  const supported = isMonitoringSupported(databaseType);
  const {
    snapshot: data,
    error,
    isConnecting,
    isStreaming,
    refreshOnce,
    state,
  } = useMonitoringStream(dbId, supported);
  const [history, setHistory] = useState<ThroughputPoint[]>([]);

  useEffect(() => {
    if (!data?.sampledAt) return;

    setHistory((current) => {
      const time = new Date(data.sampledAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const nextPoint = {
        time,
        qps: data.throughput.qps,
        connections: data.connections.active,
      };

      if (current[current.length - 1]?.time === nextPoint.time) return current;
      return [...current.slice(-29), nextPoint];
    });
  }, [data?.sampledAt]);

  const statusTone = useMemo(() => {
    if (!data?.health.ok) return "text-destructive";
    if (data.connections.usagePct >= 85) return "text-warning";
    return "text-success";
  }, [data]);

  const isInitialLoading = !data && !error && (isConnecting || isStreaming || state === "idle");

  if (!supported) {
    return (
      <div className="h-full min-h-0 p-4">
        <div className="h-full rounded-lg border border-border bg-card p-6">
          <Alert>
            <CircleAlert className="h-4 w-4" />
            <AlertTitle>Monitoring unavailable</AlertTitle>
            <AlertDescription>
              Live monitoring is available for PostgreSQL, MySQL, and MariaDB connections only.
            </AlertDescription>
          </Alert>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 min-w-0 flex flex-col overflow-hidden bg-background">
      <header className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-border bg-background px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Activity className="h-4 w-4 shrink-0 text-primary" />
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            Monitoring
          </h1>
          <Badge variant="outline" className="h-5 shrink-0 font-mono text-metadata">
            {formatDbType(databaseType)}
          </Badge>
          <span className="hidden truncate text-metadata text-muted-foreground sm:inline">
            {databaseName}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            className={cn(
              "hidden shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-metadata font-medium sm:inline-flex",
              isStreaming
                ? "text-success"
                : state === "connecting"
                  ? "text-warning"
                  : "text-destructive",
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            <span>
              {isStreaming ? "WS connected" : state === "connecting" ? "Connecting" : "WS offline"}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refreshOnce()}
            disabled={isConnecting}
            className="h-7 shrink-0 text-ui"
          >
            {isConnecting ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </Button>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {error && (
          <Alert variant="destructive" className="mb-4">
            <CircleAlert className="h-4 w-4" />
            <AlertTitle>Monitoring stream failed</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {isInitialLoading ? (
          <MonitoringLoadingState />
        ) : data ? (
          <MonitoringDashboard data={data} history={history} statusTone={statusTone} />
        ) : null}
      </div>
    </div>
  );
}
