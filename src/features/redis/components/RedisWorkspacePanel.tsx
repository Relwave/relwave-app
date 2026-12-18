import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Clock,
  Database,
  HardDrive,
  KeyRound,
  Lock,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NewRedisKeyDialog } from "@/features/redis/components/NewRedisKeyDialog";
import { RedisCliConsole } from "@/features/redis/components/RedisCliConsole";
import { RedisKeyBrowser } from "@/features/redis/components/RedisKeyBrowser";
import { RedisPubSubPanel } from "@/features/redis/components/RedisPubSubPanel";
import { RedisSlowlogPanel } from "@/features/redis/components/RedisSlowlogPanel";
import { RedisValueViewer } from "@/features/redis/components/RedisValueViewer";
import { useDatabase } from "@/features/project/hooks/useDbQueries";
import { DatabaseLogo } from "@/lib/databases";
import { databaseService } from "@/services/bridge/database";
import {
  deleteRedisKeys,
  getRedisKey,
  getRedisServerInfo,
  mutateRedisCollection,
  scanRedisKeys,
  setRedisKey,
  setRedisTtl,
  type RedisKeySummary,
  type RedisKeyType,
  type RedisMutateCollectionRequest,
} from "@/services/bridge/redis";

interface RedisWorkspacePanelProps {
  dbId: string;
  databaseName: string;
  isReadOnly?: boolean;
}

function formatMemoryBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

export function RedisWorkspacePanel({
  dbId,
  databaseName,
  isReadOnly = false,
}: RedisWorkspacePanelProps) {
  const { data: dbConn } = useDatabase(dbId);
  const initialDbIndex = dbConn?.db ?? (dbConn?.database ? Number(dbConn.database) || 0 : 0);

  const [activeTab, setActiveTab] = useState<"keys" | "cli" | "pubsub" | "slowlog" | "info">(
    "keys",
  );
  const [dbIndex, setDbIndex] = useState<number>(initialDbIndex);
  const [pattern, setPattern] = useState<string>("*");
  const [appliedPattern, setAppliedPattern] = useState<string>("*");
  const [typeFilter, setTypeFilter] = useState<string>("all");

  // Key scan pagination state
  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState<string>("0");
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [scanLoading, setScanLoading] = useState<boolean>(false);
  const [scanLoadingMore, setScanLoadingMore] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [isMutating, setIsMutating] = useState<boolean>(false);
  const [newKeyOpen, setNewKeyOpen] = useState<boolean>(false);
  const scanGenerationRef = useRef<number>(0);

  useEffect(() => {
    setDbIndex(initialDbIndex);
  }, [initialDbIndex]);

  const {
    data: stats,
    isLoading: statsLoading,
    isFetching: statsFetching,
    isError: statsError,
    refetch: refetchStats,
  } = useQuery({
    queryKey: ["redisServerInfo", dbId, dbIndex],
    queryFn: () => getRedisServerInfo(dbId, dbIndex),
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

  const loadKeysPage = useCallback(
    async (opts: { reset: boolean; nextCursor?: string }) => {
      if (!dbId) return;
      const generation = opts.reset ? ++scanGenerationRef.current : scanGenerationRef.current;
      if (opts.reset) {
        setScanLoading(true);
      } else {
        setScanLoadingMore(true);
      }
      setScanError(null);

      try {
        const res = await scanRedisKeys({
          dbId,
          db: dbIndex,
          cursor: opts.reset ? "0" : opts.nextCursor || "0",
          pattern: appliedPattern.trim() || "*",
          count: 100,
          type: typeFilter === "all" ? undefined : typeFilter,
        });

        if (generation !== scanGenerationRef.current) return;

        setCursor(res.cursor);
        setHasMore(res.hasMore);
        setKeys((prev) => {
          if (opts.reset) return res.keys;
          const seen = new Set(prev.map((k) => k.key));
          const merged = [...prev];
          for (const item of res.keys) {
            if (!seen.has(item.key)) {
              seen.add(item.key);
              merged.push(item);
            }
          }
          return merged;
        });
      } catch (err) {
        if (generation !== scanGenerationRef.current) return;
        const message = err instanceof Error ? err.message : "Failed to scan Redis keys";
        setScanError(message);
      } finally {
        if (generation === scanGenerationRef.current) {
          setScanLoading(false);
          setScanLoadingMore(false);
        }
      }
    },
    [appliedPattern, dbId, dbIndex, typeFilter],
  );

  useEffect(() => {
    setSelectedKey(null);
    void loadKeysPage({ reset: true });
    return () => {
      scanGenerationRef.current += 1;
    };
  }, [loadKeysPage]);

  const {
    data: keyDetail,
    isLoading: keyDetailLoading,
    error: keyDetailError,
    refetch: refetchKeyDetail,
  } = useQuery({
    queryKey: ["redisKeyDetail", dbId, dbIndex, selectedKey],
    queryFn: () => getRedisKey({ dbId, key: selectedKey!, db: dbIndex }),
    enabled: !!dbId && !!selectedKey,
    retry: false,
  });

  const isOffline = Boolean(statsError || (logicalDbs as { isOffline?: boolean }).isOffline);
  const isRefreshing = statsFetching || dbsFetching;
  const hasTls = Boolean(dbConn?.tls);

  const handleRefreshAll = () => {
    void refetchStats();
    void refetchDbs();
    void loadKeysPage({ reset: true });
    if (selectedKey) void refetchKeyDetail();
  };

  const handleDeleteKeys = async (keysToDelete: string[]) => {
    if (isReadOnly || keysToDelete.length === 0) return;
    setIsMutating(true);
    try {
      const res = await deleteRedisKeys({ dbId, keys: keysToDelete, db: dbIndex });
      toast.success(`Deleted ${res.deletedCount} key${res.deletedCount === 1 ? "" : "s"}`);
      if (selectedKey && keysToDelete.includes(selectedKey)) {
        setSelectedKey(null);
      }
      await loadKeysPage({ reset: true });
      void refetchStats();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete keys");
    } finally {
      setIsMutating(false);
    }
  };

  const handleSetTtl = async (key: string, ttl: number | null) => {
    if (isReadOnly) return;
    setIsMutating(true);
    try {
      await setRedisTtl({ dbId, key, ttl, db: dbIndex });
      toast.success(ttl === null ? `Persisted ${key}` : `Updated TTL for ${key}`);
      await refetchKeyDetail();
      await loadKeysPage({ reset: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update TTL");
    } finally {
      setIsMutating(false);
    }
  };

  const handleSaveString = async (key: string, value: string) => {
    if (isReadOnly) return;
    setIsMutating(true);
    try {
      await setRedisKey({ dbId, key, type: "string", value, preserveTtl: true, db: dbIndex });
      toast.success(`Saved ${key}`);
      await refetchKeyDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save string value");
    } finally {
      setIsMutating(false);
    }
  };

  const handleMutateCollection = async (
    params: Omit<RedisMutateCollectionRequest, "dbId" | "db">,
  ) => {
    if (isReadOnly) return;
    setIsMutating(true);
    try {
      await mutateRedisCollection({ ...params, dbId, db: dbIndex });
      await refetchKeyDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Collection mutation failed");
    } finally {
      setIsMutating(false);
    }
  };

  const handleCreateKey = async (params: {
    key: string;
    type: RedisKeyType;
    value: unknown;
    ttl?: number;
    createOnly?: boolean;
  }) => {
    if (isReadOnly) return;
    setIsMutating(true);
    try {
      await setRedisKey({ dbId, db: dbIndex, createOnly: true, ...params });
      toast.success(`Created key ${params.key}`);
      await loadKeysPage({ reset: true });
      setSelectedKey(params.key);
      void refetchStats();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create key");
      throw err;
    } finally {
      setIsMutating(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card p-1.5">
            <DatabaseLogo type="redis" className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-base font-semibold text-foreground">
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
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {dbConn?.host ? `${dbConn.host}:${dbConn.port || 6379}` : "Redis Key-Value Store"}
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={handleRefreshAll}
          disabled={isRefreshing || scanLoading}
          className="h-7 gap-1.5 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Top Tab Bar */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as "keys" | "cli" | "pubsub" | "slowlog" | "info")}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="border-b border-border px-5">
          <TabsList className="h-9 border-b-0">
            <TabsTrigger value="keys" className="gap-1.5">
              <KeyRound className="h-3.5 w-3.5" />
              Key Browser
            </TabsTrigger>
            <TabsTrigger value="cli" className="gap-1.5">
              <Terminal className="h-3.5 w-3.5" />
              CLI Console
            </TabsTrigger>
            <TabsTrigger value="pubsub" className="gap-1.5">
              <Radio className="h-3.5 w-3.5" />
              Pub/Sub
            </TabsTrigger>
            <TabsTrigger value="slowlog" className="gap-1.5">
              <Clock className="h-3.5 w-3.5" />
              Slowlog
            </TabsTrigger>
            <TabsTrigger value="info" className="gap-1.5">
              <Server className="h-3.5 w-3.5" />
              Server Info
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Split-pane Key Browser + Value Viewer */}
        <TabsContent value="keys" className="min-h-0 flex-1 overflow-hidden">
          <div className="flex h-full min-h-0">
            <div className="w-[340px] shrink-0 overflow-hidden">
              <RedisKeyBrowser
                dbId={dbId}
                dbIndex={dbIndex}
                onDbIndexChange={(nextDb) => setDbIndex(nextDb)}
                keys={keys}
                selectedKey={selectedKey}
                onSelectKey={setSelectedKey}
                pattern={pattern}
                onPatternChange={setPattern}
                onSearchSubmit={() => {
                  const next = pattern.trim() || "*";
                  if (next === appliedPattern) {
                    void loadKeysPage({ reset: true });
                  } else {
                    setAppliedPattern(next);
                  }
                }}
                typeFilter={typeFilter}
                onTypeFilterChange={setTypeFilter}
                hasMore={hasMore}
                isLoading={scanLoading}
                isLoadingMore={scanLoadingMore}
                onLoadMore={() => void loadKeysPage({ reset: false, nextCursor: cursor })}
                onRefresh={() => void loadKeysPage({ reset: true })}
                onNewKey={() => setNewKeyOpen(true)}
                onDeleteKeys={handleDeleteKeys}
                isReadOnly={isReadOnly}
                error={scanError}
              />
            </div>

            <div className="min-w-0 flex-1 overflow-hidden">
              <RedisValueViewer
                keyData={keyDetail ?? null}
                isLoading={keyDetailLoading}
                isMutating={isMutating}
                isReadOnly={isReadOnly}
                error={
                  keyDetailError
                    ? keyDetailError instanceof Error
                      ? keyDetailError.message
                      : "Failed to load key"
                    : null
                }
                onRefresh={() => {
                  if (selectedKey) void refetchKeyDetail();
                }}
                onDeleteKey={(key) => handleDeleteKeys([key])}
                onSetTtl={handleSetTtl}
                onSaveString={handleSaveString}
                onMutateCollection={handleMutateCollection}
              />
            </div>
          </div>
        </TabsContent>

        {/* Tab 2: Interactive Redis CLI Console */}
        <TabsContent
          value="cli"
          forceMount
          className="min-h-0 flex-1 overflow-hidden data-[state=inactive]:hidden"
        >
          <RedisCliConsole
            dbId={dbId}
            dbIndex={dbIndex}
            onDbIndexChange={setDbIndex}
            isReadOnly={isReadOnly}
          />
        </TabsContent>

        {/* Tab 3: Pub/Sub Inspector */}
        <TabsContent
          value="pubsub"
          forceMount
          className="min-h-0 flex-1 overflow-hidden data-[state=inactive]:hidden"
        >
          <RedisPubSubPanel dbId={dbId} isReadOnly={isReadOnly} />
        </TabsContent>

        {/* Tab 4: Slowlog */}
        <TabsContent value="slowlog" className="min-h-0 flex-1 overflow-hidden">
          <RedisSlowlogPanel dbId={dbId} />
        </TabsContent>

        {/* Tab 5: Server Info & Logical DBs */}
        <TabsContent value="info" className="min-h-0 flex-1 space-y-6 overflow-y-auto p-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center gap-1.5 text-xs">
                  <Server className="h-3.5 w-3.5" /> Version
                </CardDescription>
                <CardTitle className="font-mono text-lg">
                  {statsLoading
                    ? "…"
                    : stats?.version && stats.version !== "unknown"
                      ? stats.version
                      : "—"}
                </CardTitle>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center gap-1.5 text-xs">
                  <KeyRound className="h-3.5 w-3.5" /> Total Keys
                </CardDescription>
                <CardTitle className="font-mono text-lg tabular-nums">
                  {statsLoading ? "…" : (stats?.totalKeys ?? 0).toLocaleString()}
                </CardTitle>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center gap-1.5 text-xs">
                  <HardDrive className="h-3.5 w-3.5" /> Used Memory
                </CardDescription>
                <CardTitle className="font-mono text-lg tabular-nums">
                  {statsLoading
                    ? "…"
                    : stats?.usedMemoryHuman || formatMemoryBytes(stats?.usedMemoryBytes)}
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
                      <button
                        key={name}
                        type="button"
                        onClick={() => {
                          const parsed = Number(name.replace(/^db/, ""));
                          if (Number.isFinite(parsed)) {
                            setDbIndex(parsed);
                            setActiveTab("keys");
                          }
                        }}
                        className={`flex items-center gap-2 rounded-md border px-3 py-1.5 font-mono text-xs transition-colors ${
                          isSelected
                            ? "border-primary/50 bg-primary/10 text-foreground"
                            : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span className="font-medium">{name}</span>
                        {typeof item.rowCount === "number" && (
                          <span className="text-[11px] opacity-80">
                            ({item.rowCount.toLocaleString()} keys)
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <NewRedisKeyDialog
        open={newKeyOpen}
        onOpenChange={setNewKeyOpen}
        dbIndex={dbIndex}
        isSubmitting={isMutating}
        onCreateKey={handleCreateKey}
      />
    </div>
  );
}
