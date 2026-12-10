"use client"

import type { BootPendingPlugin, PluginHost } from "@orahako/kernel"
import { KernelRecovery, OrahakoApp } from "@orahako/runtime-slots"
import { useCallback, useEffect, useRef, useState } from "react"

import { BootSplash } from "./boot-splash"

const SLOW_BOOT_THRESHOLD_MS = 5000

function formatSlowBootHint(pendingPlugins: readonly BootPendingPlugin[]): string {
  if (pendingPlugins.length === 0) {
    return "启动耗时较长，可尝试以安全模式进入"
  }
  if (pendingPlugins.length === 1) {
    const target = pendingPlugins[0]!
    return `「${target.name || target.id}」加载耗时较长，可能存在异常`
  }
  const names = pendingPlugins
    .slice(0, 2)
    .map((item) => `「${item.name || item.id}」`)
    .join("、")
  return pendingPlugins.length > 2
    ? `${names} 等 ${pendingPlugins.length} 个插件加载耗时较长`
    : `${names} 加载耗时较长`
}

/**
 * Wait until the browser has painted at least one frame so `BootSplash`'s
 * static textures are rasterized and its CSS animations are handed off to the
 * GPU compositor thread before synchronous bootstrap work runs on main thread.
 */
function waitForFirstPaint(): Promise<void> {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    return Promise.resolve()
  }
  const { promise, resolve } = Promise.withResolvers<void>()
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      window.setTimeout(resolve, 0)
    })
  })
  return promise
}

const loadPlatformModules = async () => (await import("./platform-modules")).platformModules

export function AppComposition() {
  const [host, setHost] = useState<PluginHost>()
  const [error, setError] = useState<string>()
  const [splashVisible, setSplashVisible] = useState(true)
  const [splashExiting, setSplashExiting] = useState(false)
  const [slowBoot, setSlowBoot] = useState(false)
  const [pendingPlugins, setPendingPlugins] = useState<readonly BootPendingPlugin[]>([])
  const appBuildRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (host || error !== undefined) {
      setSlowBoot(false)
      return
    }
    if (typeof window === "undefined") return
    const timer = window.setTimeout(() => {
      setSlowBoot(true)
    }, SLOW_BOOT_THRESHOLD_MS)
    return () => window.clearTimeout(timer)
  }, [host, error])

  useEffect(() => {
    let cancelled = false
    let instance: PluginHost | undefined
    let boot: Promise<void> | undefined

    async function disposeInstance(): Promise<void> {
      const target = instance
      if (!target) return
      try {
        await target.dispose()
      } catch (failure) {
        console.error("Failed to dispose plugin host:", failure)
      }
    }

    async function start() {
      try {
        // Kick off chunk fetching/decoding immediately in parallel with the
        // first-paint frame barrier so I/O overlaps with splash rasterization.
        const coreChunksPromise = Promise.all([import("@orahako/kernel"), import("./source")])
        await waitForFirstPaint()
        if (cancelled) return

        const [{ PluginHost }, { defaultCompositionSource }] = await coreChunksPromise
        if (cancelled) return

        appBuildRef.current = defaultCompositionSource.appBuild
        instance = new PluginHost(defaultCompositionSource, {
          loadPlatformModules,
          onBootProgress: (pending) => {
            if (!cancelled) setPendingPlugins(pending)
          },
        })
        boot = instance.bootstrap()
        await boot
        if (!cancelled) setHost(instance)
      } catch (failure) {
        if (!cancelled) {
          await disposeInstance()
          if (!cancelled) {
            setError(failure instanceof Error ? failure.message : String(failure))
          }
        }
      }
    }

    void start()
    return () => {
      cancelled = true
      if (boot) {
        // Let an in-flight bootstrap settle before disposing its package store and runtime.
        void boot.then(disposeInstance, disposeInstance)
      } else {
        void disposeInstance()
      }
    }
  }, [])

  // Start the splash exit transition after OrahakoApp paints its first frame
  // underneath so the initial mount does not compete with fade-out frames.
  useEffect(() => {
    if (!host || !splashVisible) return
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      setSplashExiting(true)
      return
    }
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        setSplashExiting(true)
      })
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) window.cancelAnimationFrame(secondFrame)
    }
  }, [host, splashVisible])

  const handleSplashExited = useCallback(() => {
    setSplashVisible(false)
  }, [])

  const handleEnterSafeMode = useCallback(() => {
    void (async () => {
      try {
        const [{ requestSafeModeBoot }, { defaultCompositionSource }] = await Promise.all([
          import("@orahako/kernel"),
          import("./source"),
        ])
        requestSafeModeBoot(appBuildRef.current ?? defaultCompositionSource.appBuild)
      } catch {
        // Reload anyway if dynamic import fails.
      }
      if (typeof window !== "undefined") {
        window.location.reload()
      }
    })()
  }, [])

  if (error !== undefined) return <KernelRecovery message={error} />
  // Keep BootSplash in the exact same tree position before and after `host`
  // resolves so React never remounts it or restarts its compositor animations.
  return (
    <>
      {host ? <OrahakoApp host={host} /> : null}
      {splashVisible ? (
        <BootSplash
          exiting={splashExiting}
          onExited={handleSplashExited}
          slowBootHint={slowBoot ? formatSlowBootHint(pendingPlugins) : undefined}
          onEnterSafeMode={slowBoot ? handleEnterSafeMode : undefined}
        />
      ) : null}
    </>
  )
}
