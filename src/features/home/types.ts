import { DatabaseConnection, DiscoveredDatabase } from "@/features/database/types";

export function connectionStatusLabel(status: string | undefined) {
  if (status === undefined) return "Checking…";
  if (status === "unavailable") return "Unavailable";
  return status === "connected" ? "Online" : "Offline";
}

export interface ConnectionListProps {
  databases: DatabaseConnection[];
  filteredDatabases: DatabaseConnection[];
  unlinkedProjects?: any[];
  loading: boolean;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  onlineFilter: boolean;
  setOnlineFilter: (filter: boolean) => void;
  selectedDb: string | null;
  setSelectedDb: (id: string | null) => void;
  status: Map<string, string>;
  onAddClick: () => void;
  onDatabaseHover: (dbId: string) => void;
  onDelete: (dbId: string, dbName: string) => void;
  onTest: (dbId: string, dbName: string) => void;
  onImportClick?: () => void;
  onRelinkProject?: (projectId: string, newDatabaseId: string) => void;
  onDeleteProject?: (projectId: string) => void;
}

export interface DatabasePreviewProps {
  database: DatabaseConnection;
  connectionStatus?: string;
  tables: number | string | undefined;
  size: string | number | undefined;
  onTest: () => void;
  onOpen: () => void;
  onDelete: () => void;
  onBack: () => void;
}

export interface WelcomeViewProps {
  databases: DatabaseConnection[];
  recentDatabases: DatabaseConnection[];
  status: Map<string, string>;
  connectedCount: number;
  totalTables: number | string;
  totalSize: string;
  statsLoading: boolean;
  onAddClick: () => void;
  onSelectDb: (id: string) => void;
  onDatabaseHover: (dbId: string) => void;
  onDiscoveredDatabaseAdd?: (db: DiscoveredDatabase) => void;
  onOnlineFilterClick: () => void;
}

export interface AddConnectionDialogProps {
  error?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: ConnectionFormData, useUrl: boolean, connectionUrl: string) => void;
  isLoading?: boolean;
  initialData?: Partial<ConnectionFormData>;
  isDiscoveredMode?: boolean;
}

export interface DeleteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  databaseName: string | undefined;
  onConfirm: () => void;
}

export interface ConnectionFormData {
  name: string;
  type: string;
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
  sslmode: string;
  ssl: boolean;
  readOnly?: boolean;
  url?: string;
  useSsh: boolean;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshAuthMethod: "password" | "privateKey";
  sshPassword?: string;
  sshPrivateKeyPath?: string;
  sshPassphrase?: string;
}

export const INITIAL_FORM_DATA: ConnectionFormData = {
  name: "",
  type: "",
  host: "",
  port: "",
  user: "",
  password: "",
  database: "",
  sslmode: "",
  ssl: false,
  readOnly: false,
  url: "",
  useSsh: false,
  sshHost: "",
  sshPort: "22",
  sshUser: "",
  sshAuthMethod: "password",
  sshPassword: "",
  sshPrivateKeyPath: "",
  sshPassphrase: "",
};

export const REQUIRED_FIELDS = ["name", "type", "host", "port", "user", "database"];
export const SQLITE_REQUIRED_FIELDS = ["name", "type", "database"];
export const DUCKDB_REQUIRED_FIELDS = ["name", "type", "database"];
export const CLICKHOUSE_REQUIRED_FIELDS = ["name", "type", "url"];
export const MONGODB_REQUIRED_FIELDS = ["name", "type", "host", "port"];
export const REDIS_REQUIRED_FIELDS = ["name", "type", "host", "port"];
