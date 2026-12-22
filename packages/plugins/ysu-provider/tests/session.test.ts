import { describe, expect, it } from "vitest"
import { createCAS } from "../src/protocol/cas"
import { createJWXT } from "../src/protocol/jwxt"
import { createJWMobile } from "../src/protocol/jwmobile"
import { createSessionLifecycle } from "../src/session"
import { YSU_SESSION_ARTIFACT_JWXT, YSU_SESSION_ARTIFACT_MOBILE } from "../src/ysu-config"
import { createTestContext } from "./test-helper"

describe("YSU derived session persistence", () => {
  it("does not write sessions captured before an identity reset into the new account", async () => {
    const { ctx, state, jars } = createTestContext({
      initialState: {
        activeSchoolId: "ysu",
        username: "old-user",
        credential: "old-credential",
        isAuthenticated: true,
      },
    })
    const cas = createCAS(ctx)
    const jwxt = createJWXT(ctx, cas)
    const mobile = createJWMobile(ctx, cas)
    const lifecycle = createSessionLifecycle(ctx, { cas, jwxt, mobile })
    const jwxtJar = jars[1]!
    const mobileJar = jars[2]!
    await jwxtJar.setCookie(
      "JSESSIONID=old-jwxt; Domain=jwxt.ysu.edu.cn; Path=/",
      "https://jwxt.ysu.edu.cn/"
    )
    await mobileJar.setCookie(
      "Authorization=old-mobile; Domain=jwxt.ysu.edu.cn; Path=/jwmobile",
      "https://jwxt.ysu.edu.cn/jwmobile"
    )

    const jwxtReadStarted = Promise.withResolvers<void>()
    const mobileReadStarted = Promise.withResolvers<void>()
    const releaseReads = Promise.withResolvers<void>()
    const readJwxtCookies = jwxtJar.getAllCookies.bind(jwxtJar)
    const readMobileCookies = mobileJar.getAllCookies.bind(mobileJar)
    jwxtJar.getAllCookies = async () => {
      jwxtReadStarted.resolve()
      await releaseReads.promise
      return readJwxtCookies()
    }
    mobileJar.getAllCookies = async () => {
      mobileReadStarted.resolve()
      await releaseReads.promise
      return readMobileCookies()
    }

    const persistJwxt = lifecycle.persistJWXTSession()
    const persistMobile = lifecycle.persistMobileSession()
    await Promise.all([jwxtReadStarted.promise, mobileReadStarted.promise])
    lifecycle.resetDerivedSessions()
    ctx.session.setCredential({
      schoolId: "ysu",
      credential: "new-credential",
      username: "new-user",
    })
    releaseReads.resolve()
    await Promise.all([persistJwxt, persistMobile])

    expect(state.artifacts[YSU_SESSION_ARTIFACT_JWXT]).toBeUndefined()
    expect(state.artifacts[YSU_SESSION_ARTIFACT_MOBILE]).toBeUndefined()
  })
})
