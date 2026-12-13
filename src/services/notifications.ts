const NOTIFICATIONS_ENABLED_KEY = "relwave_notifications_enabled";

let inMemoryPreference: boolean | null = null;

/**
 * Returns `true` when running inside the Tauri desktop webview runtime.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Returns whether desktop notifications are enabled by user preference.
 * Defaults to `true` when unset; safe to call in non-browser environments.
 */
export function isNotificationsEnabled(): boolean {
  if (inMemoryPreference !== null) {
    return inMemoryPreference;
  }

  if (typeof window === "undefined") {
    return true;
  }

  try {
    const stored = window.localStorage.getItem(NOTIFICATIONS_ENABLED_KEY);
    const enabled = stored !== "false";
    inMemoryPreference = enabled;
    return enabled;
  } catch {
    inMemoryPreference = true;
    return true;
  }
}

/**
 * Persists the user's desktop notification preference in memory and `localStorage`.
 */
export function setNotificationsEnabled(enabled: boolean): void {
  inMemoryPreference = enabled;

  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(NOTIFICATIONS_ENABLED_KEY, String(enabled));
  } catch {
    // Ignore storage errors in restricted environments; inMemoryPreference retains the choice.
  }
}

/**
 * Sends a native OS notification via `@tauri-apps/plugin-notification` when
 * running in Tauri and notifications are enabled (or `options.force` is true).
 */
export async function notifyUser(
  title: string,
  body?: string,
  options?: { force?: boolean },
): Promise<boolean> {
  if (!options?.force && !isNotificationsEnabled()) {
    return false;
  }

  if (!isTauriRuntime()) {
    return false;
  }

  try {
    const { isPermissionGranted, requestPermission, sendNotification } =
      await import("@tauri-apps/plugin-notification");

    let permissionGranted = await isPermissionGranted();
    if (!permissionGranted) {
      const permission = await requestPermission();
      permissionGranted = permission === "granted";
    }

    if (!permissionGranted) {
      return false;
    }

    sendNotification({ title, body });
    return true;
  } catch {
    return false;
  }
}
