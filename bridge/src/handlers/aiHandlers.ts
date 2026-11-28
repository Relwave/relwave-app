import { Logger } from "pino";
import { Rpc } from "../types";
import { AIService } from "../services/aiService";
import { AIError } from "../ai/providers/types";
import {
  AIAnalyzeSchemaParams,
  AIAnalyzePerformanceParams,
  AIExplainQueryParams,
  AIRecommendChartParams,
  AITestConnectionParams,
  AISettings,
} from "../types/ai";
import {
  getOrCall,
  hashSchemaAnalysis,
  hashQueryExplanation,
  hashChartRecommendation,
  hashPerformanceAnalysis,
} from "../services/aiCacheService";
import { aiHistoryStore } from "../services/aiHistoryStore";
import { buildSchemaAnalysisPrompt } from "../ai/prompts/schema-analysis";
import { buildQueryExplanationPrompt } from "../ai/prompts/query-explanation";
import { buildChartRecommendationPrompt } from "../ai/prompts/chart-recommendation";
import { parseChartRecommendation } from "../ai/prompts/chart-recommendation";
import {
  buildPerformanceCopilotPrompt,
  parsePerformanceCopilotResponse,
  redactExplainPlanLiterals,
  redactQueryLiterals,
} from "../ai/prompts/performance-copilot";
import fsSync from "fs";
import { AI_SETTINGS_FILE, CONFIG_FOLDER, ensureDir } from "../utils/config";

import { DatabaseService } from "../services/databaseService";

export class AIHandlers {
  private aiService: AIService;

  constructor(
    private rpc: Rpc,
    private logger: Logger,
    private dbService: DatabaseService,
  ) {
    this.aiService = new AIService();
  }

  async handleTestConnection(params: AITestConnectionParams, id: number | string) {
    try {
      const provider = this.aiService.resolveProvider(params.settings);
      const warning = await provider.testConnection();
      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          connected: true,
          warning: warning || undefined,
        },
      });
    } catch (err) {
      this.logger?.warn({ err }, "ai.testConnection failed");
      const msg = err instanceof AIError ? err.originalMessage : String(err);
      const code = err instanceof AIError ? err.code : "UNKNOWN";
      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          connected: false,
          code,
          message: msg,
        },
      });
    }
  }

  async handleAnalyzeSchema(
    params: AIAnalyzeSchemaParams & { skipCache?: boolean },
    id: number | string,
  ) {
    try {
      if (!params?.input?.tables?.length) {
        return this.rpc.sendError(id, { code: "BAD_REQUEST", message: "No tables provided." });
      }

      const hash = hashSchemaAnalysis(params.input, params.datasourceName);
      const { system, user } = buildSchemaAnalysisPrompt(params.input);
      const prompt = `${system}\n\n${user}`;

      const result = await getOrCall({
        feature: "schema-analysis",
        hash,
        settings: params.settings,
        prompt,
        callFn: async () => {
          const provider = this.aiService.resolveProvider(params.settings);
          return provider.analyzeSchema(params.input);
        },
        meta: { datasource_id: params.datasourceName, table_name: params.tableName },
        skipCache: params.skipCache,
      });

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          markdown: result.response,
          cached: result.cached,
          createdAt: result.createdAt,
        },
      });
    } catch (err) {
      this.logger?.error({ err }, "ai.analyzeSchema failed");
      const msg = err instanceof AIError ? err.originalMessage : String(err);
      const code = err instanceof AIError ? err.code : "UNKNOWN";
      this.rpc.sendError(id, { code, message: msg });
    }
  }

  async handleExplainQuery(
    params: AIExplainQueryParams & { skipCache?: boolean },
    id: number | string,
  ) {
    try {
      if (!params?.input?.sql?.trim()) {
        return this.rpc.sendError(id, { code: "BAD_REQUEST", message: "No SQL provided." });
      }

      const hash = hashQueryExplanation(params.input, params.datasourceName);
      const { system, user } = buildQueryExplanationPrompt(params.input);
      const prompt = `${system}\n\n${user}`;

      const result = await getOrCall({
        feature: "query-explanation",
        hash,
        settings: params.settings,
        prompt,
        callFn: async () => {
          const provider = this.aiService.resolveProvider(params.settings);
          return provider.explainQuery(params.input);
        },
        meta: { datasource_id: params.datasourceName, table_name: params.tableName },
        skipCache: params.skipCache,
      });

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          markdown: result.response,
          cached: result.cached,
          createdAt: result.createdAt,
        },
      });
    } catch (err) {
      this.logger?.error({ err }, "ai.explainQuery failed");
      const msg = err instanceof AIError ? err.originalMessage : String(err);
      const code = err instanceof AIError ? err.code : "UNKNOWN";
      this.rpc.sendError(id, { code, message: msg });
    }
  }

  async handleRecommendChart(
    params: AIRecommendChartParams & { skipCache?: boolean },
    id: number | string,
  ) {
    try {
      if (!params?.input?.tableName || !params?.input?.columns?.length) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing tableName or columns.",
        });
      }

      const hash = hashChartRecommendation(params.input, params.datasourceName);
      const { system, user } = buildChartRecommendationPrompt(params.input);
      const prompt = `${system}\n\n${user}`;

      const result = await getOrCall({
        feature: "chart-recommendation",
        hash,
        settings: params.settings,
        prompt,
        callFn: async () => {
          const provider = this.aiService.resolveProvider(params.settings);
          const rec = await provider.recommendChart(params.input);
          // Serialize the recommendation as JSON so it can be stored as a string
          return JSON.stringify(rec);
        },
        meta: {
          datasource_id: params.datasourceName,
          table_name: params.tableName ?? params.input.tableName,
        },
        skipCache: params.skipCache,
      });

      // Parse the stored JSON response back into a ChartRecommendation
      let recommendation;
      try {
        recommendation = JSON.parse(result.response);
      } catch {
        recommendation = parseChartRecommendation(result.response);
      }

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          ...recommendation,
          cached: result.cached,
          createdAt: result.createdAt,
        },
      });
    } catch (err) {
      this.logger?.error({ err }, "ai.recommendChart failed");
      const msg = err instanceof AIError ? err.originalMessage : String(err);
      const code = err instanceof AIError ? err.code : "UNKNOWN";
      this.rpc.sendError(id, { code, message: msg });
    }
  }

  /**
   * Analyze a query + normalized EXPLAIN plan (+ optional index health) via AI Performance Copilot.
   */
  async handleAnalyzePerformance(params: AIAnalyzePerformanceParams, id: number | string) {
    try {
      if (!params?.input?.query?.trim() || !params?.input?.plan) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing query or explain plan.",
        });
      }

      const redacted =
        params.settings?.defaultProvider !== "ollama" && params.input.redactLiterals !== false;
      const effectiveQuery = redacted
        ? redactQueryLiterals(params.input.query)
        : params.input.query;
      const effectivePlan = redacted
        ? redactExplainPlanLiterals(params.input.plan)
        : params.input.plan;
      const effectiveInput = {
        ...params.input,
        query: effectiveQuery,
        plan: effectivePlan,
      };

      const hash = hashPerformanceAnalysis(effectiveInput, params.datasourceName);
      const { system, user } = buildPerformanceCopilotPrompt(effectiveInput);
      const prompt = `${system}\n\n${user}`;

      const result = await getOrCall({
        feature: "performance-copilot",
        hash,
        settings: params.settings,
        prompt,
        callFn: async () => {
          const provider = this.aiService.resolveProvider(params.settings);
          return provider.generateText(system, user);
        },
        meta: { datasource_id: params.datasourceName, table_name: params.tableName },
        skipCache: params.skipCache,
      });

      const parsed = parsePerformanceCopilotResponse(result.response);

      this.rpc.sendResponse(id, {
        ok: true,
        data: {
          ...parsed,
          redacted,
          cached: result.cached,
          createdAt: result.createdAt,
        },
      });
    } catch (err) {
      this.logger?.error({ err }, "ai.analyzePerformance failed");
      const msg = err instanceof AIError ? err.originalMessage : String(err);
      const code = err instanceof AIError ? err.code : "UNKNOWN";
      this.rpc.sendError(id, { code, message: msg });
    }
  }

  // ── History CRUD handlers ─────────────────────────────────────────────

  async handleGetHistory(
    params: {
      feature?: string;
      provider?: string;
      datasource_id?: string;
      limit?: number;
      offset?: number;
    },
    id: number | string,
  ) {
    try {
      const result = aiHistoryStore.list({
        feature: params?.feature,
        provider: params?.provider,
        datasource_id: params?.datasource_id,
        limit: params?.limit,
        offset: params?.offset,
      });
      this.rpc.sendResponse(id, { ok: true, data: result });
    } catch (err: any) {
      this.logger?.error({ err }, "ai.getHistory failed");
      this.rpc.sendError(id, { code: "HISTORY_ERROR", message: err?.message ?? String(err) });
    }
  }

  async handleGetHistoryById(params: { id: number }, id: number | string) {
    try {
      const record = aiHistoryStore.getById(params.id);
      if (!record) {
        return this.rpc.sendError(id, { code: "NOT_FOUND", message: "History entry not found." });
      }
      this.rpc.sendResponse(id, { ok: true, data: record });
    } catch (err: any) {
      this.logger?.error({ err }, "ai.getHistoryById failed");
      this.rpc.sendError(id, { code: "HISTORY_ERROR", message: err?.message ?? String(err) });
    }
  }

  async handleNaturalLanguageQuery(params: any, id: number | string) {
    try {
      const { question, databaseId, settings, history, options } = params;
      if (!question || !databaseId || !settings) {
        return this.rpc.sendError(id, {
          code: "BAD_REQUEST",
          message: "Missing question, databaseId, or settings",
        });
      }

      const { conn, dbType } = await this.dbService.getDatabaseConnection(databaseId);

      const { nlSqlService } = require("../services/nlSqlService");
      const response = await nlSqlService.naturalLanguageToSQL({
        question,
        databaseId,
        settings,
        history,
        options,
        dbType,
        conn,
      });

      this.rpc.sendResponse(id, response);
    } catch (err: any) {
      this.logger.error({ err }, "ai.naturalLanguageQuery failed");
      this.rpc.sendError(id, { code: "AI_ERROR", message: err.message });
    }
  }

  async handleDeleteHistory(params: { id: number }, id: number | string) {
    try {
      const deleted = aiHistoryStore.deleteById(params.id);
      this.rpc.sendResponse(id, { ok: true, data: { deleted } });
    } catch (err: any) {
      this.logger?.error({ err }, "ai.deleteHistory failed");
      this.rpc.sendError(id, { code: "HISTORY_ERROR", message: err?.message ?? String(err) });
    }
  }

  async handleClearHistory(_params: unknown, id: number | string) {
    try {
      const count = aiHistoryStore.clearAll();
      this.rpc.sendResponse(id, { ok: true, data: { deletedCount: count } });
    } catch (err: any) {
      this.logger?.error({ err }, "ai.clearHistory failed");
      this.rpc.sendError(id, { code: "HISTORY_ERROR", message: err?.message ?? String(err) });
    }
  }

  // ── Settings persistence (reads/writes ai-settings.json) ──────────────

  handleLoadSettings(_params: unknown, id: number | string) {
    try {
      ensureDir(CONFIG_FOLDER);
      if (!fsSync.existsSync(AI_SETTINGS_FILE)) {
        // Return empty object — frontend will fall back to defaults
        this.rpc.sendResponse(id, { ok: true, data: {} });
        return;
      }
      const raw = fsSync.readFileSync(AI_SETTINGS_FILE, "utf-8");
      const settings = JSON.parse(raw) as AISettings;
      this.rpc.sendResponse(id, { ok: true, data: settings });
    } catch (err: any) {
      this.logger?.warn({ err }, "ai.loadSettings failed — returning empty");
      // Non-fatal: return empty so the app still starts
      this.rpc.sendResponse(id, { ok: true, data: {} });
    }
  }

  handleSaveSettings(params: { settings: AISettings }, id: number | string) {
    try {
      ensureDir(CONFIG_FOLDER);
      fsSync.writeFileSync(AI_SETTINGS_FILE, JSON.stringify(params.settings, null, 2), "utf-8");
      // On non-Windows platforms, restrict file permissions (contains API keys)
      if (process.platform !== "win32") {
        try {
          fsSync.chmodSync(AI_SETTINGS_FILE, 0o600);
        } catch {
          // ignore chmod errors on unsupported filesystems
        }
      }
      this.rpc.sendResponse(id, { ok: true, data: { saved: true } });
    } catch (err: any) {
      this.logger?.error({ err }, "ai.saveSettings failed");
      this.rpc.sendError(id, { code: "SAVE_ERROR", message: err?.message ?? String(err) });
    }
  }
}
