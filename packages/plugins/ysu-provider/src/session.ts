/**
 * CAS / JWXT / jwmobile 会话生命周期。
 */
import type { CookieJar } from "@orahako/academic-sdk"
import type { YSUContext } from "./context"
import { CASCredential, type CASProtocol } from "./protocol/cas"
import { MobileSession, type JWMobileProtocol } from "./protocol/jwmobile"
import { JWXTSession, type JWXTProtocol } from "./protocol/jwxt"
import {
  YSU_PROVIDER_PLUGIN_ID,
  YSU_SECURE_KEY_CAS_TGC,
  YSU_SESSION_ARTIFACT_JWXT,
  YSU_SESSION_ARTIFACT_MOBILE,
} from "./ysu-config"

export interface YSUSessionProtocols {
  readonly cas: CASProtocol
  readonly jwxt: JWXTProtocol
  readonly mobile: JWMobileProtocol
}

export interface YSUSessionLifecycle {
  initializeSession(): Promise<void>
  warmupSession(): Promise<void>
  /**
   * User-initiated reset: remote termination plus school-wide cache cleanup.
   * `isActive` lets a retired or superseded instance skip global side effects.
   */
  resetSession(isActive?: () => boolean): Promise<void>
  /** Instance retirement: drop local protocol sessions only. */
  disposeSession(): void
  resetDerivedSessions(): void
  persistJWXTSession(): Promise<void>
  persistMobileSession(): Promise<void>
  getCasJar(): CookieJar
  getJwxtJar(): CookieJar
  getMobileJar(): CookieJar
}

async function stopNativeIntegrations(ctx: YSUContext): Promise<void> {
  const { capabilities } = ctx.native
  await capabilities
    .invoke("background.tasks@1", "clearPlugin", { pluginId: YSU_PROVIDER_PLUGIN_ID })
    .catch(() => {})
}

export function createSessionLifecycle(
  ctx: YSUContext,
  protocols: YSUSessionProtocols
): YSUSessionLifecycle {
  const { withAuthTransition } = ctx.transition
  const { cas, jwxt, mobile } = protocols

  async function initializeSession(): Promise<void> {
    resetDerivedSessions()

    const snapshot = ctx.session.getSnapshot()
    if (snapshot.credential) {
      try {
        const casCredential = CASCredential.fromJSON(snapshot.credential, ctx.urls.casCookieDomain)
        await cas.restoreCredential(casCredential)
        await cas.saveCASTGC().catch(() => {})
      } catch {
        // Ignore malformed persisted CAS credential; login can replace it.
      }
    }

    const jwxtSession = ctx.session.getArtifact(YSU_SESSION_ARTIFACT_JWXT, ctx.config.id)
    if (jwxtSession) {
      try {
        const session = JWXTSession.fromJSON(jwxtSession)
        if (!session.isEmpty()) {
          await jwxt.restoreSession(session)
        }
      } catch {
        // Ignore malformed persisted JWXT session artifact.
      }
    }

    const mobileSession = ctx.session.getArtifact(YSU_SESSION_ARTIFACT_MOBILE, ctx.config.id)
    if (mobileSession) {
      try {
        const session = MobileSession.fromJSON(mobileSession)
        if (!session.isEmpty()) {
          await mobile.restoreSession(session)
        }
      } catch {
        // Ignore malformed persisted mobile session artifact.
      }
    }
  }

  let lastJwxtSessionJson: string | undefined
  let lastMobileSessionJson: string | undefined
  let derivedGeneration = 0

  async function persistJWXTSession(): Promise<void> {
    const generation = derivedGeneration
    const jar = jwxt.getJar()
    const identity = ctx.session.getSnapshot()
    const session = await JWXTSession.fromJar(jar, ctx.urls.jwxtCookieDomain)
    const current = ctx.session.getSnapshot()
    if (
      generation !== derivedGeneration ||
      jar !== jwxt.getJar() ||
      identity.activeSchoolId !== current.activeSchoolId ||
      identity.username !== current.username ||
      identity.credential !== current.credential
    ) {
      return
    }
    if (!session.isEmpty()) {
      const serialized = session.toJSON()
      if (serialized === lastJwxtSessionJson) return
      lastJwxtSessionJson = serialized
      ctx.session.setArtifact(YSU_SESSION_ARTIFACT_JWXT, serialized, ctx.config.id)
    }
  }

  async function persistMobileSession(): Promise<void> {
    const generation = derivedGeneration
    const jar = mobile.getJar()
    const identity = ctx.session.getSnapshot()
    const session = await MobileSession.fromJar(jar, ctx.urls.jwxtCookieDomain)
    const current = ctx.session.getSnapshot()
    if (
      generation !== derivedGeneration ||
      jar !== mobile.getJar() ||
      identity.activeSchoolId !== current.activeSchoolId ||
      identity.username !== current.username ||
      identity.credential !== current.credential
    ) {
      return
    }
    if (!session.isEmpty()) {
      const serialized = session.toJSON()
      if (serialized === lastMobileSessionJson) return
      lastMobileSessionJson = serialized
      ctx.session.setArtifact(YSU_SESSION_ARTIFACT_MOBILE, serialized, ctx.config.id)
    }
  }

  async function warmupSession(): Promise<void> {
    if (ctx.config.features.hasMobile) {
      mobile.ensureMobileAuthorized(true).catch(() => {})
    }
  }

  function resetDerivedSessions(): void {
    derivedGeneration += 1
    lastJwxtSessionJson = undefined
    lastMobileSessionJson = undefined
    cas.resetCAS()
    jwxt.resetJWXT()
    mobile.resetMobileAuth()
  }

  async function resetSession(isActive: () => boolean = () => true): Promise<void> {
    await withAuthTransition(async () => {
      try {
        if (isActive()) {
          await cas.logoutCAS()
        }
      } catch {
        // Ignore remote CAS logout failure during local session reset.
      } finally {
        resetDerivedSessions()
        if (isActive()) {
          ctx.query.clearPersistent({
            providerId: ctx.config.id,
            username: ctx.session.getSnapshot().username,
          })
          ctx.query.invalidate()
          await stopNativeIntegrations(ctx)
          await ctx.storage.secure.removeItem(YSU_SECURE_KEY_CAS_TGC).catch(() => {})
        }
      }
    })
  }

  return {
    initializeSession,
    warmupSession,
    resetSession,
    disposeSession: resetDerivedSessions,
    resetDerivedSessions,
    persistJWXTSession,
    persistMobileSession,
    getCasJar: () => cas.getJar(),
    getJwxtJar: () => jwxt.getJar(),
    getMobileJar: () => mobile.getJar(),
  }
}
