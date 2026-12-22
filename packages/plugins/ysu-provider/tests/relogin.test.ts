import { describe, expect, it, vi } from "vitest"
import { ProviderErrorCode } from "@orahako/academic-sdk"
import { createYsuSchoolProvider } from "../src/ysu-provider"
import { CASCredential } from "../src/protocol/cas"
import { YSU_CONFIG } from "../src/ysu-config"
import { createTestContext, emptyResponse, textResponse, type JarFetch } from "./test-helper"

const LOGIN_PAGE_HTML = `<form id="pwdFromId">
  <input type="hidden" id="pwdEncryptSalt" value="0123456789abcdef" />
  <input type="hidden" name="execution" value="e1s1" />
  <input type="hidden" name="cllt" value="userNameLogin" />
</form>`

function storedCredential(tgc = "TGT-old"): string {
  return new CASCredential([
    {
      name: "CASTGC",
      value: tgc,
      domain: "cer.ysu.edu.cn",
      path: "/authserver",
      secure: true,
      expires: null,
    },
  ]).toJSON()
}

function jsonResponse(url: string, payload: unknown) {
  return textResponse(url, JSON.stringify(payload), 200, {
    "content-type": "application/json; charset=utf-8",
  })
}

function createCasFetch(options: { wrongPassword?: boolean; mfa?: boolean } = {}): JarFetch {
  const cerBase = YSU_CONFIG.cas.cerBaseUrl
  const loginUrl = `${cerBase}/authserver/login`
  return async (jar, req) => {
    if (req.url === `${cerBase}/authserver/index.do`) {
      const cookies = await jar.getCookieString(req.url)
      return cookies.includes("CASTGC=TGT-new")
        ? textResponse(req.url, "", 302, { location: `${cerBase}/personalInfo/index.html` })
        : textResponse(req.url, "", 302, { location: loginUrl })
    }
    if (req.url.startsWith(`${loginUrl}?service=`) && req.method === "GET") {
      return textResponse(loginUrl, LOGIN_PAGE_HTML, 200, { "content-type": "text/html" })
    }
    if (req.url.includes("checkNeedCaptcha.htl")) {
      return jsonResponse(req.url, { isNeed: false })
    }
    if (req.url.startsWith(loginUrl) && req.method === "POST") {
      if (options.wrongPassword) {
        return textResponse(req.url, '<div id="showErrorTip">用户名或密码错误</div>')
      }
      if (options.mfa) {
        return textResponse(req.url, "", 302, {
          location: `${cerBase}/authserver/reAuthCheck/reAuthLoginView.do?isMultifactor=true`,
        })
      }
      await jar.setCookie("CASTGC=TGT-new; Domain=cer.ysu.edu.cn; Path=/authserver", req.url)
      return textResponse(req.url, "", 302, {
        location: `${cerBase}/personalInfo/personCenter/index.html`,
      })
    }
    if (req.url.includes("reAuthLoginView.do")) {
      return textResponse(req.url, "<html>reAuthCheck</html>", 200, {
        "content-type": "text/html",
      })
    }
    if (req.url.includes("reAuthSubmit.do") && req.method === "POST") {
      await jar.setCookie("CASTGC=TGT-new; Domain=cer.ysu.edu.cn; Path=/authserver", req.url)
      return jsonResponse(req.url, { code: "reAuth_success" })
    }
    return emptyResponse(req.url)
  }
}

function initialState() {
  return {
    activeSchoolId: "ysu",
    username: "20230001",
    credential: storedCredential(),
    isAuthenticated: true,
    sessionExpired: true,
    artifacts: {
      "remembered-username": "20230001",
      "remembered-password": "secret",
    },
  }
}

describe("YSU relogin probing", () => {
  it("surfaces invalid credentials without resetting the main derived session", async () => {
    const { ctx, state, jars } = createTestContext({
      initialState: initialState(),
      fetchWithJar: createCasFetch({ wrongPassword: true }),
    })
    const provider = createYsuSchoolProvider(ctx)
    await provider.initialize()
    const mainCasJar = jars[3]!
    await mainCasJar.setCookie(
      "MAIN_SESSION=keep; Domain=cer.ysu.edu.cn; Path=/authserver",
      `${YSU_CONFIG.cas.cerBaseUrl}/authserver/login`
    )

    await expect(provider.relogin()).rejects.toMatchObject({
      code: ProviderErrorCode.AUTH_INVALID_CREDENTIAL,
    })
    expect(
      await mainCasJar.getCookieString(`${YSU_CONFIG.cas.cerBaseUrl}/authserver/login`)
    ).toContain("MAIN_SESSION=keep")
    expect(jars[3]).toBe(mainCasJar)
    expect(state.credential).toBe(storedCredential())
    expect(state.artifacts["remembered-password"]).toBe("secret")
  })

  it("uses a temporary CAS jar for the probe and commits only after success", async () => {
    const baseFetch = createCasFetch()
    let usedTemporaryJar = false
    const { ctx, state, jars } = createTestContext({
      initialState: initialState(),
      fetchWithJar: async (jar, req) => {
        if (
          req.url.startsWith(`${YSU_CONFIG.cas.cerBaseUrl}/authserver/login`) &&
          req.method === "POST"
        ) {
          usedTemporaryJar = jar !== jars[3]
          expect(await jars[3]!.getCookieString(req.url)).toContain("CASTGC=TGT-old")
        }
        return baseFetch(jar, req)
      },
    })
    const provider = createYsuSchoolProvider(ctx)
    await provider.initialize()

    await expect(provider.relogin()).resolves.toBe(true)
    expect(usedTemporaryJar).toBe(true)
    expect(state.credential).toContain("TGT-new")
    expect(state.artifacts["remembered-password"]).toBe("secret")
  })

  it("does not let an interactive attempt reuse a silent MFA failure", async () => {
    const mfaShow = vi.fn(async () => ({
      type: "code" as const,
      method: "3",
      methodCode: "3",
      code: "654321",
    }))
    const { ctx } = createTestContext({
      initialState: initialState(),
      mfaShow,
      fetchWithJar: createCasFetch({ mfa: true }),
    })
    const provider = createYsuSchoolProvider(ctx)

    const silent = provider.relogin({ silent: true })
    const interactive = provider.relogin()
    await expect(silent).resolves.toBe(false)
    await expect(interactive).resolves.toBe(true)
    expect(mfaShow).toHaveBeenCalledTimes(1)
  })
})
