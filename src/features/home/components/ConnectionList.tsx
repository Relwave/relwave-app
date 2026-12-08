import React, { useState, useMemo } from "react";
import {
  Plus,
  Search,
  Trash2,
  Zap,
  Folder,
  ChevronRight,
  ChevronDown,
  MoreVertical,
  Edit2,
  FolderPlus,
  GripVertical,
  FolderMinus,
  Shield,
  FolderInput,
  X,
  Settings as SettingsIcon,
  CircleDot,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ConnectionStatus } from "./ConnectionStatus";
import { ConnectionListProps } from "../types";
import { Spinner } from "@/components/ui/spinner";
import { DatabaseLogo, getDatabaseMeta } from "@/lib/databases";
import { useConnectionGroups, ConnectionGroup } from "../hooks/useConnectionGroups";
import {
  DndContext,
  DragOverlay,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragStartEvent,
  DragEndEvent,
  useDroppable,
  defaultDropAnimationSideEffects,
} from "@dnd-kit/core";
import {
  useSortable,
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { DatabaseConnection } from "@/features/database/types";
import { InputDialog } from "@/components/shared/InputDialog";
import { SettingsDialog } from "@/features/settings/components";
import { UnlinkedProjectItem } from "@/features/project/components/UnlinkedProjectItem";

// --- Components ---

function DraggableConnectionItem({
  db,
  connectionStatus,
  isSelected,
  isInGroup,
  onClick,
  onHover,
  onDelete,
  onTest,
  onRemoveFromGroup,
}: {
  db: DatabaseConnection;
  connectionStatus?: string;
  isSelected: boolean;
  isInGroup: boolean;
  onClick: () => void;
  onHover: () => void;
  onDelete: (id: string, name: string) => void;
  onTest: (id: string, name: string) => void;
  onRemoveFromGroup?: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: db.id,
    data: {
      type: "connection",
      db,
    },
  });

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
  };

  const menuItems = (
    <>
      <DropdownMenuItem onClick={() => onTest(db.id, db.name)} className="gap-2">
        <Zap className="h-4 w-4" />
        Test Connection
      </DropdownMenuItem>
      {isInGroup && onRemoveFromGroup && (
        <DropdownMenuItem onClick={() => onRemoveFromGroup(db.id)} className="gap-2">
          <FolderMinus className="h-4 w-4" />
          Remove from Group
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => onDelete(db.id, db.name)}
        className="gap-2 text-destructive focus:text-destructive"
      >
        <Trash2 className="h-4 w-4" />
        Remove from Project
      </DropdownMenuItem>
    </>
  );

  return (
    <div ref={setNodeRef} style={style} className="group/item relative">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "flex items-center gap-1 rounded-md pr-8",
              isSelected ? "bg-selection" : "hover:bg-accent",
            )}
          >
            <button
              {...attributes}
              {...listeners}
              aria-label={"Move " + db.name}
              className="control-focus touch-none cursor-grab rounded p-1 text-muted-foreground opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
            >
              <GripVertical className="size-3" />
            </button>
            <button
              type="button"
              onClick={onClick}
              onMouseEnter={onHover}
              aria-pressed={isSelected}
              className="control-focus flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-left"
            >
              <DatabaseLogo type={db.type} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-normal" title={db.name}>
                  {db.name}
                </span>
                <span className="grid grid-cols-[4.25rem_1fr] items-center gap-1 text-xs text-muted-foreground">
                  <span className="truncate">{getDatabaseMeta(db.type)?.name ?? db.type}</span>
                  <ConnectionStatus status={connectionStatus} />
                </span>
              </span>
              {db.ssh && <Shield className="size-3 shrink-0" aria-label="SSH tunnel" />}
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <ContextMenuItem onClick={() => onTest(db.id, db.name)} className="gap-2">
            <Zap className="h-4 w-4" />
            Test Connection
          </ContextMenuItem>
          {isInGroup && onRemoveFromGroup && (
            <ContextMenuItem onClick={() => onRemoveFromGroup(db.id)} className="gap-2">
              <FolderMinus className="h-4 w-4" />
              Remove from Group
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            onClick={() => onDelete(db.id, db.name)}
            className="gap-2 text-destructive focus:text-destructive"
          >
            <Trash2 className="h-4 w-4" />
            Remove from Project
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {/* Inline Actions Dropdown */}
      <div className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 transition-opacity">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={"Actions for " + db.name}
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-md"
            >
              <MoreVertical className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {menuItems}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function DroppableGroup({
  group,
  connections,
  onToggle,
  onRenameClick,
  onDelete,
  selectedDb,
  setSelectedDb,
  onDatabaseHover,
  onDeleteDb,
  onTestDb,
  onRemoveFromGroup,
  status,
}: {
  group: ConnectionGroup;
  connections: DatabaseConnection[];
  onToggle: (id: string) => void;
  onRenameClick: (group: ConnectionGroup) => void;
  onDelete: (id: string) => void;
  selectedDb: string | null;
  setSelectedDb: (id: string | null) => void;
  onDatabaseHover: (dbId: string) => void;
  onDeleteDb: (dbId: string, dbName: string) => void;
  onTestDb: (dbId: string, dbName: string) => void;
  onRemoveFromGroup: (id: string) => void;
  status: Map<string, string>;
}) {
  const { isOver, setNodeRef } = useDroppable({
    id: group.id,
    data: {
      type: "group",
      groupId: group.id,
    },
  });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-lg mb-2 transition-colors border border-transparent pb-1",
        isOver ? "bg-primary/5 border-primary/20 shadow-inner" : "",
      )}
    >
      <div className="flex items-center group/header px-1 py-0.5">
        <button
          aria-label={group.name}
          aria-expanded={!group.isCollapsed}
          onClick={() => onToggle(group.id)}
          className="p-1 hover:bg-accent rounded mr-1"
        >
          {group.isCollapsed ? (
            <ChevronRight className="h-3 w-3" />
          ) : (
            <ChevronDown className="h-3 w-3" />
          )}
        </button>
        <Folder className="h-3.5 w-3.5 mr-2 text-primary/70" />
        <span className="text-xs font-medium text-muted-foreground flex-1 truncate">
          {group.name}
        </span>
        <span className="text-xs text-muted-foreground mr-2 tabular-nums">
          {connections.length}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={"Actions for " + group.name}
              variant="ghost"
              size="icon"
              className="h-6 w-6 opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100"
            >
              <MoreVertical className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => onRenameClick(group)}>
              <Edit2 className="h-3.5 w-3.5 mr-2" /> Rename Group
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => onDelete(group.id)}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5 mr-2" /> Delete Group
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {!group.isCollapsed && (
        <div className="space-y-0.5">
          <SortableContext
            items={connections.map((c) => c.id)}
            strategy={verticalListSortingStrategy}
          >
            {connections.length === 0 ? (
              <div className="py-4 text-center text-xs text-muted-foreground">
                Empty — drag here
              </div>
            ) : (
              connections.map((db) => (
                <DraggableConnectionItem
                  key={db.id}
                  db={db}
                  connectionStatus={status.get(db.id)}
                  isSelected={selectedDb === db.id}
                  isInGroup={true}
                  onClick={() => setSelectedDb(db.id)}
                  onHover={() => onDatabaseHover(db.id)}
                  onDelete={onDeleteDb}
                  onTest={onTestDb}
                  onRemoveFromGroup={onRemoveFromGroup}
                />
              ))
            )}
          </SortableContext>
        </div>
      )}
    </div>
  );
}

// --- Main Component ---

function UngroupedDropZone({ children }: { children: React.ReactNode }) {
  const { isOver: isOverUngrouped, setNodeRef: setUngroupedRef } = useDroppable({
    id: "ungrouped",
    data: { type: "ungrouped" },
  });

  return (
    <div
      ref={setUngroupedRef}
      className={cn(
        "mt-1 first:mt-0 pt-1 first:pt-0 border-t border-border/20 rounded-lg transition-colors border border-transparent min-h-20 pb-4",
        isOverUngrouped ? "bg-primary/5 border-primary/20 shadow-inner" : "",
      )}
    >
      {children}
    </div>
  );
}

export function ConnectionList({
  databases,
  filteredDatabases,
  unlinkedProjects = [],
  loading,
  searchQuery,
  setSearchQuery,
  onlineFilter,
  setOnlineFilter,
  selectedDb,
  setSelectedDb,
  status,
  onAddClick,
  onDatabaseHover,
  onDelete,
  onTest,
  onImportClick,
}: ConnectionListProps) {
  const {
    groups,
    ungroupedIds,
    addGroup,
    deleteGroup,
    renameGroup,
    toggleGroupCollapse,
    moveConnection,
    removeFromGroup,
  } = useConnectionGroups(
    databases.map((db) => db.id),
    loading,
  );

  const [activeId, setActiveId] = useState<string | null>(null);

  // Dialog states
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [renameGroupOpen, setRenameGroupOpen] = useState(false);
  const [groupToRename, setGroupToRename] = useState<ConnectionGroup | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveId(null);

    if (over) {
      moveConnection(active.id as string, over.id as string);
    }
  };

  const filteredDatabasesById = useMemo(() => {
    const map = new Map<string, DatabaseConnection>();
    filteredDatabases.forEach((db) => map.set(db.id, db));
    return map;
  }, [filteredDatabases]);

  const ungroupedConnections = useMemo(() => {
    return ungroupedIds
      .map((id) => filteredDatabasesById.get(id))
      .filter(Boolean) as DatabaseConnection[];
  }, [ungroupedIds, filteredDatabasesById]);

  return (
    <div className="w-64 xl:w-68 shrink-0 border-r border-border flex flex-col bg-sidebar h-full overflow-hidden">
      {/* Header */}
      <div className="px-3 pt-4 pb-2">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-base font-semibold leading-7 tracking-tight">Connections</h2>
          <div className="flex items-center gap-1">
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                    aria-label="New group"
                    onClick={() => setNewGroupOpen(true)}
                  >
                    <FolderPlus className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>New Group</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>

            {onImportClick && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-foreground"
                      aria-label="Import project"
                      onClick={onImportClick}
                    >
                      <FolderInput className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    <p>Import Project</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}

            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-foreground"
                    aria-label="Add connection"
                    hidden={!databases.length}
                    onClick={onAddClick}
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Add Connection</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>

            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                    aria-label="Settings"
                    onClick={() => setSettingsOpen(true)}
                  >
                    <SettingsIcon className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Settings</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            id="connection-search"
            aria-label="Search connections"
            placeholder="Search connections"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-8 pl-8 text-ui bg-background border-border"
          />
        </div>
      </div>

      {onlineFilter && (
        <div className="px-4 pb-3 pt-3 bg-background/35 border-b border-border/50">
          <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full bg-success/10 text-success text-xs border border-success/25">
            <CircleDot className="h-3 w-3" />
            Filtered: Online only
            <button
              aria-label="Clear online filter"
              onClick={() => setOnlineFilter(false)}
              className="control-focus ml-1 rounded hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Database List */}
      <div className="flex-1 overflow-y-auto py-1 custom-scrollbar">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Spinner className="h-5 w-5" />
          </div>
        ) : filteredDatabases.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-xs text-muted-foreground">
              {databases.length === 0 ? "No connections" : "No matches"}
            </p>
          </div>
        ) : (
          <div className="space-y-1 px-2 pb-12">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragCancel={() => setActiveId(null)}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
            >
              {/* Groups */}
              {groups.map((group) => (
                <DroppableGroup
                  key={group.id}
                  group={group}
                  connections={
                    group.connectionIds
                      .map((id) => filteredDatabasesById.get(id))
                      .filter(Boolean) as DatabaseConnection[]
                  }
                  onToggle={toggleGroupCollapse}
                  onRenameClick={(g) => {
                    setGroupToRename(g);
                    setRenameGroupOpen(true);
                  }}
                  onDelete={deleteGroup}
                  selectedDb={selectedDb}
                  setSelectedDb={setSelectedDb}
                  onDatabaseHover={onDatabaseHover}
                  onDeleteDb={onDelete}
                  onTestDb={onTest}
                  onRemoveFromGroup={removeFromGroup}
                  status={status}
                />
              ))}

              {/* Ungrouped */}
              <UngroupedDropZone>
                {groups.length > 0 && (
                  <div className="px-2 mb-2">
                    <span className="text-xs font-medium text-muted-foreground">Ungrouped</span>
                  </div>
                )}
                <div className="space-y-0.5">
                  <SortableContext
                    items={ungroupedConnections.map((c) => c.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    {ungroupedConnections.map((db) => (
                      <DraggableConnectionItem
                        key={db.id}
                        db={db}
                        connectionStatus={status.get(db.id)}
                        isSelected={selectedDb === db.id}
                        isInGroup={false}
                        onClick={() => setSelectedDb(db.id)}
                        onHover={() => onDatabaseHover(db.id)}
                        onDelete={onDelete}
                        onTest={onTest}
                      />
                    ))}
                  </SortableContext>
                </div>
              </UngroupedDropZone>
              <DragOverlay
                dropAnimation={{
                  sideEffects: defaultDropAnimationSideEffects({
                    styles: {
                      active: {
                        opacity: "0.3",
                      },
                    },
                  }),
                }}
              >
                {activeId ? (
                  <div className="opacity-90 scale-[1.02] pointer-events-none transition-transform duration-200">
                    <div className="flex items-center gap-2 px-3 py-2 bg-sidebar border border-primary/40 shadow-2xl rounded-md min-w-56 backdrop-blur-xl ring-1 ring-white/5">
                      <GripVertical className="h-3 w-3 text-primary/50" />
                      <div
                        className={cn(
                          "h-2 w-2 rounded-full ring-2",
                          status.get(activeId) === "connected"
                            ? "bg-emerald-500 ring-emerald-500/20 motion-safe:animate-pulse"
                            : "bg-muted-foreground/30 ring-muted/20",
                        )}
                      />
                      <span className="text-sm font-semibold truncate text-foreground">
                        {filteredDatabasesById.get(activeId)?.name}
                      </span>
                    </div>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </div>
        )}
        {/* Unlinked Projects Section */}
        {unlinkedProjects && unlinkedProjects.length > 0 && (
          <div className="mt-4 pt-2 border-t border-border/20 rounded-lg">
            <div className="px-2 mb-2">
              <span className="text-xs font-medium text-muted-foreground">unlinked projects</span>
            </div>
            <div className="space-y-0.5">
              {unlinkedProjects.map((project) => (
                <UnlinkedProjectItem key={project.id} project={project} />
              ))}
            </div>
          </div>
        )}
      </div>
      {/* Dialogs */}
      <InputDialog
        open={newGroupOpen}
        onOpenChange={setNewGroupOpen}
        title="New Connection Group"
        description="Create a folder to organize your database connections."
        placeholder="Group Name (e.g. Production)"
        confirmLabel="Create Group"
        onConfirm={addGroup}
      />

      {groupToRename && (
        <InputDialog
          open={renameGroupOpen}
          onOpenChange={setRenameGroupOpen}
          title="Rename Group"
          defaultValue={groupToRename.name}
          confirmLabel="Save"
          onConfirm={(name) => renameGroup(groupToRename.id, name)}
        />
      )}

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}
