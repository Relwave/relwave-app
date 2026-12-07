import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Bot, Copy, Check, Trash2, ChevronDown, Clock, Cpu, Hash, FileText } from "lucide-react";
import { MarkdownRenderer } from "./AIResultDialog";
import type { AIHistoryEntry } from "@/services/bridge/ai";
import { cn } from "@/lib/utils";

interface AIHistoryDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: AIHistoryEntry | null;
  onDelete?: (id: number) => void;
}

const FEATURE_LABELS: Record<string, string> = {
  "schema-analysis": "Schema Analysis",
  "query-explanation": "Query Explanation",
  "chart-recommendation": "Chart Recommendation",
};

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Gemini",
  groq: "Groq",
  mistral: "Mistral",
  ollama: "Ollama",
};

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

export function AIHistoryDetailDialog({
  open,
  onOpenChange,
  entry,
  onDelete,
}: AIHistoryDetailDialogProps) {
  const [copiedField, setCopiedField] = useState<"prompt" | "response" | null>(null);
  const [promptOpen, setPromptOpen] = useState(false);

  if (!entry) return null;

  const handleCopy = async (text: string, field: "prompt" | "response") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <div className="p-1.5 rounded-md bg-primary/10 border border-primary/20">
              <Bot className="h-3.5 w-3.5 text-primary" />
            </div>
            Analysis Details
            <Badge
              variant="outline"
              className="ml-auto text-metadata font-medium px-1.5 py-0 border-primary/30 text-primary bg-primary/10"
            >
              {FEATURE_LABELS[entry.feature] ?? entry.feature}
            </Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-4">
          {/* Metadata grid */}
          <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-card border border-border">
            <MetaItem
              icon={<Cpu className="h-3 w-3" />}
              label="Provider"
              value={PROVIDER_LABELS[entry.provider] ?? entry.provider}
            />
            <MetaItem icon={<Hash className="h-3 w-3" />} label="Model" value={entry.model} />
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div>
                    <MetaItem
                      icon={<Clock className="h-3 w-3" />}
                      label="Created"
                      value={formatDate(entry.created_at)}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="text-metadata">
                  {entry.created_at}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <MetaItem
              icon={<FileText className="h-3 w-3" />}
              label="Tokens"
              value={entry.tokens_used != null ? entry.tokens_used.toLocaleString() : "N/A"}
            />
          </div>

          {/* Prompt (collapsible) */}
          <Collapsible open={promptOpen} onOpenChange={setPromptOpen}>
            <div className="flex items-center justify-between">
              <CollapsibleTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 h-7 text-ui text-muted-foreground hover:text-foreground px-2"
                >
                  <ChevronDown
                    className={cn("h-3 w-3 transition-transform", promptOpen && "rotate-180")}
                  />
                  Prompt
                </Button>
              </CollapsibleTrigger>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-metadata gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => handleCopy(entry.prompt, "prompt")}
              >
                {copiedField === "prompt" ? (
                  <Check className="h-3 w-3 text-success" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copiedField === "prompt" ? "Copied" : "Copy Prompt"}
              </Button>
            </div>
            <CollapsibleContent>
              <pre className="mt-1.5 p-3 rounded-md bg-grid-header border border-border text-xs font-mono leading-relaxed overflow-x-auto max-h-48 overflow-y-auto whitespace-pre-wrap text-foreground">
                {entry.prompt}
              </pre>
            </CollapsibleContent>
          </Collapsible>

          {/* Response */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-ui font-medium text-foreground">Response</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-metadata gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => handleCopy(entry.response, "response")}
              >
                {copiedField === "response" ? (
                  <Check className="h-3 w-3 text-success" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copiedField === "response" ? "Copied" : "Copy Response"}
              </Button>
            </div>
            <div className="rounded-md border border-border p-3 bg-card">
              <FormattedResponseRenderer feature={entry.feature} content={entry.response} />
            </div>
          </div>

          {/* Delete action */}
          {onDelete && (
            <div className="pt-2 border-t border-border flex justify-end">
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-3 text-ui gap-1.5 text-destructive hover:text-destructive hover:bg-destructive/10"
                  >
                    <Trash2 className="h-3 w-3" />
                    Delete Analysis
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle className="text-sm font-semibold">
                      Delete this analysis?
                    </AlertDialogTitle>
                    <AlertDialogDescription className="text-ui text-muted-foreground">
                      This will permanently remove this AI analysis from your local history. This
                      action cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="text-ui h-7">Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="text-ui h-7 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      onClick={() => {
                        onDelete(entry.id);
                        onOpenChange(false);
                      }}
                    >
                      Delete
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FormattedResponseRenderer({ feature, content }: { feature: string; content: string }) {
  try {
    const data = JSON.parse(content);

    if (feature === "nl_to_sql") {
      return (
        <div className="space-y-4">
          <div className="p-3 bg-grid-header border border-border rounded-md">
            <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider mb-2 block">
              Generated SQL
            </span>
            <pre className="text-xs font-mono text-foreground whitespace-pre-wrap">{data.sql}</pre>
          </div>
          {data.explanation && (
            <div>
              <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 block">
                Explanation
              </span>
              <p className="text-ui text-foreground/90 leading-relaxed">{data.explanation}</p>
            </div>
          )}
          {data.assumptions && data.assumptions.length > 0 && (
            <div>
              <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 block">
                Assumptions
              </span>
              <ul className="list-disc pl-4 space-y-1">
                {data.assumptions.map((a: string, i: number) => (
                  <li key={i} className="text-ui text-muted-foreground">
                    {a}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      );
    }

    if (feature === "chart-recommendation") {
      return (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div className="p-2.5 bg-background border border-border rounded-md">
              <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider block mb-1">
                Chart Type
              </span>
              <span className="text-ui text-foreground font-medium capitalize">
                {data.chartType}
              </span>
            </div>
            <div className="p-2.5 bg-background border border-border rounded-md">
              <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider block mb-1">
                X-Axis
              </span>
              <span className="text-ui text-foreground font-mono">{data.xAxis}</span>
            </div>
            <div className="p-2.5 bg-background border border-border rounded-md">
              <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider block mb-1">
                Y-Axis
              </span>
              <span className="text-ui text-foreground font-mono">{data.yAxis}</span>
            </div>
          </div>
          {data.reasoning && (
            <div>
              <span className="text-metadata font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 block">
                Reasoning
              </span>
              <p className="text-ui text-foreground/90 leading-relaxed">{data.reasoning}</p>
            </div>
          )}
        </div>
      );
    }

    // Fallback for other JSON types
    return (
      <pre className="p-3 rounded-md bg-grid-header border border-border text-xs font-mono text-foreground whitespace-pre-wrap">
        {JSON.stringify(data, null, 2)}
      </pre>
    );
  } catch {
    // Not valid JSON, fallback to markdown renderer (used by schema-analysis, query-explanation)
    return <MarkdownRenderer content={content} />;
  }
}

function MetaItem({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground">{icon}</span>
      <div className="min-w-0">
        <p className="text-metadata text-muted-foreground uppercase tracking-wider">{label}</p>
        <p className="text-ui text-foreground truncate tabular-nums">{value}</p>
      </div>
    </div>
  );
}
