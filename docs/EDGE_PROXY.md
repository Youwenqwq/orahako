# 自建 Web 边缘代理指南

浏览器因同源策略（CORS）与受限请求头（`Cookie`、`User-Agent`、`Referer`、`Origin`）无法直接访问部分外部站点。在 Web PWA 中，酸橙盒通过边缘代理完成请求中转；原生 Android 客户端直接走原生网络栈，无需配置代理。

你可以将边缘代理部署在自己的 **Cloudflare Workers** 或 **腾讯云 EdgeOne Makers** 上，独享额度且完全掌控流量。

---

## 环境变量

| 变量名            | 必填  | 说明                                                                                                                                                                                                     |
| ----------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOWED_HOSTS`   | 必填* | 允许转发的目标域名白名单，逗号分隔。支持精确域名、后缀通配（如 `*.example.com`）；**仅当同时配置了 `PROXY_TOKEN` 时**允许填写 `*`。也可直接写在脚本顶部的 `DEFAULT_ALLOWED_HOSTS` 数组中（两者自动合并） |
| `PROXY_TOKEN`     | 推荐  | 代理密钥，多个密钥用英文逗号 `,` 分隔。不配置时不校验密钥且不允许 `ALLOWED_HOSTS=*`（**强烈建议配置**，防止滥用）                                                                                        |
| `ALLOWED_ORIGINS` | 可选  | 额外允许跨域调用的站点 Origin（逗号分隔）。默认已包含 `https://orahako.welain.com`                                                                                                                       |

> [!NOTE]
> 代理内置私网与回环地址拦截（`localhost`、`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、IPv6 本地地址等），即使配置 `ALLOWED_HOSTS=*` 也不会放行内网目标。

---

## 方式一：Cloudflare Workers（推荐，约 3 分钟）

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Create Worker**。
2. 命名并部署后点击 **Edit code**，粘贴以下完整脚本并点击 **Deploy**。
3. 进入 Worker 的 **Settings → Variables and Secrets**，配置环境变量：
   - Secret `PROXY_TOKEN`：填一个自定义随机密钥；
   - Variable `ALLOWED_HOSTS`：填允许访问的域名（如 `*.example.com`），个人私有节点配好密钥后也可直接填 `*`；如果域名较多，也可以直接写在脚本顶部的 `DEFAULT_ALLOWED_HOSTS` 数组里。
4. 将 Worker 地址（如 `https://orahako-proxy.<你的子域>.workers.dev`）和密钥填入酸橙盒的「边缘代理」配置页，点击测试连接即可。

> [!TIP]
> 如果你绑定了自定义域名（例如 `https://proxy.example.com`），直接使用自定义域名即可，国内访问通常比 `*.workers.dev` 更稳定。

```js
const DEFAULT_ALLOWED_ORIGINS = new Set(["https://orahako.welain.com", "http://localhost:3000"])

// 可选：直接在脚本内预置目标域名白名单（与环境变量 ALLOWED_HOSTS 自动合并去重）
// 支持精确域名、后缀通配（如 "*.example.com"）或 "*"（需同时配置 PROXY_TOKEN）
const DEFAULT_ALLOWED_HOSTS = [
  // "*.example.com",
]

const SKIP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "accept-encoding",
  "proxy-authorization",
  "proxy-authenticate",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "via",
  "trailer",
  "te",
  "cookie",
  "user-agent",
  "referer",
  "origin",
  "if-modified-since",
  "if-none-match",
])

const SKIP_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "cache-control",
  "expires",
  "pragma",
  "etag",
  "last-modified",
])

const HEADER_VALUE_MAX = 3500

function parseCsvEnv(env, key) {
  const raw = env?.[key]
  if (typeof raw !== "string") return []
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

function parseAllowedOrigins(env) {
  const extra = parseCsvEnv(env, "ALLOWED_ORIGINS")
  if (extra.length === 0) return DEFAULT_ALLOWED_ORIGINS
  const merged = new Set(DEFAULT_ALLOWED_ORIGINS)
  for (const item of extra) merged.add(item)
  return merged
}

function resolveOrigin(request, env) {
  const origin = request.headers.get("origin")
  if (!origin) return null
  return parseAllowedOrigins(env).has(origin) ? origin : "DENY"
}

function corsHeaders(origin) {
  return origin
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Expose-Headers": "*" }
    : {}
}

function jsonResponse(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...corsHeaders(origin),
    },
  })
}

function isPrivateIpv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  if (octets.some((n) => n > 255)) return true
  const [a, b] = octets
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  )
}

function isPrivateOrLoopbackHost(hostname) {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true
  }
  if (isPrivateIpv4(lower)) return true
  if (lower.includes(":")) {
    if (lower === "::1" || lower === "::" || lower.startsWith("::ffff:")) return true
    const first = Number.parseInt(lower.split(":")[0] || "0", 16)
    if (!Number.isNaN(first)) {
      if ((first & 0xfe00) === 0xfc00) return true
      if ((first & 0xffc0) === 0xfe80) return true
      if ((first & 0xff00) === 0xff00) return true
    }
  }
  return false
}

function evaluateTargetHost(hostname, allowedHosts, hasProxyToken) {
  if (isPrivateOrLoopbackHost(hostname)) {
    return { allowed: false, status: 403, message: `target host not allowed: ${hostname}` }
  }
  if (allowedHosts.length === 0) {
    return { allowed: false, status: 500, message: "ALLOWED_HOSTS is not configured" }
  }
  const lower = hostname.toLowerCase()
  for (const rule of allowedHosts) {
    if (rule === "*") {
      if (!hasProxyToken) {
        return {
          allowed: false,
          status: 500,
          message: 'ALLOWED_HOSTS="*" requires PROXY_TOKEN to be configured',
        }
      }
      return { allowed: true }
    }
    if (rule.startsWith("*.")) {
      const suffix = rule.slice(1)
      if (lower.endsWith(suffix) && lower.length > suffix.length) return { allowed: true }
    } else if (lower === rule) {
      return { allowed: true }
    }
  }
  return { allowed: false, status: 403, message: `target host not allowed: ${hostname}` }
}

function timingSafeEqual(a, b) {
  const encoder = new TextEncoder()
  const ba = encoder.encode(a)
  const bb = encoder.encode(b)
  let diff = ba.length ^ bb.length
  const len = Math.max(ba.length, bb.length, 1)
  for (let i = 0; i < len; i++) {
    diff |= (ba.length ? ba[i % ba.length] : 0) ^ (bb.length ? bb[i % bb.length] : 0)
  }
  return diff === 0
}

function encodeSetCookies(setCookies) {
  if (setCookies.length === 0) return []
  const bytes = new TextEncoder().encode(JSON.stringify(setCookies))
  let bin = ""
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  const b64 = btoa(bin)
  const chunks = []
  for (let i = 0; i < b64.length; i += HEADER_VALUE_MAX) {
    chunks.push(b64.slice(i, i + HEADER_VALUE_MAX))
  }
  return chunks
}

export default {
  async fetch(request, env) {
    const origin = resolveOrigin(request, env)
    if (origin === "DENY") {
      return jsonResponse(403, { error: "origin not allowed" }, null)
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders(origin),
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
          "Access-Control-Allow-Headers":
            "Authorization, Content-Type, X-Requested-With, X-Proxy-Cookie, X-Proxy-Ua, X-Proxy-Referer, X-Proxy-Origin, X-Proxy-Target, X-Proxy-Manual-Redirect, X-Proxy-Token, X-Proxy-Check",
          "Access-Control-Max-Age": "86400",
        },
      })
    }

    const isCheck = request.headers.get("x-proxy-check") === "1"
    const tokens = parseCsvEnv(env, "PROXY_TOKEN")
    if (tokens.length > 0) {
      const presented = request.headers.get("x-proxy-token") || ""
      if (!tokens.some((t) => timingSafeEqual(t, presented))) {
        return jsonResponse(
          isCheck ? 401 : 403,
          { ok: false, error: "proxy token required", code: "PROXY_AUTH_REQUIRED" },
          origin
        )
      }
    }

    if (isCheck) {
      return jsonResponse(200, { ok: true, authRequired: tokens.length > 0 }, origin)
    }

    const reqUrl = new URL(request.url)
    const targetRaw = request.headers.get("x-proxy-target") || reqUrl.searchParams.get("url")
    if (!targetRaw) return jsonResponse(400, { error: "missing proxy target" }, origin)

    let target
    try {
      target = new URL(targetRaw)
    } catch {
      return jsonResponse(400, { error: 'invalid "url" query parameter' }, origin)
    }

    if (target.protocol !== "https:" && target.protocol !== "http:") {
      return jsonResponse(400, { error: "only http/https targets are allowed" }, origin)
    }

    const allowedHosts = [
      ...new Set(
        [...DEFAULT_ALLOWED_HOSTS, ...parseCsvEnv(env, "ALLOWED_HOSTS")]
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean)
      ),
    ]
    const hostCheck = evaluateTargetHost(target.hostname, allowedHosts, tokens.length > 0)
    if (!hostCheck.allowed) {
      return jsonResponse(hostCheck.status, { error: hostCheck.message }, origin)
    }

    if (target.port !== "") {
      return jsonResponse(400, { error: "non-default port not allowed" }, origin)
    }
    if (target.username || target.password) {
      return jsonResponse(400, { error: "url userinfo not allowed" }, origin)
    }
    target.hash = ""

    const upstreamHeaders = new Headers()
    request.headers.forEach((value, name) => {
      const lower = name.toLowerCase()
      if (SKIP_REQUEST_HEADERS.has(lower) || lower.startsWith("x-proxy-")) return
      upstreamHeaders.set(name, value)
    })

    const cookie = request.headers.get("x-proxy-cookie")
    if (cookie) upstreamHeaders.set("Cookie", cookie)
    upstreamHeaders.set(
      "User-Agent",
      request.headers.get("x-proxy-ua") ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    )
    const referer = request.headers.get("x-proxy-referer")
    if (referer) upstreamHeaders.set("Referer", referer)
    const xOrigin = request.headers.get("x-proxy-origin")
    if (xOrigin) upstreamHeaders.set("Origin", xOrigin)

    const hasBody = request.method !== "GET" && request.method !== "HEAD"
    const body = hasBody ? await request.arrayBuffer() : undefined

    let upstream
    try {
      upstream = await fetch(target.toString(), {
        method: request.method,
        headers: upstreamHeaders,
        body,
        redirect: "manual",
      })
    } catch {
      return jsonResponse(502, { error: "upstream fetch failed" }, origin)
    }

    const status = upstream.status
    const nullBody = request.method === "HEAD" || status === 204 || status === 304 || status === 205
    const upstreamBody = nullBody ? null : await upstream.arrayBuffer()

    const headers = new Headers()
    upstream.headers.forEach((value, name) => {
      if (SKIP_RESPONSE_HEADERS.has(name.toLowerCase())) return
      headers.set(name, value)
    })
    const setCookies =
      typeof upstream.headers.getSetCookie === "function" ? upstream.headers.getSetCookie() : []
    for (const chunk of encodeSetCookies(setCookies)) {
      headers.append("x-proxy-set-cookie", chunk)
    }
    headers.set("x-proxy-status", String(status))
    headers.set("Cache-Control", "no-store")
    if (origin) {
      headers.set("Access-Control-Allow-Origin", origin)
      headers.set("Access-Control-Expose-Headers", "*")
    }

    return new Response(upstreamBody, { status: 200, headers })
  },
}
```

---

## 方式二：腾讯云 EdgeOne Makers

仓库内已提供可直接用于 EdgeOne Makers 边缘函数的实现：[website/edge-functions/api/proxy.js](../website/edge-functions/api/proxy.js)。

1. 新建一个空的 Git 仓库，将 `website/edge-functions/api/proxy.js` 放到仓库的 `edge-functions/api/proxy.js`。
2. 在 EdgeOne Makers 控制台关联该仓库并部署。
3. 在项目 **设置 → 环境变量** 中配置 `ALLOWED_HOSTS` 与 `PROXY_TOKEN`（如需给自定义前端域名使用，同步配置 `ALLOWED_ORIGINS`）。
4. 在酸橙盒的「边缘代理」配置中填入 `https://<你的域名>/api/proxy` 与对应密钥即可。

---

## 协议摘要

- **自检**：`GET <proxyUrl>`，携带 `X-Proxy-Check: 1` 及可选 `X-Proxy-Token: <密钥>`
  - 成功：`200 {"ok": true, "authRequired": boolean}`
  - 鉴权失败：`401 {"ok": false, "code": "PROXY_AUTH_REQUIRED", "error": "proxy token required"}`
- **转发**：`GET/POST/... <proxyUrl>?url=<上游URL>` 或携带 `X-Proxy-Target: <上游URL>`，以及 `X-Proxy-Token`、`X-Proxy-Cookie`、`X-Proxy-Ua`、`X-Proxy-Referer`、`X-Proxy-Origin`
  - 成功：`200`，真实状态码位于 `X-Proxy-Status`，`Set-Cookie` 编码于 `X-Proxy-Set-Cookie`
  - 鉴权失败：`403 {"ok": false, "code": "PROXY_AUTH_REQUIRED", "error": "proxy token required"}`
