const CHANNEL_KEYS = {
  stable: "version:channel:stable",
  beta: "version:channel:beta",
  canary: "version:channel:canary",
}

function jsonHeaders() {
  return {
    "content-type": "application/json; charset=utf-8",
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*",
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: jsonHeaders(),
  })
}

function getKV(env) {
  return env?.STATS_KV ?? globalThis?.STATS_KV
}

function getReleaseToken(env) {
  const token = env?.RELEASE_TOKEN ?? globalThis?.RELEASE_TOKEN
  return typeof token === "string" && token.length > 0 ? token : ""
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false
  }
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function extractBearerToken(request) {
  const header = request.headers.get("Authorization") || ""
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : ""
}

function isHttpsUrl(value) {
  if (typeof value !== "string" || value.trim().length === 0) return false
  try {
    return new URL(value.trim()).protocol === "https:"
  } catch {
    return false
  }
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/
const APK_VERSION_CODE_SCALE = 10
const APK_VARIANT_OFFSETS = {
  "armeabi-v7a": 1,
  "arm64-v8a": 2,
}

function normalizeSha256(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function isSha256Hex(value) {
  return SHA256_HEX_PATTERN.test(value)
}

function isPositiveInt(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0
}

function compareSemver(a, b) {
  const parse = (value) => {
    const core = String(value).trim().replace(/^v/, "").split("+")[0]
    const dash = core.indexOf("-")
    const main = dash === -1 ? core : core.slice(0, dash)
    const pre = dash === -1 ? null : core.slice(dash + 1).split(".")
    const parts = main.split(".").map((part) => Number.parseInt(part, 10) || 0)
    return { nums: [parts[0] || 0, parts[1] || 0, parts[2] || 0], pre }
  }
  const left = parse(a)
  const right = parse(b)
  for (let i = 0; i < 3; i += 1) {
    if (left.nums[i] !== right.nums[i]) return left.nums[i] < right.nums[i] ? -1 : 1
  }
  if (!left.pre && !right.pre) return 0
  if (!left.pre) return 1
  if (!right.pre) return -1
  const length = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < length; i += 1) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) return Number(x) < Number(y) ? -1 : 1
    if (xNum) return -1
    if (yNum) return 1
    return x < y ? -1 : 1
  }
  return 0
}

function parseApkVariants(value, universalVersionCode) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "apkVariants must be an object" }
  }
  if (universalVersionCode % APK_VERSION_CODE_SCALE !== 0) {
    return { error: "apkVersionCode must be the scaled universal versionCode" }
  }

  const variants = {}
  for (const [abi, offset] of Object.entries(APK_VARIANT_OFFSETS)) {
    const variant = value[abi]
    if (!variant || typeof variant !== "object" || Array.isArray(variant)) {
      return { error: `apkVariants.${abi} must be an object` }
    }
    if (!isPositiveInt(variant.versionCode)) {
      return { error: `apkVariants.${abi}.versionCode must be a positive integer` }
    }
    if (variant.versionCode !== universalVersionCode + offset) {
      return { error: `apkVariants.${abi}.versionCode does not match its ABI offset` }
    }
    const downloadUrl = typeof variant.downloadUrl === "string" ? variant.downloadUrl.trim() : ""
    if (!isHttpsUrl(downloadUrl)) {
      return { error: `apkVariants.${abi}.downloadUrl must be a valid https URL` }
    }
    const checksum = normalizeSha256(variant.checksum)
    if (!isSha256Hex(checksum)) {
      return { error: `apkVariants.${abi}.checksum must be a SHA-256 hex digest` }
    }
    variants[abi] = { versionCode: variant.versionCode, downloadUrl, checksum }
  }

  for (const abi of Object.keys(value)) {
    if (!Object.prototype.hasOwnProperty.call(APK_VARIANT_OFFSETS, abi)) {
      return { error: `Unsupported APK ABI: ${abi}` }
    }
  }
  return { variants }
}

function parseChannelEntry(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object" }
  }

  const channel = typeof body.channel === "string" ? body.channel.trim() : ""
  if (!Object.prototype.hasOwnProperty.call(CHANNEL_KEYS, channel)) {
    return { error: "Invalid channel. Must be stable, beta, or canary" }
  }

  const webVersion = typeof body.webVersion === "string" ? body.webVersion.trim() : ""
  if (!webVersion) {
    return { error: "Missing required field: webVersion" }
  }

  const webDownloadUrl = typeof body.webDownloadUrl === "string" ? body.webDownloadUrl.trim() : ""
  if (!isHttpsUrl(webDownloadUrl)) {
    return { error: "webDownloadUrl must be a valid https URL" }
  }

  const webChecksum = normalizeSha256(body.webChecksum)
  if (!isSha256Hex(webChecksum)) {
    return { error: "webChecksum must be a SHA-256 hex digest" }
  }

  const hasApkCode = body.apkVersionCode !== undefined && body.apkVersionCode !== null
  const hasApkUrl = typeof body.apkDownloadUrl === "string" && body.apkDownloadUrl.trim().length > 0
  const hasApkChecksum = body.apkChecksum !== undefined && body.apkChecksum !== null

  if (channel === "stable" && (!hasApkCode || !hasApkUrl)) {
    return { error: "Stable channel requires apkVersionCode and apkDownloadUrl" }
  }
  if (hasApkCode !== hasApkUrl) {
    return { error: "apkVersionCode and apkDownloadUrl must be provided together" }
  }
  if (hasApkUrl !== hasApkChecksum) {
    return { error: "apkChecksum and apkDownloadUrl must be provided together" }
  }

  const entry = {
    webVersion,
    webDownloadUrl,
    webChecksum,
  }

  if (hasApkCode) {
    if (!isPositiveInt(body.apkVersionCode)) {
      return { error: "apkVersionCode must be a positive integer" }
    }
    const apkDownloadUrl = body.apkDownloadUrl.trim()
    if (!isHttpsUrl(apkDownloadUrl)) {
      return { error: "apkDownloadUrl must be a valid https URL" }
    }
    const apkChecksum = normalizeSha256(body.apkChecksum)
    if (!isSha256Hex(apkChecksum)) {
      return { error: "apkChecksum must be a SHA-256 hex digest" }
    }
    entry.apkVersionCode = body.apkVersionCode
    entry.apkDownloadUrl = apkDownloadUrl
    entry.apkChecksum = apkChecksum
  }

  const hasHapUrl = typeof body.hapDownloadUrl === "string" && body.hapDownloadUrl.trim().length > 0
  const hasHapChecksum = body.hapChecksum !== undefined && body.hapChecksum !== null
  if (hasHapUrl !== hasHapChecksum) {
    return { error: "hapChecksum and hapDownloadUrl must be provided together" }
  }
  if (hasHapUrl) {
    const hapDownloadUrl = body.hapDownloadUrl.trim()
    if (!isHttpsUrl(hapDownloadUrl)) {
      return { error: "hapDownloadUrl must be a valid https URL" }
    }
    const hapChecksum = normalizeSha256(body.hapChecksum)
    if (!isSha256Hex(hapChecksum)) {
      return { error: "hapChecksum must be a SHA-256 hex digest" }
    }
    entry.hapDownloadUrl = hapDownloadUrl
    entry.hapChecksum = hapChecksum
  }

  if (body.apkVariants !== undefined) {
    if (!hasApkCode) {
      return { error: "apkVariants requires universal APK metadata for older clients" }
    }
    const parsedVariants = parseApkVariants(body.apkVariants, entry.apkVersionCode)
    if (parsedVariants.error) {
      return { error: parsedVariants.error }
    }
    entry.apkVariants = parsedVariants.variants
  }

  if (body.minApkVersionCode !== undefined && body.minApkVersionCode !== null) {
    if (!isPositiveInt(body.minApkVersionCode)) {
      return { error: "minApkVersionCode must be a positive integer" }
    }
    entry.minApkVersionCode = body.minApkVersionCode
  } else if (hasApkCode) {
    entry.minApkVersionCode = entry.apkVersionCode
  }

  if (body.minHarmonyVersionCode !== undefined && body.minHarmonyVersionCode !== null) {
    if (!isPositiveInt(body.minHarmonyVersionCode)) {
      return { error: "minHarmonyVersionCode must be a positive integer" }
    }
    entry.minHarmonyVersionCode = body.minHarmonyVersionCode
  }

  if (body.releaseUrl !== undefined && body.releaseUrl !== null) {
    const releaseUrl = typeof body.releaseUrl === "string" ? body.releaseUrl.trim() : ""
    if (!isHttpsUrl(releaseUrl)) {
      return { error: "releaseUrl must be a valid https URL" }
    }
    entry.releaseUrl = releaseUrl
  }

  if (body.body !== undefined && body.body !== null) {
    if (typeof body.body !== "string") {
      return { error: "body must be a string" }
    }
    entry.body = body.body
  } else {
    entry.body = ""
  }

  return { channel, entry }
}

export async function onRequestGet({ env }) {
  try {
    const kv = getKV(env)
    if (!kv) {
      return jsonResponse({ error: "KV not configured" }, 503)
    }

    const [stable, beta, canary] = await Promise.all([
      kv.get(CHANNEL_KEYS.stable, "json"),
      kv.get(CHANNEL_KEYS.beta, "json"),
      kv.get(CHANNEL_KEYS.canary, "json"),
    ])

    if (!stable && !beta && !canary) {
      return jsonResponse({ error: "No release manifest published" }, 404)
    }

    const channels = {}
    if (stable) channels.stable = stable
    if (beta) channels.beta = beta
    if (canary) channels.canary = canary

    const manifest = {
      ...(stable ?? {}),
      channels,
    }

    return jsonResponse(manifest, 200)
  } catch {
    return jsonResponse({ error: "Internal server error" }, 500)
  }
}

export async function onRequestHead({ env }) {
  const response = await onRequestGet({ env })
  return new Response(null, { status: response.status, headers: response.headers })
}

export async function onRequestPut({ request, env }) {
  try {
    const kv = getKV(env)
    if (!kv) {
      return jsonResponse({ error: "KV not configured" }, 503)
    }

    const expectedToken = getReleaseToken(env)
    if (!expectedToken) {
      return jsonResponse({ error: "Release sync not configured" }, 403)
    }

    const providedToken = extractBearerToken(request)
    if (!constantTimeEqual(providedToken, expectedToken)) {
      return jsonResponse({ error: "Unauthorized" }, 401)
    }

    let body
    try {
      body = await request.json()
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400)
    }

    const parsed = parseChannelEntry(body)
    if (parsed.error) {
      return jsonResponse({ error: parsed.error }, 400)
    }

    const existing = await kv.get(CHANNEL_KEYS[parsed.channel], "json")
    if (existing) {
      if (
        body.force !== true &&
        typeof existing.webVersion === "string" &&
        compareSemver(parsed.entry.webVersion, existing.webVersion) < 0
      ) {
        return jsonResponse(
          {
            error: `Refusing to overwrite channel ${parsed.channel} version ${existing.webVersion} with older ${parsed.entry.webVersion}`,
          },
          409
        )
      }

      const newMinHarmony = parsed.entry.minHarmonyVersionCode ?? 0
      const existingMinHarmony = existing.minHarmonyVersionCode ?? 0
      if (
        !parsed.entry.hapDownloadUrl &&
        !parsed.entry.hapChecksum &&
        existing.hapDownloadUrl &&
        existing.hapChecksum &&
        newMinHarmony <= existingMinHarmony
      ) {
        parsed.entry.hapDownloadUrl = existing.hapDownloadUrl
        parsed.entry.hapChecksum = existing.hapChecksum
      }
    }

    await kv.put(CHANNEL_KEYS[parsed.channel], JSON.stringify(parsed.entry))

    return jsonResponse({
      ok: true,
      channel: parsed.channel,
      entry: parsed.entry,
    })
  } catch {
    return jsonResponse({ error: "Internal server error" }, 500)
  }
}

export async function onRequestPatch({ request, env }) {
  try {
    const kv = getKV(env)
    if (!kv) {
      return jsonResponse({ error: "KV not configured" }, 503)
    }

    const expectedToken = getReleaseToken(env)
    if (!expectedToken) {
      return jsonResponse({ error: "Release sync not configured" }, 403)
    }

    const providedToken = extractBearerToken(request)
    if (!constantTimeEqual(providedToken, expectedToken)) {
      return jsonResponse({ error: "Unauthorized" }, 401)
    }

    let body
    try {
      body = await request.json()
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400)
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ error: "Request body must be a JSON object" }, 400)
    }

    const channel = typeof body.channel === "string" ? body.channel.trim() : ""
    if (!Object.prototype.hasOwnProperty.call(CHANNEL_KEYS, channel)) {
      return jsonResponse({ error: "Invalid channel. Must be stable, beta, or canary" }, 400)
    }

    const existing = await kv.get(CHANNEL_KEYS[channel], "json")
    if (!existing) {
      return jsonResponse({ error: "Channel entry not found" }, 404)
    }

    if (body.webVersion !== undefined && body.webVersion !== existing.webVersion) {
      return jsonResponse({ error: "Channel webVersion mismatch" }, 409)
    }

    const hapDownloadUrl = typeof body.hapDownloadUrl === "string" ? body.hapDownloadUrl.trim() : ""
    if (!isHttpsUrl(hapDownloadUrl)) {
      return jsonResponse({ error: "hapDownloadUrl must be a valid https URL" }, 400)
    }
    const hapChecksum = normalizeSha256(body.hapChecksum)
    if (!isSha256Hex(hapChecksum)) {
      return jsonResponse({ error: "hapChecksum must be a SHA-256 hex digest" }, 400)
    }

    const minHarmonyVersionCode = body.minHarmonyVersionCode
    if (
      minHarmonyVersionCode !== undefined &&
      minHarmonyVersionCode !== null &&
      !isPositiveInt(minHarmonyVersionCode)
    ) {
      return jsonResponse({ error: "minHarmonyVersionCode must be a positive integer" }, 400)
    }

    const updated = {
      ...existing,
      hapDownloadUrl,
      hapChecksum,
      ...(minHarmonyVersionCode ? { minHarmonyVersionCode } : {}),
    }
    await kv.put(CHANNEL_KEYS[channel], JSON.stringify(updated))

    return jsonResponse({ ok: true, channel, entry: updated })
  } catch {
    return jsonResponse({ error: "Internal server error" }, 500)
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, PUT, PATCH, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  })
}
