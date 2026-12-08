import { Button } from "@/components/ui/button";
import type { TableSchemaDetails } from "../types";

export function TableStructureView({
  table,
  loading,
  error,
  onRetry,
  onManage,
}: {
  table?: TableSchemaDetails;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onManage?: () => void;
}) {
  if (loading)
    return (
      <p className="p-4 text-muted-foreground" role="status">
        Loading structure…
      </p>
    );
  if (error)
    return (
      <div className="p-4" role="alert">
        Could not load table structure.{" "}
        <Button variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  if (!table)
    return <p className="p-4 text-muted-foreground">Structure is not available for this table.</p>;
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between px-3 h-10 border-b border-border text-xs text-muted-foreground">
        <span>
          {table.columns.length} columns · {table.type}
        </span>
        {onManage && (
          <Button variant="ghost" size="sm" onClick={onManage}>
            Manage columns and indexes
          </Button>
        )}
      </div>
      <table className="viewer-structure w-full text-xs text-left">
        <thead className="sticky top-0 bg-grid-header">
          <tr>
            {["Column", "Type", "Nullable", "Default", "Key"].map((label) => (
              <th key={label} className="px-3 h-[39px] font-medium border-b border-border">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.columns.map((column) => (
            <tr key={column.name} className="hover:bg-accent">
              <td>{column.name}</td>
              <td className="font-mono">{column.type}</td>
              <td>{column.nullable ? "Yes" : "No"}</td>
              <td className="font-mono">{column.defaultValue ?? "—"}</td>
              <td>
                {[
                  column.isPrimaryKey && "Primary",
                  column.isForeignKey && "Foreign",
                  column.isUnique && "Unique",
                ]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
