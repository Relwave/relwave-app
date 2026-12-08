// features/database/hooks/useSelectedDbStats.ts

import { useQuery } from "@tanstack/react-query";
import { useCachedDbStats } from "./useCachedData";
import { bytesToMBString } from "@/lib/bytesToMB";
import { databaseService } from "@/services/bridge/database";

export const useSelectedDbStats = (
  bridgeReady: boolean,
  selectedDb: string | null,
  status: string | undefined,
) => {
  const { getStats: getCachedDbStats, updateCache: updateDbStatsCache } = useCachedDbStats();

  const {
    data: selectedDbStats,
    isError,
    isLoading: selectedDbStatsLoading,
  } = useQuery({
    queryKey: ["dbStats", selectedDb],
    queryFn: async () => {
      const result = await databaseService.getDataBaseStats(selectedDb!);
      if (result && !result.isOffline && selectedDb) updateDbStatsCache(selectedDb, result);
      return result;
    },
    enabled: !!bridgeReady && !!selectedDb && status === "connected",
    staleTime: 30 * 1000,
  });

  const cachedSelectedDbStats = selectedDb ? getCachedDbStats(selectedDb) : undefined;
  const effectiveStats = selectedDbStats || cachedSelectedDbStats;
  const isLoadingWithNoCache = selectedDbStatsLoading && !cachedSelectedDbStats;

  if (!status) return { tables: "Checking…", size: "Checking…" };
  if (status === "unavailable" || isError) return { tables: "Unavailable", size: "Unavailable" };
  if (status !== "connected" || selectedDbStats?.isOffline)
    return { tables: "Offline", size: "Offline" };
  return {
    tables: isLoadingWithNoCache ? "Loading…" : (effectiveStats?.tables ?? "Unavailable"),
    size: isLoadingWithNoCache
      ? "Loading…"
      : typeof effectiveStats?.sizeBytes === "number"
        ? bytesToMBString(effectiveStats.sizeBytes)
        : "Unavailable",
  };
};
