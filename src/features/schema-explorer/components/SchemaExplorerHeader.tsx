import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Plus, Database, Trash2, Settings } from "lucide-react";
import { ObsidianIcon } from "@/features/obsidian/components/ObsidianIcon";
import CreateTableDialog from "./CreateTableDialog";
import AddIndexesDialog from "./AddIndexesDialog";
import DropTableDialog from "./DropTableDialog";
import AlterTableDialog from "./AlterTableDialog";
import { AnalyzeSchemaButton } from "./AnalyzeSchemaButton";
import { ObsidianExportDialog } from "@/features/obsidian/components/ObsidianExportDialog";

interface SchemaExplorerHeaderProps {
  dbId: string;
  database: {
    name: string;
    schemas?: Array<{
      name?: string;
      tables: Array<{
        name: string;
        columns: Array<{
          name: string;
          type: string;
          nullable?: boolean;
          isPrimaryKey?: boolean;
          isForeignKey?: boolean;
        }>;
      }>;
    }>;
  };
  onTableCreated?: () => void;
  selectedTable?: { schema: string; name: string; columns: string[] } | null;
}

const SchemaExplorerHeader = ({
  dbId,
  database,
  onTableCreated,
  selectedTable,
}: SchemaExplorerHeaderProps) => {
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [addIndexesOpen, setAddIndexesOpen] = useState(false);
  const [dropTableOpen, setDropTableOpen] = useState(false);
  const [alterTableOpen, setAlterTableOpen] = useState(false);
  const [obsidianExportOpen, setObsidianExportOpen] = useState(false);

  const defaultSchema = selectedTable?.schema || database.schemas?.[0]?.name || "public";

  return (
    <div>
      <header className="h-11 border-b border-border bg-background flex items-center justify-between px-4 shrink-0">
        <div className="w-full flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <Database className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-ui font-medium truncate">{database.name || "Database"}</span>
            <span className="text-muted-foreground">•</span>
            <span className="text-ui font-medium text-foreground whitespace-nowrap">
              Schema Explorer
            </span>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 shrink-0">
            {/* AI Analyze Schema */}
            {database.schemas && database.schemas.length > 0 && (
              <AnalyzeSchemaButton schemaData={database as any} dbId={dbId} />
            )}

            {/* Obsidian Export */}
            <Button
              onClick={() => setObsidianExportOpen(true)}
              variant="outline"
              className="gap-1.5 h-7"
              size="sm"
            >
              <ObsidianIcon className="h-3.5 w-3.5" />
              Obsidian
            </Button>

            {/* Table Actions - only show if table is selected */}
            {selectedTable && (
              <>
                <Button
                  onClick={() => setAlterTableOpen(true)}
                  variant="outline"
                  className="gap-1.5 h-7"
                  size="sm"
                >
                  <Settings className="h-3.5 w-3.5" />
                  Alter Table
                </Button>

                <Button
                  onClick={() => setAddIndexesOpen(true)}
                  variant="outline"
                  className="gap-1.5 h-7"
                  size="sm"
                >
                  <Database className="h-3.5 w-3.5" />
                  Add Indexes
                </Button>

                <Button
                  onClick={() => setDropTableOpen(true)}
                  variant="outline"
                  className="gap-1.5 h-7 text-destructive hover:text-destructive hover:bg-accent"
                  size="sm"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Drop Table
                </Button>
              </>
            )}

            {/* Create Table Button */}
            <Button
              onClick={() => setCreateTableOpen(true)}
              className="gap-1.5 h-7 bg-action text-action-foreground"
              size="sm"
            >
              <Plus className="h-3.5 w-3.5" />
              Create Table
            </Button>
          </div>
        </div>
      </header>

      {/* Create Table Dialog */}
      <CreateTableDialog
        open={createTableOpen}
        onOpenChange={setCreateTableOpen}
        dbId={dbId}
        schemaName={defaultSchema}
        onSuccess={onTableCreated}
      />

      {/* Alter Table Dialog */}
      {selectedTable && (
        <AlterTableDialog
          open={alterTableOpen}
          onOpenChange={setAlterTableOpen}
          dbId={dbId}
          schemaName={selectedTable.schema}
          tableName={selectedTable.name}
          availableColumns={selectedTable.columns}
          onSuccess={onTableCreated}
        />
      )}

      {/* Add Indexes Dialog */}
      {selectedTable && (
        <AddIndexesDialog
          open={addIndexesOpen}
          onOpenChange={setAddIndexesOpen}
          dbId={dbId}
          schemaName={selectedTable.schema}
          tableName={selectedTable.name}
          availableColumns={selectedTable.columns}
          onSuccess={onTableCreated}
        />
      )}

      {/* Drop Table Dialog */}
      {selectedTable && (
        <DropTableDialog
          open={dropTableOpen}
          onOpenChange={setDropTableOpen}
          dbId={dbId}
          schemaName={selectedTable.schema}
          tableName={selectedTable.name}
          onSuccess={onTableCreated}
        />
      )}

      {/* Obsidian Export Dialog */}
      <ObsidianExportDialog
        open={obsidianExportOpen}
        onOpenChange={setObsidianExportOpen}
        dbId={dbId}
        dbName={database.name}
        selectedObjects={
          selectedTable ? [`${selectedTable.schema}.${selectedTable.name}`] : undefined
        }
      />
    </div>
  );
};

export default SchemaExplorerHeader;
