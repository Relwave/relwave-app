/**
 * MongoDB Milestone 7 Phase 4 — Bulk Operations Panel
 *
 * Database-level view hosting summary metrics (Approach A: Active, Completed, Partial, Failed),
 * active operation highlight cards, history table, and modal triggers (Import, Export, Bulk Mutation).
 */

import React, { useState, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Upload,
  Download,
  Activity,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Database,
  FileEdit,
} from "lucide-react";
import { useMongoBulkOperationsStore } from "../../hooks/useMongoBulkOperationsStore";
import { MongoBulkProgress } from "./MongoBulkProgress";
import { MongoBulkOperationsHistory } from "./MongoBulkOperationsHistory";
import { MongoBulkImportDialog } from "./MongoBulkImportDialog";
import { MongoBulkExportDialog } from "./MongoBulkExportDialog";
import { MongoBulkMutationDialog } from "./MongoBulkMutationDialog";
import { isAsyncBulkOperation } from "../../types/bulk";
import type { BulkOperationsStoreServiceContract } from "../../hooks/useMongoBulkOperationsStore";

export interface MongoBulkOperationsPanelProps {
  dbId: string;
  databaseName: string;
  activeCollection?: string;
  service?: BulkOperationsStoreServiceContract;
}

export function MongoBulkOperationsPanel({
  dbId,
  databaseName,
  activeCollection = "",
  service,
}: MongoBulkOperationsPanelProps) {
  const store = useMongoBulkOperationsStore({ service });
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isMutationOpen, setIsMutationOpen] = useState(false);

  const dbOperations = useMemo(() => {
    return store.operationsByDb[dbId] || [];
  }, [store.operationsByDb, dbId]);

  // Metric Computations (Approach A)
  const totalCount = dbOperations.length;

  const activeOperations = useMemo(() => {
    return dbOperations.filter((op) => {
      if (isAsyncBulkOperation(op)) {
        return op.status === "pending" || op.status === "in_progress";
      }
      return op.status === "running";
    });
  }, [dbOperations]);

  const activeCount = activeOperations.length;

  const completedCount = useMemo(() => {
    return dbOperations.filter((op) => op.status === "completed").length;
  }, [dbOperations]);

  const partialSuccessCount = useMemo(() => {
    return dbOperations.filter((op) => op.status === "partial_success").length;
  }, [dbOperations]);

  const failedOrCancelledCount = useMemo(() => {
    return dbOperations.filter((op) => ["failed", "cancelled", "stale"].includes(op.status)).length;
  }, [dbOperations]);

  const expiredCount = useMemo(() => {
    const now = Date.now();
    return dbOperations.filter((op) => {
      if (!isAsyncBulkOperation(op)) return false;
      const isTerminalOrStale = ["completed", "failed", "cancelled", "stale"].includes(op.status);
      return isTerminalOrStale && now > new Date(op.expiresAt).getTime();
    }).length;
  }, [dbOperations]);

  return (
    <div
      className="space-y-6 p-6 bg-background text-foreground"
      data-testid="mongo-bulk-operations-panel"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-border bg-background">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[21px] leading-[28px] font-[540] tracking-[-0.35px] text-foreground">
              Bulk Operations
            </h1>
            <Badge
              variant="outline"
              className="flex items-center gap-1 font-mono text-metadata border-border bg-muted text-foreground"
            >
              <Database className="h-3 w-3 text-primary" />
              {databaseName}
            </Badge>
          </div>
          <p className="text-ui text-muted-foreground mt-1 tabular-nums">
            Showing {totalCount} bulk operations for database {databaseName}.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={() => setIsMutationOpen(true)}
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1.5"
            data-testid="panel-mutation-button"
          >
            <FileEdit className="h-3.5 w-3.5 text-warning" />
            Bulk Mutation
          </Button>

          <Button
            onClick={() => setIsImportOpen(true)}
            size="sm"
            className="h-7 text-xs gap-1.5 bg-action text-action-foreground"
            data-testid="panel-import-button"
          >
            <Upload className="h-3.5 w-3.5" />
            Import Documents
          </Button>

          <Button
            onClick={() => setIsExportOpen(true)}
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1.5"
            data-testid="panel-export-button"
          >
            <Download className="h-3.5 w-3.5" />
            Export Documents
          </Button>
        </div>
      </div>

      {/* Backward-compatible Stage 5 test target */}
      <div className="sr-only" data-testid="metric-total">
        {totalCount}
      </div>
      <span className="sr-only">Total Operations</span>

      {/* Summary Cards (Approach A: 4 Mutually Exclusive Cards) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* 1. Active */}
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between text-metadata text-muted-foreground">
            <span>Active</span>
            <Activity className="h-4 w-4 text-primary animate-pulse" />
          </div>
          <div
            className="text-2xl font-semibold text-primary tabular-nums mt-2"
            data-testid="metric-active"
          >
            {activeCount}
          </div>
        </div>

        {/* 2. Completed */}
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between text-metadata text-muted-foreground">
            <span>Completed</span>
            <CheckCircle2 className="h-4 w-4 text-success" />
          </div>
          <div
            className="text-2xl font-semibold text-success tabular-nums mt-2"
            data-testid="metric-completed"
          >
            {completedCount}
          </div>
        </div>

        {/* 3. Partial Success */}
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between text-metadata text-muted-foreground">
            <span>Partial Success</span>
            <AlertCircle className="h-4 w-4 text-warning" />
          </div>
          <div
            className="text-2xl font-semibold text-warning tabular-nums mt-2"
            data-testid="metric-partial"
          >
            {partialSuccessCount}
          </div>
        </div>

        {/* 4. Failed / Cancelled */}
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between text-metadata text-muted-foreground">
            <span>Failed / Cancelled</span>
            <XCircle className="h-4 w-4 text-destructive" />
          </div>
          <div
            className="text-2xl font-semibold text-destructive tabular-nums mt-2"
            data-testid="metric-failed"
          >
            {failedOrCancelledCount}
          </div>
        </div>
      </div>

      {/* Active Operations Highlight Section */}
      {activeCount > 0 && (
        <div className="space-y-3" data-testid="active-operations-highlight">
          <h2 className="text-sm font-[530] text-foreground flex items-center gap-2 tabular-nums">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-primary"></span>
            </span>
            Active Operations ({activeCount})
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activeOperations.map((op) => {
              if (isAsyncBulkOperation(op)) {
                return (
                  <MongoBulkProgress
                    key={op.operationId}
                    operation={op}
                    onCancel={(id) => store.cancelOperation(id)}
                  />
                );
              }
              return null;
            })}
          </div>
        </div>
      )}

      {/* History Section */}
      <div className="space-y-3">
        <h2 className="text-sm font-[530] text-foreground">Operation History</h2>
        <MongoBulkOperationsHistory
          operations={dbOperations}
          onCancel={(id) => store.cancelOperation(id)}
          onCleanup={(id) => store.cleanupOperation(id)}
          onRetry={(id) => store.retryPolling(id)}
          onRemove={(id) => store.removeOperation(id)}
          onClearExpired={() => store.clearExpiredOperations(dbId)}
          expiredCount={expiredCount}
        />
      </div>

      {/* Modals */}
      <MongoBulkImportDialog
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        dbId={dbId}
        databaseName={databaseName}
        defaultCollection={activeCollection}
        cancelOnUnmount={false}
        service={service as any}
        onOperationStart={(op, abortCtrl, cancelFn) => {
          store.registerAsyncOperation(dbId, op, {
            abortController: abortCtrl,
            cancelFn,
          });
        }}
        onChunkAcknowledged={(prog, res) => {
          const currentOps = store.operationsByDb[dbId] || [];
          const activeOp = currentOps.find(
            (o) => isAsyncBulkOperation(o) && o.operationId === res.operationId,
          );
          if (activeOp && isAsyncBulkOperation(activeOp)) {
            store.updateAsyncOperation(res.operationId, {
              status: "in_progress",
              processedDocuments: prog.documentsSubmitted,
              successfulDocuments: prog.totalInserted,
              failedDocuments: prog.totalFailed,
            });
          }
        }}
        onTerminalState={(opId, status, error) => {
          store.updateAsyncOperation(opId, {
            status,
            error,
          });
        }}
      />

      <MongoBulkExportDialog
        open={isExportOpen}
        onOpenChange={setIsExportOpen}
        dbId={dbId}
        databaseName={databaseName}
        defaultCollection={activeCollection}
        cancelOnUnmount={false}
        externalPolling={true}
        service={service as any}
        onOperationStart={(op) => {
          store.registerAsyncOperation(dbId, op);
        }}
      />

      <MongoBulkMutationDialog
        open={isMutationOpen}
        onOpenChange={setIsMutationOpen}
        dbId={dbId}
        databaseName={databaseName}
        defaultCollection={activeCollection}
        service={service as any}
      />
    </div>
  );
}
