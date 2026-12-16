import { useState, useEffect } from "react";
import {
  AISettings,
  CheckForUpdates,
  ColorVariant,
  DeveloperMode,
  ThemeMode,
  Version,
  AnalyticsSettings,
  NotificationSettings,
  ObsidianSettingsSection,
} from "@/features/settings/components";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { loadAISettings } from "@/services/bridge/ai";

type TabId = "general" | "notifications" | "obsidian" | "ai" | "analytics" | "shortcuts" | "about";

interface Tab {
  id: TabId;
  label: string;
}

const TABS: Tab[] = [
  { id: "general", label: "General" },
  { id: "notifications", label: "Notifications" },
  { id: "obsidian", label: "Obsidian" },
  { id: "ai", label: "AI Providers" },
  { id: "analytics", label: "Analytics" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "about", label: "About" },
];

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<TabId>("general");

  // Pre-warm AI settings as soon as settings dialog opens so AI tab is instant
  useEffect(() => {
    if (open) {
      loadAISettings().catch(() => {});
    }
  }, [open]);

  return (
    <Dialog modal={false} open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[calc(50%+var(--title-bar-height)/2)] w-[90vw] sm:max-w-[1100px] p-0 gap-0 overflow-hidden bg-popover border-overlay-border rounded-[10px] shadow-lg h-[min(700px,calc(100dvh-var(--title-bar-height)-2rem))] min-h-0 max-h-[calc(100dvh-var(--title-bar-height)-2rem)] flex flex-col duration-300 ease-out data-[state=open]:slide-in-from-top-2 data-[state=closed]:slide-out-to-top-2 transition-[background-color,border-color,box-shadow] [&>button]:top-4 [&>button]:right-6 [&>button]:text-muted-foreground [&>button:hover]:text-foreground [&>button]:p-1.5 [&>button]:rounded-md [&>button:hover]:bg-accent [&>button]:transition-colors">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border transition-colors duration-300">
          <DialogTitle className="text-lg font-semibold text-foreground tracking-tight">
            Settings
          </DialogTitle>
        </div>
        {/* Body */}
        <div className="flex flex-1 min-h-0 overflow-hidden w-full">
          {/* Sidebar */}
          <div className="w-44 shrink-0 border-r border-border p-3 space-y-1 flex flex-col min-h-0 overflow-y-auto bg-sidebar transition-colors duration-300">
            {TABS.map((tab) => (
              <Button
                key={tab.id}
                type="button"
                variant="ghost"
                aria-current={activeTab === tab.id ? "page" : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "h-8 w-full justify-start rounded-md px-3 text-ui transition-colors duration-200",
                  activeTab === tab.id
                    ? "bg-selection text-foreground hover:bg-selection hover:text-foreground"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent",
                )}
              >
                {tab.label}
              </Button>
            ))}
          </div>

          {/* Content Area */}
          <div className="flex-1 min-h-0 overflow-y-auto p-6 bg-background transition-colors duration-300">
            <div className="max-w-2xl">
              {activeTab === "general" && (
                <div className="space-y-8">
                  <ThemeMode />
                  <ColorVariant />
                </div>
              )}

              {activeTab === "notifications" && (
                <div className="space-y-8">
                  <NotificationSettings />
                </div>
              )}

              {activeTab === "obsidian" && (
                <div className="space-y-8">
                  <ObsidianSettingsSection />
                </div>
              )}

              {activeTab === "ai" && (
                <div className="space-y-8">
                  <AISettings />
                </div>
              )}

              {activeTab === "analytics" && (
                <div className="space-y-8">
                  <AnalyticsSettings />
                </div>
              )}

              {activeTab === "shortcuts" && (
                <div className="space-y-8">
                  <p className="text-muted-foreground text-ui">
                    Keyboard shortcuts will be available here.
                  </p>
                </div>
              )}

              {activeTab === "about" && (
                <div className="space-y-8">
                  <Version />
                  <CheckForUpdates />
                  <DeveloperMode />
                </div>
              )}
            </div>
          </div>
        </div>
        {/* Footer */}
        <div className="flex items-center justify-end px-6 py-4 border-t border-border gap-3 bg-sidebar transition-colors duration-300">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
