import { useState } from "react";
import { Plus, Database, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn, formatRelativeTime } from "@/lib/utils";
import { ConnectionStatus } from "./ConnectionStatus";
import { WelcomeViewProps } from "../types";
import { DiscoveredDatabasesCard } from "./DiscoveredDatabasesCard";
import { Spinner } from "@/components/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useDbStats, useTables } from "@/features/project/hooks/useDbQueries";
import { bytesToMBString } from "@/lib/bytesToMB";
import { DatabaseConnection } from "@/features/database/types";
import { DatabaseLogo, getDatabaseMeta } from "@/lib/databases";

function ConnectionSizeItem({
  db,
  isOnline,
  isPending,
}: {
  db: DatabaseConnection;
  isOnline: boolean;
  isPending?: boolean;
}) {
  const isConfirmedOffline = !isPending && !isOnline;
  const { data: stats, isLoading, isError } = useDbStats(db.id, isOnline);
  const isOfflineEffective = isConfirmedOffline || stats?.isOffline;

  let sizeStr = "Unavailable";
  if (isPending) {
    sizeStr = "Checking…";
  } else if (isOfflineEffective) {
    sizeStr = "Offline";
  } else if (isLoading) {
    sizeStr = "Checking…";
  } else if (!isError && typeof stats?.sizeBytes === "number") {
    sizeStr = bytesToMBString(stats.sizeBytes);
  }

  return (
    <div className="flex justify-between items-center py-2 px-3 hover:bg-accent/50 rounded-md transition-colors">
      <div className="flex items-center gap-2 overflow-hidden">
        <DatabaseLogo type={db.type} className="w-3.5 h-3.5 shrink-0" />
        <span className="text-sm font-medium truncate">{db.name}</span>
      </div>
      <span
        className={cn(
          "text-sm tabular-nums shrink-0 ml-4",
          isOfflineEffective && !isPending
            ? "text-muted-foreground text-xs italic"
            : "text-muted-foreground",
        )}
      >
        {sizeStr}
      </span>
    </div>
  );
}

function ConnectionTablesList({
  db,
  isOnline,
  isPending,
}: {
  db: DatabaseConnection;
  isOnline: boolean;
  isPending?: boolean;
}) {
  const isConfirmedOffline = !isPending && !isOnline;
  const { data: tables, isLoading, isError } = useTables(db.id, undefined, isOnline);
  const isTableOffline = Boolean((tables as any)?.isOffline);

  if (isPending) {
    return (
      <div className="mb-6 opacity-60">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <div className="p-1">
              <DatabaseLogo type={db.type} className="w-4 h-4" />
            </div>
            <h4 className="font-semibold text-sm">{db.name}</h4>
          </div>
          <span className="text-[10px] font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full flex items-center gap-1">
            <Spinner className="w-3 h-3" /> Checking
          </span>
        </div>
        <p className="text-xs text-muted-foreground italic pl-3.5 border-l-2 border-border/30 ml-3.5">
          Checking connection status...
        </p>
      </div>
    );
  }

  if (isConfirmedOffline || isTableOffline) {
    return (
      <div className="mb-6 opacity-60">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <div className="p-1">
              <DatabaseLogo type={db.type} className="w-4 h-4" />
            </div>
            <h4 className="font-semibold text-sm">{db.name}</h4>
          </div>
          <span className="text-[10px] font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full">
            Offline
          </span>
        </div>
        <p className="text-xs text-muted-foreground italic pl-3.5 border-l-2 border-border/30 ml-3.5">
          Database is offline. Tables cannot be listed.
        </p>
      </div>
    );
  }

  if (isLoading)
    return (
      <div className="p-3 text-sm text-muted-foreground flex items-center gap-2">
        <Spinner className="w-4 h-4" /> Loading tables for {db.name}...
      </div>
    );
  if (isError || !tables || tables.length === 0)
    return (
      <p className="mb-4 text-sm">
        {db.name} · {tables && !isError ? "No tables" : "Unavailable"}
      </p>
    );
  return (
    <div className="mb-6">
      <div className="flex items-center gap-2 mb-3">
        <div className="p-1">
          <DatabaseLogo type={db.type} className="w-4 h-4" />
        </div>
        <h4 className="font-semibold text-sm">{db.name}</h4>
      </div>
      <div className="space-y-1.5 pl-3 border-l-2 border-border/50 ml-3.5">
        {tables.map((t) => (
          <div
            key={`${t.schema}-${t.name}`}
            className="text-sm text-muted-foreground flex items-center gap-2"
          >
            <Layers className="h-3 w-3 opacity-50" />
            <span className="truncate">
              {t.schema !== "public" && t.schema !== db.database ? `${t.schema}.` : ""}
              {t.name}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function WelcomeView({
  databases,
  recentDatabases,
  status,
  connectedCount,
  totalTables,
  totalSize,
  statsLoading,
  onAddClick,
  onSelectDb,
  onDatabaseHover,
  onDiscoveredDatabaseAdd,
  onOnlineFilterClick,
}: WelcomeViewProps) {
  const [showAllActivity, setShowAllActivity] = useState(false);

  const recent = showAllActivity ? recentDatabases : recentDatabases.slice(0, 5);
  const summaryButton =
    "control-focus flex min-w-0 flex-wrap items-center justify-start gap-3 rounded-sm px-3 py-1 text-left text-xs font-normal text-muted-foreground hover:bg-accent active:bg-pressed [&>strong]:text-[21px] [&>strong]:leading-[26px] [&>strong]:max-w-full [&>strong]:wrap-anywhere [&>strong[data-message=true]]:text-sm [&>strong]:font-medium [&>strong]:tracking-tight [&>strong]:tabular-nums [&>strong]:text-foreground";
  const unavailable = databases.some((db) => status.get(db.id) === "unavailable");
  const checking = databases.some((db) => !status.has(db.id));
  return (
    <div className="@container mx-auto flex w-full max-w-[1370px] min-w-0 flex-col gap-6 px-[clamp(1rem,2.5vw,3rem)] py-5">
      {databases.length > 0 ? (
        <>
          <h1 className="px-2 text-[21px] font-[540] leading-7 tracking-[-0.35px]">
            Connection dashboard
          </h1>
          <div
            aria-label="Connection summary"
            role="group"
            className="-mt-1 grid grid-cols-2 gap-y-1 rounded-lg border border-border/50 bg-card px-1 py-3 [&>button:nth-child(even)]:border-l [&>button]:border-border/40 @min-[32rem]:[&>button+button]:border-l @min-[32rem]:grid-cols-4"
          >
            <button
              className={summaryButton}
              onClick={() => document.getElementById("connection-search")?.focus()}
            >
              Total connections <strong>{databases.length}</strong>
            </button>
            <button className={summaryButton} onClick={onOnlineFilterClick}>
              Online now{" "}
              <strong data-message={unavailable || checking}>
                {unavailable ? "Unavailable" : checking ? "Checking…" : connectedCount}
              </strong>
            </button>
            <Sheet>
              <SheetTrigger asChild>
                <button className={summaryButton}>
                  Total tables{" "}
                  <strong data-message={statsLoading || typeof totalTables === "string"}>
                    {statsLoading ? "Loading…" : totalTables}
                  </strong>
                </button>
              </SheetTrigger>
              <SheetContent side="right" className="w-[400px] sm:w-[540px] flex flex-col gap-0 p-0">
                <SheetHeader className="p-6 border-b border-border/30 shrink-0">
                  <SheetTitle>All Tables</SheetTitle>
                </SheetHeader>
                <ScrollArea className="flex-1 min-h-0 overflow-hidden p-6">
                  {databases.length === 0 ? (
                    <div className="text-sm text-muted-foreground">No databases connected.</div>
                  ) : (
                    databases.map((db) => {
                      const dbStatus = status.get(db.id);
                      const isPending = dbStatus === undefined;
                      const isOnline = dbStatus === "connected";
                      if (dbStatus === "unavailable")
                        return <p key={db.id}>{db.name} · Unavailable</p>;
                      return (
                        <ConnectionTablesList
                          key={db.id}
                          db={db}
                          isOnline={isOnline}
                          isPending={isPending}
                        />
                      );
                    })
                  )}
                </ScrollArea>
              </SheetContent>
            </Sheet>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className={summaryButton}>
                  Data size{" "}
                  <strong data-message={statsLoading || totalSize === "Unavailable"}>
                    {statsLoading ? "Loading…" : totalSize}
                  </strong>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 p-2">
                {databases.length === 0 ? (
                  <div className="text-sm text-muted-foreground p-2">No databases connected.</div>
                ) : (
                  databases.map((db) => {
                    const dbStatus = status.get(db.id);
                    const isPending = dbStatus === undefined;
                    const isOnline = dbStatus === "connected";
                    if (dbStatus === "unavailable")
                      return <p key={db.id}>{db.name} · Unavailable</p>;
                    return (
                      <ConnectionSizeItem
                        key={db.id}
                        db={db}
                        isOnline={isOnline}
                        isPending={isPending}
                      />
                    );
                  })
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <section aria-labelledby="recent-heading">
            <h2
              id="recent-heading"
              className="flex min-h-8 items-center px-2 text-[0.9375rem] font-semibold leading-[1.375rem]"
            >
              Recent connections
            </h2>
            {recent.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Open a saved connection to see it here.
              </p>
            )}
            <div className="divide-y divide-border/30 border-t border-border/60">
              {recent.map((db) => {
                const engine = getDatabaseMeta(db.type);
                const endpoint = engine?.isFileBased
                  ? db.database || db.host
                  : db.host || db.database;
                return (
                  <button
                    key={db.id}
                    onClick={() => onSelectDb(db.id)}
                    onMouseEnter={() => onDatabaseHover(db.id)}
                    className="control-focus grid w-full grid-cols-[1.5rem_minmax(0,1fr)_auto_5.5rem] @min-[42rem]:grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,.8fr)_auto_5.5rem] items-center gap-2 rounded-sm px-2 py-[0.3125rem] text-left hover:bg-accent active:bg-pressed"
                  >
                    <DatabaseLogo type={db.type} className="size-5 justify-self-center" />
                    <span className="min-w-0">
                      <span
                        className="block truncate text-sm font-normal leading-5"
                        title={db.name}
                      >
                        {db.name}
                      </span>
                      <span
                        className="block truncate text-xs text-muted-foreground"
                        title={endpoint}
                      >
                        {engine?.name ?? db.type}
                        {endpoint && <span className="@min-[42rem]:hidden"> · {endpoint}</span>}
                      </span>
                    </span>
                    <span
                      className="hidden truncate text-xs text-muted-foreground @min-[42rem]:block"
                      title={endpoint}
                    >
                      {endpoint}
                    </span>
                    <span className="text-right text-xs tabular-nums text-muted-foreground">
                      {formatRelativeTime(db.lastAccessedAt)}
                    </span>
                    <span className="pl-2">
                      <ConnectionStatus status={status.get(db.id)} />
                    </span>
                  </button>
                );
              })}
            </div>
            {recentDatabases.length > 5 && (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={showAllActivity}
                onClick={() => setShowAllActivity(!showAllActivity)}
              >
                {showAllActivity ? "Show less" : "View all"}
              </Button>
            )}
          </section>
        </>
      ) : (
        <section className="px-2 py-6">
          <Database className="mb-3 size-6 text-muted-foreground" />
          <h1 className="mb-3 text-xl font-semibold">No connections yet</h1>
          <Button onClick={onAddClick}>
            <Plus />
            Add connection
          </Button>
        </section>
      )}
      {onDiscoveredDatabaseAdd && (
        <DiscoveredDatabasesCard
          onAddDatabase={onDiscoveredDatabaseAdd}
          existingConnections={databases}
        />
      )}
    </div>
  );
}
