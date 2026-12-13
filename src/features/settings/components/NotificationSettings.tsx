import { useState } from "react";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  isNotificationsEnabled,
  isTauriRuntime,
  notifyUser,
  setNotificationsEnabled,
} from "@/services/notifications";

export default function NotificationSettings() {
  const [enabled, setEnabled] = useState<boolean>(() => isNotificationsEnabled());
  const [sendingTest, setSendingTest] = useState(false);

  const handleToggle = (checked: boolean) => {
    setEnabled(checked);
    setNotificationsEnabled(checked);
  };

  const handleTestNotification = async () => {
    if (!enabled) {
      toast.info("Desktop notifications are disabled. Enable them above to receive alerts.");
      return;
    }

    setSendingTest(true);
    try {
      const sent = await notifyUser(
        "RelWave Notifications",
        "Desktop notifications are enabled and working.",
        { force: false },
      );

      if (sent) {
        toast.success("Test notification sent.");
      } else if (isTauriRuntime()) {
        toast.error(
          "Test notification failed. Please check OS notification permissions for RelWave.",
        );
      } else {
        toast.info(
          "Notifications are enabled, but native OS notifications are only available in the desktop app.",
        );
      }
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div>
        <h3 className="text-sm font-semibold text-foreground tracking-tight">Notifications</h3>
        <p className="text-metadata text-muted-foreground mt-1">
          Configure native desktop notifications for background events.
        </p>
      </div>

      <div className="space-y-6 bg-card border border-border rounded-lg p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="notifications-toggle" className="text-ui font-medium">
              Enable Desktop Notifications
            </Label>
            <p className="text-ui text-muted-foreground leading-relaxed max-w-[90%]">
              Send OS notifications for events such as live monitoring WebSocket connections opening
              and closing after 5 minutes of inactivity.
            </p>
          </div>
          <Switch
            id="notifications-toggle"
            checked={enabled}
            onCheckedChange={handleToggle}
            className="mt-1"
          />
        </div>

        <div className="flex items-center justify-between gap-4 pt-4 border-t border-border">
          <div className="flex items-center gap-2.5 text-ui text-muted-foreground">
            <Bell className="h-4 w-4 text-primary shrink-0" />
            <span>Verify that desktop notifications are delivered on this system.</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleTestNotification()}
            disabled={sendingTest}
            className="shrink-0"
          >
            Send Test Notification
          </Button>
        </div>
      </div>
    </div>
  );
}
