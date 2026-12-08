import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Filter, X, CheckCircle2, AlertCircle } from "lucide-react";
import { EJSONDocument } from "../types";

export interface MongoFilterValidation {
  isValid: boolean;
  error?: string;
  parsed?: EJSONDocument;
}

export function validateMongoFilter(text: string): MongoFilterValidation {
  const trimmed = text.trim();
  if (!trimmed) {
    return { isValid: true, parsed: undefined };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        isValid: false,
        error: 'Filter must be a JSON object, e.g. {"status": "active"}',
      };
    }
    return { isValid: true, parsed };
  } catch (err: any) {
    return { isValid: false, error: err.message || "Invalid JSON syntax" };
  }
}

export function MongoFilterInput({
  filterInput,
  onFilterInputChange,
  onApply,
  onReset,
  isApplied,
}: {
  filterInput: string;
  onFilterInputChange: (text: string) => void;
  onApply: (filter: EJSONDocument | undefined) => void;
  onReset: () => void;
  isApplied: boolean;
}) {
  const [validation, setValidation] = useState<MongoFilterValidation>(() =>
    validateMongoFilter(filterInput),
  );

  useEffect(() => {
    setValidation(validateMongoFilter(filterInput));
  }, [filterInput]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && validation.isValid) {
      e.preventDefault();
      onApply(validation.parsed);
    }
  };

  const handleApply = () => {
    if (validation.isValid) {
      onApply(validation.parsed);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 w-full max-w-xl">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Filter className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={filterInput}
            onChange={(e) => onFilterInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder='EJSON Filter: {"status": "active"} or {"_id": {"$oid": "..."}}'
            className="pl-8 pr-8 font-mono text-ui h-7 bg-background border-border"
          />
          {filterInput && (
            <button
              type="button"
              onClick={onReset}
              aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <Button
          size="sm"
          disabled={!validation.isValid}
          onClick={handleApply}
          className="h-7 px-3 text-ui bg-action text-action-foreground hover:bg-action/90"
        >
          Apply
        </Button>

        {isApplied && (
          <Button
            size="sm"
            variant="outline"
            onClick={onReset}
            className="h-7 px-2.5 text-ui text-muted-foreground"
          >
            Clear
          </Button>
        )}
      </div>

      <div className="flex items-center gap-2 text-metadata">
        {filterInput.trim() ? (
          validation.isValid ? (
            <span className="flex items-center gap-1 text-success">
              <CheckCircle2 className="h-3 w-3" /> Valid EJSON filter
            </span>
          ) : (
            <span className="flex items-center gap-1 text-destructive font-mono">
              <AlertCircle className="h-3 w-3 shrink-0" /> {validation.error}
            </span>
          )
        ) : (
          <span className="text-muted-foreground">
            Enter an Extended-JSON object to filter documents
          </span>
        )}
      </div>
    </div>
  );
}
