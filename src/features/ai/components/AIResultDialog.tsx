import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, Bot, AlertCircle, Sparkles, Copy, Check, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

interface AIResultDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  markdown?: string;
  loading?: boolean;
  error?: string | null;
  /** Whether the result came from cache. */
  cached?: boolean;
  /** ISO timestamp when the cached result was originally generated. */
  createdAt?: string;
  /** Callback to force a fresh AI call (skip cache). */
  onReanalyze?: () => void;
}

/**
 * Format a relative time string from an ISO date.
 */
function timeAgo(isoDate: string): string {
  const diff = Date.now() - new Date(isoDate).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

/**
 * Reusable dialog that renders AI-generated markdown output.
 * Used by Schema Analysis and Query Explanation features.
 */
export function AIResultDialog({
  open,
  onOpenChange,
  title,
  description,
  markdown,
  loading,
  error,
  cached,
  createdAt,
  onReanalyze,
}: AIResultDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <div className="p-1.5 rounded-md bg-primary/10 border border-primary/20">
              <Bot className="h-3.5 w-3.5 text-primary" />
            </div>
            {title}
            {/* Cached / Fresh badge */}
            {markdown && !loading && !error && cached !== undefined && (
              <Badge
                variant="outline"
                className={cn(
                  "ml-auto text-metadata font-medium px-1.5 py-0",
                  cached
                    ? "border-success/30 text-success bg-success/10"
                    : "border-primary/30 text-primary bg-primary/10",
                )}
              >
                {cached ? "Cached" : "Fresh"}
              </Badge>
            )}
          </DialogTitle>
          {/* Description row with optional timestamp + re-analyze */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              {description && (
                <DialogDescription className="text-ui flex-1">{description}</DialogDescription>
              )}
              {markdown && !loading && cached && createdAt && (
                <span className="text-metadata text-muted-foreground whitespace-nowrap tabular-nums">
                  Generated {timeAgo(createdAt)}
                </span>
              )}
              {markdown && !loading && cached && onReanalyze && (
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-metadata gap-1 bg-action text-action-foreground hover:bg-[var(--action-hover)]"
                  onClick={onReanalyze}
                >
                  <RefreshCw className="h-3 w-3" />
                  Re-analyze
                </Button>
              )}
            </div>
            <p className="text-metadata text-muted-foreground">
              Note: AI can make mistakes. Please verify responses and generated queries.
            </p>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <div className="p-3 rounded-xl bg-primary/10 border border-primary/20">
                <Loader2 className="h-5 w-5 text-primary animate-spin" />
              </div>
              <p className="text-ui text-muted-foreground">Analyzing with AI…</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/20">
                <AlertCircle className="h-5 w-5 text-destructive" />
              </div>
              <p className="text-ui font-semibold text-destructive">Analysis failed</p>
              <p className="text-metadata text-muted-foreground text-center max-w-sm leading-relaxed">
                {error}
              </p>
              <p className="text-metadata text-muted-foreground text-center max-w-sm">
                Make sure your AI provider is configured in{" "}
                <span className="font-semibold text-primary">Settings → AI Settings</span>.
              </p>
            </div>
          ) : markdown ? (
            <MarkdownRenderer content={markdown} />
          ) : (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <div className="p-3 rounded-xl bg-card border border-border">
                <Sparkles className="h-5 w-5 text-muted-foreground" />
              </div>
              <p className="text-ui text-muted-foreground">No content yet.</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Lightweight markdown renderer — no heavy library needed.
 * Handles headings, bold, code blocks, bullet lists, and paragraphs.
 *
 * Exported so the history detail dialog can reuse it.
 */
export function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.split("\n");
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      elements.push(<CodeBlock key={i} code={codeLines.join("\n")} lang={lang} />);
      i++;
      continue;
    }

    // H1–H3 headings
    const h3 = line.match(/^###\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    const h1 = line.match(/^#\s+(.+)$/);
    if (h1) {
      elements.push(
        <h3 key={i} className="text-sm font-bold mt-4 mb-1.5 text-foreground">
          {renderInline(h1[1])}
        </h3>,
      );
      i++;
      continue;
    }
    if (h2) {
      elements.push(
        <h4
          key={i}
          className="text-ui font-semibold mt-3 mb-1 text-foreground border-b border-border pb-1"
        >
          {renderInline(h2[1])}
        </h4>,
      );
      i++;
      continue;
    }
    if (h3) {
      elements.push(
        <h5 key={i} className="text-xs font-semibold mt-2 mb-1 text-foreground">
          {renderInline(h3[1])}
        </h5>,
      );
      i++;
      continue;
    }

    // Bullet list items
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      const items: string[] = [bullet[1]];
      i++;
      while (i < lines.length && lines[i].match(/^[-*]\s+(.+)$/)) {
        items.push(lines[i].match(/^[-*]\s+(.+)$/)![1]);
        i++;
      }
      elements.push(
        <ul key={i} className="my-2 list-disc pl-5 space-y-1">
          {items.map((item, idx) => (
            <li key={idx} className="text-ui text-foreground/90 leading-relaxed">
              {renderInline(item)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Table
    if (line.trim().startsWith("|") && line.includes("|", 1)) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableLines.push(lines[i].trim());
        i++;
      }

      const parseRow = (rowStr: string) => {
        const parts = rowStr.split("|");
        if (parts.length > 0 && parts[0].trim() === "") parts.shift();
        if (parts.length > 0 && parts[parts.length - 1].trim() === "") parts.pop();
        return parts;
      };

      const headerCells = parseRow(tableLines[0]);
      const bodyLines = tableLines.length > 2 ? tableLines.slice(2) : [];

      elements.push(
        <div key={i} className="overflow-x-auto my-3 border border-border rounded-md">
          <table className="w-full text-ui text-left border-collapse">
            <thead>
              <tr className="border-b border-border bg-grid-header">
                {headerCells.map((cell, idx) => (
                  <th
                    key={idx}
                    className="px-3 py-2 font-semibold text-foreground whitespace-nowrap"
                  >
                    {renderInline(cell.trim())}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyLines.map((rowLine, rowIdx) => (
                <tr key={rowIdx} className="border-b border-border last:border-0 hover:bg-accent">
                  {parseRow(rowLine).map((cell, idx) => (
                    <td key={idx} className="px-3 py-2 text-muted-foreground">
                      {renderInline(cell.trim())}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Paragraph
    elements.push(
      <p key={i} className="text-ui text-foreground/90 leading-relaxed my-1">
        {renderInline(line)}
      </p>,
    );
    i++;
  }

  return <div className="space-y-0.5 p-1">{elements}</div>;
}

/** Render bold (**text**) and inline code (`code`) within a text node. */
function renderInline(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={i}
          className="px-1 py-0.5 rounded bg-grid-header border border-border text-metadata font-mono text-primary"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy code: ", err);
    }
  };

  return (
    <div className="relative group my-3">
      <pre
        className={cn(
          "rounded-md border border-border bg-grid-header pl-3 pr-10 py-2.5 text-xs font-mono leading-relaxed overflow-x-auto text-foreground",
          lang === "sql" && "text-primary",
        )}
      >
        <code>{code}</code>
      </pre>
      <button
        onClick={handleCopy}
        className={cn(
          "absolute top-2 right-2 p-1.5 rounded bg-card hover:bg-accent text-muted-foreground hover:text-foreground transition-all duration-150 border border-border shadow-xs cursor-pointer md:opacity-0 md:group-hover:opacity-100 focus:opacity-100",
          copied && "opacity-100 text-success border-success/30 bg-success/10 hover:bg-success/15",
        )}
        title="Copy code"
        type="button"
      >
        {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
      </button>
    </div>
  );
}
