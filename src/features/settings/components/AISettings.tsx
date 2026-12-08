import { useState, useEffect, useMemo, useCallback, memo } from "react";
import {
  Bot,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  AlertCircle,
  AlertTriangle,
  Loader2,
  ChevronDown,
  Zap,
  Scale,
  Brain,
  ExternalLink,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  AIProviderName,
  type AISettings as AISettingsData,
  loadAISettings,
  saveAISettings,
  getCachedAISettings,
  aiService,
} from "@/services/bridge/ai";

// ── Model catalog ─────────────────────────────────────────────────────────

type ModelTier = "fast" | "balanced" | "powerful";

interface ModelOption {
  value: string;
  label: string;
  tier: ModelTier;
}

const MODEL_OPTIONS: Partial<Record<AIProviderName, ModelOption[]>> = {
  anthropic: [
    { value: "claude-3-5-haiku-20241022", label: "Haiku 3.5", tier: "fast" },
    { value: "claude-3-5-sonnet-20241022", label: "Sonnet 3.5", tier: "balanced" },
    { value: "claude-3-7-sonnet-20250219", label: "Sonnet 3.7", tier: "balanced" },
    { value: "claude-opus-4-5", label: "Opus 4.5", tier: "powerful" },
  ],
  openai: [
    { value: "gpt-4o-mini", label: "GPT-4o Mini", tier: "fast" },
    { value: "gpt-4o", label: "GPT-4o", tier: "balanced" },
    { value: "o1-mini", label: "o1 Mini", tier: "balanced" },
    { value: "o1", label: "o1", tier: "powerful" },
    { value: "o3-mini", label: "o3 Mini", tier: "powerful" },
  ],
  gemini: [
    { value: "gemini-1.5-flash", label: "Gemini 1.5 Flash", tier: "fast" },
    { value: "gemini-1.5-pro", label: "Gemini 1.5 Pro", tier: "balanced" },
    { value: "gemini-2.0-flash", label: "Gemini 2.0 Flash", tier: "fast" },
    { value: "gemini-2.5-pro-preview-06-05", label: "Gemini 2.5 Pro", tier: "powerful" },
  ],
  groq: [
    { value: "openai/gpt-oss-20b", label: "GPT-OSS 20B", tier: "fast" },
    { value: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B", tier: "balanced" },
    { value: "openai/gpt-oss-120b", label: "GPT-OSS 120B", tier: "powerful" },
    { value: "llama-3.1-8b-instant", label: "Llama 3.1 8B", tier: "fast" },
    { value: "llama-3.3-70b-versatile", label: "Llama 3.3 70B", tier: "balanced" },
  ],
  mistral: [
    { value: "mistral-small-latest", label: "Mistral Small", tier: "fast" },
    { value: "mistral-medium-latest", label: "Mistral Medium", tier: "balanced" },
    { value: "mistral-large-latest", label: "Mistral Large", tier: "powerful" },
    { value: "codestral-latest", label: "Codestral", tier: "powerful" },
  ],
};

// Map provider name to the settings key that stores its model
const MODEL_FIELD: Partial<Record<AIProviderName, keyof AISettingsData>> = {
  anthropic: "anthropicModel",
  openai: "openaiModel",
  gemini: "geminiModel",
  groq: "groqModel",
  mistral: "mistralModel",
};

// ── Provider metadata ─────────────────────────────────────────────────────

interface ProviderMeta {
  name: AIProviderName;
  label: string;
  defaultModelLabel: string;
  requiresKey: boolean;
  keyField?: keyof AISettingsData;
  keyPlaceholder?: string;
  docsUrl?: string;
  extraFields?: Array<{
    field: keyof AISettingsData;
    label: string;
    placeholder: string;
    type?: string;
  }>;
}

const PROVIDERS: ProviderMeta[] = [
  {
    name: "anthropic",
    label: "Claude (Anthropic)",
    defaultModelLabel: "Haiku 3.5",
    requiresKey: true,
    keyField: "anthropicApiKey",
    keyPlaceholder: "sk-ant-api03-…",
    docsUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    name: "openai",
    label: "OpenAI",
    defaultModelLabel: "GPT-4o Mini",
    requiresKey: true,
    keyField: "openaiApiKey",
    keyPlaceholder: "sk-proj-…",
    docsUrl: "https://platform.openai.com/api-keys",
  },
  {
    name: "gemini",
    label: "Gemini (Google)",
    defaultModelLabel: "Gemini 1.5 Flash",
    requiresKey: true,
    keyField: "geminiApiKey",
    keyPlaceholder: "AIzaSy…",
    docsUrl: "https://aistudio.google.com/app/apikey",
  },
  {
    name: "groq",
    label: "Groq",
    defaultModelLabel: "GPT-OSS 20B",
    requiresKey: true,
    keyField: "groqApiKey",
    keyPlaceholder: "gsk_…",
    docsUrl: "https://console.groq.com/keys",
  },
  {
    name: "mistral",
    label: "Mistral",
    defaultModelLabel: "Mistral Small",
    requiresKey: true,
    keyField: "mistralApiKey",
    keyPlaceholder: "…",
    docsUrl: "https://console.mistral.ai/api-keys",
  },
  {
    name: "ollama",
    label: "Ollama (Local)",
    defaultModelLabel: "llama3.2",
    requiresKey: false,
    extraFields: [
      {
        field: "ollamaBaseUrl",
        label: "Base URL",
        placeholder: "http://localhost:11434",
      },
      {
        field: "ollamaModel",
        label: "Model",
        placeholder: "llama3.2",
      },
    ],
  },
];

// ── Tier badge ────────────────────────────────────────────────────────────

const TIER_CONFIG: Record<
  ModelTier,
  { label: string; icon: typeof Zap; className: string; labelClassName: string }
> = {
  fast: {
    label: "Fast",
    icon: Zap,
    className: "bg-success/10 text-success border-success/20",
    labelClassName: "text-success",
  },
  balanced: {
    label: "Balanced",
    icon: Scale,
    className: "bg-selection text-foreground border-border",
    labelClassName: "text-primary",
  },
  powerful: {
    label: "Powerful",
    icon: Brain,
    className: "bg-warning/10 text-warning border-warning/20",
    labelClassName: "text-warning",
  },
};

const TierBadge = memo(function TierBadge({ tier }: { tier: ModelTier }) {
  const { label, icon: Icon, className } = TIER_CONFIG[tier];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full border",
        className,
      )}
    >
      <Icon className="h-2.5 w-2.5" />
      {label}
    </span>
  );
});

// ── Model selector ────────────────────────────────────────────────────────

const ModelSelector = memo(function ModelSelector({
  provider,
  value,
  onChange,
}: {
  provider: AIProviderName;
  value: string | undefined;
  onChange: (model: string) => void;
}) {
  const options = MODEL_OPTIONS[provider];
  if (!options || options.length === 0) return null;

  const selected = options.find((o) => o.value === value) ?? options[0];

  const byTier: Record<ModelTier, ModelOption[]> = { fast: [], balanced: [], powerful: [] };
  options.forEach((o) => byTier[o.tier].push(o));

  return (
    <div className="space-y-1.5">
      <Label className="text-metadata text-muted-foreground uppercase tracking-wider font-semibold">
        Model
      </Label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-control w-full justify-between text-ui border-border font-normal"
          >
            <span className="flex items-center gap-2">
              <span>{selected.label}</span>
              <TierBadge tier={selected.tier} />
            </span>
            <ChevronDown className="h-3.5 w-3.5 opacity-50 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          {(["fast", "balanced", "powerful"] as ModelTier[]).map((tier) => {
            const tierOptions = byTier[tier];
            if (tierOptions.length === 0) return null;
            const { label, icon: Icon, labelClassName } = TIER_CONFIG[tier];
            return (
              <div key={tier}>
                <DropdownMenuLabel
                  className={cn(
                    "text-metadata flex items-center gap-1.5 font-semibold py-1.5",
                    labelClassName,
                  )}
                >
                  <Icon className="h-3 w-3" />
                  {label}
                </DropdownMenuLabel>
                {tierOptions.map((opt) => (
                  <DropdownMenuItem
                    key={opt.value}
                    className={cn(
                      "flex items-center justify-between text-ui cursor-pointer",
                      opt.value === selected.value && "bg-selection text-foreground font-medium",
                    )}
                    onClick={() => onChange(opt.value)}
                  >
                    <span>{opt.label}</span>
                    <span className="text-metadata font-mono text-muted-foreground truncate max-w-[130px]">
                      {opt.value}
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
              </div>
            );
          })}
          <DropdownMenuLabel className="text-metadata font-normal text-muted-foreground pt-0 pb-1">
            Selected: <span className="font-mono">{selected.value}</span>
          </DropdownMenuLabel>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
});

// ── Connection status ─────────────────────────────────────────────────────

type ConnectionStatus = "idle" | "testing" | "ok" | "warning" | "error";

const StatusBadge = memo(function StatusBadge({ status }: { status: ConnectionStatus }) {
  if (status === "idle") return null;
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 text-metadata font-medium px-2.5 py-1 rounded-full",
        status === "testing" && "text-muted-foreground bg-muted",
        status === "ok" && "text-success bg-success/10",
        status === "warning" && "text-warning bg-warning/10",
        status === "error" && "text-destructive bg-destructive/10",
      )}
    >
      {status === "testing" && <Loader2 className="h-3 w-3 animate-spin" />}
      {status === "ok" && <CheckCircle2 className="h-3 w-3" />}
      {status === "warning" && <AlertTriangle className="h-3 w-3" />}
      {status === "error" && <XCircle className="h-3 w-3" />}
      {status === "testing"
        ? "Testing…"
        : status === "ok"
          ? "Connected"
          : status === "warning"
            ? "Notice"
            : "Connection Failed"}
    </div>
  );
});

// ── Password field ────────────────────────────────────────────────────────

const SecretInput = memo(function SecretInput({
  value,
  onChange,
  placeholder,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  id: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="pr-9 h-control text-ui font-mono border-border"
        autoComplete="off"
        spellCheck={false}
      />
      <button
        type="button"
        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
        onClick={() => setShow((s) => !s)}
        tabIndex={-1}
        aria-label={show ? "Hide" : "Show"}
      >
        {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
});

// ── Main component ────────────────────────────────────────────────────────

export default function AISettings() {
  const cached = getCachedAISettings();
  const [settings, setSettings] = useState<AISettingsData>(
    () => cached ?? { defaultProvider: "ollama" },
  );
  const [isLoading, setIsLoading] = useState(() => !cached);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [statusMessage, setStatusMessage] = useState<string | undefined>();

  // Load from bridge (ai-settings.json) on mount or background refresh
  useEffect(() => {
    let isMounted = true;
    loadAISettings().then((loaded) => {
      if (isMounted) {
        setSettings((prev) => (dirty ? prev : loaded));
        setIsLoading(false);
      }
    });
    return () => {
      isMounted = false;
    };
  }, [dirty]);

  const activeProvider = useMemo(
    () => PROVIDERS.find((p) => p.name === settings.defaultProvider) ?? PROVIDERS[0],
    [settings.defaultProvider],
  );

  const update = useCallback((patch: Partial<AISettingsData>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    setDirty(true);
    setStatus("idle");
    setStatusMessage(undefined);
  }, []);

  const handleSave = useCallback(async () => {
    await saveAISettings(settings);
    setDirty(false);
    setStatus("idle");
    setStatusMessage(undefined);
  }, [settings]);

  const handleTest = useCallback(async () => {
    await saveAISettings(settings);
    setDirty(false);
    setStatus("testing");
    setStatusMessage(undefined);
    try {
      const result = await aiService.testConnection(settings);
      if (result.connected) {
        if (result.warning) {
          setStatus("warning");
          setStatusMessage(result.warning);
        } else {
          setStatus("ok");
          setStatusMessage(undefined);
        }
      } else {
        setStatus("error");
        setStatusMessage(result.message);
      }
    } catch (err) {
      setStatus("error");
      setStatusMessage(err instanceof Error ? err.message : String(err));
    }
  }, [settings]);

  // Get the currently selected model label for the provider description
  const activeModelField = MODEL_FIELD[activeProvider.name];
  const activeModelValue = activeModelField
    ? (settings[activeModelField] as string | undefined)
    : undefined;
  const activeModelOptions = useMemo(
    () => MODEL_OPTIONS[activeProvider.name] ?? [],
    [activeProvider.name],
  );
  const activeModelInfo = useMemo(
    () => activeModelOptions.find((o) => o.value === activeModelValue) ?? activeModelOptions[0],
    [activeModelOptions, activeModelValue],
  );

  // Which providers already have keys saved (excluding ollama which needs no key)
  const configuredProviders = useMemo(
    () =>
      PROVIDERS.filter((p) => {
        if (!p.requiresKey || !p.keyField) return false;
        return !!(settings[p.keyField] as string | undefined)?.trim();
      }),
    [settings],
  );
  const configuredCount = configuredProviders.length;

  const otherProviders = useMemo(
    () => PROVIDERS.filter((p) => p.name !== settings.defaultProvider && p.requiresKey),
    [settings.defaultProvider],
  );

  if (isLoading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-muted" />
          <div className="space-y-1.5">
            <div className="h-3 w-24 bg-muted rounded" />
            <div className="h-2.5 w-40 bg-muted/60 rounded" />
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card h-36" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Section header */}
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-selection border border-border">
          <Bot className="h-4 w-4 text-primary" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-foreground">AI Settings</h3>
          <p className="text-metadata text-muted-foreground mt-0.5">
            Configure your AI provider and model. Keys stay on your machine.
          </p>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card divide-y divide-border">
        {/* Provider selector */}
        <div className="p-4 flex items-center justify-between gap-4">
          <div className="space-y-0.5">
            <Label className="text-ui font-medium">Active Provider</Label>
            <p className="text-metadata text-muted-foreground">
              {activeModelInfo ? `${activeModelInfo.label} · ` : ""}
              {activeProvider.label}
            </p>
            {configuredCount > 0 && (
              <p className="text-metadata text-muted-foreground flex items-center gap-1.5 pt-0.5">
                <span className="flex items-center gap-1">
                  {configuredProviders.map((p) => (
                    <span
                      key={p.name}
                      title={`${p.label} key saved`}
                      className="inline-flex items-center gap-1 text-metadata font-medium text-success"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-success inline-block" />
                      {p.label.split(" ")[0]}
                    </span>
                  ))}
                </span>
                <span className="text-muted-foreground">saved</span>
              </p>
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-control text-ui gap-2 border-border min-w-[160px] justify-between"
              >
                {activeProvider.label}
                <ChevronDown className="h-3.5 w-3.5 opacity-50" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {PROVIDERS.map((p) => {
                const hasKey =
                  p.requiresKey && p.keyField
                    ? !!(settings[p.keyField] as string | undefined)?.trim()
                    : !p.requiresKey; // ollama always "configured"
                return (
                  <DropdownMenuItem
                    key={p.name}
                    className={cn(
                      "flex items-center gap-2 text-ui py-2",
                      p.name === settings.defaultProvider &&
                        "bg-selection text-foreground font-medium",
                    )}
                    onClick={() => update({ defaultProvider: p.name })}
                  >
                    {/* Green dot = key saved, grey = not configured */}
                    <span
                      className={cn(
                        "w-2 h-2 rounded-full shrink-0",
                        hasKey ? "bg-success" : "bg-muted-foreground/30",
                      )}
                      title={hasKey ? "API key saved" : "No key saved"}
                    />
                    <div className="flex flex-col min-w-0">
                      <span>{p.label}</span>
                      <span className="text-metadata text-muted-foreground font-normal">
                        {p.defaultModelLabel}
                      </span>
                    </div>
                    {p.name === settings.defaultProvider && (
                      <span className="ml-auto text-metadata text-primary font-semibold uppercase tracking-wider shrink-0">
                        Active
                      </span>
                    )}
                  </DropdownMenuItem>
                );
              })}
              {configuredCount > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-metadata font-normal text-muted-foreground tabular-nums">
                    {configuredCount} provider{configuredCount !== 1 ? "s" : ""} with saved keys —
                    switching won't delete them.
                  </DropdownMenuLabel>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Credential + model fields for the active provider */}
        <div className="p-4 space-y-3">
          {/* API Key */}
          {activeProvider.requiresKey && activeProvider.keyField && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label
                  htmlFor={`ai-key-${activeProvider.name}`}
                  className="text-metadata text-muted-foreground uppercase tracking-wider font-semibold"
                >
                  API Key
                </Label>
                {activeProvider.docsUrl && (
                  <a
                    href={activeProvider.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-metadata text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
                  >
                    Get key <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                )}
              </div>
              <SecretInput
                id={`ai-key-${activeProvider.name}`}
                value={(settings[activeProvider.keyField] as string) ?? ""}
                onChange={(v) => update({ [activeProvider.keyField!]: v })}
                placeholder={activeProvider.keyPlaceholder}
              />
            </div>
          )}

          {/* Model selector (for providers with a model catalog) */}
          {activeProvider.name !== "ollama" && MODEL_FIELD[activeProvider.name] && (
            <ModelSelector
              provider={activeProvider.name}
              value={settings[MODEL_FIELD[activeProvider.name]!] as string | undefined}
              onChange={(model) => update({ [MODEL_FIELD[activeProvider.name]!]: model })}
            />
          )}

          {/* Extra fields (Ollama base URL / model text input) */}
          {activeProvider.extraFields?.map((field) => (
            <div key={field.field} className="space-y-1.5">
              <Label
                htmlFor={`ai-${field.field}`}
                className="text-metadata text-muted-foreground uppercase tracking-wider font-semibold"
              >
                {field.label}
              </Label>
              <Input
                id={`ai-${field.field}`}
                type={field.type ?? "text"}
                value={(settings[field.field] as string) ?? ""}
                onChange={(e) => update({ [field.field]: e.target.value })}
                placeholder={field.placeholder}
                className="h-control text-ui border-border"
                spellCheck={false}
              />
            </div>
          ))}
        </div>

        {/* Actions */}
        <div className="px-4 py-3 flex items-center justify-between gap-3">
          <StatusBadge status={status} />
          <div className="flex items-center gap-2 ml-auto">
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-ui border-border"
              onClick={handleTest}
              disabled={status === "testing"}
            >
              {status === "testing" ? <Loader2 className="h-3 w-3 animate-spin mr-1.5" /> : null}
              Test Connection
            </Button>
            <Button
              size="sm"
              className="h-7 text-ui bg-action text-action-foreground hover:bg-action/90"
              onClick={handleSave}
              disabled={!dirty}
            >
              Save
            </Button>
          </div>
        </div>

        {/* Warning / Notice banner */}
        {status === "warning" && statusMessage && (
          <div className="px-4 py-3 bg-warning/10 border-t border-warning/20 flex items-start gap-2.5 text-ui text-warning">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold leading-tight">Notice</p>
              <p className="text-metadata leading-relaxed text-warning/90 whitespace-pre-wrap">
                {statusMessage}
              </p>
            </div>
          </div>
        )}

        {/* Error banner */}
        {status === "error" && statusMessage && (
          <div className="px-4 py-3 bg-destructive/10 border-t border-destructive/20 flex items-start gap-2.5 text-ui text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold leading-tight">Connection Test Failed</p>
              <p className="text-metadata text-destructive/90 leading-relaxed whitespace-pre-wrap">
                {statusMessage}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Configure other providers (collapsed) */}
      <details className="group">
        <summary className="cursor-pointer text-metadata text-muted-foreground hover:text-foreground transition-colors select-none list-none flex items-center gap-1.5">
          <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
          Configure other providers
        </summary>
        <div className="mt-3 rounded-lg border border-border bg-card divide-y divide-border">
          {otherProviders.map((provider) => {
            const modelField = MODEL_FIELD[provider.name];
            const modelOptions = MODEL_OPTIONS[provider.name] ?? [];
            const selectedModel = modelField
              ? (settings[modelField] as string | undefined)
              : undefined;
            const selectedModelInfo =
              modelOptions.find((o) => o.value === selectedModel) ?? modelOptions[0];
            return (
              <div key={provider.name} className="px-4 py-3 space-y-2">
                <div className="flex items-center justify-between">
                  <Label
                    htmlFor={`ai-other-${provider.name}`}
                    className="text-metadata font-semibold flex items-center gap-2"
                  >
                    {provider.label}
                    {selectedModelInfo && <TierBadge tier={selectedModelInfo.tier} />}
                  </Label>
                  {provider.docsUrl && (
                    <a
                      href={provider.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-metadata text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
                    >
                      Get key <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </div>
                <SecretInput
                  id={`ai-other-${provider.name}`}
                  value={(settings[provider.keyField!] as string) ?? ""}
                  onChange={(v) => update({ [provider.keyField!]: v })}
                  placeholder={provider.keyPlaceholder}
                />
                {modelField && modelOptions.length > 0 && (
                  <ModelSelector
                    provider={provider.name}
                    value={selectedModel}
                    onChange={(model) => update({ [modelField]: model })}
                  />
                )}
              </div>
            );
          })}
        </div>
      </details>
    </div>
  );
}
