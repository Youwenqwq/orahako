import { describe, expect, it } from "vitest"
import {
  onRequestGet as getAnnouncement,
  onRequestPost as postAnnouncement,
} from "../website/edge-functions/api/announcement.js"
import {
  onRequestGet as getVersion,
  onRequestHead as headVersion,
  onRequestOptions as optionsVersion,
  onRequestPatch as patchVersion,
  onRequestPut as putVersion,
} from "../website/edge-functions/api/version.js"

interface MemoryKv {
  get(key: string, type?: string): Promise<unknown>
  put(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

function createMemoryKv(): MemoryKv {
  const map = new Map<string, string>()
  return {
    async get(key: string, type?: string) {
      const val = map.get(key)
      if (val === undefined) return null
      return type === "json" ? JSON.parse(val) : val
    },
    async put(key: string, value: string) {
      map.set(key, value)
    },
    async delete(key: string) {
      map.delete(key)
    },
  }
}

describe("EdgeOne /api/version Edge Function", () => {
  const releaseToken = "release-secret-token-123456"
  const WEB_SHA = "a".repeat(64)
  const APK_SHA = "b".repeat(64)
  const HAP_SHA = "e".repeat(64)
  const HAP_URL =
    "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/app-harmony-0.16.0-unsigned.hap"
  const BETA_ENTRY = {
    webVersion: "0.17.0-beta.1",
    webDownloadUrl: "https://downloads.example.test/dist.zip",
    webChecksum: WEB_SHA,
    body: "Beta release notes",
  }

  function authorizedRequest(method: string, body: unknown, token = releaseToken) {
    return new Request("https://orahako.welain.com/api/version", {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })
  }

  async function publishBeta(kv: MemoryKv, fields = {}) {
    return putVersion({
      request: authorizedRequest("PUT", { channel: "beta", ...BETA_ENTRY, ...fields }),
      env: { STATS_KV: kv, RELEASE_TOKEN: releaseToken },
    })
  }

  const APK_VARIANTS = {
    "armeabi-v7a": {
      versionCode: 10600991,
      downloadUrl:
        "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/app-release-0.16.0-armeabi-v7a.apk",
      checksum: "c".repeat(64),
    },
    "arm64-v8a": {
      versionCode: 10600992,
      downloadUrl:
        "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/app-release-0.16.0-arm64-v8a.apk",
      checksum: "d".repeat(64),
    },
  }

  it("enforces RELEASE_TOKEN auth, stores channels independently, and synthesizes the manifest with no-cache", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, RELEASE_TOKEN: releaseToken }

    // Empty state returns 404
    const emptyRes = await getVersion({ env })
    expect(emptyRes.status).toBe(404)
    expect(emptyRes.headers.get("cache-control")).toBe("no-cache")

    // Missing or wrong token returns 401
    const unauthRes = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "stable" }),
      }),
      env,
    })
    expect(unauthRes.status).toBe(401)

    // Unconfigured token returns 403
    const unconfiguredRes = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({ channel: "stable" }),
      }),
      env: { STATS_KV: kv },
    })
    expect(unconfiguredRes.status).toBe(403)

    // Write stable channel
    const stablePut = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "stable",
          webVersion: "0.16.0",
          webDownloadUrl: "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/dist.zip",
          webChecksum: WEB_SHA,
          apkVersionCode: 10600990,
          minHarmonyVersionCode: 1000000,
          releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.16.0",
          apkDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/app-release-0.16.0-universal.apk",
          apkChecksum: APK_SHA,
          apkVariants: APK_VARIANTS,
          body: "## 0.16.0",
        }),
      }),
      env,
    })
    expect(stablePut.status).toBe(200)

    // Write beta channel (web-only OTA without APK)
    const betaPut = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "beta",
          webVersion: "0.17.0-rc.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.17.0-rc.1/dist.zip",
          webChecksum: WEB_SHA,
          minApkVersionCode: 10600990,
          body: "## 0.17.0-rc.1",
        }),
      }),
      env,
    })
    expect(betaPut.status).toBe(200)

    // Write canary channel
    const canaryPut = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "canary",
          webVersion: "0.18.0-canary.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.18.0-canary.1/dist.zip",
          webChecksum: WEB_SHA,
          minApkVersionCode: 10600990,
          body: "## 0.18.0-canary.1",
        }),
      }),
      env,
    })
    expect(canaryPut.status).toBe(200)

    // Synthesized GET merges all three channels and flattens stable at top level
    const manifestRes = await getVersion({ env })
    expect(manifestRes.status).toBe(200)
    expect(manifestRes.headers.get("cache-control")).toBe("no-cache")
    const manifest = await manifestRes.json()
    expect(manifest).toEqual({
      webVersion: "0.16.0",
      webDownloadUrl: "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/dist.zip",
      webChecksum: WEB_SHA,
      apkVersionCode: 10600990,
      minApkVersionCode: 10600990,
      minHarmonyVersionCode: 1000000,
      releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.16.0",
      apkDownloadUrl:
        "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/app-release-0.16.0-universal.apk",
      apkChecksum: APK_SHA,
      apkVariants: APK_VARIANTS,
      body: "## 0.16.0",
      channels: {
        stable: {
          webVersion: "0.16.0",
          webDownloadUrl: "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/dist.zip",
          webChecksum: WEB_SHA,
          apkVersionCode: 10600990,
          minApkVersionCode: 10600990,
          minHarmonyVersionCode: 1000000,
          releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.16.0",
          apkDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/app-release-0.16.0-universal.apk",
          apkChecksum: APK_SHA,
          apkVariants: APK_VARIANTS,
          body: "## 0.16.0",
        },
        beta: {
          webVersion: "0.17.0-rc.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.17.0-rc.1/dist.zip",
          webChecksum: WEB_SHA,
          minApkVersionCode: 10600990,
          body: "## 0.17.0-rc.1",
        },
        canary: {
          webVersion: "0.18.0-canary.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.18.0-canary.1/dist.zip",
          webChecksum: WEB_SHA,
          minApkVersionCode: 10600990,
          body: "## 0.18.0-canary.1",
        },
      },
    })
  })

  it("accepts paired HarmonyOS HAP metadata on PUT", async () => {
    const kv = createMemoryKv()
    const response = await publishBeta(kv, {
      hapDownloadUrl: ` ${HAP_URL} `,
      hapChecksum: HAP_SHA.toUpperCase(),
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      entry: {
        ...BETA_ENTRY,
        hapDownloadUrl: HAP_URL,
        hapChecksum: HAP_SHA,
      },
    })
  })

  it.each([
    { hapDownloadUrl: HAP_URL },
    { hapChecksum: HAP_SHA },
    { hapDownloadUrl: "", hapChecksum: HAP_SHA },
  ])("rejects an incomplete HarmonyOS HAP pair on PUT: %j", async (fields) => {
    const response = await publishBeta(createMemoryKv(), fields)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: "hapChecksum and hapDownloadUrl must be provided together",
    })
  })

  it.each([
    {
      label: "URL",
      fields: { hapDownloadUrl: "http://downloads.example.test/app.hap", hapChecksum: HAP_SHA },
    },
    { label: "checksum", fields: { hapDownloadUrl: HAP_URL, hapChecksum: "not-a-sha256" } },
  ])("rejects an invalid HarmonyOS HAP $label on PUT", async ({ fields }) => {
    const response = await publishBeta(createMemoryKv(), fields)

    expect(response.status).toBe(400)
  })

  it("enforces PATCH configuration, bearer auth, and JSON validation", async () => {
    const kv = createMemoryKv()
    const body = { channel: "beta", hapDownloadUrl: HAP_URL, hapChecksum: HAP_SHA }

    const unauthorized = await patchVersion({
      request: authorizedRequest("PATCH", body, "wrong-token"),
      env: { STATS_KV: kv, RELEASE_TOKEN: releaseToken },
    })
    expect(unauthorized.status).toBe(401)

    const unconfigured = await patchVersion({
      request: authorizedRequest("PATCH", body),
      env: { STATS_KV: kv },
    })
    expect(unconfigured.status).toBe(403)

    const missingKv = await patchVersion({ request: authorizedRequest("PATCH", body), env: {} })
    expect(missingKv.status).toBe(503)

    const invalidJson = await patchVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: "{",
      }),
      env: { STATS_KV: kv, RELEASE_TOKEN: releaseToken },
    })
    expect(invalidJson.status).toBe(400)
  })

  it("returns 404 for PATCH on an unpublished channel", async () => {
    const response = await patchVersion({
      request: authorizedRequest("PATCH", {
        channel: "beta",
        hapDownloadUrl: HAP_URL,
        hapChecksum: HAP_SHA,
      }),
      env: { STATS_KV: createMemoryKv(), RELEASE_TOKEN: releaseToken },
    })

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: "Channel entry not found" })
  })

  it("returns 409 when PATCH webVersion does not match the published entry", async () => {
    const kv = createMemoryKv()
    await publishBeta(kv)

    const response = await patchVersion({
      request: authorizedRequest("PATCH", {
        channel: "beta",
        webVersion: "0.18.0-beta.1",
        hapDownloadUrl: HAP_URL,
        hapChecksum: HAP_SHA,
      }),
      env: { STATS_KV: kv, RELEASE_TOKEN: releaseToken },
    })

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ error: "Channel webVersion mismatch" })
  })

  it.each([
    { channel: "beta", hapChecksum: HAP_SHA },
    { channel: "beta", hapDownloadUrl: HAP_URL },
    {
      channel: "beta",
      hapDownloadUrl: "http://downloads.example.test/app.hap",
      hapChecksum: HAP_SHA,
    },
    { channel: "beta", hapDownloadUrl: HAP_URL, hapChecksum: "invalid" },
    { channel: "beta", hapDownloadUrl: HAP_URL, hapChecksum: HAP_SHA, minHarmonyVersionCode: 0 },
  ])("rejects invalid HarmonyOS HAP metadata on PATCH: %j", async (body) => {
    const kv = createMemoryKv()
    await publishBeta(kv)

    const response = await patchVersion({
      request: authorizedRequest("PATCH", body),
      env: { STATS_KV: kv, RELEASE_TOKEN: releaseToken },
    })
    expect(response.status).toBe(400)
  })

  it("atomically merges HAP metadata and exposes it through subsequent GET requests", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, RELEASE_TOKEN: releaseToken }
    const published = await publishBeta(kv, {
      apkVersionCode: 10600990,
      apkDownloadUrl: "https://downloads.example.test/app-universal.apk",
      apkChecksum: APK_SHA,
      apkVariants: APK_VARIANTS,
      minHarmonyVersionCode: 1000000,
      releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.17.0-beta.1",
      hapDownloadUrl: "https://downloads.example.test/previous.hap",
      hapChecksum: APK_SHA,
    })
    const { entry: existing } = await published.json()
    const updatedHapUrl = "https://downloads.example.test/updated.hap"
    const updatedHapChecksum = "f".repeat(64)

    const patched = await patchVersion({
      request: authorizedRequest("PATCH", {
        channel: "beta",
        webVersion: BETA_ENTRY.webVersion,
        hapDownloadUrl: updatedHapUrl,
        hapChecksum: updatedHapChecksum,
        minHarmonyVersionCode: 1000001,
      }),
      env,
    })
    const expectedEntry = {
      ...existing,
      hapDownloadUrl: updatedHapUrl,
      hapChecksum: updatedHapChecksum,
      minHarmonyVersionCode: 1000001,
    }
    expect(patched.status).toBe(200)
    await expect(patched.json()).resolves.toEqual({
      ok: true,
      channel: "beta",
      entry: expectedEntry,
    })

    const patchedAgain = await patchVersion({
      request: authorizedRequest("PATCH", {
        channel: "beta",
        hapDownloadUrl: HAP_URL,
        hapChecksum: HAP_SHA,
      }),
      env,
    })
    const finalEntry = { ...expectedEntry, hapDownloadUrl: HAP_URL, hapChecksum: HAP_SHA }
    expect(patchedAgain.status).toBe(200)
    await expect(patchedAgain.json()).resolves.toMatchObject({ entry: finalEntry })

    const manifestResponse = await getVersion({ env })
    expect(manifestResponse.status).toBe(200)
    await expect(manifestResponse.json()).resolves.toEqual({ channels: { beta: finalEntry } })
  })

  it("rejects older webVersion overwrites on PUT unless force is true", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, RELEASE_TOKEN: releaseToken }
    await publishBeta(kv, { webVersion: "0.17.0-beta.2" })

    const older = await publishBeta(kv, { webVersion: "0.17.0-beta.1" })
    expect(older.status).toBe(409)

    const olderPatch = await publishBeta(kv, { webVersion: "0.17.0" })
    expect(olderPatch.status).toBe(200)

    const prereleaseOlder = await publishBeta(kv, { webVersion: "0.16.9" })
    expect(prereleaseOlder.status).toBe(409)

    const forced = await publishBeta(kv, { webVersion: "0.16.0", force: true })
    expect(forced.status).toBe(200)
    expect(forced.status).not.toBe(409)
    await expect(getVersion({ env }).then((r) => r.json())).resolves.toMatchObject({
      channels: { beta: { webVersion: "0.16.0" } },
    })
  })

  it("inherits HAP metadata on HAP-less PUT when Harmony floor does not increase", async () => {
    const kv = createMemoryKv()
    await publishBeta(kv, {
      minHarmonyVersionCode: 1000000,
      hapDownloadUrl: HAP_URL,
      hapChecksum: HAP_SHA,
    })

    const sameFloor = await publishBeta(kv, { minHarmonyVersionCode: 1000000 })
    expect(sameFloor.status).toBe(200)
    const sameBody = await sameFloor.json()
    expect(sameBody.entry).toMatchObject({ hapDownloadUrl: HAP_URL, hapChecksum: HAP_SHA })

    const higherFloor = await publishBeta(kv, { minHarmonyVersionCode: 1000001 })
    expect(higherFloor.status).toBe(200)
    const higherBody = await higherFloor.json()
    expect(higherBody.entry.hapDownloadUrl).toBeUndefined()
    expect(higherBody.entry.hapChecksum).toBeUndefined()
  })

  it("supports HEAD with empty body and sanitizes 500 error responses", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, RELEASE_TOKEN: releaseToken }
    const emptyHead = await headVersion({ env })
    expect(emptyHead.status).toBe(404)
    expect(await emptyHead.text()).toBe("")

    await publishBeta(kv)
    const head = await headVersion({ env })
    const get = await getVersion({ env })
    expect(head.status).toBe(get.status)
    expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"))
    expect(await head.text()).toBe("")

    const failingKv = {
      ...kv,
      async get() {
        throw new Error("kv internal secret host=127.0.0.1")
      },
    }
    const failed = await getVersion({ env: { ...env, STATS_KV: failingKv } })
    expect(failed.status).toBe(500)
    const failedBody = await failed.json()
    expect(JSON.stringify(failedBody)).not.toContain("127.0.0.1")
  })

  it("advertises PATCH in CORS preflight responses", async () => {
    const response = await optionsVersion()
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, PUT, PATCH, OPTIONS")
  })

  it("validates payload fields strictly", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, RELEASE_TOKEN: releaseToken }

    const badStable = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "stable",
          webVersion: "0.16.0",
          webDownloadUrl: "https://github.com/Youwenqwq/orahako/releases/download/v0.16.0/dist.zip",
          webChecksum: WEB_SHA,
        }),
      }),
      env,
    })
    expect(badStable.status).toBe(400)

    const partialApk = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "beta",
          webVersion: "0.17.0-rc.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.17.0-rc.1/dist.zip",
          webChecksum: WEB_SHA,
          apkVersionCode: 1070051,
        }),
      }),
      env,
    })
    expect(partialApk.status).toBe(400)

    const missingChecksum = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "beta",
          webVersion: "0.17.0-rc.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.17.0-rc.1/dist.zip",
        }),
      }),
      env,
    })
    expect(missingChecksum.status).toBe(400)

    const invalidChecksum = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "beta",
          webVersion: "0.17.0-rc.1",
          webDownloadUrl:
            "https://github.com/Youwenqwq/orahako/releases/download/v0.17.0-rc.1/dist.zip",
          webChecksum: "not-a-sha256",
        }),
      }),
      env,
    })
    expect(invalidChecksum.status).toBe(400)

    const mismatchedVariantCode = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "stable",
          webVersion: "0.16.0",
          webDownloadUrl: "https://downloads.example.test/dist.zip",
          webChecksum: WEB_SHA,
          apkVersionCode: 10600990,
          minHarmonyVersionCode: 1000000,
          releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.16.0",
          apkDownloadUrl: "https://downloads.example.test/app-universal.apk",
          apkChecksum: APK_SHA,
          apkVariants: {
            ...APK_VARIANTS,
            "arm64-v8a": { ...APK_VARIANTS["arm64-v8a"], versionCode: 10600991 },
          },
        }),
      }),
      env,
    })
    expect(mismatchedVariantCode.status).toBe(400)

    const incompleteVariant = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "stable",
          webVersion: "0.16.0",
          webDownloadUrl: "https://downloads.example.test/dist.zip",
          webChecksum: WEB_SHA,
          apkVersionCode: 10600990,
          minHarmonyVersionCode: 1000000,
          releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.16.0",
          apkDownloadUrl: "https://downloads.example.test/app-universal.apk",
          apkChecksum: APK_SHA,
          apkVariants: {
            ...APK_VARIANTS,
            "arm64-v8a": {
              versionCode: 10600992,
              downloadUrl: APK_VARIANTS["arm64-v8a"].downloadUrl,
            },
          },
        }),
      }),
      env,
    })
    expect(incompleteVariant.status).toBe(400)

    const invalidHarmonyCode = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "beta",
          webVersion: "0.17.0-beta.1",
          webDownloadUrl: "https://downloads.example.test/dist.zip",
          webChecksum: WEB_SHA,
          minHarmonyVersionCode: 0,
        }),
      }),
      env,
    })
    expect(invalidHarmonyCode.status).toBe(400)

    const invalidReleaseUrl = await putVersion({
      request: new Request("https://orahako.welain.com/api/version", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${releaseToken}`,
        },
        body: JSON.stringify({
          channel: "beta",
          webVersion: "0.17.0-beta.1",
          webDownloadUrl: "https://downloads.example.test/dist.zip",
          webChecksum: WEB_SHA,
          minHarmonyVersionCode: 1000100,
          releaseUrl: "http://insecure.example.test/release",
        }),
      }),
      env,
    })
    expect(invalidReleaseUrl.status).toBe(400)
  })
})

describe("EdgeOne /api/announcement Edge Function", () => {
  function publish(env: { STATS_KV: MemoryKv; ADMIN_PASSWORD: string }, body: unknown) {
    return postAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer admin-secret",
        },
        body: JSON.stringify(body),
      }),
      env,
    })
  }

  it("enforces site-active guard for public reads while allowing admin access", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, ADMIN_PASSWORD: "admin-secret" }

    const postRes = await postAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer admin-secret",
        },
        body: JSON.stringify({
          id: "ann-1",
          title: "Notice",
          content: "Hello",
          level: "info",
        }),
      }),
      env,
    })
    expect(postRes.status).toBe(200)

    // Public read succeeds when site is active
    const publicOk = await getAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement"),
      env,
    })
    expect(publicOk.status).toBe(200)
    expect(publicOk.headers.get("cache-control")).toBe("no-cache")

    // Disable site in KV -> public read returns 404, admin read still succeeds
    await kv.put("site:status", JSON.stringify({ enabled: false }))
    const publicDisabled = await getAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement"),
      env,
    })
    expect(publicDisabled.status).toBe(404)

    const adminRead = await getAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement", {
        headers: { authorization: "Bearer admin-secret" },
      }),
      env,
    })
    expect(adminRead.status).toBe(200)

    const wrongPassPost = await postAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer wrong-secret",
        },
        body: JSON.stringify({
          id: "ann-2",
          title: "Notice",
          content: "Hello",
          level: "info",
        }),
      }),
      env,
    })
    expect(wrongPassPost.status).toBe(401)

    const unconfiguredPost = await postAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer admin-secret",
        },
        body: JSON.stringify({
          id: "ann-2",
          title: "Notice",
          content: "Hello",
          level: "info",
        }),
      }),
      env: { STATS_KV: kv },
    })
    expect(unconfiguredPost.status).toBe(403)
  })

  it("validates actions and hides campaigns from legacy public clients only", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, ADMIN_PASSWORD: "admin-secret" }
    const response = await publish(env, {
      id: "year-review-2026",
      title: "Year review",
      content: "Your year in review is ready",
      action: {
        label: " Open review ",
        route: "year-review",
        params: { year: "2026", empty: "" },
      },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      announcement: {
        action: {
          label: "Open review",
          route: "year-review",
          params: { year: "2026", empty: "" },
          dismissOnClick: true,
        },
      },
    })

    const legacy = await getAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement"),
      env,
    })
    expect(legacy.status).toBe(404)

    const admin = await getAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement", {
        headers: { authorization: "Bearer admin-secret" },
      }),
      env,
    })
    expect(admin.status).toBe(200)
    await expect(admin.json()).resolves.toMatchObject({
      id: "year-review-2026",
      action: { route: "year-review", dismissOnClick: true },
    })

    const capable = await getAnnouncement({
      request: new Request(
        "https://orahako.welain.com/api/announcement?capabilities=other,actions"
      ),
      env,
    })
    await expect(capable.json()).resolves.toMatchObject({
      id: "year-review-2026",
      action: {
        route: "year-review",
        params: { year: "2026", empty: "" },
        dismissOnClick: true,
      },
    })
  })

  it("rejects malformed actions before replacing the current announcement", async () => {
    const kv = createMemoryKv()
    const env = { STATS_KV: kv, ADMIN_PASSWORD: "admin-secret" }
    const valid = await publish(env, {
      id: "current",
      title: "Current",
      content: "Still current",
    })
    expect(valid.status).toBe(200)

    const invalidActions: unknown[] = [
      null,
      [],
      { label: "Missing route" },
      { label: "External", route: "https://example.com" },
      { label: "Unsafe", route: "javascript:alert(1)" },
      { label: "Bad params", route: "year-review", params: [] },
      { label: "Bad params", route: "year-review", params: { year: 2026 } },
      { label: "Bad params", route: "year-review", params: { route: "settings" } },
      { label: "Bad flag", route: "year-review", dismissOnClick: "false" },
    ]
    for (const action of invalidActions) {
      const response = await publish(env, {
        id: "replacement",
        title: "Replacement",
        content: "Must not be stored",
        action,
      })
      expect(response.status).toBe(400)
    }

    const current = await getAnnouncement({
      request: new Request("https://orahako.welain.com/api/announcement"),
      env,
    })
    await expect(current.json()).resolves.toMatchObject({ id: "current" })
  })
})
