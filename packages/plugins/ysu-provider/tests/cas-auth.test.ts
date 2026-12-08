import { describe, expect, it, vi } from "vitest"
import { ProviderErrorCode } from "@orahako/academic-sdk"
import { createCasAuth } from "../src/cas-auth"
import { createCAS, NotAuthenticatedError } from "../src/protocol/cas"
import { createTestContext, textResponse } from "./test-helper"

describe("CAS auth wrapper", () => {
  it("converts a CAS login bounce into a user-facing session error", () => {
    const { ctx } = createTestContext()
    const { mapCASSessionError } = createCasAuth(ctx, createCAS(ctx))
    const error = mapCASSessionError(
      new NotAuthenticatedError("CAS bounced back to login page; TGC missing or expired")
    )

    expect(error?.code).toBe(ProviderErrorCode.AUTH_SESSION_EXPIRED)
    expect(error?.status).toBe(401)
    expect(error?.message).not.toContain("CAS bounced back")
  })

  it("leaves unrelated errors for their owning mapper", () => {
    const { ctx } = createTestContext()
    const { mapCASSessionError } = createCasAuth(ctx, createCAS(ctx))
    expect(mapCASSessionError(new Error("network failure"))).toBeUndefined()
  })

  it("enforces loginStep1 rate limiting unless skipRateLimit is true", async () => {
    const fetchWithJar = vi.fn(async (_jar, req) => {
      if (req.url.includes("/authserver/index.do")) {
        return textResponse("https://cer.ysu.edu.cn/authserver/index.do", "", 302, {
          location: "https://cer.ysu.edu.cn/personalInfo/personCenter/index.html",
        })
      }
      return textResponse("https://cer.ysu.edu.cn/personalInfo/personCenter/index.html", "ok")
    })
    const { ctx } = createTestContext({ fetchWithJar })
    const auth = createCasAuth(ctx, createCAS(ctx))

    await expect(auth.loginStep1({ username: "u1", password: "p1" })).resolves.toMatchObject({
      authenticated: true,
    })

    // Immediate second attempt within 60s hits interval limit
    await expect(auth.loginStep1({ username: "u1", password: "p1" })).rejects.toMatchObject({
      code: ProviderErrorCode.RATE_LIMITED,
      status: 429,
    })

    // skipRateLimit bypasses rate limiter
    await expect(auth.loginStep1({ username: "u1", password: "p1" }, true)).resolves.toMatchObject({
      authenticated: true,
    })
  })

  it("accepts the current cpdaily send-code success response", async () => {
    const fetchWithJar = vi.fn(async (_jar, req) => {
      if (req.url.includes("/authserver/reAuthCheck/changeReAuthType.do")) {
        return textResponse(req.url, JSON.stringify({ code: "1" }))
      }
      if (req.url.includes("/authserver/dynamicCode/getDynamicCodeByReauth.do")) {
        return textResponse(
          req.url,
          JSON.stringify({
            res: "other_success",
            returnMessage: "动态口令已发送成功",
            codeTime: 120,
          })
        )
      }
      throw new Error(`Unexpected request: ${req.url}`)
    })
    const { ctx } = createTestContext({ fetchWithJar })
    const auth = createCasAuth(ctx, createCAS(ctx))

    await expect(auth.requestMFACode("20260001", "cpdaily")).resolves.toMatchObject({
      method: "cpdaily",
      methodCode: "5",
      username: "20260001",
      raw: { res: "other_success", codeTime: 120 },
    })
    expect(fetchWithJar).toHaveBeenCalledTimes(2)
  })

  it("rejects unsupported MFA methods with FEATURE_NOT_SUPPORTED", async () => {
    const { ctx } = createTestContext()
    const auth = createCasAuth(ctx, createCAS(ctx))
    await expect(auth.requestMFACode("20260001", "totp")).rejects.toMatchObject({
      code: ProviderErrorCode.FEATURE_NOT_SUPPORTED,
      status: 501,
    })
  })

  it("switches the re-auth type to WeChat before requesting combinedLogin", async () => {
    const calls: string[] = []
    let switchBody = ""
    const fetchWithJar = vi.fn(async (_jar, req) => {
      if (req.url.includes("/authserver/reAuthCheck/changeReAuthType.do")) {
        calls.push("switch")
        switchBody = String(req.body)
        return textResponse(req.url, JSON.stringify({ code: 1 }))
      }
      if (req.url.includes("/authserver/combinedLogin.do")) {
        calls.push("combined")
        return textResponse(req.url, "", 302, {
          location:
            "https://open.weixin.qq.com/connect/qrconnect?appid=wx1&state=st-1&redirect_uri=x",
        })
      }
      throw new Error(`Unexpected request: ${req.url}`)
    })
    const httpSend = vi.fn(async (req) =>
      textResponse(
        req.url,
        '<img class="qrcode" src="https://open.weixin.qq.com/connect/qrcode/wxb1c2d3">'
      )
    )
    const { ctx } = createTestContext({ fetchWithJar, httpSend })
    const auth = createCasAuth(ctx, createCAS(ctx))

    await expect(auth.initiateWechatMFA()).resolves.toMatchObject({
      uuid: "wxb1c2d3",
      state: "st-1",
    })
    expect(calls).toEqual(["switch", "combined"])
    expect(switchBody).toContain("reAuthType=8")
    const combinedUrl = String(fetchWithJar.mock.calls[1]![1].url)
    expect(combinedUrl).toContain("type=weixin&reAuth=2")
    expect(combinedUrl).toContain("skipTmpReAuth=false")
  })

  it("surfaces the server message when WeChat re-auth is unavailable", async () => {
    const fetchWithJar = vi.fn(async (_jar, req) =>
      textResponse(req.url, JSON.stringify({ code: 0, message: "微信登录未开通" }))
    )
    const { ctx } = createTestContext({ fetchWithJar })
    const auth = createCasAuth(ctx, createCAS(ctx))

    await expect(auth.initiateWechatMFA()).rejects.toMatchObject({
      code: ProviderErrorCode.BACKEND_PROTOCOL_ERROR,
      message: "微信登录未开通",
    })
    expect(fetchWithJar).toHaveBeenCalledTimes(1)
  })

  it("probes usable MFA methods through the official re-auth endpoint", async () => {
    const fetchWithJar = vi.fn(async (_jar, req) => {
      if (req.url.includes("/authserver/reAuthCheck/changeReAuthType.do")) {
        const body = String(req.body)
        if (body.includes("reAuthType=3")) {
          return textResponse(
            req.url,
            JSON.stringify({ code: 1, data: { reAuthTypeName: "短信验证" } })
          )
        }
        if (body.includes("reAuthType=8")) {
          return textResponse(
            req.url,
            JSON.stringify({ code: 1, data: { reAuthTypeName: "微信扫码" } })
          )
        }
        return textResponse(req.url, JSON.stringify({ code: 0, message: "今日校园未开通" }))
      }
      if (req.url.includes("/authserver/combinedLogin.do")) {
        return textResponse(req.url, "", 302, {
          location: "https://open.weixin.qq.com/connect/qrconnect?appid=wx1&state=st-1",
        })
      }
      throw new Error(`Unexpected request: ${req.url}`)
    })
    const { ctx } = createTestContext({ fetchWithJar })
    const auth = createCasAuth(ctx, createCAS(ctx))

    await expect(auth.probeMFAMethods()).resolves.toEqual([
      { method: "sms", code: "3", name: "短信验证", available: true },
      {
        method: "cpdaily",
        code: "5",
        name: "cpdaily",
        available: false,
        error: "今日校园未开通",
      },
      { method: "weixin", code: "8", name: "微信扫码", available: true },
    ])
  })

  it("marks WeChat unavailable when combinedLogin does not redirect to the QR page", async () => {
    const fetchWithJar = vi.fn(async (_jar, req) => {
      if (req.url.includes("/authserver/reAuthCheck/changeReAuthType.do")) {
        return textResponse(
          req.url,
          JSON.stringify({ code: 1, data: { reAuthTypeName: "微信扫码" } })
        )
      }
      if (req.url.includes("/authserver/combinedLogin.do")) {
        return textResponse(req.url, "<html>微信模块不可用，请联系管理员！</html>")
      }
      return textResponse(req.url, JSON.stringify({ code: 0, message: "not enabled" }))
    })
    const { ctx } = createTestContext({ fetchWithJar })
    const auth = createCasAuth(ctx, createCAS(ctx))

    const results = await auth.probeMFAMethods()
    expect(results.find((item) => item.method === "weixin")).toMatchObject({
      available: false,
      error: "combinedLogin.do returned 200",
    })
  })
})
