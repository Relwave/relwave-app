import { Maximize2, Minus, X, Search } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLocation, Link } from "react-router-dom";
import BridgeStatus from "./BridgeStatus";
import { useDatabase } from "@/features/project/hooks/useDbQueries";
import { DatabaseLogo } from "@/lib/databases";

const TitleBar = () => {
  const location = useLocation();
  const dbId = location.pathname !== "/" ? location.pathname.split("/")[1] : undefined;
  const { data: database } = useDatabase(dbId);

  const handleMinimize = async () => {
    try {
      const appWindow = getCurrentWindow();
      await appWindow.minimize();
    } catch (error) {
      console.error("Failed to minimize:", error);
    }
  };

  const handleMaximize = async () => {
    try {
      const appWindow = getCurrentWindow();
      await appWindow.toggleMaximize();
    } catch (error) {
      console.error("Failed to toggle maximize:", error);
    }
  };

  const handleClose = async () => {
    try {
      const appWindow = getCurrentWindow();
      // Hide window immediately for instant feedback (guarded in try-catch)
      try {
        await appWindow.hide();
      } catch {
        // Proceed even if hide has an issue
      }
      await appWindow.close();
    } catch (error) {
      console.error("Failed to close:", error);
    }
  };

  return (
    <header className="fixed inset-x-0 top-0 z-[100] flex h-(--title-bar-height) select-none items-center gap-2 bg-sidebar px-3 text-xs">
      <Link
        to="/"
        aria-label="RelWave dashboard"
        className="flex items-center gap-2 rounded px-1 text-[15px] font-[620] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        <img src="/logo.png" alt="" className="size-6 object-contain" />
        RelWave
      </Link>
      {database && (
        <div className="flex min-w-0 max-w-[45%] items-center gap-1.5 text-muted-foreground">
          <span aria-hidden="true">/</span>
          <DatabaseLogo type={database.type} className="size-3.5 shrink-0" />
          <span className="truncate" title={database.name}>
            {database.name}
          </span>
        </div>
      )}
      <div data-tauri-drag-region className="h-full flex-1" />
      <button
        type="button"
        className="control-focus flex h-7 items-center gap-2 rounded-md border border-border bg-card px-2 text-xs text-muted-foreground hover:bg-accent"
        onClick={() => window.dispatchEvent(new Event("relwave:open-command-palette"))}
      >
        <Search className="size-3.5" />
        <span className="hidden sm:inline">Search workspace</span>
      </button>
      <BridgeStatus />
      <div className="flex shrink-0 items-center">
        {[
          { label: "Minimize", icon: Minus, action: handleMinimize },
          { label: "Maximize or restore", icon: Maximize2, action: handleMaximize },
          { label: "Close", icon: X, action: handleClose },
        ].map(({ label, icon: Icon, action }) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            title={label}
            onClick={action}
            className="grid h-7 w-9 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <Icon className="size-3.5" />
          </button>
        ))}
      </div>
    </header>
  );
};

export default TitleBar;
