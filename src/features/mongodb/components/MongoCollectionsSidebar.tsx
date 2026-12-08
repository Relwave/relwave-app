import React, { useState, useMemo } from "react";
import { MongoCollectionInfo } from "../types";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Layers, Search, RefreshCw, Eye, Plus, Trash2 } from "lucide-react";

export function MongoCollectionsSidebar({
  collections,
  selectedCollection,
  onSelectCollection,
  isLoading,
  onRefresh,
  onCreateCollection,
  onDropCollection,
  isReadOnly,
}: {
  collections: MongoCollectionInfo[];
  selectedCollection: string | null;
  onSelectCollection: (name: string) => void;
  isLoading: boolean;
  onRefresh: () => void;
  onCreateCollection?: () => void;
  onDropCollection?: (name: string) => void;
  isReadOnly?: boolean;
}) {
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    return collections.filter((col) =>
      col.name.toLowerCase().includes(search.toLowerCase().trim()),
    );
  }, [collections, search]);

  return (
    <div className="w-64 h-full border-r border-border bg-sidebar flex flex-col shrink-0">
      <div className="p-3 border-b border-border flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-muted-foreground" />
          <span className="text-ui font-semibold text-foreground">Collections</span>
          <span className="text-metadata tabular-nums text-muted-foreground">
            ({collections.length})
          </span>
        </div>
        <div className="flex items-center gap-1">
          {onCreateCollection && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onCreateCollection}
              disabled={isReadOnly}
              title={isReadOnly ? "Database is read-only" : "Create new collection"}
              className="h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={onRefresh}
            className="h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-accent"
            title="Refresh collections"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      <div className="p-2 border-b border-border">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search collections..."
            className="pl-8 text-ui h-7 bg-background border-border"
          />
        </div>
      </div>

      <ScrollArea className="flex-1">
        <div className="p-2 space-y-0.5">
          {isLoading && collections.length === 0 ? (
            <div className="py-6 text-center text-ui text-muted-foreground">
              Loading collections...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-6 text-center text-ui text-muted-foreground">
              No collections found
            </div>
          ) : (
            filtered.map((col) => {
              const isSelected = col.name === selectedCollection;
              const isSystem = col.name.startsWith("system.");
              return (
                <div
                  key={col.name}
                  className={`group/col w-full flex items-center justify-between px-2.5 h-7 rounded text-ui font-mono transition-colors ${
                    isSelected
                      ? "bg-selection text-foreground font-medium"
                      : "text-secondary-text hover:bg-accent hover:text-foreground"
                  }`}
                >
                  <button
                    onClick={() => onSelectCollection(col.name)}
                    className="flex-1 flex items-center gap-2 truncate text-left"
                  >
                    <Layers className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{col.name}</span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    {col.type === "view" && (
                      <span className="text-metadata tabular-nums px-1 py-0.5 rounded bg-muted text-muted-foreground uppercase flex items-center gap-0.5">
                        <Eye className="h-2.5 w-2.5" /> view
                      </span>
                    )}

                    {!isSystem && !isReadOnly && onDropCollection && (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDropCollection(col.name);
                        }}
                        className="h-5 w-5 opacity-0 group-hover/col:opacity-100 group-focus-within/col:opacity-100 hover:text-destructive hover:bg-destructive/10 transition-opacity p-0"
                        title={`Drop ${col.name}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
