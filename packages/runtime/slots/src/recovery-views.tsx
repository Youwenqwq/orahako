import type { ReactNode } from "react"
import type { PluginI18nRegistryService, PluginLocale } from "@orahako/sdk"

export interface KernelRecoveryProps {
  readonly title?: string
  /** Raw technical error folded into the collapsible details section. */
  readonly message?: string
  readonly reloadLabel?: string
  readonly safeModeLabel?: string
  readonly onReload?: () => void
  readonly onEnterSafeMode?: () => void
}

export function KernelRecovery({
  title = "应用界面未能加载",
  message,
  reloadLabel = "重新加载",
  safeModeLabel = "以安全模式启动",
  onReload,
  onEnterSafeMode,
}: KernelRecoveryProps): ReactNode {
  const handleReload = () => {
    if (onReload) {
      onReload()
      return
    }
    if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
      window.location.reload()
    }
  }

  return (
    <main
      data-kernel-recovery=""
      className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground"
    >
      <div className="w-full max-w-md space-y-4 text-center">
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">
          请尝试重新加载应用。若问题反复出现，可进入安全模式暂时跳过外部插件后排查。
        </p>
        {message ? (
          <details className="rounded-md bg-muted/60 px-3 py-2 text-left text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium select-none">技术详情</summary>
            <pre className="mt-2 overflow-x-auto font-mono break-words whitespace-pre-wrap">
              {message}
            </pre>
          </details>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            className="rounded-md border border-border px-4 py-2 text-sm"
            onClick={handleReload}
          >
            {reloadLabel}
          </button>
          {onEnterSafeMode ? (
            <button
              type="button"
              data-kernel-safe-mode=""
              className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"
              onClick={onEnterSafeMode}
            >
              {safeModeLabel}
            </button>
          ) : null}
        </div>
      </div>
    </main>
  )
}

export type PageStatusKind = "loading" | "unavailable" | "error"

const PAGE_STATUS_MESSAGES: Readonly<
  Record<
    PluginLocale,
    Readonly<Record<PageStatusKind, { readonly title: string; readonly description: string }>>
  >
> = {
  zh: {
    loading: {
      title: "正在加载插件页面",
      description: "正在准备插件与界面内容…",
    },
    unavailable: {
      title: "插件页面不可用",
      description: "对应插件尚未安装、已停用，或该页面不存在。",
    },
    error: {
      title: "插件页面运行失败",
      description: "该页面渲染时发生异常，请重试或返回其他页面。",
    },
  },
  en: {
    loading: {
      title: "Loading plugin page",
      description: "Preparing plugins and page content…",
    },
    unavailable: {
      title: "Plugin page unavailable",
      description: "The plugin is not installed, disabled, or this page does not exist.",
    },
    error: {
      title: "Plugin page failed",
      description: "An unexpected error occurred while rendering this page.",
    },
  },
}

export function PageStatusView({
  kind,
  locale,
  i18n,
}: {
  readonly kind: PageStatusKind
  readonly locale: PluginLocale
  readonly i18n?: PluginI18nRegistryService
}): ReactNode {
  const defaults = PAGE_STATUS_MESSAGES[locale === "en" ? "en" : "zh"][kind]
  const titleKey = `host.page.${kind}.title`
  const descKey = `host.page.${kind}.description`
  const resolvedTitle = i18n ? i18n.translate("", titleKey, locale) : titleKey
  const resolvedDesc = i18n ? i18n.translate("", descKey, locale) : descKey

  return (
    <div
      data-slot="page-status"
      data-page-status={kind}
      className="flex min-h-64 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <h2 className="text-base font-semibold text-foreground">
        {resolvedTitle !== titleKey ? resolvedTitle : defaults.title}
      </h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        {resolvedDesc !== descKey ? resolvedDesc : defaults.description}
      </p>
    </div>
  )
}
