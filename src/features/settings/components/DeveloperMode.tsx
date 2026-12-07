import { Bug, Code2 } from "lucide-react";
import { Switch } from "../../../components/ui/switch";
import { useDeveloperMode } from "@/features/settings/hooks/useDeveloperMode";

export default function DeveloperMode() {
  const { isEnabled: devModeEnabled, setIsEnabled: setDevModeEnabled } = useDeveloperMode();
  return (
    <section>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <Code2 className="h-4 w-4 text-muted-foreground" />
          <div>
            <h2 className="text-sm font-medium text-foreground">Developer Mode</h2>
            <p className="text-metadata text-muted-foreground mt-0.5">
              Enable developer tools and context menu options
            </p>
          </div>
        </div>
        <Switch checked={devModeEnabled} onCheckedChange={setDevModeEnabled} />
      </div>

      {devModeEnabled && (
        <div className="mt-4 p-3 rounded-md bg-card border border-border">
          <div className="flex items-start gap-2">
            <Bug className="h-4 w-4 text-warning mt-0.5 shrink-0" />
            <div className="text-metadata text-muted-foreground">
              <p className="font-medium text-foreground mb-1">Developer features enabled:</p>
              <ul className="list-disc list-inside space-y-0.5">
                <li>Right-click context menu with Inspect, Reload, Back/Forward</li>
                <li>Access to browser developer tools (F12)</li>
                <li>Keyboard shortcuts for navigation</li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
