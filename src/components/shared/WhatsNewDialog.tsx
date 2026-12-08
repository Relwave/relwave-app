import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Sparkles, ArrowRight } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const GITHUB_REPO = "Relwave/relwave-app";

const LAST_SEEN_VERSION_KEY = "relwave:last-seen-version";

type ReleaseInfo = {
  version: string;
  body?: string;
  previousVersion?: string;
};

const FALLBACK_BODY = `
## Highlights
- General improvements and bug fixes.
- Better stability and performance.
- Quality updates to the update and database workflows.
`.trim();

async function fetchReleaseNotes(version: string): Promise<string | undefined> {
  const cacheKey = `relwave:release-notes-${version}`;
  const cached = localStorage.getItem(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${version}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      },
    );
    if (!res.ok) return undefined;
    const data = await res.json();
    const body: string | undefined = data.body ?? undefined;
    if (body) localStorage.setItem(cacheKey, body);
    return body;
  } catch {
    return undefined;
  }
}

export function WhatsNewDialog() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [releaseInfo, setReleaseInfo] = useState<ReleaseInfo | null>(null);

  useEffect(() => {
    let mounted = true;

    const load = async () => {
      try {
        const installedVersion = await getVersion();
        if (!mounted) return;

        const lastSeenVersion = localStorage.getItem(LAST_SEEN_VERSION_KEY);
        const isNewVersion = !lastSeenVersion || lastSeenVersion !== installedVersion;
        if (!isNewVersion) return;

        setLoading(true);
        const body = await fetchReleaseNotes(installedVersion);
        if (!mounted) return;

        setReleaseInfo({
          version: installedVersion,
          previousVersion: lastSeenVersion ?? undefined,
          body: body ?? FALLBACK_BODY,
        });
        setLoading(false);
        setOpen(true);
      } catch {
        setLoading(false);
      }
    };

    void load();
    return () => {
      mounted = false;
    };
  }, []);

  // Dev-only: Cmd+Shift+W resets and reloads
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key === "W") {
        localStorage.removeItem(LAST_SEEN_VERSION_KEY);
        Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
          .filter((k) => k?.startsWith("relwave:release-notes-"))
          .forEach((k) => k && localStorage.removeItem(k));
        window.location.reload();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && releaseInfo?.version) {
      localStorage.setItem(LAST_SEEN_VERSION_KEY, releaseInfo.version);
    }
    setOpen(nextOpen);
  };

  if (!releaseInfo && !loading) return null;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-2xl sm:max-w-3xl w-[90vw] p-0 gap-0 overflow-hidden bg-popover border-overlay-border">
        {/* Header */}
        <DialogHeader className="px-6 pt-6 pb-5 border-b border-border space-y-0">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-primary/10 border border-primary/20 flex-shrink-0">
              <Sparkles className="h-4 w-4 text-primary" />
            </div>
            <div>
              <DialogTitle className="text-base font-[530] leading-tight">
                What's new in RelWave
              </DialogTitle>
              <div className="flex items-center gap-1.5 mt-1">
                {releaseInfo?.previousVersion && (
                  <>
                    <span className="text-metadata text-muted-foreground font-mono">
                      v{releaseInfo.previousVersion}
                    </span>
                    <ArrowRight className="h-3 w-3 text-muted-foreground/60" />
                  </>
                )}
                <span className="text-metadata font-mono font-medium text-foreground">
                  v{releaseInfo?.version}
                </span>
              </div>
            </div>
          </div>
        </DialogHeader>

        {/* Body */}
        <div className="px-6 py-5 max-h-[65vh] sm:max-h-[520px] overflow-y-auto">
          {loading ? (
            <div className="space-y-3">
              {[80, 60, 90, 50, 70].map((w, i) => (
                <div
                  key={i}
                  className="h-3 rounded-full bg-muted animate-pulse"
                  style={{ width: `${w}%` }}
                />
              ))}
            </div>
          ) : (
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                h1: ({ className, children, ...props }) => (
                  <h1
                    {...props}
                    className={cn(
                      "text-lg font-semibold text-foreground mt-5 mb-2 first:mt-0 tracking-tight",
                      className,
                    )}
                  >
                    {children}
                  </h1>
                ),
                h2: ({ className, children, ...props }) => (
                  <h2
                    {...props}
                    className={cn(
                      "text-base font-semibold text-foreground mt-4 mb-2 first:mt-0 tracking-tight",
                      className,
                    )}
                  >
                    {children}
                  </h2>
                ),
                h3: ({ className, children, ...props }) => (
                  <h3
                    {...props}
                    className={cn(
                      "text-ui font-semibold text-foreground mt-3 mb-1.5 tracking-tight",
                      className,
                    )}
                  >
                    {children}
                  </h3>
                ),
                ul: ({ children }) => (
                  <ul className="space-y-1.5 mb-3 list-disc pl-5 text-foreground/85">{children}</ul>
                ),
                ol: ({ children }) => (
                  <ol className="space-y-1.5 mb-3 list-decimal pl-5 text-foreground/85">
                    {children}
                  </ol>
                ),
                li: ({ className, children, ...props }) => (
                  <li
                    {...props}
                    className={cn("text-ui text-foreground/85 leading-relaxed", className)}
                  >
                    {children}
                  </li>
                ),
                p: ({ children }) => (
                  <p className="text-ui text-foreground/85 leading-relaxed mb-2.5">{children}</p>
                ),
                strong: ({ children }) => (
                  <strong className="font-semibold text-foreground">{children}</strong>
                ),
                em: ({ children }) => <em className="italic text-muted-foreground">{children}</em>,
                hr: () => <hr className="border-border my-4" />,
                pre: ({ children }) => (
                  <pre className="my-3 overflow-x-auto rounded-lg bg-card p-3 text-xs border border-border font-mono text-foreground">
                    {children}
                  </pre>
                ),
                code: ({ children, className }) => {
                  const isBlock = !!className;
                  return isBlock ? (
                    <code className="text-xs font-mono">{children}</code>
                  ) : (
                    <code className="text-xs bg-card rounded px-1.5 py-0.5 font-mono text-foreground border border-border">
                      {children}
                    </code>
                  );
                },
                a: ({ href, className, children, ...props }) => {
                  const isFragment = href?.startsWith("#");
                  return (
                    <a
                      href={href}
                      target={isFragment ? undefined : "_blank"}
                      rel={isFragment ? undefined : "noopener noreferrer"}
                      {...props}
                      className={cn(
                        "text-primary underline underline-offset-2 hover:opacity-80 transition-opacity",
                        className,
                      )}
                    >
                      {children}
                    </a>
                  );
                },
                blockquote: ({ children }) => (
                  <blockquote className="border-l-2 border-primary/50 pl-3 text-ui text-muted-foreground italic my-2">
                    {children}
                  </blockquote>
                ),
                table: ({ children }) => (
                  <div className="my-3 overflow-x-auto rounded-lg border border-border">
                    <table className="w-full border-collapse text-xs text-left">{children}</table>
                  </div>
                ),
                thead: ({ children }) => (
                  <thead className="bg-grid-header border-b border-border">{children}</thead>
                ),
                tbody: ({ children }) => (
                  <tbody className="divide-y divide-border">{children}</tbody>
                ),
                tr: ({ children }) => (
                  <tr className="hover:bg-accent transition-colors">{children}</tr>
                ),
                th: ({ children }) => (
                  <th className="px-3 py-2 font-semibold text-foreground">{children}</th>
                ),
                td: ({ children }) => <td className="px-3 py-2 text-foreground/85">{children}</td>,
              }}
            >
              {releaseInfo?.body ?? ""}
            </ReactMarkdown>
          )}
        </div>

        {/* Footer */}
        <DialogFooter className="px-6 py-4 border-t border-border bg-card flex-row items-center justify-between gap-4 sm:justify-between">
          <p className="text-metadata text-muted-foreground">
            Thanks for keeping RelWave up to date.
          </p>
          <Button
            size="sm"
            onClick={() => handleClose(false)}
            disabled={loading}
            className="bg-action text-action-foreground hover:bg-[var(--action-hover)] active:bg-[var(--action-pressed)]"
          >
            Got it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
