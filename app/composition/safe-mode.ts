const PLUGIN_RECOVERY_STORAGE_KEY = "orahako-plugin-recovery"

/**
 * Arm the next boot for safe mode and reload immediately without dynamic-importing
 * kernel or composition chunks (which may be unreachable after a bad OTA / chunk 404).
 */
export function armSafeModeAndReload(buildHint?: string): void {
  if (typeof window === "undefined") return
  const build = buildHint ?? process.env.NEXT_PUBLIC_APP_BUILD ?? "dev"
  try {
    window.localStorage.setItem(
      PLUGIN_RECOVERY_STORAGE_KEY,
      JSON.stringify({
        phase: "starting",
        build,
        crashStreak: 2,
        safeMode: true,
      })
    )
  } catch {
    // Storage may be unavailable during early WebView startup; reload anyway.
  }
  window.location.reload()
}
