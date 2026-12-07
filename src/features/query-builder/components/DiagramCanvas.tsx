import ReactFlow, { Background, BackgroundVariant, Controls } from "reactflow";
import { Table2, X, Trash2 } from "lucide-react";
import { QueryTableNode } from "./QueryTableNode";
import { DiagramCanvasProps } from "../types";

const nodeTypes = {
  table: QueryTableNode,
};

export function DiagramCanvas({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onRemoveTable,
  selectedEdge,
  menuPosition,
  onEdgeClick,
  onUpdateJoinType,
  onCloseMenu,
  onDeleteEdge,
}: DiagramCanvasProps) {
  const sourceTable =
    selectedEdge?.data?.sourceTable || selectedEdge?.source?.replace(/^table-/, "");
  const targetTable =
    selectedEdge?.data?.targetTable || selectedEdge?.target?.replace(/^table-/, "");
  const sourceCol = selectedEdge?.data?.sourceColumn || "id";
  const targetCol = selectedEdge?.data?.targetColumn || "id";

  return (
    <div className="flex-1 relative min-h-75 bg-background">
      {/* Edge Join Type Menu */}
      {menuPosition && selectedEdge && (
        <>
          <div className="fixed inset-0 z-40" onClick={onCloseMenu} />
          <div
            className="fixed z-50 bg-popover border border-border rounded-lg shadow-md p-2 min-w-44"
            style={{ left: menuPosition.x, top: menuPosition.y }}
          >
            <div className="text-metadata font-semibold text-muted-foreground uppercase px-2 mb-1">
              Join Condition
            </div>
            <div className="text-metadata font-mono px-2 py-1 mb-1.5 bg-card rounded border border-border text-foreground truncate">
              {sourceTable}.{sourceCol} = {targetTable}.{targetCol}
            </div>

            <div className="text-metadata font-semibold text-muted-foreground uppercase px-2 mb-1">
              Join Type
            </div>
            {[
              { type: "INNER", color: "hsl(var(--primary))" },
              { type: "LEFT", color: "#10B981" },
              { type: "RIGHT", color: "#F59E0B" },
              { type: "FULL", color: "#8B5CF6" },
            ].map(({ type, color }) => {
              const currentJoin = selectedEdge.data?.joinType || "INNER";
              const isSelected = currentJoin === type;
              return (
                <button
                  key={type}
                  onClick={() => onUpdateJoinType(type as any)}
                  className={`w-full text-left px-2 py-1 text-ui hover:bg-accent rounded flex items-center justify-between transition-colors ${
                    isSelected ? "bg-accent font-medium text-foreground" : "text-muted-foreground"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
                    {type}
                  </span>
                  {isSelected && <span className="text-metadata text-primary">✓</span>}
                </button>
              );
            })}

            {onDeleteEdge && (
              <>
                <div className="my-1 border-t border-border" />
                <button
                  onClick={() => onDeleteEdge(selectedEdge.id)}
                  className="w-full text-left px-2 py-1 text-ui text-destructive hover:bg-destructive/10 rounded flex items-center gap-2 transition-colors"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete Join
                </button>
              </>
            )}
          </div>
        </>
      )}

      {/* Added Tables Pills */}
      {nodes.length > 0 && (
        <div className="absolute top-3 left-3 z-10 flex flex-wrap gap-1.5">
          {nodes.map((node) => (
            <span
              key={node.id}
              className="inline-flex items-center gap-1 bg-card border border-border text-metadata font-mono px-2 py-1 rounded-md shadow-sm"
            >
              <Table2 className="h-3 w-3 text-primary" />
              {node.data.tableName}
              <button
                onClick={() => onRemoveTable(node.id)}
                className="ml-0.5 text-muted-foreground hover:text-destructive"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onEdgeClick={onEdgeClick}
        nodeTypes={nodeTypes}
        fitView
        className="bg-background hairline-grid"
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} className="opacity-30" />
        <Controls className="bg-card border border-border" />
      </ReactFlow>

      {/* Empty State */}
      {nodes.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="text-center rounded-lg border border-border bg-card p-6 shadow-sm">
            <Table2 className="h-10 w-10 mx-auto text-muted-foreground/30 mb-3" />
            <p className="text-ui text-muted-foreground">Click tables from sidebar to add them</p>
            <p className="text-metadata text-muted-foreground/70 mt-1">
              Connect tables to create joins
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
