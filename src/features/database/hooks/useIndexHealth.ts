import { useQuery } from "@tanstack/react-query";
import { indexHealthService, type IndexHealthReport } from "@/services/bridge/indexHealth";

export const indexHealthKeys = {
  all: ["indexHealth"] as const,
  detail: (dbId: string, tableOrCollection?: string) =>
    ["indexHealth", dbId, tableOrCollection ?? "all"] as const,
};

/**
 * Fetches index health diagnostics for a database connection via TanStack Query.
 */
export function useIndexHealth(
  dbId: string | undefined,
  enabled = true,
  tableOrCollection?: string,
) {
  return useQuery<IndexHealthReport>({
    queryKey: indexHealthKeys.detail(dbId ?? "", tableOrCollection),
    queryFn: () => indexHealthService.getIndexHealth(dbId!, tableOrCollection),
    enabled: Boolean(dbId) && enabled,
    staleTime: 30_000,
    retry: 1,
  });
}
