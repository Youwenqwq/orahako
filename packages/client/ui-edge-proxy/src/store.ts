import { defineStore } from "@orahako/sdk"

export type EdgeProxyMode = "custom" | "builtin"

export interface EdgeProxyState {
  readonly mode: EdgeProxyMode
  readonly endpoint: string
  readonly token: string
  readonly lastAuthError: boolean
}

export const edgeProxyStore = defineStore({
  init: (): EdgeProxyState => ({
    mode: "custom",
    endpoint: "",
    token: "",
    lastAuthError: false,
  }),
  persist: {
    key: "edge-proxy",
    mode: "secure",
  },
  actions: {
    saveConfig(
      ctx,
      payload: {
        readonly mode: EdgeProxyMode
        readonly endpoint: string
        readonly token: string
      }
    ) {
      ctx.set({
        mode: payload.mode,
        endpoint: payload.mode === "custom" ? payload.endpoint.trim() : "",
        token: payload.token.trim(),
        lastAuthError: false,
      })
    },
    clearConfig(ctx) {
      ctx.set({
        mode: "custom",
        endpoint: "",
        token: "",
        lastAuthError: false,
      })
    },
    markAuthError(ctx) {
      ctx.set({
        ...ctx.get(),
        token: "",
        lastAuthError: true,
      })
    },
    clearAuthError(ctx) {
      ctx.set({
        ...ctx.get(),
        lastAuthError: false,
      })
    },
  },
})

export type EdgeProxyStore = typeof edgeProxyStore
