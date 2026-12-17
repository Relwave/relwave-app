import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  HardDrive,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import { formatBytes, formatTtl } from "@/features/redis/redisKeyTree";
import { getRedisTypeMeta } from "@/features/redis/redisTypeMeta";
import type { RedisGetKeyResult, RedisMutateCollectionRequest } from "@/services/bridge/redis";
import { cn } from "@/lib/utils";

export interface RedisValueViewerProps {
  keyData: RedisGetKeyResult | null;
  isLoading: boolean;
  isMutating: boolean;
  isReadOnly?: boolean;
  error?: string | null;
  onRefresh: () => void;
  onDeleteKey: (key: string) => Promise<void>;
  onSetTtl: (key: string, ttl: number | null) => Promise<void>;
  onSaveString: (key: string, value: string, ttl?: number) => Promise<void>;
  onMutateCollection: (params: Omit<RedisMutateCollectionRequest, "dbId" | "db">) => Promise<void>;
}

interface HashEntry {
  field: string;
  value: string;
}

interface ZSetEntry {
  member: string;
  score: number;
}

interface StreamEntry {
  id: string;
  fields: Record<string, unknown>;
}

function normalizeHashValue(value: unknown): HashEntry[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (Array.isArray(item) && item.length >= 2) {
          return { field: String(item[0]), value: String(item[1]) };
        }
        if (item && typeof item === "object" && "field" in item && "value" in item) {
          const rec = item as { field: unknown; value: unknown };
          return { field: String(rec.field), value: String(rec.value) };
        }
        return null;
      })
      .filter((entry): entry is HashEntry => entry !== null);
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).map(([field, val]) => ({
      field,
      value: val === null || val === undefined ? "" : String(val),
    }));
  }
  return [];
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (item === null || item === undefined ? "" : String(item)));
}

function normalizeZSetValue(value: unknown): ZSetEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: ZSetEntry[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as { member?: unknown; value?: unknown; score?: unknown };
      const member = rec.member ?? rec.value;
      if (member !== undefined) {
        entries.push({ member: String(member), score: Number(rec.score ?? 0) });
      }
    } else if (Array.isArray(item) && item.length >= 2) {
      entries.push({ member: String(item[0]), score: Number(item[1]) });
    } else if (typeof item === "string" && i + 1 < value.length) {
      entries.push({ member: item, score: Number(value[i + 1]) });
      i++;
    }
  }
  return entries;
}

function normalizeStreamValue(value: unknown): StreamEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as { id?: unknown; fields?: unknown };
        return {
          id: String(rec.id ?? ""),
          fields:
            rec.fields && typeof rec.fields === "object"
              ? (rec.fields as Record<string, unknown>)
              : {},
        };
      }
      if (Array.isArray(item) && item.length >= 2) {
        const rawFields = item[1];
        const fields: Record<string, unknown> = {};
        if (Array.isArray(rawFields)) {
          for (let i = 0; i < rawFields.length; i += 2) {
            fields[String(rawFields[i])] = rawFields[i + 1];
          }
        } else if (rawFields && typeof rawFields === "object") {
          Object.assign(fields, rawFields);
        }
        return { id: String(item[0]), fields };
      }
      return null;
    })
    .filter((entry): entry is StreamEntry => entry !== null);
}

export function RedisValueViewer({
  keyData,
  isLoading,
  isMutating,
  isReadOnly = false,
  error,
  onRefresh,
  onDeleteKey,
  onSetTtl,
  onSaveString,
  onMutateCollection,
}: RedisValueViewerProps) {
  const [copied, setCopied] = useState(false);

  // TTL inline editor state
  const [isEditingTtl, setIsEditingTtl] = useState(false);
  const [ttlInput, setTtlInput] = useState("");

  // String editor state
  const [stringFormat, setStringFormat] = useState<"raw" | "json">("raw");
  const [stringDraft, setStringDraft] = useState("");
  const [jsonFormatError, setJsonFormatError] = useState<string | null>(null);

  // Hash editor state
  const [newHashField, setNewHashField] = useState("");
  const [newHashValue, setNewHashValue] = useState("");
  const [editingHashField, setEditingHashField] = useState<string | null>(null);
  const [editingHashValue, setEditingHashValue] = useState("");

  // List editor state
  const [newListItem, setNewListItem] = useState("");
  const [editingListIndex, setEditingListIndex] = useState<number | null>(null);
  const [editingListValue, setEditingListValue] = useState("");

  // Set editor state
  const [newSetMember, setNewSetMember] = useState("");

  // ZSet editor state
  const [newZSetMember, setNewZSetMember] = useState("");
  const [newZSetScore, setNewZSetScore] = useState("0");

  useEffect(() => {
    setIsEditingTtl(false);
    setEditingHashField(null);
    setEditingListIndex(null);
    setJsonFormatError(null);
    if (keyData) {
      setTtlInput(keyData.ttl >= 0 ? String(keyData.ttl) : "");
      if (keyData.type === "string") {
        const raw =
          keyData.value === null || keyData.value === undefined ? "" : String(keyData.value);
        setStringDraft(raw);
      }
    }
  }, [keyData]);

  const formattedStringDisplay = useMemo(() => {
    if (stringFormat === "raw") return stringDraft;
    try {
      const parsed = JSON.parse(stringDraft);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return stringDraft;
    }
  }, [stringDraft, stringFormat]);

  const handleToggleStringFormat = (mode: "raw" | "json") => {
    if (mode === "json") {
      try {
        const parsed = JSON.parse(stringDraft);
        setStringDraft(JSON.stringify(parsed, null, 2));
        setJsonFormatError(null);
        setStringFormat("json");
      } catch {
        setJsonFormatError("Value is not valid JSON");
      }
    } else {
      setJsonFormatError(null);
      setStringFormat("raw");
    }
  };

  const handleCopyKey = async () => {
    if (!keyData) return;
    try {
      await navigator.clipboard.writeText(keyData.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API may be unavailable in non-secure contexts
    }
  };

  if (isLoading && !keyData) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Loading key details…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-xs text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          Retry
        </Button>
      </div>
    );
  }

  if (!keyData) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
        <KeyRound className="h-8 w-8 opacity-30" />
        <p className="text-sm font-medium text-foreground">Select a Redis key</p>
        <p className="max-w-xs text-xs">
          Choose a key from the browser on the left to inspect its value, TTL, and memory usage.
        </p>
      </div>
    );
  }

  const typeMeta = getRedisTypeMeta(keyData.type);
  const normalizedType = String(keyData.type).toLowerCase();
  const originalStringValue =
    keyData.value === null || keyData.value === undefined ? "" : String(keyData.value);
  const isStringDirty = normalizedType === "string" && stringDraft !== originalStringValue;

  const handleApplyTtl = async () => {
    if (isReadOnly) return;
    const parsed = Number(ttlInput.trim());
    if (!Number.isFinite(parsed) || parsed < 1) return;
    await onSetTtl(keyData.key, Math.floor(parsed));
    setIsEditingTtl(false);
  };

  const handlePersistTtl = async () => {
    if (isReadOnly) return;
    await onSetTtl(keyData.key, null);
    setIsEditingTtl(false);
  };

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className={cn("shrink-0 font-mono text-[10px] uppercase", typeMeta.badgeClassName)}
            >
              {typeMeta.label}
            </Badge>
            <h2 className="truncate font-mono text-sm font-semibold text-foreground">
              {keyData.key}
            </h2>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => void handleCopyKey()}
              title="Copy key name"
              className="h-6 w-6 shrink-0"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </Button>
            {isReadOnly && (
              <Badge variant="outline" className="gap-1 text-[11px] text-amber-500">
                <Lock className="h-3 w-3" />
                Read-Only
              </Badge>
            )}
          </div>

          {/* Metadata badges: TTL + Memory Usage */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {isEditingTtl && !isReadOnly ? (
              <div className="flex items-center gap-1.5">
                <Input
                  type="number"
                  min={1}
                  value={ttlInput}
                  onChange={(e) => setTtlInput(e.target.value)}
                  placeholder="Seconds"
                  className="h-6 w-24 font-mono text-xs"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isMutating || !ttlInput.trim() || Number(ttlInput) < 1}
                  onClick={() => void handleApplyTtl()}
                  className="h-6 px-2 text-[11px]"
                >
                  EXPIRE
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isMutating || keyData.ttl === -1}
                  onClick={() => void handlePersistTtl()}
                  className="h-6 px-2 text-[11px]"
                >
                  PERSIST
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setIsEditingTtl(false)}
                  className="h-6 w-6"
                >
                  <X className="h-3 w-3" />
                </Button>
              </div>
            ) : (
              <Badge
                variant="outline"
                className={cn(
                  "gap-1 font-mono text-[11px]",
                  !isReadOnly && "cursor-pointer hover:bg-accent",
                )}
                onClick={() => {
                  if (!isReadOnly) setIsEditingTtl(true);
                }}
                title={isReadOnly ? "TTL (Read-Only)" : "Click to edit TTL (EXPIRE / PERSIST)"}
              >
                <Clock className="h-3 w-3 text-muted-foreground" />
                TTL: {formatTtl(keyData.ttl)}
                {!isReadOnly && <Pencil className="ml-0.5 h-2.5 w-2.5 opacity-60" />}
              </Badge>
            )}

            <Badge variant="outline" className="gap-1 font-mono text-[11px]">
              <HardDrive className="h-3 w-3 text-muted-foreground" />
              Memory: {formatBytes(keyData.memoryBytes)}
            </Badge>
          </div>
        </div>

        {/* Actions: Refresh & Delete */}
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={isLoading || isMutating}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isLoading && "animate-spin")} />
            Refresh
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => void onDeleteKey(keyData.key)}
            disabled={isReadOnly || isMutating}
            title={isReadOnly ? "Disabled in read-only mode" : "Delete key"}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </Button>
        </div>
      </div>

      {/* Type-aware Value Body */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {normalizedType === "string" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center rounded-md border border-border bg-card p-0.5">
                  <button
                    type="button"
                    onClick={() => handleToggleStringFormat("raw")}
                    className={cn(
                      "rounded-sm px-2.5 py-1 text-xs transition-colors",
                      stringFormat === "raw"
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Raw
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleStringFormat("json")}
                    className={cn(
                      "rounded-sm px-2.5 py-1 text-xs transition-colors",
                      stringFormat === "json"
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Pretty JSON
                  </button>
                </div>

                <Button
                  size="sm"
                  disabled={isReadOnly || isMutating || !isStringDirty}
                  onClick={() =>
                    void onSaveString(
                      keyData.key,
                      stringDraft,
                      keyData.ttl > 0 ? keyData.ttl : undefined,
                    )
                  }
                  className="h-7 gap-1.5 text-xs"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save
                </Button>
              </div>

              {jsonFormatError && <p className="text-xs text-amber-500">{jsonFormatError}</p>}

              <Textarea
                value={formattedStringDisplay}
                onChange={(e) => setStringDraft(e.target.value)}
                readOnly={isReadOnly}
                rows={14}
                className="min-h-[260px] font-mono text-xs leading-relaxed"
              />
            </div>
          )}

          {normalizedType === "hash" && (
            <HashEditor
              keyName={keyData.key}
              entries={normalizeHashValue(keyData.value)}
              isReadOnly={isReadOnly}
              isMutating={isMutating}
              newField={newHashField}
              newValue={newHashValue}
              onNewFieldChange={setNewHashField}
              onNewValueChange={setNewHashValue}
              editingField={editingHashField}
              editingValue={editingHashValue}
              onStartEdit={(field, value) => {
                setEditingHashField(field);
                setEditingHashValue(value);
              }}
              onEditingValueChange={setEditingHashValue}
              onCancelEdit={() => setEditingHashField(null)}
              onSaveEdit={async (field, value) => {
                await onMutateCollection({ key: keyData.key, op: "hset", field, value });
                setEditingHashField(null);
              }}
              onAdd={async () => {
                if (!newHashField.trim()) return;
                await onMutateCollection({
                  key: keyData.key,
                  op: "hset",
                  field: newHashField.trim(),
                  value: newHashValue,
                });
                setNewHashField("");
                setNewHashValue("");
              }}
              onDelete={async (field) => {
                await onMutateCollection({ key: keyData.key, op: "hdel", field });
              }}
            />
          )}

          {normalizedType === "list" && (
            <ListEditor
              items={normalizeStringArray(keyData.value)}
              isReadOnly={isReadOnly}
              isMutating={isMutating}
              newItem={newListItem}
              onNewItemChange={setNewListItem}
              editingIndex={editingListIndex}
              editingValue={editingListValue}
              onStartEdit={(index, value) => {
                setEditingListIndex(index);
                setEditingListValue(value);
              }}
              onEditingValueChange={setEditingListValue}
              onCancelEdit={() => setEditingListIndex(null)}
              onPush={async (op) => {
                if (!newListItem.trim()) return;
                await onMutateCollection({ key: keyData.key, op, value: newListItem });
                setNewListItem("");
              }}
              onLset={async (index, value) => {
                await onMutateCollection({ key: keyData.key, op: "lset", index, value });
                setEditingListIndex(null);
              }}
              onRemove={async (index, value) => {
                await onMutateCollection({
                  key: keyData.key,
                  op: "lrem",
                  index,
                  value,
                  count: 1,
                });
              }}
            />
          )}

          {normalizedType === "set" && (
            <SetEditor
              members={normalizeStringArray(keyData.value)}
              isReadOnly={isReadOnly}
              isMutating={isMutating}
              newMember={newSetMember}
              onNewMemberChange={setNewSetMember}
              onAdd={async () => {
                if (!newSetMember.trim()) return;
                await onMutateCollection({
                  key: keyData.key,
                  op: "sadd",
                  value: newSetMember.trim(),
                });
                setNewSetMember("");
              }}
              onRemove={async (member) => {
                await onMutateCollection({ key: keyData.key, op: "srem", value: member });
              }}
            />
          )}

          {normalizedType === "zset" && (
            <ZSetEditor
              entries={normalizeZSetValue(keyData.value)}
              isReadOnly={isReadOnly}
              isMutating={isMutating}
              newMember={newZSetMember}
              newScore={newZSetScore}
              onNewMemberChange={setNewZSetMember}
              onNewScoreChange={setNewZSetScore}
              onAdd={async () => {
                if (!newZSetMember.trim()) return;
                const score = Number(newZSetScore);
                if (!Number.isFinite(score)) return;
                await onMutateCollection({
                  key: keyData.key,
                  op: "zadd",
                  value: newZSetMember.trim(),
                  score,
                });
                setNewZSetMember("");
                setNewZSetScore("0");
              }}
              onRemove={async (member) => {
                await onMutateCollection({ key: keyData.key, op: "zrem", value: member });
              }}
            />
          )}

          {normalizedType === "stream" && (
            <StreamViewer entries={normalizeStreamValue(keyData.value)} />
          )}

          {!["string", "hash", "list", "set", "zset", "stream"].includes(normalizedType) && (
            <pre className="overflow-x-auto rounded-md border border-border bg-muted/30 p-3 font-mono text-xs">
              {JSON.stringify(keyData.value, null, 2)}
            </pre>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function HashEditor({
  keyName,
  entries,
  isReadOnly,
  isMutating,
  newField,
  newValue,
  onNewFieldChange,
  onNewValueChange,
  editingField,
  editingValue,
  onStartEdit,
  onEditingValueChange,
  onCancelEdit,
  onSaveEdit,
  onAdd,
  onDelete,
}: {
  keyName: string;
  entries: HashEntry[];
  isReadOnly: boolean;
  isMutating: boolean;
  newField: string;
  newValue: string;
  onNewFieldChange: (v: string) => void;
  onNewValueChange: (v: string) => void;
  editingField: string | null;
  editingValue: string;
  onStartEdit: (field: string, value: string) => void;
  onEditingValueChange: (v: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (field: string, value: string) => Promise<void>;
  onAdd: () => Promise<void>;
  onDelete: (field: string) => Promise<void>;
}) {
  return (
    <div className="space-y-3" data-key={keyName}>
      {!isReadOnly && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card/50 p-2.5">
          <Input
            value={newField}
            onChange={(e) => onNewFieldChange(e.target.value)}
            placeholder="Field"
            className="h-7 flex-1 min-w-[140px] font-mono text-xs"
          />
          <Input
            value={newValue}
            onChange={(e) => onNewValueChange(e.target.value)}
            placeholder="Value"
            className="h-7 flex-[2] min-w-[180px] font-mono text-xs"
          />
          <Button
            size="sm"
            disabled={isMutating || !newField.trim()}
            onClick={() => void onAdd()}
            className="h-7 gap-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            HSET
          </Button>
        </div>
      )}

      <div className="overflow-hidden rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Field</th>
              <th className="px-3 py-2 font-medium">Value</th>
              {!isReadOnly && <th className="w-24 px-3 py-2 text-right font-medium">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border font-mono">
            {entries.length === 0 ? (
              <tr>
                <td
                  colSpan={isReadOnly ? 2 : 3}
                  className="px-3 py-6 text-center text-muted-foreground"
                >
                  Empty hash
                </td>
              </tr>
            ) : (
              entries.map((entry) => {
                const isEditing = editingField === entry.field;
                return (
                  <tr key={entry.field} className="hover:bg-accent/30">
                    <td className="px-3 py-2 align-top font-medium text-foreground">
                      {entry.field}
                    </td>
                    <td className="px-3 py-2 align-top break-all text-muted-foreground">
                      {isEditing ? (
                        <Input
                          value={editingValue}
                          onChange={(e) => onEditingValueChange(e.target.value)}
                          className="h-7 font-mono text-xs"
                        />
                      ) : (
                        entry.value
                      )}
                    </td>
                    {!isReadOnly && (
                      <td className="px-3 py-2 text-right align-top">
                        <div className="inline-flex items-center gap-1">
                          {isEditing ? (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                disabled={isMutating}
                                onClick={() => void onSaveEdit(entry.field, editingValue)}
                                className="h-6 w-6 text-emerald-500"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={onCancelEdit}
                                className="h-6 w-6"
                              >
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                disabled={isMutating}
                                onClick={() => onStartEdit(entry.field, entry.value)}
                                className="h-6 w-6"
                              >
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                disabled={isMutating}
                                onClick={() => void onDelete(entry.field)}
                                className="h-6 w-6 text-destructive hover:text-destructive"
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ListEditor({
  items,
  isReadOnly,
  isMutating,
  newItem,
  onNewItemChange,
  editingIndex,
  editingValue,
  onStartEdit,
  onEditingValueChange,
  onCancelEdit,
  onPush,
  onLset,
  onRemove,
}: {
  items: string[];
  isReadOnly: boolean;
  isMutating: boolean;
  newItem: string;
  onNewItemChange: (v: string) => void;
  editingIndex: number | null;
  editingValue: string;
  onStartEdit: (index: number, value: string) => void;
  onEditingValueChange: (v: string) => void;
  onCancelEdit: () => void;
  onPush: (op: "lpush" | "rpush") => Promise<void>;
  onLset: (index: number, value: string) => Promise<void>;
  onRemove: (index: number, value: string) => Promise<void>;
}) {
  return (
    <div className="space-y-3">
      {!isReadOnly && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card/50 p-2.5">
          <Input
            value={newItem}
            onChange={(e) => onNewItemChange(e.target.value)}
            placeholder="New list element"
            className="h-7 flex-1 min-w-[180px] font-mono text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={isMutating || !newItem.trim()}
            onClick={() => void onPush("lpush")}
            className="h-7 text-xs"
          >
            LPUSH
          </Button>
          <Button
            size="sm"
            disabled={isMutating || !newItem.trim()}
            onClick={() => void onPush("rpush")}
            className="h-7 text-xs"
          >
            RPUSH
          </Button>
        </div>
      )}

      <div className="overflow-hidden rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="w-16 px-3 py-2 font-medium">Index</th>
              <th className="px-3 py-2 font-medium">Value</th>
              {!isReadOnly && <th className="w-24 px-3 py-2 text-right font-medium">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border font-mono">
            {items.length === 0 ? (
              <tr>
                <td
                  colSpan={isReadOnly ? 2 : 3}
                  className="px-3 py-6 text-center text-muted-foreground"
                >
                  Empty list
                </td>
              </tr>
            ) : (
              items.map((item, idx) => {
                const isEditing = editingIndex === idx;
                return (
                  <tr key={`${idx}-${item}`} className="hover:bg-accent/30">
                    <td className="px-3 py-2 align-top text-muted-foreground">{idx}</td>
                    <td className="px-3 py-2 align-top break-all text-foreground">
                      {isEditing ? (
                        <Input
                          value={editingValue}
                          onChange={(e) => onEditingValueChange(e.target.value)}
                          className="h-7 font-mono text-xs"
                        />
                      ) : (
                        item
                      )}
                    </td>
                    {!isReadOnly && (
                      <td className="px-3 py-2 text-right align-top">
                        <div className="inline-flex items-center gap-1">
                          {isEditing ? (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                disabled={isMutating}
                                onClick={() => void onLset(idx, editingValue)}
                                className="h-6 w-6 text-emerald-500"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={onCancelEdit}
                                className="h-6 w-6"
                              >
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                disabled={isMutating}
                                onClick={() => onStartEdit(idx, item)}
                                className="h-6 w-6"
                              >
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                disabled={isMutating}
                                onClick={() => void onRemove(idx, item)}
                                className="h-6 w-6 text-destructive hover:text-destructive"
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SetEditor({
  members,
  isReadOnly,
  isMutating,
  newMember,
  onNewMemberChange,
  onAdd,
  onRemove,
}: {
  members: string[];
  isReadOnly: boolean;
  isMutating: boolean;
  newMember: string;
  onNewMemberChange: (v: string) => void;
  onAdd: () => Promise<void>;
  onRemove: (member: string) => Promise<void>;
}) {
  return (
    <div className="space-y-3">
      {!isReadOnly && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-card/50 p-2.5">
          <Input
            value={newMember}
            onChange={(e) => onNewMemberChange(e.target.value)}
            placeholder="New set member"
            className="h-7 flex-1 font-mono text-xs"
          />
          <Button
            size="sm"
            disabled={isMutating || !newMember.trim()}
            onClick={() => void onAdd()}
            className="h-7 gap-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            SADD
          </Button>
        </div>
      )}

      <div className="overflow-hidden rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Member</th>
              {!isReadOnly && <th className="w-16 px-3 py-2 text-right font-medium">Remove</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border font-mono">
            {members.length === 0 ? (
              <tr>
                <td
                  colSpan={isReadOnly ? 1 : 2}
                  className="px-3 py-6 text-center text-muted-foreground"
                >
                  Empty set
                </td>
              </tr>
            ) : (
              members.map((member) => (
                <tr key={member} className="hover:bg-accent/30">
                  <td className="px-3 py-2 break-all text-foreground">{member}</td>
                  {!isReadOnly && (
                    <td className="px-3 py-2 text-right">
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={isMutating}
                        onClick={() => void onRemove(member)}
                        className="h-6 w-6 text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ZSetEditor({
  entries,
  isReadOnly,
  isMutating,
  newMember,
  newScore,
  onNewMemberChange,
  onNewScoreChange,
  onAdd,
  onRemove,
}: {
  entries: ZSetEntry[];
  isReadOnly: boolean;
  isMutating: boolean;
  newMember: string;
  newScore: string;
  onNewMemberChange: (v: string) => void;
  onNewScoreChange: (v: string) => void;
  onAdd: () => Promise<void>;
  onRemove: (member: string) => Promise<void>;
}) {
  return (
    <div className="space-y-3">
      {!isReadOnly && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card/50 p-2.5">
          <Input
            value={newMember}
            onChange={(e) => onNewMemberChange(e.target.value)}
            placeholder="Member"
            className="h-7 flex-[2] min-w-[160px] font-mono text-xs"
          />
          <Input
            type="number"
            step="any"
            value={newScore}
            onChange={(e) => onNewScoreChange(e.target.value)}
            placeholder="Score"
            className="h-7 w-28 font-mono text-xs"
          />
          <Button
            size="sm"
            disabled={isMutating || !newMember.trim() || !Number.isFinite(Number(newScore))}
            onClick={() => void onAdd()}
            className="h-7 gap-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            ZADD
          </Button>
        </div>
      )}

      <div className="overflow-hidden rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="w-28 px-3 py-2 font-medium">Score</th>
              <th className="px-3 py-2 font-medium">Member</th>
              {!isReadOnly && <th className="w-16 px-3 py-2 text-right font-medium">Remove</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border font-mono">
            {entries.length === 0 ? (
              <tr>
                <td
                  colSpan={isReadOnly ? 2 : 3}
                  className="px-3 py-6 text-center text-muted-foreground"
                >
                  Empty sorted set
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.member} className="hover:bg-accent/30">
                  <td className="px-3 py-2 text-muted-foreground">{entry.score}</td>
                  <td className="px-3 py-2 break-all text-foreground">{entry.member}</td>
                  {!isReadOnly && (
                    <td className="px-3 py-2 text-right">
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={isMutating}
                        onClick={() => void onRemove(entry.member)}
                        className="h-6 w-6 text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StreamViewer({ entries }: { entries: StreamEntry[] }) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Stream entries are read-only ({entries.length} loaded).
      </p>
      <div className="overflow-hidden rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="w-48 px-3 py-2 font-medium">Entry ID</th>
              <th className="px-3 py-2 font-medium">Fields (JSON)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border font-mono">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={2} className="px-3 py-6 text-center text-muted-foreground">
                  No stream entries
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.id} className="hover:bg-accent/30">
                  <td className="px-3 py-2 align-top font-medium text-foreground">{entry.id}</td>
                  <td className="px-3 py-2 align-top">
                    <pre className="whitespace-pre-wrap break-all text-muted-foreground">
                      {JSON.stringify(entry.fields, null, 2)}
                    </pre>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
