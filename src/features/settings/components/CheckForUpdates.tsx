import { Button } from "@/components/ui/button";
import { useUpdater } from "@/features/settings/hooks/useUpdater";
import { AlertCircle, CheckCircle2, Download, Info, Loader2, RefreshCw } from "lucide-react";

export default function CheckForUpdates() {
  const {
    status,
    updateInfo,
    downloadProgress,
    error: updateError,
    checkForUpdates,
    downloadAndInstall,
    relaunchApp,
  } = useUpdater();
  return (
    <section>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <RefreshCw className="h-4 w-4 text-muted-foreground" />
          <div>
            <h2 className="text-sm font-medium text-foreground">Updates</h2>
            <p className="text-metadata text-muted-foreground mt-0.5">
              Check for new versions of RelWave
            </p>
          </div>
        </div>

        {status === "idle" ||
        status === "up-to-date" ||
        status === "error" ||
        status === "dev-mode" ? (
          <Button
            size="sm"
            className="h-7 text-ui bg-action text-action-foreground hover:bg-action/90"
            onClick={checkForUpdates}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            Check for Updates
          </Button>
        ) : status === "checking" ? (
          <Button size="sm" className="h-7 text-ui bg-action text-action-foreground" disabled>
            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
            Checking...
          </Button>
        ) : null}
      </div>

      {/* Status messages */}
      {status === "up-to-date" && (
        <div className="mt-4 p-3 rounded-md bg-success/10 border border-success/20">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
            <p className="text-metadata text-success">You're running the latest version.</p>
          </div>
        </div>
      )}

      {status === "dev-mode" && (
        <div className="mt-4 p-3 rounded-md bg-card border border-border">
          <div className="flex items-center gap-2">
            <Info className="h-4 w-4 text-muted-foreground shrink-0" />
            <p className="text-metadata text-muted-foreground">
              Update checks are disabled in development mode.
            </p>
          </div>
        </div>
      )}

      {status === "error" && updateError && (
        <div className="mt-4 p-3 rounded-md bg-destructive/10 border border-destructive/20">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
            <p className="text-metadata text-destructive">{updateError}</p>
          </div>
        </div>
      )}

      {status === "available" && updateInfo && (
        <div className="mt-4 space-y-3">
          <div className="p-3 rounded-md bg-card border border-border">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-ui font-medium tabular-nums">v{updateInfo.version} available</p>
                {updateInfo.body && (
                  <p className="text-metadata text-muted-foreground mt-1 whitespace-pre-line">
                    {updateInfo.body}
                  </p>
                )}
              </div>
              <Button
                size="sm"
                className="h-7 text-ui shrink-0 bg-action text-action-foreground hover:bg-action/90"
                onClick={downloadAndInstall}
              >
                <Download className="h-3.5 w-3.5 mr-1.5" />
                Download & Install
              </Button>
            </div>
          </div>
        </div>
      )}

      {status === "downloading" && (
        <div className="mt-4 space-y-2">
          <div className="flex items-center justify-between text-metadata text-muted-foreground">
            <span>Downloading update...</span>
            <span className="tabular-nums">{downloadProgress}%</span>
          </div>
          <div className="h-2 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full rounded-full bg-action transition-all duration-300"
              style={{ width: `${downloadProgress}%` }}
            />
          </div>
        </div>
      )}

      {status === "ready" && (
        <div className="mt-4 p-3 rounded-md bg-success/10 border border-success/20">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
              <p className="text-metadata text-success">Update downloaded. Restart to apply.</p>
            </div>
            <Button
              size="sm"
              className="h-7 text-ui bg-action text-action-foreground hover:bg-action/90"
              onClick={relaunchApp}
            >
              Restart Now
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
