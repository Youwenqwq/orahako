import { describe, expect, it } from "vitest"
import { onRequest } from "../website/edge-functions/api/calendar.js"

function createMemoryKv() {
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

describe("EdgeOne /api/calendar Edge Function", () => {
  const sampleIcs =
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Orahako//Schedule//CN\r\nEND:VCALENDAR\r\n"
  const readToken = "abcdefghijklmnopqrstuvwxyz123456"
  const writeToken = "ABCDEFGH1234567890abcdef12345678"

  it("publishes, serves text/calendar, enforces writeToken ownership, and deletes cleanly", async () => {
    const kv = createMemoryKv()
    const env = { CALENDAR_KV: kv }

    const putRes = await onRequest({
      request: new Request("https://orahako.welain.com/api/calendar", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          origin: "https://orahako.welain.com",
        },
        body: JSON.stringify({ readToken, writeToken, ics: sampleIcs }),
      }),
      env,
    })
    expect(putRes.status).toBe(200)

    const getRes = await onRequest({
      request: new Request(`https://orahako.welain.com/api/calendar?token=${readToken}`, {
        method: "GET",
      }),
      env,
    })
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get("content-type")).toBe("text/calendar; charset=utf-8")
    const etag = getRes.headers.get("etag")
    const lastModified = getRes.headers.get("last-modified")
    expect(etag).toMatch(/^"[0-9a-f]{16}"$/)
    expect(lastModified).toBeTruthy()
    expect(await getRes.text()).toBe(sampleIcs)

    const notModifiedByEtag = await onRequest({
      request: new Request(`https://orahako.welain.com/api/calendar?token=${readToken}`, {
        method: "GET",
        headers: { "if-none-match": etag! },
      }),
      env,
    })
    expect(notModifiedByEtag.status).toBe(304)
    expect(notModifiedByEtag.headers.get("etag")).toBe(etag)

    const notModifiedByDate = await onRequest({
      request: new Request(`https://orahako.welain.com/api/calendar?token=${readToken}`, {
        method: "GET",
        headers: { "if-modified-since": lastModified! },
      }),
      env,
    })
    expect(notModifiedByDate.status).toBe(304)

    const staleDateRes = await onRequest({
      request: new Request(`https://orahako.welain.com/api/calendar?token=${readToken}`, {
        method: "GET",
        headers: { "if-modified-since": "Mon, 01 Jan 2024 00:00:00 GMT" },
      }),
      env,
    })
    expect(staleDateRes.status).toBe(200)

    const badPutRes = await onRequest({
      request: new Request("https://orahako.welain.com/api/calendar", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          origin: "https://orahako.welain.com",
        },
        body: JSON.stringify({
          readToken,
          writeToken: "WRONG_TOKEN_12345678901234567890",
          ics: sampleIcs,
        }),
      }),
      env,
    })
    expect(badPutRes.status).toBe(403)

    const delRes = await onRequest({
      request: new Request("https://orahako.welain.com/api/calendar", {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          origin: "https://orahako.welain.com",
        },
        body: JSON.stringify({ readToken, writeToken }),
      }),
      env,
    })
    expect(delRes.status).toBe(200)

    const missingRes = await onRequest({
      request: new Request(`https://orahako.welain.com/api/calendar?token=${readToken}`, {
        method: "GET",
      }),
      env,
    })
    expect(missingRes.status).toBe(404)
  })

  it("requires CALENDAR_KV and does not fall back to STATS_KV", async () => {
    const res = await onRequest({
      request: new Request(`https://orahako.welain.com/api/calendar?token=${readToken}`, {
        method: "GET",
      }),
      env: { STATS_KV: createMemoryKv() },
    })
    expect(res.status).toBe(503)
  })
})
