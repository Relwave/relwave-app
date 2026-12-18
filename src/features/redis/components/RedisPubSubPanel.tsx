import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Lock,
  Pause,
  Play,
  Radio,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  appendPubSubMessage,
  filterPubSubMessages,
  formatPubSubPayload,
  formatPubSubTimestamp,
  parsePubSubTargets,
} from "@/features/redis/redisTelemetryUtils";
import {
  onRedisPubSubEnded,
  onRedisPubSubMessage,
  publishRedisPubSub,
  subscribeRedisPubSub,
  unsubscribeRedisPubSub,
  type RedisPubSubMessage,
} from "@/services/bridge/redis";

export interface RedisPubSubPanelProps {
  dbId: string;
  isReadOnly?: boolean;
}

interface FeedMessageItem extends RedisPubSubMessage {
  uid: string;
}

export function RedisPubSubPanel({ dbId, isReadOnly = false }: RedisPubSubPanelProps) {
  const [targetType, setTargetType] = useState<"channel" | "pattern">("channel");
  const [targetInput, setTargetInput] = useState<string>("");
  const [subscriptionId, setSubscriptionId] = useState<string | null>(null);
  const [subscribedChannels, setSubscribedChannels] = useState<string[]>([]);
  const [subscribedPatterns, setSubscribedPatterns] = useState<string[]>([]);
  const [isSubscribing, setIsSubscribing] = useState<boolean>(false);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);

  const [messages, setMessages] = useState<FeedMessageItem[]>([]);
  const [channelFilter, setChannelFilter] = useState<string>("");
  const [prettyJson, setPrettyJson] = useState<boolean>(true);
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const [publishChannel, setPublishChannel] = useState<string>("");
  const [publishPayload, setPublishPayload] = useState<string>("");
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [lastPublishInfo, setLastPublishInfo] = useState<{
    channel: string;
    receivers: number;
  } | null>(null);

  const subscriptionIdRef = useRef<string | null>(null);
  const mutatingRef = useRef<boolean>(false);
  const generationRef = useRef<number>(0);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const msgCounterRef = useRef<number>(0);

  useEffect(() => {
    subscriptionIdRef.current = subscriptionId;
  }, [subscriptionId]);

  // Clean unmount / dbId-change teardown
  useEffect(() => {
    generationRef.current += 1;
    mutatingRef.current = false;
    setIsSubscribing(false);
    setSubscriptionError(null);
    setSubscriptionId(null);
    subscriptionIdRef.current = null;
    setSubscribedChannels([]);
    setSubscribedPatterns([]);
    setMessages([]);
    setExpandedIds({});
    setLastPublishInfo(null);

    return () => {
      generationRef.current += 1;
      const activeId = subscriptionIdRef.current;
      if (activeId) {
        subscriptionIdRef.current = null;
        void unsubscribeRedisPubSub(activeId).catch(() => {});
      }
    };
  }, [dbId]);

  // Subscribe to incoming Pub/Sub notifications
  useEffect(() => {
    const unsubscribe = onRedisPubSubMessage((msg) => {
      if (msg.dbId !== dbId) return;
      if (subscriptionIdRef.current && msg.subscriptionId !== subscriptionIdRef.current) {
        return;
      }
      msgCounterRef.current += 1;
      const item: FeedMessageItem = {
        ...msg,
        uid: `${msg.timestamp}-${msgCounterRef.current}`,
      };
      setMessages((prev) => appendPubSubMessage(prev, item) as FeedMessageItem[]);
    });

    return unsubscribe;
  }, [dbId]);

  // Handle unexpected server-side subscription termination
  useEffect(() => {
    return onRedisPubSubEnded((event) => {
      if (event.dbId && event.dbId !== dbId) return;
      if (!subscriptionIdRef.current || event.subscriptionId !== subscriptionIdRef.current) {
        return;
      }
      subscriptionIdRef.current = null;
      setSubscriptionId(null);
      setSubscribedChannels([]);
      setSubscribedPatterns([]);
      const reason = event.error || event.message || event.reason || "Pub/Sub subscription ended";
      setSubscriptionError(reason);
      toast.error(reason);
    });
  }, [dbId]);

  useEffect(() => {
    if (autoScroll && feedEndRef.current) {
      feedEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, autoScroll]);

  const filteredMessages = useMemo(
    () => filterPubSubMessages(messages, channelFilter) as FeedMessageItem[],
    [messages, channelFilter],
  );

  const handleSubscribe = useCallback(async () => {
    if (mutatingRef.current) return;
    const targets = parsePubSubTargets(targetInput);
    if (targets.length === 0) return;

    const requestedChannels =
      targetType === "channel"
        ? Array.from(new Set([...subscribedChannels, ...targets]))
        : subscribedChannels;
    const requestedPatterns =
      targetType === "pattern"
        ? Array.from(new Set([...subscribedPatterns, ...targets]))
        : subscribedPatterns;

    const gen = generationRef.current;
    mutatingRef.current = true;
    setIsSubscribing(true);
    setSubscriptionError(null);
    try {
      // Tear down previous subscription and clear active state before creating replacement
      if (subscriptionIdRef.current) {
        const unsubRes = await unsubscribeRedisPubSub(subscriptionIdRef.current);
        if (gen !== generationRef.current) return;
        if (!unsubRes.ok || unsubRes.closed === false) {
          throw new Error("Failed to close existing Pub/Sub subscription");
        }
        subscriptionIdRef.current = null;
        setSubscriptionId(null);
        setSubscribedChannels([]);
        setSubscribedPatterns([]);
      }

      const res = await subscribeRedisPubSub(
        dbId,
        requestedChannels.length > 0 ? requestedChannels : undefined,
        requestedPatterns.length > 0 ? requestedPatterns : undefined,
      );
      if (gen !== generationRef.current) {
        if (res.subscriptionId) {
          void unsubscribeRedisPubSub(res.subscriptionId).catch(() => {});
        }
        return;
      }

      subscriptionIdRef.current = res.subscriptionId;
      setSubscriptionId(res.subscriptionId);
      setSubscribedChannels(res.channels ?? requestedChannels);
      setSubscribedPatterns(res.patterns ?? requestedPatterns);
      setSubscriptionError(null);
      setTargetInput("");
      toast.success(
        `Subscribed to ${targets.length} ${targetType}${targets.length === 1 ? "" : "s"}`,
      );
    } catch (err) {
      if (gen === generationRef.current) {
        const message = err instanceof Error ? err.message : "Failed to subscribe to Pub/Sub";
        setSubscriptionError(message);
        toast.error(message);
      }
    } finally {
      mutatingRef.current = false;
      if (gen === generationRef.current) {
        setIsSubscribing(false);
      }
    }
  }, [dbId, subscribedChannels, subscribedPatterns, targetInput, targetType]);

  const handleUnsubscribeTarget = useCallback(
    async (kind: "channel" | "pattern", target: string) => {
      if (mutatingRef.current) return;
      const activeId = subscriptionIdRef.current;
      if (!activeId) return;

      const remainingChannels =
        kind === "channel" ? subscribedChannels.filter((c) => c !== target) : subscribedChannels;
      const remainingPatterns =
        kind === "pattern" ? subscribedPatterns.filter((p) => p !== target) : subscribedPatterns;

      const gen = generationRef.current;
      mutatingRef.current = true;
      setIsSubscribing(true);
      setSubscriptionError(null);
      try {
        if (remainingChannels.length === 0 && remainingPatterns.length === 0) {
          const res = await unsubscribeRedisPubSub(activeId);
          if (gen !== generationRef.current) return;
          if (res.closed !== false) {
            subscriptionIdRef.current = null;
            setSubscriptionId(null);
            setSubscribedChannels([]);
            setSubscribedPatterns([]);
          } else {
            setSubscribedChannels(res.channels ?? res.remainingChannels ?? []);
            setSubscribedPatterns(res.patterns ?? res.remainingPatterns ?? []);
          }
        } else {
          const res = await unsubscribeRedisPubSub(
            activeId,
            kind === "channel" ? [target] : undefined,
            kind === "pattern" ? [target] : undefined,
          );
          if (gen !== generationRef.current) return;
          if (res.closed) {
            subscriptionIdRef.current = null;
            setSubscriptionId(null);
            setSubscribedChannels([]);
            setSubscribedPatterns([]);
          } else {
            setSubscribedChannels(res.channels ?? res.remainingChannels ?? remainingChannels);
            setSubscribedPatterns(res.patterns ?? res.remainingPatterns ?? remainingPatterns);
          }
        }
      } catch (err) {
        if (gen === generationRef.current) {
          toast.error(err instanceof Error ? err.message : "Failed to unsubscribe");
        }
      } finally {
        mutatingRef.current = false;
        if (gen === generationRef.current) {
          setIsSubscribing(false);
        }
      }
    },
    [subscribedChannels, subscribedPatterns],
  );

  const handleUnsubscribeAll = useCallback(async () => {
    if (mutatingRef.current) return;
    const activeId = subscriptionIdRef.current;
    if (!activeId) return;

    const gen = generationRef.current;
    mutatingRef.current = true;
    setIsSubscribing(true);
    try {
      await unsubscribeRedisPubSub(activeId);
      if (gen !== generationRef.current) return;
      subscriptionIdRef.current = null;
      setSubscriptionId(null);
      setSubscribedChannels([]);
      setSubscribedPatterns([]);
      toast.success("Unsubscribed from all channels");
    } catch (err) {
      if (gen === generationRef.current) {
        toast.error(err instanceof Error ? err.message : "Failed to unsubscribe");
      }
    } finally {
      mutatingRef.current = false;
      if (gen === generationRef.current) {
        setIsSubscribing(false);
      }
    }
  }, []);

  const handlePublish = useCallback(async () => {
    if (isReadOnly) return;
    const channel = publishChannel.trim();
    if (!channel) return;

    setIsPublishing(true);
    try {
      const res = await publishRedisPubSub(dbId, channel, publishPayload);
      setLastPublishInfo({ channel, receivers: res.receivers });
      setPublishPayload("");
      toast.success(
        `Published to ${channel} (${res.receivers} receiver${res.receivers === 1 ? "" : "s"})`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to publish message");
    } finally {
      setIsPublishing(false);
    }
  }, [dbId, isReadOnly, publishChannel, publishPayload]);

  const toggleExpanded = (uid: string) => {
    setExpandedIds((prev) => ({ ...prev, [uid]: !prev[uid] }));
  };

  const hasActiveSubscriptions = subscribedChannels.length > 0 || subscribedPatterns.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Subscription Toolbar */}
      <div className="flex flex-col gap-2.5 border-b border-border px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            <button
              type="button"
              onClick={() => setTargetType("channel")}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                targetType === "channel"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Channel
            </button>
            <button
              type="button"
              onClick={() => setTargetType("pattern")}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                targetType === "pattern"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Pattern (PSUBSCRIBE)
            </button>
          </div>

          <Input
            value={targetInput}
            onChange={(e) => setTargetInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSubscribe();
              }
            }}
            placeholder={
              targetType === "pattern"
                ? "Pattern(s), e.g. events:* notifications:*"
                : "Channel(s), e.g. orders, chat:general"
            }
            aria-label={targetType === "pattern" ? "Pub/Sub pattern" : "Pub/Sub channel"}
            className="h-8 min-w-[240px] flex-1 font-mono text-xs"
          />

          <Button
            size="sm"
            onClick={() => void handleSubscribe()}
            disabled={isSubscribing || !targetInput.trim()}
            className="h-8 gap-1.5 text-xs"
          >
            <Radio className="h-3.5 w-3.5" />
            Subscribe
          </Button>

          {hasActiveSubscriptions && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleUnsubscribeAll()}
              disabled={isSubscribing}
              className="h-8 text-xs"
            >
              Unsubscribe All
            </Button>
          )}
        </div>

        {/* Active subscriptions */}
        {hasActiveSubscriptions && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">Active:</span>
            {subscribedChannels.map((ch) => (
              <Badge
                key={`ch-${ch}`}
                variant="secondary"
                className="gap-1 pr-1 font-mono text-[11px]"
              >
                <span>{ch}</span>
                <button
                  type="button"
                  disabled={isSubscribing}
                  onClick={() => void handleUnsubscribeTarget("channel", ch)}
                  aria-label={`Unsubscribe from channel ${ch}`}
                  className="rounded-sm p-0.5 hover:bg-muted-foreground/20 disabled:pointer-events-none disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
            {subscribedPatterns.map((pat) => (
              <Badge
                key={`pat-${pat}`}
                variant="outline"
                className="gap-1 border-primary/40 pr-1 font-mono text-[11px] text-primary"
              >
                <span>pattern:{pat}</span>
                <button
                  type="button"
                  disabled={isSubscribing}
                  onClick={() => void handleUnsubscribeTarget("pattern", pat)}
                  aria-label={`Unsubscribe from pattern ${pat}`}
                  className="rounded-sm p-0.5 hover:bg-primary/15 disabled:pointer-events-none disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}

        {subscriptionError && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
          >
            <span>{subscriptionError}</span>
            <button
              type="button"
              onClick={() => setSubscriptionError(null)}
              aria-label="Dismiss subscription status"
              className="rounded-sm p-0.5 hover:bg-destructive/15"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {/* Stream Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-5 py-2">
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              placeholder="Filter channel or payload…"
              aria-label="Filter Pub/Sub messages"
              className="h-7 w-60 pl-8 text-xs"
            />
          </div>
          <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
            {filteredMessages.length}
            {channelFilter.trim() ? ` / ${messages.length}` : ""} msgs
          </Badge>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={prettyJson ? "secondary" : "ghost"}
            aria-pressed={prettyJson}
            onClick={() => setPrettyJson((prev) => !prev)}
            className={`h-7 gap-1.5 text-xs ${
              prettyJson ? "border border-primary/40 bg-primary/10 text-primary" : ""
            }`}
          >
            <Braces className="h-3.5 w-3.5" />
            Pretty JSON
          </Button>
          <Button
            size="sm"
            variant={autoScroll ? "secondary" : "ghost"}
            onClick={() => setAutoScroll((prev) => !prev)}
            className="h-7 gap-1.5 text-xs"
          >
            {autoScroll ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {autoScroll ? "Pause Scroll" : "Resume Scroll"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setMessages([]);
              setExpandedIds({});
            }}
            disabled={messages.length === 0}
            className="h-7 gap-1.5 text-xs"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </Button>
        </div>
      </div>

      {/* Live Message Feed */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        {filteredMessages.length === 0 ? (
          <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-1.5 text-center text-muted-foreground">
            <Radio className="h-6 w-6 opacity-40" />
            <p className="text-xs font-medium">
              {hasActiveSubscriptions
                ? "Listening for Pub/Sub messages…"
                : "Subscribe to a channel or pattern to inspect live messages."}
            </p>
            <p className="text-[11px] opacity-80">
              Supports exact channels and glob patterns like{" "}
              <code className="font-mono">events:*</code>
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredMessages.map((msg) => {
              const formatted = formatPubSubPayload(msg.message, prettyJson);
              const isMultiline =
                formatted.text.split("\n").length > 10 || formatted.text.length > 500;
              const isExpanded = Boolean(expandedIds[msg.uid]);

              return (
                <div
                  key={msg.uid}
                  className="rounded-md border border-border bg-card px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {formatPubSubTimestamp(msg.timestamp)}
                      </span>
                      <Badge variant="secondary" className="font-mono text-[11px]">
                        {msg.channel}
                      </Badge>
                      {msg.pattern && (
                        <Badge
                          variant="outline"
                          className="border-primary/40 font-mono text-[11px] text-primary"
                        >
                          pattern: {msg.pattern}
                        </Badge>
                      )}
                      {formatted.isJson && (
                        <Badge variant="outline" className="text-[10px] text-muted-foreground">
                          JSON
                        </Badge>
                      )}
                    </div>

                    {isMultiline && (
                      <button
                        type="button"
                        onClick={() => toggleExpanded(msg.uid)}
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        {isExpanded ? (
                          <>
                            <ChevronDown className="h-3.5 w-3.5" /> Collapse
                          </>
                        ) : (
                          <>
                            <ChevronRight className="h-3.5 w-3.5" /> Expand
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <pre
                    className={`mt-1.5 font-mono text-[11px] break-all whitespace-pre-wrap text-foreground ${
                      isMultiline && !isExpanded ? "line-clamp-8" : ""
                    }`}
                  >
                    {formatted.text}
                  </pre>
                </div>
              );
            })}
            <div ref={feedEndRef} />
          </div>
        )}
      </div>

      {/* Publish Form */}
      <div className="border-t border-border bg-card/60 px-5 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-foreground">Publish Message</span>
            {isReadOnly && (
              <Badge variant="outline" className="gap-1 text-[11px] text-amber-500">
                <Lock className="h-3 w-3" />
                Disabled in Read-Only mode
              </Badge>
            )}
          </div>
          {lastPublishInfo && (
            <span className="text-[11px] text-muted-foreground">
              Last sent to <code className="font-mono">{lastPublishInfo.channel}</code>:{" "}
              <strong className="font-mono text-foreground">{lastPublishInfo.receivers}</strong>{" "}
              receiver{lastPublishInfo.receivers === 1 ? "" : "s"}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <Input
            value={publishChannel}
            onChange={(e) => setPublishChannel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handlePublish();
              }
            }}
            placeholder="Channel name"
            aria-label="Publish channel"
            disabled={isReadOnly || isPublishing}
            className="h-8 font-mono text-xs sm:w-56"
          />
          <Textarea
            value={publishPayload}
            onChange={(e) => setPublishPayload(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handlePublish();
              }
            }}
            placeholder='Payload (e.g. {"event":"order.created"})'
            aria-label="Publish payload"
            disabled={isReadOnly || isPublishing}
            rows={2}
            className="min-h-[32px] flex-1 resize-y font-mono text-xs"
          />
          <Button
            size="sm"
            onClick={() => void handlePublish()}
            disabled={isReadOnly || isPublishing || !publishChannel.trim()}
            className="h-8 gap-1.5 text-xs sm:self-end"
          >
            <Send className="h-3.5 w-3.5" />
            Publish
          </Button>
        </div>
      </div>
    </div>
  );
}
