import {
  ProviderErrorCode,
  REMEMBERED_PASSWORD_ARTIFACT,
  REMEMBERED_USERNAME_ARTIFACT,
  type ProviderReloginOptions,
} from "@orahako/academic-sdk"
import { createCasAuth, type CasAuthApi } from "./cas-auth"
import type { YSUContext } from "./context"
import { createCAS, isSupportedCasMfaMethod } from "./protocol/cas"
import type { YSUSessionLifecycle } from "./session"

export interface ReloginApi {
  reloginYSU(options?: ProviderReloginOptions): Promise<boolean>
}

interface RememberedCredentials {
  readonly schoolId: string
  readonly username: string
  readonly password: string
}

function loadRememberedCredentials(ctx: YSUContext): RememberedCredentials | null {
  const schoolId = ctx.session.getSnapshot().activeSchoolId ?? ctx.config.id
  if (!schoolId) return null
  const username = ctx.session.getArtifact(REMEMBERED_USERNAME_ARTIFACT, schoolId)
  const password = ctx.session.getArtifact(REMEMBERED_PASSWORD_ARTIFACT, schoolId)
  return username && password ? { schoolId, username, password } : null
}

function keepRememberedCredentials(ctx: YSUContext, remembered: RememberedCredentials): void {
  // saveCredential resets artifacts for the school, so re-write the keys read by relogin.
  ctx.session.setArtifact(REMEMBERED_USERNAME_ARTIFACT, remembered.username, remembered.schoolId)
  ctx.session.setArtifact(REMEMBERED_PASSWORD_ARTIFACT, remembered.password, remembered.schoolId)
}

function saveReloginCredential(
  ctx: YSUContext,
  auth: CasAuthApi,
  remembered: RememberedCredentials,
  credential: string
): void {
  auth.saveCredential(credential, remembered.username)
  keepRememberedCredentials(ctx, remembered)
}

export function createRelogin(
  ctx: YSUContext,
  auth: CasAuthApi,
  lifecycle: YSUSessionLifecycle,
  lifecycleGeneration?: () => number
): ReloginApi {
  const { withAuthTransition } = ctx.transition
  const inflightAutoLogin: {
    interactive: Promise<boolean> | null
    silent: Promise<boolean> | null
  } = { interactive: null, silent: null }

  function reloginYSU(options?: ProviderReloginOptions): Promise<boolean> {
    const silent = Boolean(options?.silent)
    const slot = silent ? "silent" : "interactive"
    const inflight = inflightAutoLogin[slot]
    if (inflight) return inflight

    const attempt = (async () => {
      const generation = lifecycleGeneration?.()
      // A retired or hot-replaced provider must never write the shared session.
      const isActive = (): boolean =>
        lifecycleGeneration === undefined || lifecycleGeneration() === generation
      const remembered = loadRememberedCredentials(ctx)
      if (!remembered) return false

      const probeCas = createCAS(ctx)
      const probeAuth = createCasAuth(ctx, probeCas)
      const commitCredential = async (credential: string): Promise<boolean> => {
        if (!isActive()) return false
        saveReloginCredential(ctx, auth, remembered, credential)
        if (!isActive()) return false
        await lifecycle.initializeSession()
        return isActive()
      }

      try {
        return await withAuthTransition(async () => {
          try {
            if (!isActive()) return false
            await probeAuth.prepareLogin()
            if (!isActive()) return false
            if (await probeAuth.checkCaptchaNeeded(remembered.username)) return false
            if (!isActive()) return false

            const step1 = await probeAuth.loginStep1(
              { username: remembered.username, password: remembered.password },
              true
            )
            if (!isActive()) return false

            if (step1.authenticated) {
              const credential = step1.credential ?? (await probeCas.credential()).toJSON()
              return await commitCredential(credential)
            }

            if (!step1.needsMfa || silent || !ctx.mfa) return false
            const result = await ctx.mfa.show({
              username: remembered.username,
              ...(step1.mfaMethods ? { methods: step1.mfaMethods } : {}),
            })
            if (!isActive()) return false
            if (result.type === "qr") {
              if (!(await probeAuth.isAuthenticated())) return false
              return await commitCredential((await probeCas.credential()).toJSON())
            }
            if (!isSupportedCasMfaMethod(result.method)) return false
            const credential = await probeAuth.submitMFACode(
              {
                method: result.method,
                methodCode: result.methodCode,
                mobileHint: "",
                username: remembered.username,
                raw: {},
              },
              result.code
            )
            return await commitCredential(credential)
          } catch (error) {
            if (
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === ProviderErrorCode.AUTH_INVALID_CREDENTIAL
            ) {
              throw error
            }
            return false
          }
        })
      } finally {
        probeCas.resetCAS()
      }
    })()

    inflightAutoLogin[slot] = attempt
    const clearInflight = () => {
      if (inflightAutoLogin[slot] === attempt) inflightAutoLogin[slot] = null
    }
    void attempt.then(clearInflight, clearInflight)
    return attempt
  }

  return { reloginYSU }
}
