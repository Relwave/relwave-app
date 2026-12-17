import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { RedisKeyType } from "@/services/bridge/redis";

export type CreatableRedisType = "string" | "hash" | "list" | "set" | "zset";

export interface NewRedisKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dbIndex: number;
  isSubmitting: boolean;
  onCreateKey: (params: {
    key: string;
    type: RedisKeyType;
    value: unknown;
    ttl?: number;
    createOnly?: boolean;
  }) => Promise<void>;
}

export function NewRedisKeyDialog({
  open,
  onOpenChange,
  dbIndex,
  isSubmitting,
  onCreateKey,
}: NewRedisKeyDialogProps) {
  const [keyName, setKeyName] = useState("");
  const [keyType, setKeyType] = useState<CreatableRedisType>("string");
  const [ttlStr, setTtlStr] = useState("");
  const [stringVal, setStringVal] = useState("");
  const [fieldVal, setFieldVal] = useState("");
  const [entryVal, setEntryVal] = useState("");
  const [scoreStr, setScoreStr] = useState("0");
  const [error, setError] = useState<string | null>(null);

  const resetForm = () => {
    setKeyName("");
    setKeyType("string");
    setTtlStr("");
    setStringVal("");
    setFieldVal("");
    setEntryVal("");
    setScoreStr("0");
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedKey = keyName.trim();
    if (!trimmedKey) {
      setError("Key name is required.");
      return;
    }

    let ttl: number | undefined;
    if (ttlStr.trim()) {
      const parsedTtl = Number(ttlStr.trim());
      if (!Number.isFinite(parsedTtl) || parsedTtl < 1) {
        setError("TTL must be a positive number of seconds.");
        return;
      }
      ttl = Math.floor(parsedTtl);
    }

    let value: unknown;
    if (keyType === "string") {
      value = stringVal;
    } else if (keyType === "hash") {
      if (!fieldVal.trim()) {
        setError("Initial hash field is required.");
        return;
      }
      value = { [fieldVal.trim()]: entryVal };
    } else if (keyType === "list" || keyType === "set") {
      if (!entryVal.trim()) {
        setError("Initial member/item is required.");
        return;
      }
      value = [entryVal.trim()];
    } else if (keyType === "zset") {
      const parsedScore = Number(scoreStr);
      if (!entryVal.trim() || !Number.isFinite(parsedScore)) {
        setError("Valid member and numeric score are required.");
        return;
      }
      value = [{ member: entryVal.trim(), score: parsedScore }];
    }

    setError(null);
    try {
      await onCreateKey({ key: trimmedKey, type: keyType, value, ttl, createOnly: true });
      resetForm();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create key");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetForm();
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Redis Key (db{dbIndex})</DialogTitle>
          <DialogDescription>
            Create a new key in logical database <span className="font-mono">db{dbIndex}</span>.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="redis-new-key-name">Key Name</Label>
            <Input
              id="redis-new-key-name"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="e.g. user:profile:1001"
              className="font-mono text-xs"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="redis-new-key-type">Type</Label>
              <Select value={keyType} onValueChange={(v) => setKeyType(v as CreatableRedisType)}>
                <SelectTrigger id="redis-new-key-type" className="w-full font-mono text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="string" className="font-mono text-xs">
                    string
                  </SelectItem>
                  <SelectItem value="hash" className="font-mono text-xs">
                    hash
                  </SelectItem>
                  <SelectItem value="list" className="font-mono text-xs">
                    list
                  </SelectItem>
                  <SelectItem value="set" className="font-mono text-xs">
                    set
                  </SelectItem>
                  <SelectItem value="zset" className="font-mono text-xs">
                    zset
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="redis-new-key-ttl">TTL (seconds, optional)</Label>
              <Input
                id="redis-new-key-ttl"
                type="number"
                min={1}
                value={ttlStr}
                onChange={(e) => setTtlStr(e.target.value)}
                placeholder="No expiry"
                className="font-mono text-xs"
              />
            </div>
          </div>

          {keyType === "string" && (
            <div className="space-y-1.5">
              <Label htmlFor="redis-new-key-string">Value</Label>
              <Textarea
                id="redis-new-key-string"
                value={stringVal}
                onChange={(e) => setStringVal(e.target.value)}
                placeholder="String or JSON value"
                rows={4}
                className="font-mono text-xs"
              />
            </div>
          )}

          {keyType === "hash" && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="redis-new-hash-field">Initial Field</Label>
                <Input
                  id="redis-new-hash-field"
                  value={fieldVal}
                  onChange={(e) => setFieldVal(e.target.value)}
                  placeholder="field"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="redis-new-hash-value">Initial Value</Label>
                <Input
                  id="redis-new-hash-value"
                  value={entryVal}
                  onChange={(e) => setEntryVal(e.target.value)}
                  placeholder="value"
                  className="font-mono text-xs"
                />
              </div>
            </div>
          )}

          {(keyType === "list" || keyType === "set") && (
            <div className="space-y-1.5">
              <Label htmlFor="redis-new-entry-val">
                {keyType === "list" ? "Initial Item" : "Initial Member"}
              </Label>
              <Input
                id="redis-new-entry-val"
                value={entryVal}
                onChange={(e) => setEntryVal(e.target.value)}
                placeholder={keyType === "list" ? "item" : "member"}
                className="font-mono text-xs"
              />
            </div>
          )}

          {keyType === "zset" && (
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="redis-new-zset-member">Initial Member</Label>
                <Input
                  id="redis-new-zset-member"
                  value={entryVal}
                  onChange={(e) => setEntryVal(e.target.value)}
                  placeholder="member"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="redis-new-zset-score">Score</Label>
                <Input
                  id="redis-new-zset-score"
                  type="number"
                  step="any"
                  value={scoreStr}
                  onChange={(e) => setScoreStr(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
            </div>
          )}

          {error && <p className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Creating…" : "Create Key"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
