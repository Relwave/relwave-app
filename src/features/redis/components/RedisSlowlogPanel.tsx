import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Clock, RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatSlowlogCommand,
  formatSlowlogDuration,
  formatSlowlogTimestamp,
  getSlowlogSeverity,
} from "@/features/redis/redisTelemetryUtils";
import { getRedisSlowlog } from "@/services/bridge/redis";

export interface RedisSlowlogPanelProps {
  dbId: string;
}

const SLOWLOG_COUNTS = [10, 25, 50, 100, 128] as const;

export function RedisSlowlogPanel({ dbId }: RedisSlowlogPanelProps) {
  const [count, setCount] = useState<number>(25);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["redisSlowlog", dbId, count],
    queryFn: () => getRedisSlowlog(dbId, count),
    enabled: !!dbId,
    retry: false,
  });

  const entries = data?.entries ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-xs font-semibold text-foreground">Redis Slowlog</h2>
          <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
            {entries.length} {entries.length === 1 ? "entry" : "entries"}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Count:</span>
          <Select value={String(count)} onValueChange={(v) => setCount(Number(v))}>
            <SelectTrigger className="h-7 w-20 font-mono text-xs" aria-label="Slowlog entry count">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SLOWLOG_COUNTS.map((n) => (
                <SelectItem key={n} value={String(n)} className="font-mono text-xs">
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="h-7 gap-1.5 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Content */}
      <div className="min-h-0 flex-1 overflow-auto p-5">
        {error ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Failed to load slowlog</AlertTitle>
            <AlertDescription>
              {error instanceof Error ? error.message : "Could not retrieve SLOWLOG entries."}
            </AlertDescription>
          </Alert>
        ) : (
          <div className="overflow-hidden rounded-md border border-border">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead className="w-20 text-xs">ID</TableHead>
                  <TableHead className="w-44 text-xs">Timestamp</TableHead>
                  <TableHead className="w-28 text-xs">Duration</TableHead>
                  <TableHead className="text-xs">Command &amp; Arguments</TableHead>
                  <TableHead className="w-48 text-xs">Client</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="h-28 text-center text-xs text-muted-foreground"
                    >
                      Loading slowlog entries…
                    </TableCell>
                  </TableRow>
                ) : entries.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="h-28 text-center text-xs text-muted-foreground"
                    >
                      No slowlog entries recorded.
                    </TableCell>
                  </TableRow>
                ) : (
                  entries.map((entry) => {
                    const severity = getSlowlogSeverity(entry.durationUs);
                    const fullCommand = formatSlowlogCommand(entry.command, entry.args);
                    const clientLabel = [entry.clientAddr ?? entry.clientAddress, entry.clientName]
                      .filter(Boolean)
                      .join(" · ");

                    return (
                      <TableRow key={entry.id}>
                        <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                          #{entry.id}
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums">
                          {formatSlowlogTimestamp(entry.timestamp)}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              severity === "critical"
                                ? "destructive"
                                : severity === "warn"
                                  ? "secondary"
                                  : "outline"
                            }
                            className={`font-mono text-[11px] tabular-nums ${
                              severity === "warn" ? "text-amber-500" : ""
                            }`}
                          >
                            {formatSlowlogDuration(entry.durationUs)}
                          </Badge>
                        </TableCell>
                        <TableCell
                          className="max-w-[460px] truncate font-mono text-xs"
                          title={fullCommand}
                        >
                          {fullCommand || "—"}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {clientLabel || "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
