import { Logger } from "pino";
import { Rpc } from "../types";
import { ObsidianExportService } from "../services/obsidian/obsidianExportService";
import { isOfflineError } from "../services/databaseService";

export class ObsidianHandlers {
  constructor(
    private rpc: Rpc,
    private logger: Logger,
    private exportService: ObsidianExportService,
  ) {}

  private sendObsidianError(id: number | string, err: unknown, action: string): void {
    const message = err instanceof Error ? err.message : String(err);
    const code = isOfflineError(err) ? "DB_OFFLINE" : "OBSIDIAN_EXPORT_ERROR";
    this.logger.error({ err, action, code }, "Obsidian handler error");
    this.rpc.sendError(id, { code, message });
  }

  async handlePreviewExport(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, vaultPath } = params || {};
      if (!dbId || !vaultPath) {
        return this.rpc.sendError(id, {
          code: "INVALID_PARAMS",
          message: "Missing dbId or vaultPath",
        });
      }
      const data = await this.exportService.previewExport(params);
      this.rpc.sendResponse(id, { ok: true, data });
    } catch (err) {
      this.sendObsidianError(id, err, "previewExport");
    }
  }

  async handleExport(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, vaultPath } = params || {};
      if (!dbId || !vaultPath) {
        return this.rpc.sendError(id, {
          code: "INVALID_PARAMS",
          message: "Missing dbId or vaultPath",
        });
      }
      const data = await this.exportService.runExport(params);
      this.rpc.sendResponse(id, { ok: true, data });
    } catch (err) {
      this.sendObsidianError(id, err, "export");
    }
  }

  async handleGetStatus(params: any, id: number | string): Promise<void> {
    try {
      const { dbId, vaultPath, rootFolder } = params || {};
      if (!dbId || !vaultPath) {
        return this.rpc.sendError(id, {
          code: "INVALID_PARAMS",
          message: "Missing dbId or vaultPath",
        });
      }
      const data = await this.exportService.getStatus(dbId, vaultPath, rootFolder);
      this.rpc.sendResponse(id, { ok: true, data });
    } catch (err) {
      this.sendObsidianError(id, err, "getStatus");
    }
  }
}
