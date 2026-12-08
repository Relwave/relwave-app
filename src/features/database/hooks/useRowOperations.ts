// features/database/hooks/useRowOperations.ts

import { useState, useRef } from "react";
import { toast } from "sonner";
import { databaseService } from "@/services/bridge/database";

interface UseRowOperationsProps {
  dbId: string;
  selectedTable: { name: string; schema?: string } | null;
  pageSize: number;
  refetchTableData: () => void;
}

export const useRowOperations = ({
  dbId,
  selectedTable,
  pageSize,
  refetchTableData,
}: UseRowOperationsProps) => {
  const searchRequest = useRef(0);
  // Search state
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<Record<string, any>[] | null>(null);
  const [searchResultCount, setSearchResultCount] = useState<number | undefined>(undefined);
  const [isSearching, setIsSearching] = useState(false);
  const [searchPage, setSearchPage] = useState(1);

  // Edit state
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<Record<string, any> | null>(null);
  const [primaryKeyColumn, setPrimaryKeyColumn] = useState("");

  // Delete state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingRow, setDeletingRow] = useState<Record<string, any> | null>(null);
  const [deleteRowPK, setDeleteRowPK] = useState("");
  const [deleteHasPK, setDeleteHasPK] = useState(false);

  // ---- Helpers ----

  const getSchemaName = () => selectedTable?.schema || "public";
  const getTableName = () => selectedTable?.name || "";

  const fetchPrimaryKey = async () => {
    try {
      return await databaseService.getPrimaryKeys(dbId, getSchemaName(), getTableName());
    } catch {
      return "";
    }
  };

  // ---- Search ----

  const runSearch = async (term: string, page: number, limit = pageSize) => {
    if (!term || !selectedTable) return;
    const request = ++searchRequest.current;
    setIsSearching(true);
    try {
      const result = await databaseService.searchTable({
        dbId,
        schemaName: getSchemaName(),
        tableName: getTableName(),
        searchTerm: term,
        page,
        pageSize: limit,
      });
      if (request !== searchRequest.current) return;
      setSearchResults(result.rows);
      setSearchResultCount(result.total);
    } catch (err: any) {
      if (request !== searchRequest.current) return;
      toast.error(err.message || "Search failed");
      setSearchResults(null);
      setSearchResultCount(undefined);
    } finally {
      if (request === searchRequest.current) setIsSearching(false);
    }
  };

  const handleSearch = async () => {
    setSearchPage(1);
    await runSearch(searchTerm, 1);
  };

  const handleSearchPageChange = async (page: number) => {
    setSearchPage(page);
    await runSearch(searchTerm, page);
  };

  const handleSearchChange = (term: string) => {
    searchRequest.current += 1;
    setIsSearching(false);
    setSearchTerm(term);
    if (!term) {
      setSearchResults(null);
      setSearchResultCount(undefined);
    }
  };

  const handleSearchPageSizeChange = (size: number) => {
    if (searchResults !== null && searchTerm) {
      setSearchPage(1);
      runSearch(searchTerm, 1, size);
    }
  };

  const handleSearchRefresh = () => {
    if (searchResults !== null && searchTerm) {
      setSearchPage(1);
      runSearch(searchTerm, 1);
    }
  };

  // ---- Edit ----

  const handleEditRow = async (row: Record<string, any>) => {
    try {
      const pk = await fetchPrimaryKey();
      setPrimaryKeyColumn(pk || Object.keys(row)[0] || "");
      setEditingRow(row);
      setEditDialogOpen(true);
    } catch (err: any) {
      toast.error("Cannot edit: " + (err.message || "Unknown error"));
    }
  };

  const handleEditSuccess = () => {
    refetchTableData();
    handleSearchRefresh();
    setEditDialogOpen(false);
  };

  // ---- Delete ----

  const handleDeleteRow = async (row: Record<string, any>) => {
    try {
      const pk = await fetchPrimaryKey();
      setDeletingRow(row);
      setDeleteRowPK(pk);
      setDeleteHasPK(!!pk);
      setDeleteDialogOpen(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to prepare delete");
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingRow || !selectedTable) return;
    try {
      await databaseService.deleteRow({
        dbId,
        schemaName: getSchemaName(),
        tableName: getTableName(),
        primaryKeyColumn: deleteRowPK,
        primaryKeyValue: deletingRow[deleteRowPK],
      });
      toast.success("Row deleted");
      refetchTableData();
      handleSearchRefresh();
      setDeleteDialogOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Delete failed");
    }
  };

  const isSearchActive = searchResults !== null;

  return {
    // Search
    searchTerm,
    searchResults,
    searchResultCount,
    isSearching,
    searchPage,
    isSearchActive,
    handleSearch,
    handleSearchChange,
    handleSearchPageChange,
    handleSearchPageSizeChange,
    handleSearchRefresh,

    // Edit
    editDialogOpen,
    setEditDialogOpen,
    editingRow,
    primaryKeyColumn,
    handleEditRow,
    handleEditSuccess,

    // Delete
    deleteDialogOpen,
    setDeleteDialogOpen,
    deletingRow,
    deleteRowPK,
    deleteHasPK,
    handleDeleteRow,
    handleConfirmDelete,
  };
};
