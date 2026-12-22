/**
 * 外部站点反向代理（Web 端传输层）。
 *
 * 浏览器无法直接访问部分外部站点：CORS 拦截 + Cookie/User-Agent/Referer/Origin
 * 均为 forbidden header。本函数接收客户端请求，做头部映射后转发到上游，
 * 再将上游响应重组返回。
 *
 * 协议：
 *   自检  GET /api/proxy + x-proxy-check: 1 (+ 可选 x-proxy-token)
 *         200 {"ok": true, "authRequired": boolean}
 *         401 {"ok": false, "code": "PROXY_AUTH_REQUIRED", "error": "..."}
 *   转发  GET/POST/PUT/PATCH/DELETE/HEAD /api/proxy?url=<encodeURIComponent(上游完整 URL)>
 *         或 /api/proxy + x-proxy-target（含凭据时使用，避免进入请求日志）
 *   头部映射（客户端 → 上游）：
 *     x-proxy-token   → 代理鉴权密钥（不透传上游）
 *     x-proxy-cookie  → Cookie      （客户端 JS cookie jar 序列化）
 *     x-proxy-ua      → User-Agent
 *     x-proxy-referer → Referer
 *     x-proxy-origin  → Origin
 *     其余头部原样透传（hop-by-hop / 链头 / accept-encoding 除外）
 *   响应（上游 → 客户端）：
 *     HTTP 状态恒为 200（浏览器 fetch redirect:'manual' 会把 3xx 变成
 *     opaqueredirect 并隐藏 Location，故真实状态码走头部）：
 *     x-proxy-status     → 上游真实状态码
 *     x-proxy-set-cookie → 上游全部 Set-Cookie 的 JSON 数组的 base64，
 *                          按 3500 字符分片重复出现（单个头部 value ≤4095B）
 *     其余上游头部原样透传（编码/长度/hop-by-hop 除外）
 *
 * 环境变量：
 * - ALLOWED_HOSTS（可选，与脚本内 DEFAULT_ALLOWED_HOSTS 合并）：逗号分隔的目标域名白名单，
 *   支持精确域名与 `*.example.com` 后缀通配；配了 PROXY_TOKEN 时也支持 `*` 放行全部公网域名。
 * - PROXY_TOKEN（强烈建议）：逗号分隔的代理密钥；未配置时不校验密钥且不允许 `*`。
 * - ALLOWED_ORIGINS（可选）：逗号分隔的额外浏览器跨域 Origin。
 *
 * 安全设计：
 * - 内置私网/回环地址拦截（防 SSRF），仅允许默认端口并拒绝 URL userinfo；
 * - 浏览器跨域调用限制到允许的 Origin（同源请求/curl 不受限）；
 * - 剥离代理链头（Proxy-Authorization / X-Forwarded-* 等），防止伪造上游视角；
 * - 不在此处记录任何请求体（含登录凭据）。
 */

// 默认允许发起浏览器跨域调用的 Origin（同源请求无 Origin 头，不受限）。
const DEFAULT_ALLOWED_ORIGINS = new Set(["https://orahako.welain.com", "http://localhost:3000"])

// 可选：直接在脚本内预置目标域名白名单（与环境变量 ALLOWED_HOSTS 自动合并去重）
// 支持精确域名、后缀通配（如 "*.example.com"）或 "*"（需同时配置 PROXY_TOKEN）
const DEFAULT_ALLOWED_HOSTS = [
  // "*.example.com",
]

// 不从客户端透传的请求头（hop-by-hop、代理链头、由代理重新生成、或专用映射头）
const SKIP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "accept-encoding", // 代理自行读取并解压上游 body
  // 代理链头：客户端不得伪造上游视角的 IP/协议/代理凭据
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
  "cookie", // 仅接受 x-proxy-cookie
  "user-agent",
  "referer",
  "origin",
  "x-proxy-cookie",
  "x-proxy-ua",
  "x-proxy-referer",
  "x-proxy-origin",
  "x-proxy-target",
  "x-proxy-token", // 代理鉴权密钥，不透传上游
  "x-proxy-check", // 连通性自检头，不透传上游
  "if-modified-since", // 代理响应禁止条件缓存，避免静态目标返回 304
  "if-none-match",
])

// 不透传给客户端的上游响应头（body 已由运行时解压，编码/长度/缓存校验头必须丢弃）
const SKIP_RESPONSE_HEADERS = new Set([
  "set-cookie", // 走 x-proxy-set-cookie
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
  "clear-site-data",
  "service-worker-allowed",
  "strict-transport-security",
  "content-security-policy",
])

const HEADER_VALUE_MAX = 3500 // 边缘函数头部 value 上限 4095B，留余量分片

function parseCsvEnv(env, key) {
  const raw = env?.[key] ?? globalThis?.[key]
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

function parseAllowedHosts(env) {
  const merged = [...DEFAULT_ALLOWED_HOSTS, ...parseCsvEnv(env, "ALLOWED_HOSTS")]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
  return [...new Set(merged)]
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

function parseIpv6Groups(host) {
  const halves = host.split("::")
  if (halves.length > 2) return null
  const parsePart = (part) => {
    if (!part) return []
    const out = []
    for (const piece of part.split(":")) {
      if (piece.includes(".")) {
        const octets = piece.split(".").map(Number)
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null
        }
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null
        out.push(Number.parseInt(piece, 16))
      }
    }
    return out
  }
  const head = parsePart(halves[0])
  if (!head) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const tail = parsePart(halves[1])
  if (!tail || head.length + tail.length > 8) return null
  return [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail]
}

function isPrivateOrLoopbackHost(hostname) {
  const lower = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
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
    const groups = parseIpv6Groups(lower)
    if (!groups) return true
    // ::/96 IPv4-compatible、未指定地址与 ::1 回环
    if (groups.slice(0, 6).every((g) => g === 0)) return true
    // IPv4-mapped（::ffff:0:0/96）
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return true
    const first = groups[0]
    if ((first & 0xfe00) === 0xfc00) return true // fc00::/7
    if ((first & 0xffc0) === 0xfe80) return true // fe80::/10
    if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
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
      const suffix = rule.slice(1) // ".example.com"
      if (lower.endsWith(suffix) && lower.length > suffix.length) {
        return { allowed: true }
      }
    } else if (lower === rule) {
      return { allowed: true }
    }
  }
  return { allowed: false, status: 403, message: `target host not allowed: ${hostname}` }
}

/**
 * 校验浏览器 Origin：同源/非浏览器请求（无 Origin 头）放行返回 null；
 * 白名单内返回该 Origin；其余返回 'DENY'。
 */
function resolveOrigin(request, env) {
  const origin = request.headers.get("origin")
  if (!origin) return null
  if (!parseAllowedOrigins(env).has(origin)) return "DENY"
  return origin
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

function errorResponse(status, message, origin, code) {
  return jsonResponse(status, code ? { error: message, code } : { error: message }, origin)
}

// 代理密钥列表：环境变量 PROXY_TOKEN，逗号分隔可配多个；未配置返回空数组
function parseProxyTokens(env) {
  return parseCsvEnv(env, "PROXY_TOKEN")
}

// 常量时间比较，避免逐字节短路泄露前缀信息
function timingSafeEqual(a, b) {
  const bytes = new TextEncoder()
  const ba = bytes.encode(a)
  const bb = bytes.encode(b)
  let diff = ba.length ^ bb.length
  const len = Math.max(ba.length, bb.length, 1)
  for (let i = 0; i < len; i++) {
    diff |= (ba.length ? ba[i % ba.length] : 0) ^ (bb.length ? bb[i % bb.length] : 0)
  }
  return diff === 0
}

function encodeSetCookies(setCookies) {
  if (setCookies.length === 0) return []
  const json = JSON.stringify(setCookies)
  const bytes = new TextEncoder().encode(json)
  let bin = ""
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i])
  }
  const b64 = btoa(bin)
  const chunks = []
  for (let i = 0; i < b64.length; i += HEADER_VALUE_MAX) {
    chunks.push(b64.slice(i, i + HEADER_VALUE_MAX))
  }
  return chunks
}

function preflightResponse(origin) {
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

export function onRequestOptions({ request, env }) {
  const origin = resolveOrigin(request, env)
  if (origin === "DENY") {
    return errorResponse(403, "origin not allowed", null)
  }
  return preflightResponse(origin)
}

export async function onRequest({ request, env }) {
  // 平台上 onRequest 可能优先于 onRequestOptions，OPTIONS 在通用入口里兜底
  if (request.method === "OPTIONS") {
    return onRequestOptions({ request, env })
  }

  const origin = resolveOrigin(request, env)
  if (origin === "DENY") {
    return errorResponse(403, "origin not allowed", null)
  }

  const isCheck = request.headers.get("x-proxy-check") === "1"

  // 代理密钥校验：配置 PROXY_TOKEN 后才校验；纯内存常量时间比较，无 KV/存储开销。
  // 在解析目标 URL 之前拒绝，未鉴权流量不消耗上游请求额度。
  const proxyTokens = parseProxyTokens(env)
  if (proxyTokens.length > 0) {
    const presented = request.headers.get("x-proxy-token") || ""
    if (!proxyTokens.some((t) => timingSafeEqual(t, presented))) {
      return jsonResponse(
        isCheck ? 401 : 403,
        { ok: false, error: "proxy token required", code: "PROXY_AUTH_REQUIRED" },
        origin
      )
    }
  }

  if (isCheck) {
    return jsonResponse(200, { ok: true, authRequired: proxyTokens.length > 0 }, origin)
  }

  const reqUrl = new URL(request.url)
  const targetRaw = request.headers.get("x-proxy-target") || reqUrl.searchParams.get("url")
  if (!targetRaw) {
    return errorResponse(400, "missing proxy target", origin)
  }

  let target
  try {
    target = new URL(targetRaw)
  } catch {
    return errorResponse(400, 'invalid "url" query parameter', origin)
  }

  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return errorResponse(400, "only http/https targets are allowed", origin)
  }

  const allowedHosts = parseAllowedHosts(env)
  const hostCheck = evaluateTargetHost(target.hostname, allowedHosts, proxyTokens.length > 0)
  if (!hostCheck.allowed) {
    return errorResponse(hostCheck.status, hostCheck.message, origin)
  }

  if (target.port !== "") {
    // URL.port 对默认端口返回空串；非空即非默认端口（防端口探测）
    return errorResponse(400, "non-default port not allowed", origin)
  }
  if (target.username || target.password) {
    return errorResponse(400, "url userinfo not allowed", origin)
  }

  // 片段不属于 HTTP 请求目标，统一剥离，客户端侧也有兜底。
  target.hash = ""

  // ── 构造上游请求 ──────────────────────────────────────────────────────
  const upstreamHeaders = new Headers()
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (SKIP_REQUEST_HEADERS.has(lower)) return
    if (lower.startsWith("x-proxy-")) return // 未知的 x-proxy-* 一律不透传
    upstreamHeaders.set(name, value)
  })

  const cookie = request.headers.get("x-proxy-cookie")
  if (cookie) upstreamHeaders.set("Cookie", cookie)
  const ua = request.headers.get("x-proxy-ua")
  upstreamHeaders.set(
    "User-Agent",
    ua ||
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
  )
  const referer = request.headers.get("x-proxy-referer")
  if (referer) upstreamHeaders.set("Referer", referer)
  const xOrigin = request.headers.get("x-proxy-origin")
  if (xOrigin) upstreamHeaders.set("Origin", xOrigin)

  const hasBody = request.method !== "GET" && request.method !== "HEAD"
  const body = hasBody ? await request.arrayBuffer() : undefined

  // ── 转发（manual：登录链路依赖把 302 + Set-Cookie 透传给客户端）────────
  let upstream
  try {
    upstream = await fetch(target.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body,
      redirect: "manual",
      eo: {
        timeoutSetting: {
          connectTimeout: 25000,
          readTimeout: 55000,
          writeTimeout: 25000,
        },
      },
    })
  } catch {
    // 不向外回显 err.message，避免泄露内部解析/DNS 信息
    return errorResponse(502, "upstream fetch failed", origin)
  }

  // HEAD 及 204/304/205 不携带响应体；其余状态读取 body 即完成解压，
  // 因此编码/长度类头部不可透传。
  const status = upstream.status
  const nullBody = request.method === "HEAD" || status === 204 || status === 304 || status === 205
  const upstreamBody = nullBody ? null : await upstream.arrayBuffer()

  // ── 重组响应 ──────────────────────────────────────────────────────────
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

  headers.set("x-proxy-status", String(upstream.status))
  headers.set("Cache-Control", "no-store")
  headers.set("X-Content-Type-Options", "nosniff")
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox")
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin)
    headers.set("Access-Control-Expose-Headers", "*")
  }

  return new Response(upstreamBody, { status: 200, headers })
}
