// features/database/hooks/useDatabaseStats.ts

import { useQuery } from "@tanstack/react-query";
import { useCachedConnectionStatus, useCachedTotalStats } from "./useCachedData";
import { bytesToMBString } from "@/lib/bytesToMB";
import { databaseService } from "@/services/bridge/database";

export const useDatabaseStats = (bridgeReady: boolean, databases: { id: string }[]) => {
  const { cachedStats, updateCache: updateStatsCache } = useCachedTotalStats();
  const { cachedStatus, updateCache: updateStatusCache } = useCachedConnectionStatus();

  const {
    data: stats,
    isError: statsError,
    isLoading: statsLoading,
  } = useQuery({
    queryKey: ["totalStats"],
    queryFn: async () => {
      const result = await databaseService.getTotalDatabaseStats();
      if (result) updateStatsCache(result);
      return result;
    },
    enabled: !!bridgeReady && databases.length > 0,
    staleTime: 30 * 1000,
  });

  const {
    data: statusData,
    isError: statusError,
    isLoading: statusLoading,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ["connectionStatus"],
    queryFn: async () => {
      const res = await databaseService.testAllConnections();
      const statusMap = new Map<string, string>();
      res.forEach((r) =>
        statusMap.set(r.id, r.result.status || (r.result.ok ? "connected" : "disconnected")),
      );
      updateStatusCache(statusMap);
      return statusMap;
    },
    enabled: !!bridgeReady,
    staleTime: 60 * 1000,
  });

  // Fresh data with cache fallback
  const status = new Map<string, string>();
  for (const db of databases) {
    const value = statusError
      ? "unavailable"
      : statusData
        ? (statusData.get(db.id) ?? "unavailable")
        : cachedStatus.get(db.id);
    if (value) status.set(db.id, value);
  }
  const effectiveStats = statsError ? undefined : (stats ?? cachedStats);

  // Derived values — computed here, not in the page
  const totalSize =
    typeof effectiveStats?.sizeBytes === "number"
      ? bytesToMBString(effectiveStats.sizeBytes)
      : "Unavailable";
  const totalTables = effectiveStats?.tables ?? "Unavailable";
  const connectedCount = [...status.values()].filter((s) => s === "connected").length;

  // Show loading only when no cache exists
  const showStatsLoading = statsLoading && !cachedStats;
  const showStatusLoading = statusLoading && cachedStatus.size === 0;

  return {
    status,
    totalSize,
    totalTables,
    connectedCount,
    showStatsLoading,
    showStatusLoading,
    refetchStatus,
  };
};
