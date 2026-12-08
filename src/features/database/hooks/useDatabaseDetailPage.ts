// features/database/hooks/useDatabaseDetailPage.ts

import { useCallback, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { PanelType } from "@/components/layout/VerticalIconBar";

export const useDatabaseDetailPage = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const activePanel: PanelType = location.state?.activePanel ?? "data";
  const setActivePanel = useCallback(
    (panel: PanelType) => {
      navigate(location.pathname + location.search + location.hash, {
        replace: true,
        state: { ...location.state, activePanel: panel },
      });
    },
    [location, navigate],
  );

  const [migrationsOpen, setMigrationsOpen] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const [indexHealthOpen, setIndexHealthOpen] = useState(false);
  const [insertDialogOpen, setInsertDialogOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const toggleSidebar = () => setSidebarOpen((prev) => !prev);

  return {
    activePanel,
    setActivePanel,
    migrationsOpen,
    setMigrationsOpen,
    chartOpen,
    setChartOpen,
    indexHealthOpen,
    setIndexHealthOpen,
    insertDialogOpen,
    setInsertDialogOpen,
    sidebarOpen,
    toggleSidebar,
  };
};
