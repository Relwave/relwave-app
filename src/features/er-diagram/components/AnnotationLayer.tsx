import { useCallback, useEffect, useRef } from "react";
import { Tldraw, type Editor } from "tldraw";
import "tldraw/tldraw.css";
import { useTheme, type Theme } from "@/components/providers/ThemeProvider";
import { projectService } from "@/services/bridge/project";

const ANNOTATION_SAVE_DEBOUNCE_MS = 2000;

function resolveIsDark(theme: Theme): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

interface AnnotationLayerProps {
  projectId: string;
  active: boolean;
  viewport?: ViewportState;
  onWheelPanZoom?: (
    deltaX: number,
    deltaY: number,
    isZoom: boolean,
    clientX: number,
    clientY: number,
  ) => void;
}

export default function AnnotationLayer({
  projectId,
  active,
  viewport,
  onWheelPanZoom,
}: AnnotationLayerProps) {
  const { theme } = useTheme();
  const themeRef = useRef<Theme>(theme);
  themeRef.current = theme;
  const viewportRef = useRef<ViewportState | undefined>(viewport);
  viewportRef.current = viewport;
  const editorRef = useRef<Editor | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedRef = useRef(false);
  const isSyncingCameraRef = useRef(false);

  const syncEditorCamera = useCallback((editor: Editor | null, vp?: ViewportState) => {
    if (!editor || !vp || vp.zoom <= 0) return;
    isSyncingCameraRef.current = true;
    try {
      editor.setCamera({ x: vp.x / vp.zoom, y: vp.y / vp.zoom, z: vp.zoom }, { immediate: true });
    } finally {
      isSyncingCameraRef.current = false;
    }
  }, []);

  // Save current snapshot to backend (debounced)
  const scheduleSave = useCallback(() => {
    if (!projectId || !editorRef.current) return;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);

    saveTimerRef.current = setTimeout(() => {
      const editor = editorRef.current;
      if (!editor) return;

      const snapshot = editor.getSnapshot();
      projectService
        .saveProjectAnnotations(projectId, snapshot)
        .then(() => console.debug("[Annotations] Saved"))
        .catch((err) => console.warn("[Annotations] Save failed:", err.message));
    }, ANNOTATION_SAVE_DEBOUNCE_MS);
  }, [projectId]);

  // Handle tldraw mount
  const handleMount = useCallback(
    (editor: Editor) => {
      editorRef.current = editor;
      syncEditorCamera(editor, viewportRef.current);
      editor.user.updateUserPreferences({
        colorScheme: resolveIsDark(themeRef.current) ? "dark" : "light",
      });

      // Prevent tldraw from independently navigating its camera; React Flow owns the viewport
      const cleanupCameraGuard = editor.sideEffects.registerBeforeChangeHandler(
        "camera",
        (prev, next) => (isSyncingCameraRef.current ? next : prev),
      );

      // Load saved annotations
      if (projectId) {
        projectService
          .getProjectAnnotations(projectId)
          .then((file) => {
            if (file?.snapshot && Object.keys(file.snapshot).length > 0) {
              editor.loadSnapshot(file.snapshot);
              syncEditorCamera(editor, viewportRef.current);
            }
            loadedRef.current = true;
          })
          .catch((err) => {
            console.warn("[Annotations] Load failed:", err.message);
            loadedRef.current = true;
          });
      } else {
        loadedRef.current = true;
      }

      // Listen for all store changes and schedule save
      const unsubscribe = editor.store.listen(
        () => {
          if (loadedRef.current) {
            scheduleSave();
          }
        },
        { source: "user", scope: "document" },
      );

      return () => {
        cleanupCameraGuard();
        unsubscribe();
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      };
    },
    [projectId, scheduleSave, syncEditorCamera],
  );

  // Sync tldraw color scheme with app theme
  useEffect(() => {
    const syncColorScheme = () => {
      if (!editorRef.current) return;
      editorRef.current.user.updateUserPreferences({
        colorScheme: resolveIsDark(theme) ? "dark" : "light",
      });
    };

    syncColorScheme();

    if (theme !== "system") return;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    mediaQuery.addEventListener("change", syncColorScheme);
    return () => mediaQuery.removeEventListener("change", syncColorScheme);
  }, [theme]);

  // Sync tldraw camera to React Flow viewport
  useEffect(() => {
    syncEditorCamera(editorRef.current, viewport);
  }, [viewport, syncEditorCamera]);

  // Release editor focus when annotation mode ends so keyboard shortcuts stop reaching tldraw
  useEffect(() => {
    if (!active) {
      editorRef.current?.blur();
    }
  }, [active]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  return (
    <div
      className="absolute inset-0 z-20 tldraw-annotation-layer"
      style={{
        pointerEvents: active ? "auto" : "none",
      }}
      onWheelCapture={(e) => {
        if (active && onWheelPanZoom) {
          e.stopPropagation();
          onWheelPanZoom(e.deltaX, e.deltaY, e.ctrlKey || e.metaKey, e.clientX, e.clientY);
        }
      }}
    >
      <style>{`
        .tldraw-annotation-layer .tl-background,
        .tldraw-annotation-layer .tl-canvas,
        .tldraw-annotation-layer .tl-container,
        .tldraw-annotation-layer [data-testid="tldraw"] {
          background: transparent !important;
          background-color: transparent !important;
          --tl-color-background: transparent !important;
        }
      `}</style>
      <Tldraw
        licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY}
        onMount={handleMount}
        hideUi={!active}
        cameraOptions={{ wheelBehavior: "none", panSpeed: 0, zoomSpeed: 0 }}
        options={{ maxPages: 1 }}
      />
    </div>
  );
}
