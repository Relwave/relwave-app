import * as React from "react";
import { useNavigate, useLocation } from "react-router-dom";
import {
  Settings,
  Table as TableIcon,
  Terminal,
  Home,
  FolderOpen,
  Moon,
  Sun,
  Palette,
  Plus,
  Search,
  Clock,
} from "lucide-react";

import { Command } from "cmdk";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useDatabases, useTables } from "@/features/project/hooks/useDbQueries";
import { useProjects } from "@/features/project/hooks/useProjectQueries";
import { useTheme } from "@/components/providers/ThemeProvider";
import { cn } from "@/lib/utils";
import { SettingsDialog } from "@/features/settings/components";
import { themeVariants } from "@/lib/themes";
import { getDatabasePanelItems } from "./panelItems";
import { DatabaseLogo } from "@/lib/databases";

// ─── Types ────────────────────────────────────────────────────────────────────

type ItemType = "page" | "connection" | "project" | "action" | "table";

interface RecentItem {
  id: string;
  type: ItemType;
  label: string;
  path?: string;
  dbType?: string;
  timestamp: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const RECENT_ITEMS_KEY = "relwave-recent-commands";
const MAX_RECENT = 5;

const TYPE_LABELS: Record<ItemType, string> = {
  page: "PAGE",
  connection: "DB",
  project: "PROJ",
  action: "CMD",
  table: "TBL",
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function ItemBadge({ type }: { type: ItemType }) {
  return (
    <span
      className={cn(
        "ml-auto shrink-0 rounded border px-1.5 py-[2px]",
        "font-mono text-[9.5px] font-medium tracking-[0.12em]",
        "border-border text-muted-foreground",
      )}
    >
      {TYPE_LABELS[type]}
    </span>
  );
}

function KbdHint({ keys }: { keys: string[] }) {
  return (
    <div className="flex items-center gap-0.5">
      {keys.map((k, i) => (
        <React.Fragment key={k}>
          {i > 0 && <span className="font-mono text-[9px] text-muted-foreground mx-px">+</span>}
          <kbd
            className={cn(
              "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border",
              "border-sidebar-border bg-sidebar px-1",
              "font-mono text-[10px] font-medium text-muted-foreground/70",
              "leading-none",
            )}
          >
            {k}
          </kbd>
        </React.Fragment>
      ))}
    </div>
  );
}

/** Empty state shown when search returns nothing. */
function EmptyState({ query }: { query: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <div className="flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-sidebar-border text-muted-foreground">
        <Search className="h-3.5 w-3.5" />
      </div>
      <div className="space-y-0.5">
        <p className="font-sans text-[13px] font-medium text-foreground/50 tracking-tight">
          No results
        </p>
        <p className="font-mono text-[11px] text-muted-foreground">&ldquo;{query}&rdquo;</p>
      </div>
    </div>
  );
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;

  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);

  if (idx === -1) return <>{text}</>;

  return (
    <>
      {text.slice(0, idx)}
      <span className="font-semibold text-primary">{text.slice(idx, idx + query.length)}</span>
      {text.slice(idx + query.length)}
    </>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function CommandPalette() {
  const [open, setOpen] = React.useState(false);
  const opener = React.useRef<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, setTheme } = useTheme();

  const { data: databases = [] } = useDatabases();
  const { data: projects = [] } = useProjects();

  const dbId = React.useMemo(() => {
    const parts = location.pathname.split("/");
    if (parts.length === 2 && parts[1] && !["settings"].includes(parts[1])) {
      return parts[1];
    }
    return null;
  }, [location.pathname]);

  const { data: tables = [] } = useTables(dbId ?? undefined);

  // ── Recent items ────────────────────────────────────────────────────────────
  const [recentItems, setRecentItems] = React.useState<RecentItem[]>([]);

  React.useEffect(() => {
    try {
      const saved = localStorage.getItem(RECENT_ITEMS_KEY);
      if (saved) setRecentItems(JSON.parse(saved));
    } catch {
      /* ignore */
    }
  }, []);

  const addToRecent = React.useCallback((item: Omit<RecentItem, "timestamp">) => {
    setRecentItems((prev) => {
      const filtered = prev.filter((i) => i.id !== item.id);
      const updated = [{ ...item, timestamp: Date.now() }, ...filtered].slice(0, MAX_RECENT);
      localStorage.setItem(RECENT_ITEMS_KEY, JSON.stringify(updated));
      return updated;
    });
  }, []);

  const clearRecent = React.useCallback(() => {
    setRecentItems([]);
    localStorage.removeItem(RECENT_ITEMS_KEY);
  }, []);

  // ── Keyboard shortcut ───────────────────────────────────────────────────────
  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        if (
          e.defaultPrevented ||
          (!open && document.querySelector('[role="dialog"], [role="alertdialog"]'))
        )
          return;
        if (!open)
          opener.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    const show = () => setOpen(true);
    window.addEventListener("relwave:open-command-palette", show);
    document.addEventListener("keydown", down);
    return () => {
      document.removeEventListener("keydown", down);
      window.removeEventListener("relwave:open-command-palette", show);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) setSearch("");
  }, [open]);

  const runCommand = React.useCallback(
    (command: () => void, item?: Omit<RecentItem, "timestamp">) => {
      setOpen(false);
      command();
      if (item) addToRecent(item);
    },
    [addToRecent],
  );

  const pages = React.useMemo(
    () => [
      { icon: Home, label: "Dashboard", path: "/" },
      { icon: Settings, label: "Settings", path: "/settings" },
    ],
    [],
  );

  const isSearching = search.trim().length > 0;
  const showRecent = !isSearching && recentItems.length > 0;

  const activeDatabase = React.useMemo(() => {
    if (!dbId) return null;
    return databases.find((d) => d.id === dbId);
  }, [dbId, databases]);

  const workspace =
    activeDatabase &&
    getDatabasePanelItems(activeDatabase.type).find(
      (item) => item.panel === "sql-workspace" || item.panel === "mongo-workspace",
    );

  const contextLabel = React.useMemo(() => {
    if (!dbId) return null;
    return activeDatabase ? activeDatabase.name : dbId;
  }, [dbId, activeDatabase]);

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (
            opener.current?.isConnected &&
            !document.querySelector(
              '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
            )
          )
            opener.current.focus();
        }}
        showCloseButton={false}
        className="overflow-hidden p-0 shadow-2xl border-sidebar-border bg-popover max-w-[560px]"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <Command
          label="Search commands"
          className="flex h-full w-full flex-col overflow-hidden rounded-md bg-transparent"
          shouldFilter
          loop
        >
          {/* ── Search bar ───────────────────────────────────────────────── */}
          <div className="flex items-center gap-2 border-b border-sidebar-border px-3">
            <Search className="h-[15px] w-[15px] shrink-0 text-muted-foreground/60" />

            <Command.Input
              placeholder="Search commands, pages, connections…"
              className={cn(
                "flex h-12 w-full bg-transparent py-3 outline-none",
                "font-sans text-[14px] font-normal tracking-[-0.01em]",
                "placeholder:text-muted-foreground text-foreground",
              )}
              value={search}
              onValueChange={setSearch}
            />

            {/* Active DB context pill */}
            {contextLabel && !isSearching && (
              <div
                className={cn(
                  "flex items-center gap-1.5 rounded border border-sidebar-border bg-sidebar/60 px-2 py-1",
                  "font-mono text-[10.5px] text-muted-foreground/60 whitespace-nowrap",
                )}
              >
                <DatabaseLogo type={activeDatabase?.type} className="w-3.5 h-3.5 shrink-0" />
                <span className="max-w-36 truncate" title={contextLabel}>
                  {contextLabel}
                </span>
              </div>
            )}

            {isSearching && (
              <button
                onClick={() => setSearch("")}
                className="font-sans text-[11px] font-medium text-muted-foreground hover:text-muted-foreground transition-colors shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          {/* ── List ─────────────────────────────────────────────────────── */}
          <Command.List className="max-h-[min(420px,calc(100dvh-9rem))] overflow-y-auto overflow-x-hidden p-1.5 scrollbar-thin">
            <Command.Empty>{<EmptyState query={search} />}</Command.Empty>

            {/* Recent */}
            {showRecent && (
              <Command.Group
                heading={
                  <GroupHeading
                    label="Recent"
                    icon={<Clock className="h-3 w-3" />}
                    action={
                      <button
                        onClick={clearRecent}
                        className="font-mono text-[9.5px] tracking-wide text-muted-foreground hover:text-muted-foreground/70 transition-colors uppercase"
                      >
                        Clear
                      </button>
                    }
                  />
                }
              >
                {recentItems.map((item) => {
                  const itemDbType = item.dbType || databases.find((d) => d.id === item.id)?.type;
                  return (
                    <CommandItem
                      key={`recent-${item.id}`}
                      itemId={`recent-${item.id}`}
                      iconNode={
                        item.type === "connection" ? (
                          <DatabaseLogo type={itemDbType} className="w-3.5 h-3.5 shrink-0" />
                        ) : undefined
                      }
                      icon={
                        item.type === "project"
                          ? FolderOpen
                          : item.type === "page"
                            ? Home
                            : undefined
                      }
                      label={item.label}
                      type={item.type}
                      query={search}
                      onSelect={() => {
                        if (item.path === "/settings")
                          runCommand(() => setSettingsOpen(true), item);
                        else if (item.path) runCommand(() => navigate(item.path!), item);
                      }}
                    />
                  );
                })}
              </Command.Group>
            )}

            {/* Pages */}
            <Command.Group heading={<GroupHeading label="Pages" />}>
              {pages.map((page) => (
                <CommandItem
                  key={page.path}
                  icon={page.icon}
                  label={page.label}
                  type="page"
                  query={search}
                  onSelect={() => {
                    if (page.path === "/settings") {
                      runCommand(() => setSettingsOpen(true), {
                        id: page.path,
                        type: "page",
                        label: page.label,
                        path: page.path,
                      });
                    } else {
                      runCommand(() => navigate(page.path), {
                        id: page.path,
                        type: "page",
                        label: page.label,
                        path: page.path,
                      });
                    }
                  }}
                />
              ))}
            </Command.Group>

            {/* Connections */}
            {databases.length > 0 && (
              <Command.Group heading={<GroupHeading label="Connections" />}>
                {databases.map((db) => (
                  <CommandItem
                    key={db.id}
                    itemId={db.id}
                    iconNode={<DatabaseLogo type={db.type} className="w-3.5 h-3.5 shrink-0" />}
                    label={db.name}
                    type="connection"
                    query={search}
                    meta={`${db.type} · ${db.host || (db as any).database || ""}`}
                    onSelect={() =>
                      runCommand(() => navigate(`/${db.id}`), {
                        id: db.id,
                        type: "connection",
                        label: db.name,
                        path: `/${db.id}`,
                        dbType: db.type,
                      })
                    }
                  />
                ))}
              </Command.Group>
            )}

            {/* Tables */}
            {tables.length > 0 && (
              <Command.Group
                heading={<GroupHeading label={`Tables · ${contextLabel ?? dbId}`} mono />}
              >
                {tables.map((table) => (
                  <CommandItem
                    key={`${dbId}-${table.schema}-${table.name}`}
                    itemId={JSON.stringify([table.schema, table.name])}
                    icon={TableIcon}
                    label={table.name}
                    type="table"
                    query={search}
                    meta={table.schema}
                    onSelect={() => runCommand(() => navigate(`/${dbId}`))}
                  />
                ))}
              </Command.Group>
            )}

            {/* Projects — navigate to linked database */}
            {projects.length > 0 && (
              <Command.Group heading={<GroupHeading label="Projects" />}>
                {projects.map((project) => (
                  <CommandItem
                    key={project.id}
                    itemId={project.id}
                    icon={FolderOpen}
                    label={project.name}
                    type="project"
                    query={search}
                    onSelect={() =>
                      runCommand(() => navigate(`/${project.databaseId}`), {
                        id: project.id,
                        type: "project",
                        label: project.name,
                        path: `/${project.databaseId}`,
                      })
                    }
                  />
                ))}
              </Command.Group>
            )}

            {/* Actions */}
            <Command.Group heading={<GroupHeading label="Actions" />}>
              <CommandItem
                icon={Plus}
                label="New Connection"
                type="action"
                query={search}
                onSelect={() =>
                  runCommand(() => navigate("/", { state: { openAddConnection: true } }))
                }
              />

              {dbId && workspace && (
                <CommandItem
                  icon={Terminal}
                  label={`Open ${workspace.label}`}
                  type="action"
                  query={search}
                  meta={contextLabel ?? dbId}
                  onSelect={() =>
                    runCommand(() =>
                      navigate(`/${dbId}`, { state: { activePanel: workspace.panel } }),
                    )
                  }
                />
              )}

              <CommandItem
                icon={theme === "light" ? Moon : Sun}
                label={`Switch to ${theme === "light" ? "Dark" : "Light"} Mode`}
                type="action"
                query={search}
                onSelect={() => runCommand(() => setTheme(theme === "light" ? "dark" : "light"))}
              />

              {Object.entries(themeVariants).map(([variant, name]) => (
                <CommandItem
                  key={`theme-${variant}`}
                  icon={Palette}
                  label={`Theme: ${name}`}
                  type="action"
                  query={search}
                  onSelect={() =>
                    runCommand(() => {
                      document.documentElement.setAttribute("data-theme-variant", variant);
                      localStorage.setItem("relwave-theme-variant", variant);
                    })
                  }
                />
              ))}
            </Command.Group>
          </Command.List>

          {/* ── Footer ───────────────────────────────────────────────────── */}
          <div className="flex items-center justify-between border-t border-sidebar-border px-3 py-2">
            <div className="flex items-center gap-3">
              {[
                { keys: ["↑", "↓"], label: "navigate" },
                { keys: ["↵"], label: "select" },
                { keys: ["esc"], label: "close" },
              ].map(({ keys, label }) => (
                <span key={label} className="flex items-center gap-1.5">
                  <KbdHint keys={keys} />
                  <span className="font-sans text-[10.5px] text-muted-foreground">{label}</span>
                </span>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <KbdHint keys={[/Mac/i.test(navigator.platform) ? "⌘" : "Ctrl", "K"]} />
            </div>
          </div>
        </Command>
      </DialogContent>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </Dialog>
  );
}

// ─── GroupHeading ─────────────────────────────────────────────────────────────

function GroupHeading({
  label,
  icon,
  action,
  mono = false,
}: {
  label: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between">
      <span
        className={cn(
          "flex items-center gap-1.5",
          mono
            ? "font-mono text-[10px] font-medium tracking-[0.06em] text-muted-foreground"
            : "font-sans  text-[10px] font-semibold tracking-[0.1em] text-muted-foreground uppercase",
        )}
      >
        {icon}
        {label}
      </span>
      {action}
    </div>
  );
}

// ─── CommandItem ──────────────────────────────────────────────────────────────

interface CommandItemProps {
  icon?: React.ElementType;
  iconNode?: React.ReactNode;
  label: string;
  type: ItemType;
  query: string;
  meta?: string;
  suffix?: React.ReactNode;
  onSelect: () => void;
  itemId?: string;
}

function CommandItem({
  icon: Icon,
  iconNode,
  label,
  type,
  query,
  meta,
  suffix,
  onSelect,
  itemId,
}: CommandItemProps) {
  return (
    <Command.Item
      value={JSON.stringify([type, itemId ?? label, label])}
      onSelect={onSelect}
      className={cn(
        "group flex cursor-default select-none items-center gap-2.5 rounded-md px-2.5 py-[7px]",
        "outline-none transition-colors",
        "data-[selected='true']:bg-selection data-[selected='true']:text-foreground",
        "text-foreground",
      )}
    >
      <div
        className={cn(
          "flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded border",
          type === "connection"
            ? "border-sidebar-border/80 bg-background/50 shadow-2xs"
            : "border-border text-muted-foreground",
        )}
      >
        {iconNode ? iconNode : Icon ? <Icon className="h-3 w-3" /> : null}
      </div>

      <span className="flex-1 truncate text-ui">
        <HighlightMatch text={label} query={query} />
      </span>

      {meta && (
        <span className="shrink-0 truncate font-mono text-[10.5px] text-muted-foreground max-w-[130px]">
          {meta}
        </span>
      )}

      {/* Badge or custom suffix */}
      {suffix ?? <ItemBadge type={type} />}
    </Command.Item>
  );
}
