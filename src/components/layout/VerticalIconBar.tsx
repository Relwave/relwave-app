import { useState } from "react";
import { Home, Settings } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SettingsDialog } from "@/features/settings/components";
import { PanelType, getDatabasePanelItems } from "./panelItems";

export { type PanelType, getDatabasePanelItems };

interface VerticalIconBarProps {
  dbId?: string;
  databaseType?: string;
  activePanel?: PanelType;
  onPanelChange?: (panel: PanelType) => void;
}

const railButton =
  "size-10 shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-[current=page]:bg-selection aria-[current=page]:text-foreground";

export default function VerticalIconBar({
  dbId,
  databaseType,
  activePanel,
  onPanelChange,
}: VerticalIconBarProps) {
  const location = useLocation();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const databasePanelItems = dbId ? getDatabasePanelItems(databaseType) : [];

  return (
    <nav
      aria-label="Workspace navigation"
      className="fixed bottom-2 left-[9px] top-[calc(var(--title-bar-height)+1px)] z-40 flex w-(--icon-bar-width) flex-col items-center border-r border-sidebar-border bg-sidebar py-2"
    >
      <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto w-full py-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button asChild variant="ghost" size="icon" className={railButton}>
              <Link
                to="/"
                aria-label="Dashboard"
                aria-current={location.pathname === "/" ? "page" : undefined}
              >
                <Home />
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">Dashboard</TooltipContent>
        </Tooltip>
        {/* Database-Specific Panel Items (state-based, no navigation) */}
        {databasePanelItems.length > 0 && (
          <>
            <div className="w-8 h-px shrink-0 bg-sidebar-border my-1" />
            <div className="flex flex-col gap-1">
              {databasePanelItems.map((item, index) => {
                const Icon = item.icon;
                const active = activePanel === item.panel;
                const shortcut = index < 9 ? `Alt+${index + 1}` : undefined;

                return (
                  <Tooltip key={item.panel}>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => onPanelChange?.(item.panel)}
                        aria-label={item.label}
                        aria-current={active ? "page" : undefined}
                        aria-keyshortcuts={shortcut}
                        className={railButton}
                      >
                        <Icon className="h-5 w-5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="right" className="flex items-center gap-1.5 font-sans">
                      <span>{item.label}</span>
                      {shortcut && (
                        <kbd className="px-1 py-0.5 text-[10px] font-mono bg-muted text-muted-foreground rounded border border-border/50">
                          {shortcut}
                        </kbd>
                      )}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </>
        )}
      </div>
      <div className="shrink-0 pt-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSettingsOpen(true)}
              className={railButton}
              aria-label="Settings"
            >
              <Settings className="h-5 w-5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            <p>Settings</p>
          </TooltipContent>
        </Tooltip>
      </div>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </nav>
  );
}
