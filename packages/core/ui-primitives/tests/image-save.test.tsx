import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ImageSaveProvider,
  canSaveImageInBrowser,
  saveImageInBrowser,
  useCanSaveImage,
  useImageSave,
  useSaveImage,
  type SaveImageHandler,
} from "../src"

function stubDownloadDom() {
  const click = vi.fn()
  const remove = vi.fn()
  const anchor = {
    href: "",
    download: "",
    style: { display: "" },
    click,
    remove,
  }
  const appendChild = vi.fn()
  const createElement = vi.fn(() => anchor)
  const createObjectURL = vi.fn(() => "blob:orahako-test-url")
  const revokeObjectURL = vi.fn()

  vi.stubGlobal("document", {
    createElement,
    body: { appendChild },
  })
  vi.stubGlobal("URL", {
    createObjectURL,
    revokeObjectURL,
  })

  return { anchor, appendChild, click, createElement, createObjectURL, remove, revokeObjectURL }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("ImageSaveProvider and hooks", () => {
  it("provides saveImageInBrowser by default when no custom handler is passed", () => {
    let fromUseSaveImage: SaveImageHandler | undefined
    let fromUseImageSave: SaveImageHandler | undefined

    function Consumer() {
      fromUseSaveImage = useSaveImage()
      fromUseImageSave = useImageSave().saveImage
      return null
    }

    renderToStaticMarkup(
      <ImageSaveProvider>
        <Consumer />
      </ImageSaveProvider>
    )

    expect(fromUseSaveImage).toBe(saveImageInBrowser)
    expect(fromUseImageSave).toBe(saveImageInBrowser)
  })

  it("uses the host-supplied saveImage handler when provided", async () => {
    const nativeSave: SaveImageHandler = vi.fn(async () => ({ status: "saved" as const }))
    let captured: SaveImageHandler | undefined

    function Consumer() {
      captured = useSaveImage()
      return null
    }

    renderToStaticMarkup(
      <ImageSaveProvider saveImage={nativeSave}>
        <Consumer />
      </ImageSaveProvider>
    )

    expect(captured).toBe(nativeSave)
    const result = await captured!(new Blob(["ok"], { type: "image/png" }), "poster.png")
    expect(result).toEqual({ status: "saved" })
    expect(nativeSave).toHaveBeenCalledTimes(1)
  })
  it("reports canSaveImage as true when a host-supplied saveImage handler is provided", () => {
    vi.stubGlobal("window", undefined)
    vi.stubGlobal("navigator", undefined)
    vi.stubGlobal("document", undefined)
    const nativeSave: SaveImageHandler = vi.fn(async () => ({ status: "saved" as const }))
    let canSave: boolean | undefined

    function Consumer() {
      canSave = useCanSaveImage()
      return null
    }

    renderToStaticMarkup(
      <ImageSaveProvider saveImage={nativeSave}>
        <Consumer />
      </ImageSaveProvider>
    )

    expect(canSave).toBe(true)
  })
})

describe("canSaveImageInBrowser", () => {
  it("returns false when neither share nor DOM download APIs exist", () => {
    vi.stubGlobal("window", undefined)
    vi.stubGlobal("navigator", undefined)
    vi.stubGlobal("document", undefined)

    expect(canSaveImageInBrowser()).toBe(false)
  })

  it("returns true when DOM download APIs exist", () => {
    stubDownloadDom()

    expect(canSaveImageInBrowser()).toBe(true)
  })

  it("returns true on touch devices with navigator.share and File", () => {
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
    })
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      share: vi.fn(async () => {}),
    })
    vi.stubGlobal("document", undefined)

    expect(canSaveImageInBrowser()).toBe(true)
  })
})

describe("saveImageInBrowser", () => {
  it("uses anchor download on desktop even when navigator.share is available, and delays ObjectURL revoke", async () => {
    vi.useFakeTimers()
    const share = vi.fn(async () => {})
    const canShare = vi.fn(() => true)
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
    })
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15",
      share,
      canShare,
    })
    const dom = stubDownloadDom()

    const blob = new Blob(["png-data"], { type: "image/png" })
    const result = await saveImageInBrowser(blob, "ticket.png")

    expect(result).toEqual({ status: "downloaded" })
    expect(share).not.toHaveBeenCalled()
    expect(dom.createObjectURL).toHaveBeenCalledWith(blob)
    expect(dom.anchor.href).toBe("blob:orahako-test-url")
    expect(dom.anchor.download).toBe("ticket.png")
    expect(dom.appendChild).toHaveBeenCalledWith(dom.anchor)
    expect(dom.click).toHaveBeenCalledTimes(1)
    expect(dom.remove).toHaveBeenCalledTimes(1)
    expect(dom.revokeObjectURL).not.toHaveBeenCalled()

    vi.advanceTimersByTime(60_000)
    expect(dom.revokeObjectURL).toHaveBeenCalledWith("blob:orahako-test-url")
  })

  it("prefers navigator.share({ files }) on touch devices and returns shared", async () => {
    const share = vi.fn(async () => {})
    const canShare = vi.fn(() => true)
    vi.stubGlobal("window", {
      matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" }),
    })
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      share,
      canShare,
    })
    const dom = stubDownloadDom()

    const result = await saveImageInBrowser(new Blob(["img"], { type: "image/png" }), "card.png")

    expect(result).toEqual({ status: "shared" })
    expect(canShare).toHaveBeenCalledTimes(1)
    expect(share).toHaveBeenCalledTimes(1)
    const sharedArg = (share.mock.calls[0] as unknown as [{ files: File[] }])[0]
    expect(sharedArg.files).toHaveLength(1)
    expect(sharedArg.files[0]?.name).toBe("card.png")
    expect(sharedArg.files[0]?.type).toBe("image/png")
    expect(dom.click).not.toHaveBeenCalled()
  })

  it("returns cancelled when the user dismisses the system share sheet (AbortError)", async () => {
    const abortError = new Error("Share canceled")
    abortError.name = "AbortError"
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
    })
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      canShare: () => true,
      share: vi.fn(async () => {
        throw abortError
      }),
    })
    const dom = stubDownloadDom()

    const result = await saveImageInBrowser(new Blob(["img"], { type: "image/png" }))

    expect(result).toEqual({ status: "cancelled" })
    expect(dom.click).not.toHaveBeenCalled()
  })

  it("falls back to anchor download when navigator.share fails with NotAllowedError", async () => {
    vi.useFakeTimers()
    const notAllowed = new Error("Must be handling a user gesture")
    notAllowed.name = "NotAllowedError"
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
    })
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile",
      canShare: () => true,
      share: vi.fn(async () => {
        throw notAllowed
      }),
    })
    const dom = stubDownloadDom()

    const result = await saveImageInBrowser(new Blob(["img"], { type: "image/webp" }))

    expect(result).toEqual({ status: "downloaded" })
    expect(dom.click).toHaveBeenCalledTimes(1)
    expect(dom.anchor.download).toMatch(/^orahako-image-\d+\.webp$/)
  })

  it("returns unsupported when neither share nor DOM download APIs exist", async () => {
    vi.stubGlobal("window", undefined)
    vi.stubGlobal("navigator", undefined)
    vi.stubGlobal("document", undefined)

    const result = await saveImageInBrowser(new Blob(["img"], { type: "image/png" }))

    expect(result).toEqual({ status: "unsupported" })
  })
})
