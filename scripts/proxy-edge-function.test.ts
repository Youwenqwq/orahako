import { afterEach, describe, expect, it, vi } from "vitest"
import { onRequest } from "../website/edge-functions/api/proxy.js"

describe("website/edge-functions/api/proxy.js", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("handles X-Proxy-Check single-endpoint verification", async () => {
    const env = { PROXY_TOKEN: "secret-a, secret-b", ALLOWED_HOSTS: "*.example.edu.cn" }

    const unauthorized = await onRequest({
      request: new Request("https://orahako.welain.com/api/proxy", {
        headers: { "x-proxy-check": "1", "x-proxy-token": "wrong" },
      }),
      env,
    })
    expect(unauthorized.status).toBe(401)
    expect(await unauthorized.json()).toMatchObject({ ok: false, code: "PROXY_AUTH_REQUIRED" })

    const ok = await onRequest({
      request: new Request("https://orahako.welain.com/api/proxy", {
        headers: { "x-proxy-check": "1", "x-proxy-token": "secret-b" },
      }),
      env,
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true, authRequired: true })
  })

  it("enforces ALLOWED_HOSTS exact/wildcard rules and requires PROXY_TOKEN for '*'", async () => {
    const fetchMock = vi.fn(async () => new Response("upstream-ok", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    // Missing ALLOWED_HOSTS -> 500
    const missing = await onRequest({
      request: new Request(
        "https://orahako.welain.com/api/proxy?url=https%3A%2F%2Fapp.example.edu.cn%2F"
      ),
      env: {},
    })
    expect(missing.status).toBe(500)

    // Wildcard without PROXY_TOKEN -> 500
    const unsafeWildcard = await onRequest({
      request: new Request(
        "https://orahako.welain.com/api/proxy?url=https%3A%2F%2Fapp.example.edu.cn%2F"
      ),
      env: { ALLOWED_HOSTS: "*" },
    })
    expect(unsafeWildcard.status).toBe(500)

    // Subdomain wildcard matches subdomain, rejects bare apex & other domains
    const env = { ALLOWED_HOSTS: "*.example.edu.cn, api.other.test" }
    const allowedSub = await onRequest({
      request: new Request(
        "https://orahako.welain.com/api/proxy?url=https%3A%2F%2Fjwxt.example.edu.cn%2Flogin"
      ),
      env,
    })
    expect(allowedSub.status).toBe(200)
    expect(allowedSub.headers.get("x-proxy-status")).toBe("200")

    const deniedApex = await onRequest({
      request: new Request(
        "https://orahako.welain.com/api/proxy?url=https%3A%2F%2Fexample.edu.cn%2F"
      ),
      env,
    })
    expect(deniedApex.status).toBe(403)

    // Wildcard WITH PROXY_TOKEN allows public hosts
    const wildcardOk = await onRequest({
      request: new Request(
        "https://orahako.welain.com/api/proxy?url=https%3A%2F%2Fpublic.example.org%2Fdata",
        { headers: { "x-proxy-token": "tok" } }
      ),
      env: { ALLOWED_HOSTS: "*", PROXY_TOKEN: "tok" },
    })
    expect(wildcardOk.status).toBe(200)
  })

  it("blocks private and loopback hosts even when ALLOWED_HOSTS='*'", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const env = { ALLOWED_HOSTS: "*", PROXY_TOKEN: "tok" }
    for (const target of [
      "http://localhost/admin",
      "http://127.0.0.1/secret",
      "http://10.0.0.1/internal",
      "http://172.16.0.5/internal",
      "http://192.168.1.1/router",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/loopback",
    ]) {
      const resp = await onRequest({
        request: new Request(
          `https://orahako.welain.com/api/proxy?url=${encodeURIComponent(target)}`,
          { headers: { "x-proxy-token": "tok" } }
        ),
        env,
      })
      expect(resp.status).toBe(403)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
