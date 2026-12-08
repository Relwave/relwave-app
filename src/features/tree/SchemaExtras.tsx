// features/schema-explorer/components/tree/SchemaExtras.tsx

import { Hash, List } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SequenceInfo } from "../database/types";

// ---- Enum Types ----

interface EnumSectionProps {
  dbName: string;
  schemaName: string;
  enumTypes: { enum_name: string; enum_value: string }[];
  selectedItem: string | null;
  onSelect: (key: string) => void;
}

export const EnumSection = ({
  dbName,
  schemaName,
  enumTypes,
  selectedItem,
  onSelect,
}: EnumSectionProps) => {
  const groupedEnums = Array.from(new Set(enumTypes.map((e) => e.enum_name)));

  return (
    <div className="mt-3 pt-2 border-t border-border">
      <div className="text-metadata font-semibold text-muted-foreground uppercase tracking-wide mb-1 px-2">
        Enum Types
      </div>
      {groupedEnums.map((enumName) => {
        const values = enumTypes.filter((e) => e.enum_name === enumName).map((e) => e.enum_value);
        const key = `${dbName}:::${schemaName}:::enum:::${enumName}`;
        return (
          <Tooltip key={enumName}>
            <TooltipTrigger asChild>
              <div
                className={`flex items-center gap-2 px-2 py-1 rounded-md cursor-pointer text-ui
                                    transition-colors
                                    ${selectedItem === key ? "bg-selection text-foreground" : "hover:bg-accent"}`}
                onClick={() => onSelect(key)}
              >
                <List className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="text-foreground font-mono truncate">{enumName}</span>
                <Badge
                  variant="outline"
                  className="ml-auto text-metadata tabular-nums border-border"
                >
                  {values.length}
                </Badge>
              </div>
            </TooltipTrigger>
            <TooltipContent side="right">
              <div className="text-xs">
                <div className="font-semibold mb-1">Values:</div>
                {values.map((v) => (
                  <div key={v} className="text-muted-foreground">
                    • {v}
                  </div>
                ))}
              </div>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};

// ---- Sequences ----

interface SequenceSectionProps {
  dbName: string;
  schemaName: string;
  sequences: SequenceInfo[];
  selectedItem: string | null;
  onSelect: (key: string) => void;
}

export const SequenceSection = ({
  dbName,
  schemaName,
  sequences,
  selectedItem,
  onSelect,
}: SequenceSectionProps) => (
  <div className="mt-3 pt-2 border-t border-border">
    <div className="text-metadata font-semibold text-muted-foreground uppercase tracking-wide mb-1 px-2">
      Sequences
    </div>
    {sequences.map((seq) => {
      const key = `${dbName}:::${schemaName}:::seq:::${seq.sequence_name}`;
      return (
        <Tooltip key={seq.sequence_name}>
          <TooltipTrigger asChild>
            <div
              className={`flex items-center gap-2 px-2 py-1 rounded-md cursor-pointer text-ui
                                transition-colors
                                ${selectedItem === key ? "bg-selection text-foreground" : "hover:bg-accent"}`}
              onClick={() => onSelect(key)}
            >
              <Hash className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <span className="text-foreground font-mono truncate">{seq.sequence_name}</span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">
            <div className="text-xs">
              {seq.table_name && seq.column_name ? (
                <span>
                  Used by: {seq.table_name}.{seq.column_name}
                </span>
              ) : (
                <span>Standalone sequence</span>
              )}
            </div>
          </TooltipContent>
        </Tooltip>
      );
    })}
  </div>
);
