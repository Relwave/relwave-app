import { useCallback, useEffect, useState } from "react";
import { MonitoringSnapshot } from "@/features/database/types";
import { databaseService } from "@/services/bridge/database";
import { notifyUser } from "@/services/notifications";

type StreamState = "idle" | "connecting" | "open" | "closed" | "error";

export type ThroughputPoint = {
  time: string;
  qps: number;
  connections: number;
};

export const IDLE_DISCONNECT_MS = 5 * 60 * 1000;

const MAX_HISTORY_POINTS = 30;

interface StreamEntry {
  label: string;
  snapshot: MonitoringSnapshot | null;
  history: ThroughputPoint[];
  error: string | null;
  state: StreamState;
  socket: WebSocket | null;
  notifiedSocket: WebSocket | null;
  connecting: boolean;
  disposed: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  subscribers: Set<() => void>;
}

interface StreamViewState {
  snapshot: MonitoringSnapshot | null;
  history: ThroughputPoint[];
  error: string | null;
  state: StreamState;
}

const IDLE_VIEW_STATE: StreamViewState = {
  snapshot: null,
  history: [],
  error: null,
  state: "idle",
};

const streamEntries = new Map<string, StreamEntry>();

function notifySubscribers(entry: StreamEntry) {
  for (const listener of entry.subscribers) {
    listener();
  }
}

function getOrCreateEntry(dbId: string, databaseName?: string): StreamEntry {
  const existing = streamEntries.get(dbId);
  if (existing) {
    if (databaseName) {
      existing.label = databaseName;
    }
    return existing;
  }

  const created: StreamEntry = {
    label: databaseName || dbId,
    snapshot: null,
    history: [],
    error: null,
    state: "idle",
    socket: null,
    notifiedSocket: null,
    connecting: false,
    disposed: false,
    idleTimer: null,
    subscribers: new Set(),
  };
  streamEntries.set(dbId, created);
  return created;
}

function applySnapshot(entry: StreamEntry, nextSnapshot: MonitoringSnapshot) {
  const nextTs = nextSnapshot?.sampledAt ? Date.parse(nextSnapshot.sampledAt) : NaN;
  const currTs = entry.snapshot?.sampledAt ? Date.parse(entry.snapshot.sampledAt) : NaN;
  if (!Number.isNaN(currTs) && (Number.isNaN(nextTs) || nextTs < currTs)) {
    return;
  }

  entry.snapshot = nextSnapshot;
  entry.error = null;

  if (nextSnapshot.sampledAt) {
    const time = new Date(nextSnapshot.sampledAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const nextPoint: ThroughputPoint = {
      time,
      qps: nextSnapshot.throughput.qps,
      connections: nextSnapshot.connections.active,
    };

    const last = entry.history[entry.history.length - 1];
    if (!last || last.time !== nextPoint.time) {
      entry.history = [...entry.history.slice(-(MAX_HISTORY_POINTS - 1)), nextPoint];
    }
  }

  notifySubscribers(entry);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function connectEntry(dbId: string, entry: StreamEntry) {
  if (
    entry.connecting ||
    (entry.socket &&
      entry.socket.readyState !== WebSocket.CLOSING &&
      entry.socket.readyState !== WebSocket.CLOSED)
  ) {
    return;
  }

  entry.connecting = true;
  entry.state = "connecting";
  entry.error = null;
  notifySubscribers(entry);

  databaseService
    .getMonitoringWebSocketInfo()
    .then(({ url, intervalMs }) => {
      entry.connecting = false;
      if (entry.disposed) return;

      const wsUrl = new URL(url);
      wsUrl.searchParams.set("dbId", dbId);
      wsUrl.searchParams.set("intervalMs", String(intervalMs));

      const socket = new WebSocket(wsUrl.toString());
      entry.socket = socket;

      socket.onopen = () => {
        if (entry.disposed || entry.socket !== socket) return;
        const shouldNotify = entry.state !== "open" && entry.notifiedSocket !== socket;
        entry.state = "open";
        if (shouldNotify) {
          entry.notifiedSocket = socket;
          void notifyUser(
            "Monitoring Connected",
            `Live WebSocket stream established for ${entry.label}.`,
          );
        }
        notifySubscribers(entry);
      };

      socket.onmessage = (event) => {
        if (entry.disposed || entry.socket !== socket) return;

        try {
          const message: unknown = JSON.parse(String(event.data));
          if (!isRecord(message)) return;

          if (message.type === "snapshot" && isRecord(message.data)) {
            applySnapshot(entry, message.data as unknown as MonitoringSnapshot);
          } else if (message.type === "error" || message.type === "unsupported") {
            entry.error =
              typeof message.message === "string" && message.message
                ? message.message
                : "Monitoring stream error";
            notifySubscribers(entry);
          }
        } catch (parseError: unknown) {
          entry.error =
            parseError instanceof Error ? parseError.message : "Invalid monitoring stream payload";
          notifySubscribers(entry);
        }
      };

      socket.onerror = () => {
        if (entry.disposed || entry.socket !== socket) return;
        entry.state = "error";
        entry.error = "Monitoring WebSocket connection failed";
        notifySubscribers(entry);
      };

      socket.onclose = () => {
        if (entry.disposed || entry.socket !== socket) return;
        entry.socket = null;
        entry.state = entry.state === "error" ? "error" : "closed";
        notifySubscribers(entry);
      };
    })
    .catch((wsError: unknown) => {
      entry.connecting = false;
      if (entry.disposed) return;
      entry.state = "error";
      entry.error =
        wsError instanceof Error ? wsError.message : "Failed to open monitoring WebSocket";
      notifySubscribers(entry);
    });
}

/**
 * Subscribes to a cached monitoring WebSocket stream for `dbId`, keeping the
 * socket and recent throughput history alive for `IDLE_DISCONNECT_MS` after
 * all subscribers unmount.
 */
export function useMonitoringStream(
  dbId: string | undefined,
  enabled: boolean,
  databaseName?: string,
) {
  const [viewState, setViewState] = useState<StreamViewState>(IDLE_VIEW_STATE);

  useEffect(() => {
    if (!dbId || !databaseName) return;
    const entry = streamEntries.get(dbId);
    if (entry) {
      entry.label = databaseName;
    }
  }, [dbId, databaseName]);

  const refreshOnce = useCallback(async () => {
    if (!dbId || !enabled) return;
    const nextSnapshot = await databaseService.getMonitoringSnapshot(dbId);
    const entry = streamEntries.get(dbId);
    if (entry && !entry.disposed) {
      applySnapshot(entry, nextSnapshot);
    }
  }, [dbId, enabled]);

  useEffect(() => {
    if (!dbId || !enabled) {
      setViewState(IDLE_VIEW_STATE);
      return;
    }

    const entry = getOrCreateEntry(dbId, databaseName);
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }

    const sync = () => {
      setViewState({
        snapshot: entry.snapshot,
        history: entry.history,
        error: entry.error,
        state: entry.state,
      });
    };

    entry.subscribers.add(sync);
    sync();

    if (
      !entry.connecting &&
      (!entry.socket ||
        entry.socket.readyState === WebSocket.CLOSING ||
        entry.socket.readyState === WebSocket.CLOSED)
    ) {
      connectEntry(dbId, entry);
    }

    return () => {
      entry.subscribers.delete(sync);
      if (entry.subscribers.size === 0) {
        if (entry.idleTimer !== null) {
          clearTimeout(entry.idleTimer);
        }
        entry.idleTimer = setTimeout(() => {
          entry.idleTimer = null;
          if (entry.subscribers.size > 0) return;
          const wasOpen = entry.socket?.readyState === WebSocket.OPEN || entry.state === "open";
          entry.disposed = true;
          entry.connecting = false;
          entry.socket?.close();
          entry.socket = null;
          if (streamEntries.get(dbId) === entry) {
            streamEntries.delete(dbId);
          }
          if (wasOpen) {
            void notifyUser(
              "Monitoring Disconnected",
              `Closed idle WebSocket stream for ${entry.label} after 5 minutes of inactivity.`,
            );
          }
        }, IDLE_DISCONNECT_MS);
      }
    };
  }, [dbId, enabled]);

  const effectiveState = dbId && enabled ? viewState : IDLE_VIEW_STATE;

  return {
    snapshot: effectiveState.snapshot,
    history: effectiveState.history,
    error: effectiveState.error,
    state: effectiveState.state,
    isConnecting: effectiveState.state === "connecting",
    isStreaming: effectiveState.state === "open",
    refreshOnce,
  };
}
