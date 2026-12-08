import { getVersion } from "@tauri-apps/api/app";
import { Info } from "lucide-react";
import { useEffect, useState } from "react";

export default function Version() {
  const [appVersion, setAppVersion] = useState<string>("");

  useEffect(() => {
    getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion("unknown"));
  }, []);
  return (
    <section>
      <div className="flex items-center gap-2.5">
        <Info className="h-4 w-4 text-muted-foreground" />
        <div>
          <h2 className="text-sm font-medium text-foreground">About</h2>
          <p className="text-metadata text-muted-foreground mt-0.5 tabular-nums">
            RelWave v{appVersion || "—"}
          </p>
        </div>
      </div>
    </section>
  );
}
