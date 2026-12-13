const NOTIFICATIONS_ENABLED_KEY = "relwave_notifications_enabled";

/**
 * Returns whether desktop notifications are enabled by user preference.
 * Defaults to `true` when unset; safe to call in non-browser environments.
 */
export function isNotificationsEnabled(): boolean {
  if (typeof window === "undefined") {
    return true;
  }

  try {
    return window.localStorage.getItem(NOTIFICATIONS_ENABLED_KEY) !== "false";
  } catch {
    return true;
  }
}

/**
 * Persists the user's desktop notification preference in `localStorage`.
 */
export function setNotificationsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(NOTIFICATIONS_ENABLED_KEY, String(enabled));
  } catch {
    // Ignore storage errors in restricted environments.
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

  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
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
