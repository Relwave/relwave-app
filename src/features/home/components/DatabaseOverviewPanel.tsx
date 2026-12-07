import { formatRelativeTime } from "@/lib/utils";
import { DatabaseConnection } from "@/features/database/types";
import { ConnectionDetails } from "./ConnectionDetails";
import { MigrationStatusCard } from "./MigrationStatusCard";

interface DatabaseOverviewPanelProps {
  database: DatabaseConnection;
  projectId?: string;
  tables: number | string | undefined;
  size: string | number | undefined;
  // Project data props
  schemaCount?: number;
  hasERLayout?: boolean;
  queryCount?: number;
}

export function DatabaseOverviewPanel({
  database,
  projectId,
  size,
  tables,
  schemaCount,
  hasERLayout,
  queryCount,
}: DatabaseOverviewPanelProps) {
  const properties = [
    ["Engine", database.type],
    ["Last accessed", formatRelativeTime(database.lastAccessedAt)],
    ["Tables", tables],
    ["Data size", size],
  ];
  const projectProperties = [
    ["Cached schemas", schemaCount],
    [
      "ER diagram",
      hasERLayout === undefined ? "Unavailable" : hasERLayout ? "Saved" : "No saved layout",
    ],
    ["Saved queries", queryCount],
  ];
  return (
    <div className="space-y-6 p-6">
      {[
        { title: "Connection properties", rows: properties },
        { title: "Project data", rows: projectProperties },
      ].map(({ title, rows }) => (
        <section key={title}>
          <h3 className="mb-2 text-base font-semibold">{title}</h3>
          <dl className="divide-y divide-border border-y border-border">
            {rows.map(([label, value]) => (
              <div key={label} className="grid grid-cols-[minmax(8rem,35%)_1fr] gap-4 py-2 text-ui">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="tabular-nums">{value ?? "Unavailable"}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {projectId && (
        <MigrationStatusCard
          projectId={projectId}
          databaseId={database.id}
          connectionName={database.name}
        />
      )}
      <ConnectionDetails database={database} />
    </div>
  );
}
