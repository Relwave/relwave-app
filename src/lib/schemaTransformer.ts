import {
  ColumnDetails,
  DatabaseSchemaDetails,
  ForeignKeyInfo,
  TableSchemaDetails,
} from "@/features/database/types";
import type { ERNode } from "@/features/project/types";
import { Edge, MarkerType, Node } from "reactflow";
import dagre from "dagre";

interface Column extends ColumnDetails {
  fkRef?: string; // e.g., "public.roles.id"
}

interface TableNodeData {
  label: string;
  schema: string;
  columns: Column[];
  foreignKeys?: ForeignKeyInfo[];
  indexes?: TableSchemaDetails["indexes"];
  uniqueConstraints?: TableSchemaDetails["uniqueConstraints"];
  checkConstraints?: TableSchemaDetails["checkConstraints"];
  isHighlighted?: boolean;
}

export type ERLayoutMode = "hierarchy-lr" | "hierarchy-tb" | "grid-alpha";

interface TransformedERData {
  nodes: Node<TableNodeData>[];
  edges: Edge<any>[];
}

// Estimate node dimensions based on content
const getNodeDimensions = (table: TableSchemaDetails) => {
  const baseWidth = 220;
  const headerHeight = 40;
  const columnHeight = 28;
  const footerHeight = 30;

  const width = Math.max(baseWidth, table.name.length * 10 + 80);
  const height = headerHeight + table.columns.length * columnHeight + footerHeight;

  return { width, height };
};

// Apply Dagre layout for better node positioning
const applyDagreLayout = (
  nodes: Node<TableNodeData>[],
  edges: Edge<any>[],
  direction: "TB" | "LR" = "LR",
): Node<TableNodeData>[] => {
  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));
  dagreGraph.setGraph({
    rankdir: direction,
    nodesep: 80,
    ranksep: 150,
    marginx: 50,
    marginy: 50,
  });

  // Add nodes to dagre
  nodes.forEach((node) => {
    dagreGraph.setNode(node.id, {
      width: node.width || 220,
      height: node.height || 200,
    });
  });

  // Add edges to dagre
  edges.forEach((edge) => {
    dagreGraph.setEdge(edge.source, edge.target);
  });

  // Run layout
  dagre.layout(dagreGraph);

  // Apply positions back to nodes
  return nodes.map((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    return {
      ...node,
      position: {
        x: nodeWithPosition.x - (node.width || 220) / 2,
        y: nodeWithPosition.y - (node.height || 200) / 2,
      },
    };
  });
};

// Apply non-overlapping multi-column grid layout
const applyGridLayout = (nodes: Node<TableNodeData>[]): Node<TableNodeData>[] => {
  if (nodes.length === 0) return nodes;

  const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(nodes.length))));
  const positioned: Node<TableNodeData>[] = [];
  let currentY = 50;

  for (let rowStart = 0; rowStart < nodes.length; rowStart += cols) {
    const rowNodes = nodes.slice(rowStart, rowStart + cols);
    const maxRowHeight = Math.max(...rowNodes.map((n) => n.height || 200));
    let currentX = 50;

    for (const node of rowNodes) {
      const colWidth = node.width || 220;
      positioned.push({
        ...node,
        position: { x: currentX, y: currentY },
      });
      currentX += Math.max(colWidth + 60, 320);
    }

    currentY += maxRowHeight + 60;
  }

  return positioned;
};

export const transformSchemaToER = (
  schema: DatabaseSchemaDetails,
  useDagreLayout: boolean = true,
  savedLayout?: ERNode[] | null,
  layoutMode: ERLayoutMode = "hierarchy-lr",
): TransformedERData => {
  const nodes: Node<TableNodeData>[] = [];
  const edges: Edge<any>[] = [];
  let nodeIndex = 0;

  // Colors
  const PRIMARY_CYAN = "#06B6D4"; // Tailwind cyan-500
  // Build a map of column -> foreign key info for quick lookup
  const buildFkMap = (foreignKeys: ForeignKeyInfo[] = []): Map<string, ForeignKeyInfo> => {
    const map = new Map<string, ForeignKeyInfo>();
    foreignKeys.forEach((fk) => {
      map.set(fk.source_column, fk);
    });
    return map;
  };

  // Build saved layout lookup: tableId → ERNode
  const layoutMap = new Map<string, ERNode>();
  if (savedLayout) {
    savedLayout.forEach((n) => layoutMap.set(n.tableId, n));
  }

  // First pass: Create all nodes with enriched column data
  schema.schemas.forEach((schemaGroup) => {
    schemaGroup.tables.forEach((table) => {
      const tableName = `${schemaGroup.name}.${table.name}`;
      const fkMap = buildFkMap(table.foreignKeys);
      const { width, height } = getNodeDimensions(table);

      // Enrich columns with foreign key reference info
      const enrichedColumns: Column[] = table.columns.map((col) => {
        const fkInfo = fkMap.get(col.name);
        return {
          ...col,
          fkRef: fkInfo
            ? `${fkInfo.target_schema}.${fkInfo.target_table}.${fkInfo.target_column}`
            : undefined,
        };
      });

      // Use saved position if available, otherwise grid fallback
      const savedNode = layoutMap.get(tableName);
      const x = savedNode ? savedNode.x : (nodeIndex % 3) * 350;
      const y = savedNode ? savedNode.y : Math.floor(nodeIndex / 3) * 350;

      nodes.push({
        id: tableName,
        type: "table",
        position: { x, y },
        width,
        height,
        data: {
          label: table.name,
          schema: schemaGroup.name,
          columns: enrichedColumns,
          foreignKeys: table.foreignKeys,
          indexes: table.indexes,
          uniqueConstraints: table.uniqueConstraints,
          checkConstraints: table.checkConstraints,
          isHighlighted: false,
        },
      });
      nodeIndex++;
    });
  });

  // Second pass: Create edges from foreignKeys array with cardinality
  schema.schemas.forEach((schemaGroup) => {
    schemaGroup.tables.forEach((table) => {
      const sourceNodeId = `${schemaGroup.name}.${table.name}`;

      if (table.foreignKeys && table.foreignKeys.length > 0) {
        table.foreignKeys.forEach((fk) => {
          const targetNodeId = `${fk.target_schema}.${fk.target_table}`;

          if (nodes.some((n) => n.id === targetNodeId)) {
            const sourceHandleId = `${table.name}-${fk.source_column}`;
            const targetHandleId = `${fk.target_table}-${fk.target_column}`;
            const edgeId = `${fk.constraint_name}-${fk.source_column}`;

            // Determine cardinality label
            const cardinalityLabel = "N:1"; // FK is always many-to-one

            edges.push({
              id: edgeId,
              source: sourceNodeId,
              target: targetNodeId,
              sourceHandle: sourceHandleId,
              targetHandle: targetHandleId,
              animated: false,
              style: {
                stroke: PRIMARY_CYAN,
                strokeWidth: 2,
              },
              // Crow's foot marker for "many" side (source)
              markerStart: {
                type: MarkerType.ArrowClosed,
                color: PRIMARY_CYAN,
                width: 12,
                height: 12,
              },
              // Simple marker for "one" side (target)
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: PRIMARY_CYAN,
                width: 15,
                height: 15,
              },
              label: cardinalityLabel,
              labelStyle: {
                fontSize: 10,
                fontWeight: 600,
                fill: "#6b7280",
              },
              labelBgStyle: {
                fill: "rgba(255,255,255,0.9)",
                fillOpacity: 0.9,
              },
              labelBgPadding: [4, 4] as [number, number],
              labelBgBorderRadius: 4,
              type: "default",
              data: {
                constraintName: fk.constraint_name,
                updateRule: fk.update_rule,
                deleteRule: fk.delete_rule,
                sourceColumn: fk.source_column,
                targetColumn: fk.target_column,
                sourceTable: fk.source_table,
                targetTable: fk.target_table,
              },
            });
          }
        });
      }
    });
  });

  // Apply selected layout when there is NO saved layout (would overwrite user-saved positions)
  const hasSavedPositions = Boolean(savedLayout && savedLayout.length > 0);
  let layoutedNodes = nodes;

  if (!hasSavedPositions) {
    if (layoutMode === "grid-alpha") {
      const sortedNodes = [...nodes].sort(
        (a, b) => a.data.label.localeCompare(b.data.label) || a.id.localeCompare(b.id),
      );
      layoutedNodes = applyGridLayout(sortedNodes);
    } else if (useDagreLayout && edges.length > 0) {
      const direction = layoutMode === "hierarchy-tb" ? "TB" : "LR";
      layoutedNodes = applyDagreLayout(nodes, edges, direction);
    } else {
      layoutedNodes = applyGridLayout(nodes);
    }
  }

  return { nodes: layoutedNodes, edges };
};
