import { CircleAlert, DatabaseZap, Gauge, Server, ShieldCheck } from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { MonitoringSnapshot } from "@/features/database/types";
import { MetricCard } from "./MetricCard";
import { formatNumber } from "@/lib/utils";
import { formatDuration } from "@/lib/utils";

type ThroughputPoint = {
  time: string;
  qps: number;
  connections: number;
};

export function MonitoringDashboard({
  data,
  history,
  statusTone,
}: {
  data: MonitoringSnapshot;
  history: ThroughputPoint[];
  statusTone: string;
}) {
  return (
    <div className="space-y-4">
      {!data.health.ok && (
        <Alert variant="destructive">
          <CircleAlert className="h-4 w-4" />
          <AlertTitle>Database ping failed</AlertTitle>
          <AlertDescription>
            {data.health.message || "The database did not respond to SELECT 1."}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          icon={ShieldCheck}
          label="Health"
          value={data.health.ok ? "Online" : "Offline"}
          detail={data.health.latencyMs === null ? "No ping" : `${data.health.latencyMs} ms ping`}
          valueClassName={statusTone}
        />
        <MetricCard
          icon={Server}
          label="Connections"
          value={`${data.connections.active}/${data.connections.max || "-"}`}
          detail={`${data.connections.usagePct}% of configured limit`}
        >
          <Progress value={Math.min(data.connections.usagePct, 100)} className="mt-3 h-1.5" />
        </MetricCard>
        <MetricCard
          icon={Gauge}
          label="Throughput"
          value={`${formatNumber(data.throughput.qps)} qps`}
          detail={`${formatNumber(data.throughput.totalQueries)} total requests`}
        />
        <MetricCard
          icon={DatabaseZap}
          label={
            data.databaseType === "clickhouse"
              ? "Mark Cache"
              : data.databaseType === "postgres"
                ? "Cache Hit"
                : "Buffer Hit"
          }
          value={data.cacheHitRatio === null ? "N/A" : `${formatNumber(data.cacheHitRatio)}%`}
          detail={data.databaseType === "clickhouse" ? "Mark cache efficiency" : "Read efficiency"}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(360px,0.8fr)]">
        <Card className="min-w-0 overflow-hidden rounded-lg border-border bg-card">
          <CardHeader className="border-b border-border pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-sm font-semibold">Throughput Timeline</CardTitle>
                <CardDescription className="text-metadata text-muted-foreground">
                  Queries per second and active connections
                </CardDescription>
              </div>
              <Badge variant="secondary" className="font-mono text-metadata tabular-nums">
                {history.length} samples
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={history} margin={{ left: 0, right: 10, top: 10, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} />
                <XAxis dataKey="time" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={36} />
                <Tooltip
                  contentStyle={{
                    background: "var(--popover)",
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="qps"
                  stroke="var(--primary)"
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="connections"
                  stroke="var(--success)"
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden rounded-lg border-border bg-card">
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="text-sm font-semibold">Active Queries</CardTitle>
            <CardDescription className="text-metadata text-muted-foreground">
              Non-idle requests currently reported by the database
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 p-0">
            <ScrollArea className="h-72 w-full [&_[data-radix-scroll-area-viewport]>div]:!block">
              <Table>
                <TableHeader>
                  <TableRow className="border-b border-border bg-grid-header hover:bg-grid-header">
                    <TableHead className="w-18 text-metadata font-medium text-muted-foreground">
                      Time
                    </TableHead>
                    <TableHead className="text-metadata font-medium text-muted-foreground">
                      User
                    </TableHead>
                    <TableHead className="text-metadata font-medium text-muted-foreground">
                      State
                    </TableHead>
                    <TableHead className="text-metadata font-medium text-muted-foreground">
                      Query
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.activeQueries.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="h-36 text-center text-ui text-muted-foreground"
                      >
                        No active database requests
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.activeQueries.map((query) => (
                      <TableRow key={`${query.id}-${query.durationSeconds}`}>
                        <TableCell className="font-mono text-ui tabular-nums">
                          {formatDuration(query.durationSeconds)}
                        </TableCell>
                        <TableCell className="max-w-24 truncate text-ui">
                          {query.user || "-"}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-metadata">
                            {query.state || "active"}
                          </Badge>
                        </TableCell>
                        <TableCell
                          className="whitespace-nowrap font-mono text-ui"
                          title={query.query}
                        >
                          {query.query || "-"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
