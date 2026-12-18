import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  KeyRound,
  List,
  Network,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { buildRedisKeyTree, formatTtl, type RedisKeyTreeNode } from "@/features/redis/redisKeyTree";
import { getRedisTypeMeta, REDIS_FILTER_TYPES } from "@/features/redis/redisTypeMeta";
import type { RedisKeySummary } from "@/services/bridge/redis";
import { cn } from "@/lib/utils";

export interface RedisKeyBrowserProps {
  dbId?: string;
  dbIndex: number;
  onDbIndexChange: (db: number) => void;
  keys: RedisKeySummary[];
  selectedKey: string | null;
  onSelectKey: (key: string) => void;
  pattern: string;
  onPatternChange: (pattern: string) => void;
  onSearchSubmit: () => void;
  typeFilter: string;
  onTypeFilterChange: (type: string) => void;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  onLoadMore: () => void;
  onRefresh: () => void;
  onNewKey: () => void;
  onDeleteKeys: (keys: string[]) => Promise<void>;
  isReadOnly?: boolean;
  error?: string | null;
}

const DB_INDICES = Array.from({ length: 16 }, (_, i) => i);

export function RedisKeyBrowser({
  dbId,
  dbIndex,
  onDbIndexChange,
  keys,
  selectedKey,
  onSelectKey,
  pattern,
  onPatternChange,
  onSearchSubmit,
  typeFilter,
  onTypeFilterChange,
  hasMore,
  isLoading,
  isLoadingMore,
  onLoadMore,
  onRefresh,
  onNewKey,
  onDeleteKeys,
  isReadOnly = false,
  error,
}: RedisKeyBrowserProps) {
  const [viewMode, setViewMode] = useState<"tree" | "flat">("tree");
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [isDeletingSelected, setIsDeletingSelected] = useState(false);

  useEffect(() => {
    setCheckedKeys(new Set());
  }, [dbId, dbIndex]);

  useEffect(() => {
    setCheckedKeys((prev) => {
      if (prev.size === 0) return prev;
      const visibleKeys = new Set(keys.map((k) => k.key));
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (visibleKeys.has(k)) {
          next.add(k);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [keys]);

  const treeNodes = useMemo(
    () => buildRedisKeyTree(keys, viewMode === "tree" ? ":" : ""),
    [keys, viewMode],
  );

  const toggleFolder = (prefix: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(prefix)) {
        next.delete(prefix);
      } else {
        next.add(prefix);
      }
      return next;
    });
  };

  const toggleKeyChecked = (keyName: string) => {
    if (isReadOnly) return;
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(keyName)) {
        next.delete(keyName);
      } else {
        next.add(keyName);
      }
      return next;
    });
  };

  const handleDeleteSelected = async () => {
    if (isReadOnly || checkedKeys.size === 0) return;
    setIsDeletingSelected(true);
    try {
      await onDeleteKeys(Array.from(checkedKeys));
      setCheckedKeys(new Set());
    } finally {
      setIsDeletingSelected(false);
    }
  };

  const renderNode = (node: RedisKeyTreeNode, depth: number) => {
    if (node.kind === "folder") {
      const isExpanded = expandedFolders.has(node.prefix);
      return (
        <div key={node.id}>
          <button
            type="button"
            onClick={() => toggleFolder(node.prefix)}
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
            className="flex w-full items-center gap-1.5 rounded-sm py-1 pr-2 text-left text-xs text-foreground hover:bg-accent/60"
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            {isExpanded ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
            )}
            <span className="truncate font-mono font-medium">{node.name}</span>
            <Badge
              variant="secondary"
              className="ml-auto h-4 px-1.5 font-mono text-[10px] font-normal"
            >
              {node.keyCount}
            </Badge>
          </button>
          {isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
        </div>
      );
    }

    const { key: item } = node;
    const isSelected = selectedKey === item.key;
    const isChecked = checkedKeys.has(item.key);
    const typeMeta = getRedisTypeMeta(item.type);

    return (
      <div
        key={node.id}
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
        className={cn(
          "group flex items-center gap-1.5 rounded-sm py-1 pr-2 text-xs transition-colors",
          isSelected
            ? "bg-primary/12 text-foreground"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )}
      >
        {!isReadOnly && (
          <Checkbox
            checked={isChecked}
            onCheckedChange={() => toggleKeyChecked(item.key)}
            aria-label={`Select ${item.key}`}
            className="h-3.5 w-3.5 shrink-0"
          />
        )}
        <button
          type="button"
          onClick={() => onSelectKey(item.key)}
          title={item.key}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <span
            className={cn(
              "inline-flex w-10 shrink-0 items-center justify-center rounded border px-1 py-0.5 font-mono text-[9px] font-semibold leading-none",
              typeMeta.badgeClassName,
            )}
          >
            {typeMeta.shortLabel}
          </span>
          <span className="truncate font-mono text-xs">{node.name}</span>
          {item.ttl >= 0 && (
            <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
              {formatTtl(item.ttl)}
            </span>
          )}
        </button>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col border-r border-border bg-card/30">
      {/* Top Controls: DB index, New Key, Refresh */}
      <div className="flex items-center gap-2 border-b border-border p-2.5">
        <Select value={String(dbIndex)} onValueChange={(v) => onDbIndexChange(Number(v))}>
          <SelectTrigger size="sm" className="w-24 font-mono text-xs" aria-label="Redis DB index">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DB_INDICES.map((idx) => (
              <SelectItem key={idx} value={String(idx)} className="font-mono text-xs">
                db{idx}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={onNewKey}
            disabled={isReadOnly}
            title={isReadOnly ? "Disabled in read-only mode" : "Create new Redis key"}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            New Key
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onRefresh}
            disabled={isLoading}
            title="Refresh keys"
            className="h-7 w-7"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isLoading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {/* Search MATCH pattern + Tree/Flat toggle */}
      <div className="space-y-2 border-b border-border p-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSearchSubmit();
          }}
          className="flex items-center gap-1.5"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={pattern}
              onChange={(e) => onPatternChange(e.target.value)}
              placeholder="MATCH pattern (e.g. user:*)"
              className="h-7 pl-7 pr-6 font-mono text-xs"
            />
            {pattern && pattern !== "*" && (
              <button
                type="button"
                onClick={() => {
                  onPatternChange("*");
                  onSearchSubmit();
                }}
                aria-label="Reset pattern"
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <Button type="submit" variant="secondary" size="sm" className="h-7 px-2.5 text-xs">
            Scan
          </Button>
          <div className="flex items-center rounded-md border border-border bg-background p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("tree")}
              title="Tree view (:)"
              className={cn(
                "rounded-sm p-1 text-xs transition-colors",
                viewMode === "tree"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Network className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("flat")}
              title="Flat list view"
              className={cn(
                "rounded-sm p-1 text-xs transition-colors",
                viewMode === "flat"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>

        {/* Type Filter Pills */}
        <div className="flex flex-wrap gap-1">
          {REDIS_FILTER_TYPES.map((type) => {
            const active = typeFilter === type;
            return (
              <button
                key={type}
                type="button"
                onClick={() => onTypeFilterChange(type)}
                className={cn(
                  "rounded-full border px-2 py-0.5 font-mono text-[10px] capitalize transition-colors",
                  active
                    ? "border-primary/60 bg-primary/15 font-medium text-foreground"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {type}
              </button>
            );
          })}
        </div>
      </div>

      {/* Multi-select action bar */}
      {!isReadOnly && checkedKeys.size > 0 && (
        <div className="flex items-center justify-between border-b border-border bg-destructive/10 px-2.5 py-1.5 text-xs">
          <span className="font-medium text-foreground">{checkedKeys.size} selected</span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCheckedKeys(new Set())}
              className="h-6 px-2 text-[11px]"
            >
              Clear
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleDeleteSelected()}
              disabled={isDeletingSelected}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <Trash2 className="h-3 w-3" />
              {isDeletingSelected ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </div>
      )}

      {/* Key Tree / List */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-1.5">
          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              {error}
            </div>
          ) : isLoading && keys.length === 0 ? (
            <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
              Scanning keys…
            </div>
          ) : treeNodes.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-muted-foreground">
              <KeyRound className="h-6 w-6 opacity-40" />
              <p className="text-xs">No keys matched your filter.</p>
            </div>
          ) : (
            <div className="space-y-0.5">{treeNodes.map((node) => renderNode(node, 0))}</div>
          )}
        </div>
      </ScrollArea>

      {/* Footer: count + Load More cursor pagination */}
      <div className="flex items-center justify-between border-t border-border px-2.5 py-2 text-[11px] text-muted-foreground">
        <span className="font-mono">
          {keys.length} key{keys.length === 1 ? "" : "s"} loaded
        </span>
        {hasMore && (
          <Button
            variant="outline"
            size="sm"
            onClick={onLoadMore}
            disabled={isLoadingMore}
            className="h-6 px-2.5 text-[11px]"
          >
            {isLoadingMore ? "Loading…" : "Load More"}
          </Button>
        )}
      </div>
    </div>
  );
}
