import { toast } from "sonner"
import {
  getSlice,
  hasSlice,
  requireSlice,
  type AuthSlice,
  type ProviderRuntimeSnapshot,
  type SchoolProvider,
  type StudentInfo,
} from "@orahako/academic-sdk"
import type { PluginProfileService } from "@orahako/ui-profile"
import {
  createObservableSource,
  definePlugin,
  isNativeHost,
  isTablet,
  PLUGIN_API_VERSION,
  type PluginConfig,
  type PluginPageContribution,
  type RouteLocation,
} from "@orahako/sdk"
import {
  AccountActions,
  QueryActivityIndicators,
  SessionExpiredBanner,
  StaleIndicator,
  StudentProfileHeader,
} from "./components"
import { authUiDictionary } from "./dictionary"
import { createExternalProviderUpdateController } from "./external-provider-update"
import { LoginPage, loginPageChildren, type LoginPageInject } from "./login-page"
import "./slots"
import {
  formatRateLimitMessage,
  formatRetryDuration,
  getProviderRateLimitDetails,
  rememberedCredentialsStore,
  REMEMBERED_PASSWORD_ARTIFACT,
  REMEMBERED_USERNAME_ARTIFACT,
  type RememberedCredentialEntry,
  type RememberedCredentialsState,
} from "./stores"

export const AUTH_UI_PLUGIN_ID = "orahako.auth-ui"

const LONG_TTL_MS = 1000 * 60 * 60 * 24 * 7
const DEFAULT_NATIVE_RETRY_DELAY_MS = 800
const EMPTY_AVATAR_URL_SOURCE: PluginProfileService["avatarUrl"] = {
  getSnapshot: () => null,
  subscribe: () => () => {},
}

export interface AuthUiPluginConfig extends PluginConfig {
  readonly defaultLanding?: string
  readonly nativeRetryDelayMs?: number
  readonly canRemember?: boolean
}

export {
  AccountActions,
  authUiDictionary,
  formatRateLimitMessage,
  formatRetryDuration,
  LoginPage,
  QueryActivityIndicators,
  rememberedCredentialsStore,
  REMEMBERED_PASSWORD_ARTIFACT,
  REMEMBERED_USERNAME_ARTIFACT,
  SessionExpiredBanner,
  StaleIndicator,
  StudentProfileHeader,
  type RememberedCredentialEntry,
  type RememberedCredentialsState,
}
export type {
  AuthLoginHeaderActionsOwner,
  AuthLoginMethodOwner,
  AuthLoginMethodRememberedCredential,
} from "./slots"

function isAuthExpiredError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && typeof error.code === "string") {
    if (error.code === "AUTH_REQUIRED" || error.code === "AUTH_SESSION_EXPIRED") {
      return true
    }
  }
  if ("status" in error && error.status === 401) {
    return true
  }
  return false
}

function isInvalidCredentialError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "AUTH_INVALID_CREDENTIAL"
  )
}

function invokeWarmup(provider: SchoolProvider | null, auth: AuthSlice): void {
  let authWarmupRef: unknown
  if ("warmup" in auth && typeof auth.warmup === "function") {
    authWarmupRef = auth.warmup
    void Promise.resolve(auth.warmup()).catch(() => {})
  }
  if (provider && typeof provider.warmup === "function" && provider.warmup !== authWarmupRef) {
    void provider.warmup().catch(() => {})
  }
}

function isLoginRoute(location: RouteLocation): boolean {
  if (location.route === "login") return true
  return location.pluginId === AUTH_UI_PLUGIN_ID && location.pageId === "login"
}

export const authUiPlugin = definePlugin({
  manifest: {
    id: AUTH_UI_PLUGIN_ID,
    name: "认证与账户界面",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "feature",
    providerIndependent: true,
    required: true,
    entry: "index.js",
    description: "学校登录页、会话过期横幅、后台鉴权校验、查询状态指示与账户控制",
    inject: [
      "ui",
      "slots",
      "router",
      "navigation",
      "i18n",
      "storage",
      "providers",
      "provider",
      "session",
      "query",
    ],
    configSchema: {
      type: "object",
      properties: {
        defaultLanding: { type: "string", minLength: 1 },
        nativeRetryDelayMs: { type: "number", minimum: 0 },
        canRemember: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  inject: [
    "ui",
    "slots",
    "router",
    "navigation",
    "i18n",
    "storage",
    "providers",
    "provider",
    "session",
    "query",
  ] as const,
  optionalInject: ["profile", "packageRuntime"] as const,
  apply(ctx, config: AuthUiPluginConfig = {}) {
    const {
      ui,
      slots,
      router,
      navigation,
      i18n,
      storage,
      providers,
      provider,
      session,
      query,
      profile,
      packageRuntime,
    } = ctx
    const externalProviderUpdate = createExternalProviderUpdateController({
      packageRuntime,
      session,
      provider,
      providers,
    })
    i18n.register(authUiDictionary)
    const t = i18n.translator(authUiDictionary)
    query.registerPolicy("student-info", { ttl: LONG_TTL_MS, persist: true })
    const rememberStore = rememberedCredentialsStore.create(storage)
    const retryDelayMs = config.nativeRetryDelayMs ?? DEFAULT_NATIVE_RETRY_DELAY_MS
    const initialSession = session.getSnapshot()
    const startupCheckPending = createObservableSource(
      initialSession.hasHydrated && initialSession.isAuthenticated
    )

    const applyRememberedCredential = (
      schoolId: string,
      entry: RememberedCredentialEntry | null
    ): void => {
      if (!schoolId) return
      if (entry) {
        session.setArtifact(REMEMBERED_USERNAME_ARTIFACT, entry.username, schoolId)
        session.setArtifact(REMEMBERED_PASSWORD_ARTIFACT, entry.password, schoolId)
        rememberStore.actions.save(schoolId, entry)
        return
      }
      session.setArtifact(REMEMBERED_USERNAME_ARTIFACT, null, schoolId)
      session.setArtifact(REMEMBERED_PASSWORD_ARTIFACT, null, schoolId)
      rememberStore.actions.remove(schoolId)
    }

    let disposed = false
    let checkedReadyGeneration = -1

    const detachProviders = providers.subscribe(() => {
      if (disposed) return
      ensureProviderInitialized()
    })

    const prepareProvider = async (): Promise<SchoolProvider | null> => {
      if (disposed) return null
      const sessionSnap = session.getSnapshot()
      const schoolId = sessionSnap.activeSchoolId ?? provider.getSnapshot().schoolId
      if (schoolId && !providers.hasProvider(schoolId)) return null
      if (!schoolId && providers.listProviders().length === 0) return null
      try {
        return disposed ? null : await provider.initialize()
      } catch {
        return null
      }
    }

    const resolveActivePage = (location: RouteLocation): PluginPageContribution | undefined => {
      const pages = ui.getSnapshot().pages
      if (location.pluginId) {
        const pageId = location.pageId ?? "index"
        return pages.find((p) => p.pluginId === location.pluginId && p.id === pageId)
      }
      if (location.route) {
        const direct = pages.find((p) => p.route === location.route)
        if (direct) return direct
        const target = navigation.resolve(location.route)
        if (target) {
          return pages.find((p) => p.pluginId === target.pluginId && p.id === target.pageId)
        }
        return undefined
      }
      const primary = navigation.primary()
      if (primary) {
        return pages.find((p) => p.pluginId === primary.pluginId && p.id === primary.pageId)
      }
      return undefined
    }

    const reconcileLoginGate = (): void => {
      if (disposed) return
      const sessionSnap = session.getSnapshot()
      if (!sessionSnap.hasHydrated || sessionSnap.isAuthenticated) return

      const currentLocation = router.current.getSnapshot()
      if (isLoginRoute(currentLocation)) return

      const activePage = resolveActivePage(currentLocation)
      const requiresProvider = activePage ? activePage.requiresProvider !== false : true
      if (requiresProvider) {
        router.replace({ route: "login" })
      }
    }

    const ensureProviderInitialized = (): void => {
      if (disposed) return
      const sessionSnap = session.getSnapshot()
      if (!sessionSnap.hasHydrated) return
      const providerSnap = provider.getSnapshot()
      if (providerSnap.status === "ready") return
      const targetSchool = sessionSnap.activeSchoolId ?? providerSnap.schoolId
      if (targetSchool && !providers.hasProvider(targetSchool)) {
        startupCheckPending.set(false)
        return
      }
      if (!targetSchool && providers.listProviders().length === 0) {
        startupCheckPending.set(false)
        return
      }
      void provider.initialize().catch(() => {})
    }

    const handleProviderReady = (snapshot: ProviderRuntimeSnapshot): void => {
      if (disposed || snapshot.status !== "ready" || !snapshot.provider) return
      if (!session.getSnapshot().isAuthenticated) return
      if (checkedReadyGeneration === snapshot.generation) return
      checkedReadyGeneration = snapshot.generation

      query.invalidate()

      const auth = getSlice(snapshot.provider, "auth")
      if (!auth) {
        startupCheckPending.set(false)
        return
      }
      const generation = snapshot.generation
      const targetProvider = snapshot.provider
      startupCheckPending.set(true)

      const isStillCurrent = (): boolean =>
        !disposed &&
        provider.getSnapshot().generation === generation &&
        provider.getSnapshot().provider === targetProvider &&
        session.getSnapshot().isAuthenticated

      void (async () => {
        try {
          const trySilentRecovery = async (): Promise<boolean> => {
            try {
              return await provider.relogin({ silent: true })
            } catch {
              return false
            }
          }

          let status = await auth.checkAuthStatus()
          if (!status.authenticated && isNativeHost()) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, retryDelayMs)
            })
            if (!isStillCurrent()) return
            status = await auth.checkAuthStatus()
          }
          if (!isStillCurrent()) return

          if (status.authenticated) {
            session.setSessionExpired(false)
            invokeWarmup(targetProvider, auth)
          } else {
            const recovered = await trySilentRecovery()
            if (!isStillCurrent()) return
            if (recovered) {
              session.setSessionExpired(false)
              invokeWarmup(targetProvider, auth)
            } else {
              session.setSessionExpired(true)
              toast.error(t("session.expired"))
            }
          }
        } catch (err: unknown) {
          if (!isStillCurrent()) return
          if (isAuthExpiredError(err)) {
            let recovered = false
            try {
              recovered = await provider.relogin({ silent: true })
            } catch {
              recovered = false
            }
            if (!isStillCurrent()) return
            if (recovered) {
              session.setSessionExpired(false)
              invokeWarmup(targetProvider, auth)
            } else {
              session.setSessionExpired(true)
              toast.error(t("session.expired"))
            }
          }
        } finally {
          if (
            !disposed &&
            (checkedReadyGeneration === generation || !session.getSnapshot().isAuthenticated)
          ) {
            startupCheckPending.set(false)
          }
        }
      })()
    }

    const performRelogin = async (): Promise<void> => {
      const before = provider.getSnapshot()
      const generation = before.generation
      const target = before.provider
      const isCurrent = (): boolean => {
        if (disposed) return false
        const current = provider.getSnapshot()
        return current.generation === generation && current.provider === target
      }

      try {
        const success = await provider.relogin()
        if (!isCurrent()) return
        if (success) {
          toast.success(t("login.loginSuccess"))
          return
        }
        session.setSessionExpired(true)
        return
      } catch (error) {
        if (!isCurrent()) return
        const limit = getProviderRateLimitDetails(error)
        if (limit) {
          session.setSessionExpired(true)
          toast.error(
            formatRateLimitMessage(
              limit,
              t,
              "session.reloginRateLimitWindow",
              "session.reloginRateLimitInterval"
            )
          )
          return
        }
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "RATE_LIMITED"
        ) {
          session.setSessionExpired(true)
          if (error instanceof Error && error.message) toast.error(error.message)
          return
        }
        if (!isInvalidCredentialError(error)) {
          session.setSessionExpired(true)
          return
        }
      }

      await provider.logout()
      router.replace({ route: "login" })
    }

    const performLogout = async (): Promise<void> => {
      const schoolId = provider.getSnapshot().schoolId ?? session.getSnapshot().activeSchoolId
      try {
        await provider.logout()
      } finally {
        if (schoolId) {
          session.clearCredential(schoolId)
          applyRememberedCredential(schoolId, null)
        }
        session.setSessionExpired(false)
      }
      toast.success(t("session.logoutSuccess"))
      router.replace({ route: "login" })
    }

    ctx.on("provider/ready", (snapshot) => {
      handleProviderReady(snapshot)
    })

    ctx.on("provider/changed", (snapshot) => {
      if (disposed) return
      if (snapshot.status === "error" || snapshot.status === "unavailable") {
        startupCheckPending.set(false)
      }
      if (snapshot.status !== "error" || !snapshot.error) return
      if (!session.getSnapshot().isAuthenticated) return
      if (isAuthExpiredError(snapshot.error)) {
        session.setSessionExpired(true)
        toast.error(t("session.expired"))
      }
    })

    const unsubSession = session.state.subscribe(() => {
      if (disposed) return
      const sessionSnap = session.getSnapshot()
      if (!sessionSnap.isAuthenticated) {
        checkedReadyGeneration = -1
        startupCheckPending.set(false)
      } else if (sessionSnap.hasHydrated && checkedReadyGeneration === -1) {
        startupCheckPending.set(true)
      }
      ensureProviderInitialized()
      reconcileLoginGate()
      const currentProvider = provider.getSnapshot()
      if (currentProvider.status === "ready" && sessionSnap.isAuthenticated) {
        handleProviderReady(currentProvider)
      }
    })

    const unsubRouter = router.current.subscribe(() => {
      reconcileLoginGate()
    })

    const unsubUi = ui.state.subscribe(() => {
      reconcileLoginGate()
    })

    const studentProfileSource = query.source<StudentInfo, "studentProfile">({
      feature: "student-info",
      slice: "studentProfile",
      enabled: () =>
        !disposed &&
        session.getSnapshot().isAuthenticated &&
        hasSlice(provider.getSnapshot().provider, "studentProfile"),
      fetcher: (activeProvider) => requireSlice(activeProvider, "studentProfile").getStudentInfo(),
    })

    ui.registerPage(
      {
        id: "login",
        route: "login",
        title: "登录",
        titleKey: "pageTitle",
        requiresProvider: false,
        fullscreen: true,
        root: true,
        dictionary: authUiDictionary,
        children: loginPageChildren,
        store: rememberStore,
        inject: (): LoginPageInject => ({
          hooks: {
            session: session.state,
            provider: provider.state,
            rememberHydrated: rememberStore.hydrated,
            loginMethods: slots.state,
            providerUpdate: externalProviderUpdate.state,
          },
          canRemember: config.canRemember ?? isNativeHost(),
          isTablet: () =>
            typeof window !== "undefined" && Boolean(window.screen) ? isTablet() : false,
          prepareProvider,
          checkProviderUpdate: externalProviderUpdate.checkForUpdate,
          applyProviderUpdate: externalProviderUpdate.applyUpdate,
          setCredential: (input, remembered, artifacts) => {
            checkedReadyGeneration = -1
            session.setCredential(input)
            applyRememberedCredential(input.schoolId, remembered)
            for (const [key, value] of Object.entries(artifacts ?? {})) {
              session.setArtifact(key, value, input.schoolId)
            }
            ensureProviderInitialized()
          },
          rememberCredential: applyRememberedCredential,
          redirectAfterLogin: () => {
            const targetHref = navigation.landing(config.defaultLanding ?? "overview")
            router.replace(targetHref)
          },
        }),
      },
      LoginPage
    )

    slots.inject("shell.banner", () =>
      slots.register(
        {
          id: "session-expired-banner",
          slot: "shell.banner",
          order: 10,
          dictionary: authUiDictionary,
          inject: () => ({
            hooks: {
              session: session.state,
              startupCheckPending: {
                getSnapshot: startupCheckPending.getSnapshot,
                subscribe: startupCheckPending.subscribe,
              },
            },
            relogin: performRelogin,
          }),
        },
        SessionExpiredBanner
      )
    )

    slots.inject("shell.activity", () =>
      slots.register(
        {
          id: "query-activity",
          slot: "shell.activity",
          order: 20,
          dictionary: authUiDictionary,
          inject: () => ({
            hooks: {
              activity: query.activity,
            },
          }),
        },
        QueryActivityIndicators
      )
    )

    slots.inject("profile.header", () =>
      slots.register(
        {
          id: "student-profile-header",
          slot: "profile.header",
          priority: 10,
          dictionary: authUiDictionary,
          inject: () => ({
            hooks: {
              session: session.state,
              provider: provider.state,
              navigationRevision: navigation.state,
              student: studentProfileSource,
              avatarUrl: profile?.avatarUrl ?? EMPTY_AVATAR_URL_SOURCE,
            },
            canOpenStudentInfo: () => navigation.resolve("student-info") !== undefined,
            openStudentInfo: () => {
              router.push({ route: "student-info" })
            },
            openLogin: () => {
              router.push({ route: "login" })
            },
          }),
        },
        StudentProfileHeader
      )
    )

    slots.inject("profile.accountActions", () =>
      slots.register(
        {
          id: "profile-account-actions",
          slot: "profile.accountActions",
          order: 10,
          dictionary: authUiDictionary,
          inject: () => ({
            hooks: {
              session: session.state,
              providerUpdate: externalProviderUpdate.state,
            },
            showLogoutConfirm: true,
            relogin: performRelogin,
            logout: performLogout,
            openLogin: () => {
              router.push({ route: "login" })
            },
            checkProviderUpdate: externalProviderUpdate.checkForUpdate,
            applyProviderUpdate: externalProviderUpdate.applyUpdate,
          }),
        },
        AccountActions
      )
    )

    slots.inject("settings.account", () =>
      slots.register(
        {
          id: "settings-account-actions",
          slot: "settings.account",
          order: 10,
          dictionary: authUiDictionary,
          inject: () => ({
            hooks: {
              session: session.state,
              providerUpdate: externalProviderUpdate.state,
            },
            showLogoutConfirm: true,
            relogin: performRelogin,
            logout: performLogout,
            openLogin: () => {
              router.push({ route: "login" })
            },
            checkProviderUpdate: externalProviderUpdate.checkForUpdate,
            applyProviderUpdate: externalProviderUpdate.applyUpdate,
          }),
        },
        AccountActions
      )
    )

    ctx.effect(() => () => {
      disposed = true
      detachProviders()
      unsubSession()
      unsubRouter()
      unsubUi()
      rememberStore.dispose()
      externalProviderUpdate.dispose()
    })

    // Initial reconciliation if session/provider are already ready at plugin mount time.
    ensureProviderInitialized()
    reconcileLoginGate()
    const currentSnapshot = provider.getSnapshot()
    if (currentSnapshot.status === "ready") {
      handleProviderReady(currentSnapshot)
    }
  },
})

export default authUiPlugin
