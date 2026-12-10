import { Globe } from "lucide-react"
import {
  definePlugin,
  isCapacitor,
  PLUGIN_API_VERSION,
  ProxyTransportError,
  type HttpResponse,
  type ObservableSource,
  type PluginConfig,
} from "@orahako/sdk"
import { edgeProxyDictionary } from "./dictionary"
import type { EdgeProxyVerifyResult } from "./form"
import { edgeProxyStore, type EdgeProxyState } from "./store"
import {
  EdgeProxyAuthBanner,
  EdgeProxyOnboardingStep,
  EdgeProxySettings,
  type EdgeProxyOnboardingOwner,
} from "./views"

declare module "@orahako/sdk" {
  interface SlotMap {
    "onboarding.step": { kind: "keyed"; owner: EdgeProxyOnboardingOwner }
    "shell.header.below": { kind: "list"; owner: Record<string, never> }
  }
}

export const EDGE_PROXY_PLUGIN_ID = "orahako.edge-proxy"
export const PROXY_TOKEN_HEADER = "x-proxy-token"
export const PROXY_CHECK_HEADER = "x-proxy-check"
export const PROXY_AUTH_ERROR_CODE = "PROXY_AUTH_REQUIRED"
export const PROXY_UNCONFIGURED_ERROR_CODE = "PROXY_NOT_CONFIGURED"
export const DEFAULT_BUILTIN_ENDPOINT = "/api/proxy"
export const DEFAULT_DOCS_URL = "https://github.com/Youwenqwq/orahako/blob/main/docs/EDGE_PROXY.md"

export interface EdgeProxyPluginConfig extends PluginConfig {
  readonly builtinEndpoint?: string
  readonly docsUrl?: string
}

export const edgeProxyConfigSchema = {
  type: "object",
  properties: {
    builtinEndpoint: { type: "string", minLength: 1 },
    docsUrl: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const

export function resolveBuiltinEndpoint(configured: string | undefined): string {
  const trimmed = configured?.trim() ?? ""
  return trimmed.length > 0 ? trimmed : DEFAULT_BUILTIN_ENDPOINT
}

export function resolveDocsUrl(configured: string | undefined): string {
  const trimmed = configured?.trim() ?? ""
  return trimmed.length > 0 ? trimmed : DEFAULT_DOCS_URL
}

export function resolveEffectiveEndpoint(
  state: EdgeProxyState,
  builtinEndpoint: string
): string | null {
  if (state.mode === "builtin") return builtinEndpoint
  const trimmed = state.endpoint.trim()
  return trimmed.length > 0 ? trimmed : null
}

function createHydrationBarrier(hydrated: ObservableSource<boolean>): {
  wait(): Promise<void>
  release(): void
} {
  let released = false
  const waiters = new Set<() => void>()

  const flush = () => {
    for (const resolve of waiters) {
      resolve()
    }
    waiters.clear()
  }

  const unsubscribe = hydrated.subscribe(() => {
    if (hydrated.getSnapshot()) {
      unsubscribe()
      flush()
    }
  })

  if (hydrated.getSnapshot()) {
    unsubscribe()
  }

  return {
    wait(): Promise<void> {
      if (released || hydrated.getSnapshot()) return Promise.resolve()
      return new Promise<void>((resolve) => {
        waiters.add(resolve)
      })
    },
    release(): void {
      if (released) return
      released = true
      unsubscribe()
      flush()
    },
  }
}

export async function verifyEdgeProxy(
  endpoint: string,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<EdgeProxyVerifyResult> {
  const headers: Record<string, string> = {
    [PROXY_CHECK_HEADER]: "1",
  }
  const trimmedToken = token.trim()
  if (trimmedToken.length > 0) {
    headers[PROXY_TOKEN_HEADER] = trimmedToken
  }

  try {
    const res = await fetchImpl(endpoint, {
      method: "GET",
      headers,
      cache: "no-store",
    })
    if (res.status === 401 || res.status === 403) {
      return { outcome: "unauthorized" }
    }
    if (!res.ok) {
      return { outcome: "network" }
    }
    try {
      const data: unknown = await res.json()
      if (
        typeof data === "object" &&
        data !== null &&
        "ok" in data &&
        (data as { readonly ok?: unknown }).ok === true
      ) {
        return {
          outcome: "ok",
          authRequired: Boolean((data as { readonly authRequired?: unknown }).authRequired),
        }
      }
      return { outcome: "network" }
    } catch {
      return { outcome: "network" }
    }
  } catch {
    return { outcome: "network" }
  }
}

function createUnconfiguredProxyError(url: string): ProxyTransportError {
  const payload = JSON.stringify({
    error: "edge proxy not configured",
    code: PROXY_UNCONFIGURED_ERROR_CODE,
  })
  const response: HttpResponse = {
    status: 503,
    headers: { "content-type": "application/json" },
    url,
    proxyError: true,
    text: async () => payload,
    arrayBuffer: async () => new TextEncoder().encode(payload).buffer,
  }
  return new ProxyTransportError(response, "Edge proxy is not configured")
}

export const edgeProxyPlugin = definePlugin({
  manifest: {
    id: EDGE_PROXY_PLUGIN_ID,
    name: "边缘代理",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "feature",
    providerIndependent: true,
    entry: "index.js",
    description: "配置 Web 端边缘代理节点与代理密钥，并在初始化向导与设置中提供管理界面",
    inject: ["slots", "settings", "i18n", "storage", "http", "router"],
  },
  inject: ["slots", "settings", "i18n", "storage", "http", "router"] as const,
  configSchema: edgeProxyConfigSchema,
  apply(ctx, config: EdgeProxyPluginConfig = {}) {
    const builtinEndpoint = resolveBuiltinEndpoint(config.builtinEndpoint)
    const docsUrl = resolveDocsUrl(config.docsUrl)
    const storeInstance = edgeProxyStore.create(ctx.storage)
    const hydrationBarrier = createHydrationBarrier(storeInstance.hydrated)

    ctx.effect(() => () => {
      hydrationBarrier.release()
      storeInstance.dispose()
    })

    ctx.i18n.register({
      zh: {
        settings: edgeProxyDictionary.zh.settings,
        edgeProxy: edgeProxyDictionary.zh,
      },
      en: {
        settings: edgeProxyDictionary.en.settings,
        edgeProxy: edgeProxyDictionary.en,
      },
    })

    ctx.on("http/request", async (req) => {
      // Proxy configuration applies strictly to proxied Web requests.
      // Native Capacitor builds and `transport: "direct"` bypass the proxy.
      if (isCapacitor() || req.transport === "direct") return undefined
      await hydrationBarrier.wait()

      const snapshot = storeInstance.source.getSnapshot()
      const endpoint = resolveEffectiveEndpoint(snapshot, builtinEndpoint)
      if (!endpoint) {
        throw createUnconfiguredProxyError(req.url)
      }

      const token = snapshot.token.trim()
      return {
        ...req,
        proxyUrl: endpoint,
        ...(token.length > 0
          ? {
              proxyHeaders: {
                ...req.proxyHeaders,
                [PROXY_TOKEN_HEADER]: token,
              },
            }
          : {}),
      }
    })

    ctx.on("http/response", async (resp, req) => {
      if (isCapacitor() || req.transport === "direct" || !resp.proxyError) return undefined
      if (resp.status === 401 || resp.status === 403) {
        try {
          const detail = await resp.text()
          if (detail.includes(PROXY_AUTH_ERROR_CODE)) {
            storeInstance.actions.markAuthError()
          }
        } catch {
          // Ignore unreadable bodies and preserve original response downstream.
        }
      }
      return undefined
    })

    const commonInject = () => ({
      builtinEndpoint,
      docsUrl,
      verifyProxy: (endpoint: string, token: string) => verifyEdgeProxy(endpoint, token),
    })

    ctx.settings.registerCategory(
      {
        id: "edge-proxy",
        order: 55,
        title: "边缘代理",
        titleKey: "settings.title",
        description: "配置 Web 端请求转发节点与代理密钥",
        descriptionKey: "settings.description",
        icon: Globe,
        dictionary: edgeProxyDictionary,
        store: storeInstance,
        inject: commonInject,
      },
      EdgeProxySettings
    )

    ctx.slots.inject("onboarding.step", () =>
      ctx.slots.register(
        {
          id: "edge-proxy-onboarding",
          slot: "onboarding.step",
          key: "edge-proxy",
          order: 10,
          dictionary: edgeProxyDictionary,
          store: storeInstance,
          inject: commonInject,
        },
        EdgeProxyOnboardingStep
      )
    )

    ctx.slots.inject("shell.header.below", () =>
      ctx.slots.register(
        {
          id: "edge-proxy-auth-banner",
          slot: "shell.header.below",
          order: 10,
          dictionary: edgeProxyDictionary,
          store: storeInstance,
          inject: () => ({
            openSettings: () => {
              ctx.router.push("/settings/edge-proxy")
            },
          }),
        },
        EdgeProxyAuthBanner
      )
    )
  },
})
