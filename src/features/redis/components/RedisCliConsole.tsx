import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlertTriangle, Check, Lock, Play, Terminal, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { COMMON_REDIS_COMMANDS, formatRedisRespValue } from "@/features/redis/redisRespFormatter";
import { executeRedisCommand } from "@/services/bridge/redis";

export interface RedisCliConsoleProps {
  dbId: string;
  dbIndex: number;
  onDbIndexChange?: (db: number) => void;
  isReadOnly?: boolean;
}

interface CliTranscriptEntry {
  id: string;
  dbIndex: number;
  command: string;
  output: string;
  durationMs: number;
  classification?: string;
  isError?: boolean;
}

interface PendingDestructiveConfirm {
  command: string;
  dbIndex: number;
  message: string;
}

const DB_INDICES = Array.from({ length: 16 }, (_, i) => i);

const QUICK_COMMANDS = [
  "PING",
  "DBSIZE",
  "INFO keyspace",
  "SCAN 0 COUNT 20",
  "SLOWLOG GET 10",
] as const;

function parseBridgeError(err: unknown): { code?: string; message: string } {
  if (err && typeof err === "object") {
    const record = err as { code?: unknown; message?: unknown };
    const code = typeof record.code === "string" ? record.code : undefined;
    const message =
      typeof record.message === "string" && record.message.trim().length > 0
        ? record.message
        : err instanceof Error
          ? err.message
          : "Command execution failed";
    return { code, message };
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return { message: err };
  }
  return { message: "Command execution failed" };
}

function isDestructiveConfirmationRequired(err: unknown): {
  required: boolean;
  message: string;
} {
  const { code, message } = parseBridgeError(err);
  const required =
    code === "DESTRUCTIVE_CONFIRMATION_REQUIRED" ||
    message.includes("DESTRUCTIVE_CONFIRMATION_REQUIRED");
  return { required, message };
}

export function RedisCliConsole({
  dbId,
  dbIndex,
  onDbIndexChange,
  isReadOnly = false,
}: RedisCliConsoleProps) {
  const [localDbIndex, setLocalDbIndex] = useState<number>(dbIndex);
  const [inputValue, setInputValue] = useState<string>("");
  const [transcript, setTranscript] = useState<CliTranscriptEntry[]>([]);
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [draftCommand, setDraftCommand] = useState<string>("");
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingDestructiveConfirm | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLocalDbIndex(dbIndex);
  }, [dbIndex]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcript, pendingConfirm]);

  const activeDb = onDbIndexChange ? dbIndex : localDbIndex;

  const handleDbChange = (nextDb: number) => {
    setLocalDbIndex(nextDb);
    onDbIndexChange?.(nextDb);
  };

  const suggestions = useMemo(() => {
    const trimmed = inputValue.trimStart();
    if (!trimmed || trimmed.includes(" ")) return [];
    const upper = trimmed.toUpperCase();
    return COMMON_REDIS_COMMANDS.filter(
      (item) => item.command.startsWith(upper) && item.command !== upper,
    ).slice(0, 6);
  }, [inputValue]);

  const runCommand = async (
    rawCommand: string,
    opts?: { dbOverride?: number; confirmDestructive?: boolean },
  ) => {
    const trimmed = rawCommand.trim();
    if (!trimmed || !dbId || isExecuting) return;

    const targetDb = opts?.dbOverride ?? activeDb;
    setIsExecuting(true);
    setPendingConfirm(null);

    if (!opts?.confirmDestructive) {
      setCommandHistory((prev) => {
        if (prev[prev.length - 1] === trimmed) return prev;
        return [...prev, trimmed];
      });
      setHistoryIndex(-1);
      setDraftCommand("");
      setInputValue("");
    }

    const startedAt = performance.now();
    try {
      const res = await executeRedisCommand({
        dbId,
        command: trimmed,
        db: targetDb,
        ...(opts?.confirmDestructive ? { confirmDestructive: true } : {}),
      });

      const entry: CliTranscriptEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        dbIndex: targetDb,
        command: res.command || trimmed,
        output: formatRedisRespValue(res.result),
        durationMs:
          typeof res.durationMs === "number"
            ? res.durationMs
            : Math.round(performance.now() - startedAt),
        classification: res.classification,
      };
      setTranscript((prev) => [...prev, entry]);
    } catch (err) {
      const confirmCheck = isDestructiveConfirmationRequired(err);
      if (confirmCheck.required && !opts?.confirmDestructive) {
        setPendingConfirm({
          command: trimmed,
          dbIndex: targetDb,
          message: confirmCheck.message,
        });
        return;
      }

      const { message } = parseBridgeError(err);
      const entry: CliTranscriptEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        dbIndex: targetDb,
        command: trimmed,
        output: `(error) ${message}`,
        durationMs: Math.round(performance.now() - startedAt),
        isError: true,
      };
      setTranscript((prev) => [...prev, entry]);
    } finally {
      setIsExecuting(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runCommand(inputValue);
      return;
    }

    if (e.key === "Tab" && suggestions.length > 0) {
      e.preventDefault();
      setInputValue(`${suggestions[0].command} `);
      return;
    }

    if (e.key === "ArrowUp") {
      if (commandHistory.length === 0) return;
      e.preventDefault();
      if (historyIndex === -1) {
        setDraftCommand(inputValue);
        const nextIdx = commandHistory.length - 1;
        setHistoryIndex(nextIdx);
        setInputValue(commandHistory[nextIdx]);
      } else if (historyIndex > 0) {
        const nextIdx = historyIndex - 1;
        setHistoryIndex(nextIdx);
        setInputValue(commandHistory[nextIdx]);
      }
      return;
    }

    if (e.key === "ArrowDown") {
      if (historyIndex === -1) return;
      e.preventDefault();
      if (historyIndex < commandHistory.length - 1) {
        const nextIdx = historyIndex + 1;
        setHistoryIndex(nextIdx);
        setInputValue(commandHistory[nextIdx]);
      } else {
        setHistoryIndex(-1);
        setInputValue(draftCommand);
      }
    }
  };

  const handleClearHistory = () => {
    setTranscript([]);
    setPendingConfirm(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Console Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <Terminal className="h-3.5 w-3.5 text-primary" />
            <span>Redis CLI</span>
          </div>

          <Select value={String(activeDb)} onValueChange={(v) => handleDbChange(Number(v))}>
            <SelectTrigger className="h-7 w-[90px] font-mono text-xs">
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

          {isReadOnly && (
            <Badge
              variant="outline"
              className="gap-1 border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-600 dark:text-amber-400"
            >
              <Lock className="h-3 w-3" />
              Read-Only Mode — mutating commands are blocked
            </Badge>
          )}
        </div>

        <Button
          variant="ghost"
          size="sm"
          onClick={handleClearHistory}
          disabled={transcript.length === 0 && !pendingConfirm}
          className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Clear History
        </Button>
      </div>

      {/* Quick-command chips */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/20 px-4 py-2">
        <span className="mr-1 text-[11px] font-medium text-muted-foreground">Quick:</span>
        {QUICK_COMMANDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            disabled={isExecuting}
            onClick={() => void runCommand(cmd)}
            className="rounded border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 disabled:opacity-50"
          >
            {cmd}
          </button>
        ))}
      </div>

      {/* Scrollable Terminal Transcript */}
      <div
        className="min-h-0 flex-1 overflow-y-auto bg-zinc-950/90 p-4 font-mono text-xs text-zinc-100"
        onClick={() => inputRef.current?.focus()}
      >
        {transcript.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-zinc-500">
            <Terminal className="h-6 w-6 opacity-60" />
            <p className="text-xs">
              Type a Redis command below (e.g. <span className="text-zinc-300">PING</span>,{" "}
              <span className="text-zinc-300">GET mykey</span>,{" "}
              <span className="text-zinc-300">SCAN 0 COUNT 20</span>) or click a quick chip.
            </p>
            <p className="text-[11px] text-zinc-600">
              Use ↑ / ↓ for history navigation and Tab for command autocomplete.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {transcript.map((entry) => (
              <div key={entry.id} className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-emerald-400">db{entry.dbIndex}&gt;</span>
                    <span className="font-semibold text-zinc-100">{entry.command}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-zinc-500">
                    {entry.classification && (
                      <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 uppercase">
                        {entry.classification}
                      </span>
                    )}
                    <span className="tabular-nums">{entry.durationMs}ms</span>
                  </div>
                </div>
                <pre
                  className={`whitespace-pre-wrap break-words pl-4 leading-relaxed ${
                    entry.isError ? "text-rose-400" : "text-zinc-300"
                  }`}
                >
                  {entry.output}
                </pre>
              </div>
            ))}
            <div ref={transcriptEndRef} />
          </div>
        )}
      </div>

      {/* Destructive Command Confirmation Prompt */}
      {pendingConfirm && (
        <div className="border-t border-amber-500/40 bg-amber-500/10 px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <div className="min-w-0 text-xs">
                <p className="font-medium text-foreground">
                  Destructive command confirmation required for{" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                    db{pendingConfirm.dbIndex}&gt; {pendingConfirm.command}
                  </code>
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{pendingConfirm.message}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPendingConfirm(null)}
                disabled={isExecuting}
                className="h-7 gap-1 text-xs"
              >
                <X className="h-3.5 w-3.5" />
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() =>
                  void runCommand(pendingConfirm.command, {
                    dbOverride: pendingConfirm.dbIndex,
                    confirmDestructive: true,
                  })
                }
                disabled={isExecuting}
                className="h-7 gap-1 text-xs"
              >
                <Check className="h-3.5 w-3.5" />
                Confirm &amp; Run
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Autocomplete Suggestions + Command Input Bar */}
      <div className="border-t border-border bg-card px-4 py-2.5">
        {suggestions.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {suggestions.map((item) => (
              <button
                key={item.command}
                type="button"
                onClick={() => {
                  setInputValue(`${item.command} `);
                  inputRef.current?.focus();
                }}
                title={`${item.syntax} — ${item.description}`}
                className="flex items-center gap-1.5 rounded border border-border bg-muted/40 px-2 py-0.5 text-[11px] transition-colors hover:border-primary/50 hover:bg-primary/10"
              >
                <span className="font-mono font-medium text-foreground">{item.command}</span>
                <span className="hidden text-muted-foreground sm:inline">{item.syntax}</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <span className="shrink-0 font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
            db{activeDb}&gt;
          </span>
          <Input
            ref={inputRef}
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
              if (historyIndex !== -1) {
                setHistoryIndex(-1);
              }
            }}
            onKeyDown={handleKeyDown}
            placeholder="Enter Redis command (e.g. GET user:1, HGETALL session:abc, INFO)"
            disabled={isExecuting}
            autoComplete="off"
            spellCheck={false}
            className="h-8 flex-1 font-mono text-xs"
          />
          <Button
            size="sm"
            onClick={() => void runCommand(inputValue)}
            disabled={isExecuting || !inputValue.trim()}
            className="h-8 gap-1.5 px-3 text-xs"
          >
            <Play className="h-3.5 w-3.5" />
            {isExecuting ? "Running…" : "Run"}
          </Button>
        </div>
      </div>
    </div>
  );
}
