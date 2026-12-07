import { cn } from "@/lib/utils";
import { connectionStatusLabel } from "../types";

export function ConnectionStatus({ status }: { status?: string }) {
  const label = connectionStatusLabel(status);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          status === "connected"
            ? "bg-success"
            : label === "Offline"
              ? "border border-warning"
              : "border border-muted-foreground",
        )}
      />
      {label}
    </span>
  );
}
