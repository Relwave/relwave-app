import { useEffect } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { DatabaseLogo, getDatabaseMeta } from "@/lib/databases";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useDiscoveredDatabases } from "@/features/database/hooks/useDiscoveredDatabases";
import { DatabaseConnection, DiscoveredDatabase } from "@/features/database/types";

interface DiscoveredDatabasesCardProps {
  onAddDatabase: (db: DiscoveredDatabase) => void;
  existingConnections: DatabaseConnection[];
}

export function DiscoveredDatabasesCard({
  onAddDatabase,
  existingConnections,
}: DiscoveredDatabasesCardProps) {
  const { databases, isScanning, scan, lastScanned, error } = useDiscoveredDatabases();

  // Auto-scan on mount
  useEffect(() => {
    scan();
  }, [scan]);

  // Keep rescan available after the first scan.
  if (!error && !lastScanned && !isScanning && databases.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="discovery-heading" className="border-t border-border/50 pt-2">
      <div className="grid min-h-8 grid-cols-[1fr_auto] items-center gap-x-2 px-2 @min-[32rem]:grid-cols-[1fr_auto_auto]">
        <div className="flex items-center gap-2">
          <h2 id="discovery-heading" className="text-[0.9375rem] font-semibold leading-[1.375rem]">
            Detected databases
          </h2>
          {databases.length > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {databases.length} found
            </span>
          )}
        </div>
        {lastScanned && !isScanning && (
          <p className="row-start-2 col-span-full text-xs tabular-nums text-muted-foreground @min-[32rem]:col-span-1 @min-[32rem]:col-start-2 @min-[32rem]:row-start-1">
            Last scanned {lastScanned.toLocaleTimeString()}
          </p>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={scan}
          disabled={isScanning}
          className="row-start-1 col-start-2 h-7 gap-1.5 text-xs @min-[32rem]:col-start-3"
        >
          <RefreshCw className={cn("h-3 w-3", isScanning && "motion-safe:animate-spin")} />
          {isScanning ? "Scanning..." : "Rescan"}
        </Button>
      </div>

      {databases.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          {isScanning
            ? "Scanning local ports…"
            : error
              ? "Discovery unavailable."
              : "No databases detected."}
        </p>
      ) : (
        <ul>
          {databases.map((db) => (
            <li
              key={[db.source, db.host, db.port, db.containerName].join("/")}
              className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-2 px-2 py-[0.3125rem]"
            >
              <DatabaseLogo type={db.type} className="size-5 justify-self-center" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-normal" title={db.suggestedName}>
                  {db.suggestedName}
                </p>
                <p
                  className="truncate text-xs text-muted-foreground"
                  title={[db.host + ":" + db.port, db.containerName].filter(Boolean).join(" · ")}
                >
                  {getDatabaseMeta(db.type)?.name ?? db.type} · {db.host}:{db.port} ·{" "}
                  {db.source === "docker" ? "Docker" : "Local"} {db.containerName}
                </p>
              </div>
              {existingConnections.some(
                (c) => c.host === db.host && String(c.port) === String(db.port),
              ) ? (
                <span className="text-xs text-muted-foreground">Already added</span>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={"Add " + db.suggestedName}
                  onClick={() => onAddDatabase(db)}
                >
                  <Plus />
                  Add
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
