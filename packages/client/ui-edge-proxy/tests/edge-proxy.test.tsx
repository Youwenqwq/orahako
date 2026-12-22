import { renderToStaticMarkup } from "react-dom/server"
import { PluginRuntime } from "@orahako/kernel"
import { httpRuntimePlugin } from "@orahako/runtime-http"
import { i18nRegistryPlugin } from "@orahako/runtime-i18n"
import { settingsRegistryPlugin } from "@orahako/runtime-settings"
import { slotRegistryPlugin } from "@orahako/runtime-slots"
import {
  formatPluginStorageKey,
  NamespacedStorageService,
  storageRuntimePlugin,
} from "@orahako/runtime-storage"
import {
  definePlugin,
  PLUGIN_API_VERSION,
  ProxyTransportError,
  type PluginHttpService,
  type PluginKeyValueStorage,
  type PluginRouterService,
  type Translator,
} from "@orahako/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  EDGE_PROXY_PLUGIN_ID,
  edgeProxyDictionary,
  EdgeProxyForm,
  EdgeProxyLoginAction,
  edgeProxyPlugin,
  isValidProxyEndpoint,
  PROXY_AUTH_ERROR_CODE,
  PROXY_CHECK_HEADER,
  PROXY_TOKEN_HEADER,
  PROXY_UNCONFIGURED_ERROR_CODE,
  verifyEdgeProxy,
  type EdgeProxyDictionary,
  type EdgeProxyState,
  type EdgeProxyVerifyResult,
} from "../src"

function createMemoryKv(): PluginKeyValueStorage {
  const map = new Map<string, string>()
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value)
    },
    removeItem: async (key) => {
      map.delete(key)
    },
  }
}

function createStubRouterPlugin(pushed: string[]) {
  const location = {
    pathname: "/",
    search: "",
    href: "/",
    params: {},
    query: {},
  }
  const router: PluginRouterService = {
    current: {
      getSnapshot: () => location,
      subscribe: () => () => {},
    },
    push(target) {
      pushed.push(
        typeof target === "string" ? target : "route" in target ? target.route : target.pluginId
      )
    },
    replace(target) {
      pushed.push(
        typeof target === "string" ? target : "route" in target ? target.route : target.pluginId
      )
    },
    back() {},
    href: (target) =>
      typeof target === "string" ? target : "route" in target ? target.route : target.pluginId,
    registerBackGuard: () => () => {},
    registerBackFallback: () => () => {},
  }
  return definePlugin({
    manifest: {
      id: "test.router",
      name: "Stub Router",
      version: "1.0.0",
      apiVersion: PLUGIN_API_VERSION,
      kind: "runtime",
      entry: "index.js",
      provides: ["router"],
    },
    apply(ctx) {
      ctx.set("router", router)
    },
  })
}

describe("@orahako/ui-edge-proxy", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("validates proxy endpoints including http/https URLs and relative paths", () => {
    expect(isValidProxyEndpoint("https://proxy.example.com")).toBe(true)
    expect(isValidProxyEndpoint("http://localhost:8787/proxy")).toBe(true)
    expect(isValidProxyEndpoint("/api/proxy")).toBe(true)
    expect(isValidProxyEndpoint("")).toBe(false)
    expect(isValidProxyEndpoint("   ")).toBe(false)
    expect(isValidProxyEndpoint("/")).toBe(false)
    expect(isValidProxyEndpoint("//evil.example.com/proxy")).toBe(false)
    expect(isValidProxyEndpoint("ftp://proxy.example.com")).toBe(false)
    expect(isValidProxyEndpoint("not-a-url")).toBe(false)
  })

  it("verifies edge proxy using single-endpoint X-Proxy-Check and X-Proxy-Token headers", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get(PROXY_CHECK_HEADER)).toBe("1")
      if (headers.get(PROXY_TOKEN_HEADER) === "good") {
        return new Response(JSON.stringify({ ok: true, authRequired: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ ok: false, code: PROXY_AUTH_ERROR_CODE }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })
    })

    expect(await verifyEdgeProxy("https://my.workers.dev", "good", fetchMock)).toEqual({
      outcome: "ok",
      authRequired: true,
    })
    expect(await verifyEdgeProxy("https://my.workers.dev", "bad", fetchMock)).toEqual({
      outcome: "unauthorized",
    })

    const failingFetch = vi.fn(async () => {
      throw new Error("offline")
    })
    expect(await verifyEdgeProxy("https://my.workers.dev", "good", failingFetch)).toEqual({
      outcome: "network",
    })
  })

  it("rejects unconfigured proxied requests, injects custom proxyUrl + token, and handles PROXY_AUTH_REQUIRED", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url.startsWith("https://direct.example.com")) {
        return new Response(JSON.stringify({ code: PROXY_AUTH_ERROR_CODE }), { status: 403 })
      }
      if (headers.get(PROXY_TOKEN_HEADER) === "upstream-403") {
        return new Response(JSON.stringify({ code: PROXY_AUTH_ERROR_CODE }), {
          status: 200,
          headers: { "x-proxy-status": "403" },
        })
      }
      if (headers.get(PROXY_TOKEN_HEADER) !== "valid-secret") {
        return new Response(JSON.stringify({ code: PROXY_AUTH_ERROR_CODE }), {
          status: 403,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response("ok-body", {
        status: 200,
        headers: { "x-proxy-status": "200" },
      })
    })
    vi.stubGlobal("fetch", fetchMock)

    const runtime = new PluginRuntime()
    const pushed: string[] = []
    let consumerHttp!: PluginHttpService

    const consumer = definePlugin({
      manifest: {
        id: "test.consumer",
        name: "Consumer",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        inject: ["http"],
      },
      inject: ["http"] as const,
      apply(ctx) {
        consumerHttp = ctx.http
      },
    })

    try {
      const secureKv = createMemoryKv()
      const testStoragePlugin = definePlugin({
        manifest: {
          id: "test.storage",
          name: "Test Storage",
          version: "1.0.0",
          apiVersion: PLUGIN_API_VERSION,
          kind: "runtime",
          entry: "index.js",
          provides: ["storage"],
        },
        apply(ctx) {
          ctx.set(
            "storage",
            new NamespacedStorageService({ secure: secureKv, local: createMemoryKv() })
          )
        },
      })
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(testStoragePlugin, "builtin")
      runtime.register(settingsRegistryPlugin, "builtin")
      runtime.register(httpRuntimePlugin, "builtin")
      runtime.register(createStubRouterPlugin(pushed), "builtin")
      runtime.register(edgeProxyPlugin, "builtin")
      runtime.register(consumer, "builtin")

      await runtime.startAndWait(slotRegistryPlugin.manifest.id)
      await runtime.startAndWait(i18nRegistryPlugin.manifest.id)
      await runtime.startAndWait("test.storage")
      await runtime.startAndWait(settingsRegistryPlugin.manifest.id)
      await runtime.startAndWait(httpRuntimePlugin.manifest.id)
      await runtime.startAndWait("test.router")
      await runtime.startAndWait(EDGE_PROXY_PLUGIN_ID)
      await runtime.startAndWait(consumer.manifest.id)

      // 1. Unconfigured proxy rejects without hitting fetch("/api/proxy")
      let unconfiguredErr: unknown
      try {
        await consumerHttp.send({
          method: "GET",
          url: "https://jwxt.ysu.edu.cn/test",
          redirect: "manual",
        })
      } catch (err) {
        unconfiguredErr = err
      }
      expect(unconfiguredErr).toBeInstanceOf(ProxyTransportError)
      expect(await (unconfiguredErr as ProxyTransportError).response.text()).toContain(
        PROXY_UNCONFIGURED_ERROR_CODE
      )
      expect(fetchMock).not.toHaveBeenCalled()

      // 2. Direct requests still work even when proxy is unconfigured
      const directResp = await consumerHttp.send({
        method: "GET",
        url: "https://direct.example.com/ping",
        redirect: "manual",
        transport: "direct",
      })
      expect(directResp.status).toBe(403)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // 3. Configure custom proxy via plugin-scoped storage and restart edge-proxy plugin
      const storageKey = formatPluginStorageKey(EDGE_PROXY_PLUGIN_ID, "edge-proxy")
      await secureKv.setItem(
        storageKey,
        JSON.stringify({
          version: 1,
          state: {
            mode: "custom",
            endpoint: "https://my-proxy.workers.dev",
            token: "valid-secret",
            lastAuthError: false,
          },
        })
      )

      runtime.stop(EDGE_PROXY_PLUGIN_ID)
      await runtime.startAndWait(EDGE_PROXY_PLUGIN_ID)

      const okResp = await consumerHttp.send({
        method: "GET",
        url: "https://jwxt.ysu.edu.cn/ok",
        redirect: "manual",
      })
      expect(okResp.status).toBe(200)
      expect(await okResp.text()).toBe("ok-body")
      const [calledUrl, calledInit] = fetchMock.mock.calls[1]!
      expect(String(calledUrl)).toBe("https://my-proxy.workers.dev")
      const calledHeaders = new Headers(calledInit?.headers)
      expect(calledHeaders.get("x-proxy-target")).toBe("https://jwxt.ysu.edu.cn/ok")
      expect(calledHeaders.get(PROXY_TOKEN_HEADER)).toBe("valid-secret")

      // 4. Stale token -> proxy 403 PROXY_AUTH_REQUIRED clears token & sets lastAuthError
      await secureKv.setItem(
        storageKey,
        JSON.stringify({
          version: 1,
          state: {
            mode: "builtin",
            endpoint: "",
            token: "stale-secret",
            lastAuthError: false,
          },
        })
      )

      runtime.stop(EDGE_PROXY_PLUGIN_ID)
      await runtime.startAndWait(EDGE_PROXY_PLUGIN_ID)

      await expect(
        consumerHttp.send({
          method: "GET",
          url: "https://jwxt.ysu.edu.cn/stale",
          redirect: "manual",
        })
      ).rejects.toBeInstanceOf(ProxyTransportError)

      const [builtinUrl, builtinInit] = fetchMock.mock.calls[2]!
      expect(String(builtinUrl)).toBe("/api/proxy")
      const builtinHeaders = new Headers(builtinInit?.headers)
      expect(builtinHeaders.get("x-proxy-target")).toBe("https://jwxt.ysu.edu.cn/stale")
      expect(builtinHeaders.get(PROXY_TOKEN_HEADER)).toBe("stale-secret")

      await new Promise((resolve) => setTimeout(resolve, 10))
      const persisted = JSON.parse((await secureKv.getItem(storageKey)) ?? "{}") as {
        readonly state?: Record<string, unknown>
      }
      expect(persisted.state).toMatchObject({
        mode: "builtin",
        token: "",
        lastAuthError: true,
      })
    } finally {
      runtime.dispose()
    }
  })

  it("registers settings category and onboarding.step slot, and hides built-in badge by default", async () => {
    const runtime = new PluginRuntime()
    const pushed: string[] = []

    try {
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(settingsRegistryPlugin, "builtin")
      runtime.register(httpRuntimePlugin, "builtin")
      runtime.register(createStubRouterPlugin(pushed), "builtin")
      runtime.register(edgeProxyPlugin, "builtin")

      await runtime.startAndWait(slotRegistryPlugin.manifest.id)
      await runtime.startAndWait(i18nRegistryPlugin.manifest.id)
      await runtime.startAndWait(storageRuntimePlugin.manifest.id)
      await runtime.startAndWait(settingsRegistryPlugin.manifest.id)
      await runtime.startAndWait(httpRuntimePlugin.manifest.id)
      await runtime.startAndWait("test.router")
      await runtime.startAndWait(EDGE_PROXY_PLUGIN_ID)

      const slots = runtime.context.get("slots")!
      slots.declare({ name: "onboarding.step", kind: "keyed" })
      slots.declare({ name: "auth.login.header.actions", kind: "list" })
      const contributions = slots
        .getSnapshot()
        .contributions.filter((c) => c.slot === "onboarding.step")
      expect(contributions.map((c) => c.key)).toEqual(["edge-proxy"])

      const loginActions = slots
        .getSnapshot()
        .contributions.filter((c) => c.slot === "auth.login.header.actions")
      expect(loginActions.map((c) => c.id)).toEqual(["edge-proxy-login-action"])

      const settings = runtime.context.get("settings")!
      expect(settings.getSnapshot().some((cat) => cat.id === "edge-proxy")).toBe(true)
    } finally {
      runtime.dispose()
    }

    const t: Translator<EdgeProxyDictionary> = (key) => {
      const dict = edgeProxyDictionary.zh as Record<string, unknown>
      const value = dict[key]
      return typeof value === "string" ? value : key
    }

    const verifyProxy = async (): Promise<EdgeProxyVerifyResult> => ({ outcome: "ok" })
    const customHtml = renderToStaticMarkup(
      <EdgeProxyForm
        variant="onboarding"
        t={t}
        initialMode="custom"
        initialEndpoint=""
        initialToken=""
        lastAuthError={false}
        builtinEndpoint="/api/proxy"
        docsUrl="https://example.com/docs"
        verifyProxy={verifyProxy}
        onSave={() => {}}
        onSkip={() => {}}
      />
    )
    expect(customHtml).not.toContain("data-edge-proxy-builtin-badge")
    expect(customHtml).toContain("暂时跳过")
    expect(customHtml).toContain("查看 3 分钟自建部署教程")

    const builtinHtml = renderToStaticMarkup(
      <EdgeProxyForm
        variant="onboarding"
        t={t}
        initialMode="builtin"
        initialEndpoint=""
        initialToken=""
        lastAuthError={false}
        builtinEndpoint="/api/proxy"
        docsUrl="https://example.com/docs"
        verifyProxy={verifyProxy}
        onSave={() => {}}
        onSkip={() => {}}
      />
    )
    expect(builtinHtml).toContain("data-edge-proxy-builtin-badge")
    expect(builtinHtml).toContain("内置节点")
  })

  it("renders login header action states for pre-hydration, unconfigured, configured, and auth error", () => {
    const t: Translator<EdgeProxyDictionary> = (key) => {
      const dict = edgeProxyDictionary.zh as Record<string, unknown>
      const value = dict[key]
      return typeof value === "string" ? value : key
    }

    const renderAction = (state: EdgeProxyState, hydrated: boolean) =>
      renderToStaticMarkup(
        <EdgeProxyLoginAction
          t={t}
          locale="zh"
          renderSlotChain={() => null}
          schoolId="ysu"
          disabled={false}
          builtinEndpoint="/api/proxy"
          docsUrl="https://example.com/docs"
          verifyProxy={async () => ({ outcome: "ok" })}
          useHydrated={(selector) => (selector ? selector(hydrated) : (hydrated as never))}
          useStore={(selector) => (selector ? selector(state) : (state as never))}
          actions={{
            saveConfig: () => {},
            clearConfig: () => {},
            markAuthError: () => {},
            clearAuthError: () => {},
          }}
        />
      )

    const preHydrationHtml = renderAction(
      { mode: "custom", endpoint: "", token: "", lastAuthError: false },
      false
    )
    expect(preHydrationHtml).toContain('data-status="ready"')
    expect(preHydrationHtml).toContain("边缘代理")

    const unconfiguredHtml = renderAction(
      { mode: "custom", endpoint: "", token: "", lastAuthError: false },
      true
    )
    expect(unconfiguredHtml).toContain('data-status="unconfigured"')
    expect(unconfiguredHtml).toContain("配置边缘代理")

    const configuredHtml = renderAction(
      { mode: "custom", endpoint: "https://my.workers.dev", token: "", lastAuthError: false },
      true
    )
    expect(configuredHtml).toContain('data-status="ready"')
    expect(configuredHtml).toContain("边缘代理")

    const authErrorHtml = renderAction(
      { mode: "builtin", endpoint: "", token: "", lastAuthError: true },
      true
    )
    expect(authErrorHtml).toContain('data-status="auth-error"')
    expect(authErrorHtml).toContain("代理密钥失效")
  })
})
