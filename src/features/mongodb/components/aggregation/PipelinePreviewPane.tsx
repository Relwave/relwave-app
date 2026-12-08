import React, { useState } from "react";
import { MongoMqlEditor } from "../editor/MongoMqlEditor";
import { Button } from "@/components/ui/button";
import { Copy, Check, ExternalLink, Code } from "lucide-react";
import { toast } from "sonner";

export interface PipelinePreviewPaneProps {
  script: string;
  onExportScratchpad?: (script: string) => void;
}

export const PipelinePreviewPane: React.FC<PipelinePreviewPaneProps> = ({
  script,
  onExportScratchpad,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(script);
    setCopied(true);
    toast.success("Aggregation script copied to clipboard");
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="h-full min-h-0 min-w-0 flex flex-col overflow-hidden bg-background">
      <div className="min-h-10 px-3 py-1 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-grid-header shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 text-ui font-medium text-secondary-text">
          <Code className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate">Live MQL / EJSON Script</span>
        </div>

        <div className="flex items-center gap-1 shrink-0 ml-auto">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-ui gap-1 px-2"
            onClick={handleCopy}
          >
            {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
            Copy Script
          </Button>

          {onExportScratchpad && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-ui gap-1 px-2"
              onClick={() => onExportScratchpad(script)}
            >
              <ExternalLink className="h-3 w-3" />
              Export to Scratchpad
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-1">
        <MongoMqlEditor value={script} onChange={() => {}} disabled={true} minHeight="100%" />
      </div>
    </div>
  );
};
