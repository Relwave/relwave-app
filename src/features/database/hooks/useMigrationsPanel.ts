import { MigrationsData } from "@/features/database/types";
import { toast } from "sonner";
import { migrationService } from "@/services/bridge/migration";
import { useState } from "react";
import { useInvalidateCache } from "@/features/project/hooks/useDbQueries";

interface MigrationsPanelProps {
  migrations: MigrationsData;
  baselined: boolean;
  dbId: string;
  projectId?: string;
}

export function useMigrationsPanel({
  migrations,
  baselined,
  dbId,
  projectId,
}: MigrationsPanelProps) {
  const { local, applied } = migrations;
  const { invalidateDatabase } = useInvalidateCache();
  const [selectedMigration, setSelectedMigration] = useState<{
    version: string;
    name: string;
  } | null>(null);
  const [showSQLDialog, setShowSQLDialog] = useState(false);
  const [sqlContent, setSqlContent] = useState<{ up: string; down: string } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await invalidateDatabase(dbId);
      toast.success("Refreshed successfully");
    } finally {
      setIsRefreshing(false);
    }
  };

  // Merge and sort migrations
  const appliedVersions = new Set(applied.map((m) => m.version));

  const allMigrations = [
    ...applied.map((m) => ({
      version: m.version,
      name: m.name,
      status: "applied" as const,
      appliedAt: m.applied_at,
      checksum: m.checksum,
    })),
    ...local
      .filter((m) => !appliedVersions.has(m.version))
      .map((m) => ({
        version: m.version,
        name: m.name,
        status: "pending" as const,
      })),
  ].sort((a, b) => a.version.localeCompare(b.version));

  const handleApply = async (version: string, name: string) => {
    try {
      await migrationService.applyMigration(dbId, version, projectId);
      toast.success("Migration applied successfully", {
        description: `Applied migration: ${name}`,
      });
      await invalidateDatabase(dbId);
    } catch (error: any) {
      toast.error("Failed to apply migration", {
        description: error.message,
      });
    }
  };

  const handleRollback = async (version: string, name: string) => {
    try {
      await migrationService.rollbackMigration(dbId, version, projectId);
      toast.success("Migration rolled back successfully", {
        description: `Rolled back migration: ${name}`,
      });
      await invalidateDatabase(dbId);
    } catch (error: any) {
      toast.error("Failed to rollback migration", {
        description: error.message,
      });
    }
  };

  const handleDelete = async (version: string, name: string) => {
    try {
      await migrationService.deleteMigration(dbId, version, projectId);
      toast.success("Migration deleted successfully", {
        description: `Deleted migration: ${name}`,
      });
      await invalidateDatabase(dbId);
    } catch (error: any) {
      toast.error("Failed to delete migration", {
        description: error.message,
      });
    }
  };

  const handleViewSQL = async (version: string, name: string) => {
    try {
      const sql = await migrationService.getMigrationSQL(dbId, version, projectId);
      setSqlContent(sql);
      setSelectedMigration({ version, name });
      setShowSQLDialog(true);
    } catch (error: any) {
      toast.error("Failed to load migration SQL", {
        description: error.message,
      });
    }
  };

  return {
    allMigrations,
    baselined,
    selectedMigration,
    showSQLDialog,
    sqlContent,
    local,
    applied,
    isRefreshing,
    handleRefresh,
    handleApply,
    handleRollback,
    handleDelete,
    handleViewSQL,
    setShowSQLDialog,
  };
}
