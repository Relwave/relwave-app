import {
  Activity,
  Database,
  Search,
  GitBranch,
  Terminal,
  History,
  Network,
  ArrowLeftRight,
  LucideIcon,
  Brain,
  GitBranchPlus,
  FolderTree,
  Sheet,
  KeyRound,
} from "lucide-react";
import { getDatabaseKind } from "@/lib/databases";

export type PanelType =
  | "data"
  | "sql-workspace"
  | "query-builder"
  | "schema-explorer"
  | "er-diagram"
  | "monitoring"
  | "git-status"
  | "migrations"
  | "ai-workspace"
  | "mongo-workspace"
  | "mongo-aggregation"
  | "mongo-migrations"
  | "mongo-relationships"
  | "mongo-bulk"
  | "redis-workspace";

function supportsMonitoring(databaseType?: string) {
  const type = databaseType?.toLowerCase();
  return (
    type === "postgres" ||
    type === "postgresql" ||
    type === "mysql" ||
    type === "mariadb" ||
    type === "clickhouse"
  );
}

export function getDatabasePanelItems(databaseType?: string): Array<{
  icon: LucideIcon;
  label: string;
  panel: PanelType;
}> {
  const kind = getDatabaseKind(databaseType);

  if (kind === "kv") {
    return [
      { icon: KeyRound, label: "Key-Value Workspace", panel: "redis-workspace" },
      { icon: GitBranchPlus, label: "Git Status", panel: "git-status" },
    ];
  }

  if (kind === "nosql") {
    return [
      { icon: Sheet, label: "Data View", panel: "data" },
      { icon: Terminal, label: "Query Workspace", panel: "mongo-workspace" },
      { icon: GitBranch, label: "Aggregation Builder", panel: "mongo-aggregation" },
      { icon: History, label: "Migrations", panel: "mongo-migrations" },
      { icon: Network, label: "Relationships", panel: "mongo-relationships" },
      { icon: ArrowLeftRight, label: "Bulk Operations", panel: "mongo-bulk" },
      { icon: GitBranchPlus, label: "Git Status", panel: "git-status" },
    ];
  }

  return [
    { icon: Sheet, label: "Data View", panel: "data" },
    { icon: Terminal, label: "SQL Workspace", panel: "sql-workspace" },
    { icon: Brain, label: "AI Workspace", panel: "ai-workspace" },
    { icon: Search, label: "Query Builder", panel: "query-builder" },
    { icon: FolderTree, label: "Schema Explorer", panel: "schema-explorer" },
    { icon: Database, label: "ER Diagram", panel: "er-diagram" },
    ...(supportsMonitoring(databaseType)
      ? [{ icon: Activity, label: "Monitoring", panel: "monitoring" as PanelType }]
      : []),
    { icon: History, label: "Migrations", panel: "migrations" },
    { icon: GitBranchPlus, label: "Git Status", panel: "git-status" },
  ];
}
