import * as React from "react"

export type SaveImageStatus = "saved" | "shared" | "downloaded" | "cancelled" | "unsupported"

export interface SaveImageResult {
  readonly status: SaveImageStatus
}

export type SaveImageHandler = (image: Blob, fileName?: string) => Promise<SaveImageResult>
export type FetchImageHandler = (url: string) => Promise<Blob>

const OBJECT_URL_REVOKE_DELAY_MS = 60_000

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
}

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
}

function resolveMimeType(image: Blob, fileName?: string): string {
  const rawType = image.type?.split(";")[0]?.trim().toLowerCase() ?? ""
  if (rawType.startsWith("image/")) return rawType
  const ext = fileName?.split(/[?#]/)[0]?.split(".").pop()?.toLowerCase()
  if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext]
  return "image/jpeg"
}

function resolveFileName(mimeType: string, fileName?: string): string {
  const trimmed = fileName?.trim()
  if (trimmed) return trimmed
  const ext = MIME_TO_EXT[mimeType] ?? "jpg"
  return `orahako-image-${Date.now()}.${ext}`
}

function isTouchDevice(): boolean {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    if (window.matchMedia("(pointer: coarse)").matches) return true
  }
  if (typeof navigator !== "undefined" && typeof navigator.userAgent === "string") {
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return true
  }
  return false
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  )
}

/**
 * Returns whether the current browser environment can attempt to save an image
 * via the Web Share API (`navigator.share({ files })`) on touch devices or via
 * `<a download>` with ObjectURL.
 */
export function canSaveImageInBrowser(): boolean {
  if (
    isTouchDevice() &&
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof File !== "undefined"
  ) {
    return true
  }
  return (
    typeof document !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  )
}

/**
 * Default Web image save implementation:
 * - On touch/mobile devices, prefers the Web Share API (`navigator.share({ files })`) so users can
 *   save directly to their photo library, returning `cancelled` on user dismissal and falling back
 *   to `<a download>` when sharing is unavailable or gesture activation has expired.
 * - On desktop browsers, triggers `<a download>` directly with delayed ObjectURL revocation.
 *
 * Note: on iOS WebKit, `<a download>` for a Blob saves to the Files app rather than Photos; if a
 * plugin specifically targets "Save to Photos", it can show a long-press hint when falling back.
 */
export async function saveImageInBrowser(image: Blob, fileName?: string): Promise<SaveImageResult> {
  const mimeType = resolveMimeType(image, fileName)
  const resolvedName = resolveFileName(mimeType, fileName)

  if (
    isTouchDevice() &&
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof File !== "undefined"
  ) {
    const file = new File([image], resolvedName, { type: mimeType })
    let canShare = true
    if (typeof navigator.canShare === "function") {
      try {
        canShare = navigator.canShare({ files: [file] })
      } catch {
        canShare = false
      }
    }
    if (canShare) {
      try {
        await navigator.share({ files: [file] })
        return { status: "shared" }
      } catch (error) {
        if (isAbortError(error)) {
          return { status: "cancelled" }
        }
        // Fall through to anchor download on NotAllowedError (expired user activation) or share errors.
      }
    }
  }

  if (
    typeof document !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    const objectUrl = URL.createObjectURL(image)
    try {
      const anchor = document.createElement("a")
      anchor.href = objectUrl
      anchor.download = resolvedName
      anchor.style.display = "none"
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    } finally {
      setTimeout(() => {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(objectUrl)
        }
      }, OBJECT_URL_REVOKE_DELAY_MS)
    }
    return { status: "downloaded" }
  }

  return { status: "unsupported" }
}

export interface ImageSaveContextValue {
  readonly saveImage: SaveImageHandler
  readonly fetchImage: FetchImageHandler | null
  readonly canSaveImage: boolean
}

const DEFAULT_IMAGE_SAVE_CONTEXT: ImageSaveContextValue = {
  saveImage: saveImageInBrowser,
  fetchImage: null,
  get canSaveImage() {
    return canSaveImageInBrowser()
  },
}

const ImageSaveContext = React.createContext<ImageSaveContextValue>(DEFAULT_IMAGE_SAVE_CONTEXT)

export interface ImageSaveProviderProps {
  readonly saveImage?: SaveImageHandler
  readonly fetchImage?: FetchImageHandler
  readonly children: React.ReactNode
}

export function ImageSaveProvider({ saveImage, fetchImage, children }: ImageSaveProviderProps) {
  const value = React.useMemo<ImageSaveContextValue>(
    () => ({
      saveImage: saveImage ?? saveImageInBrowser,
      fetchImage: fetchImage ?? null,
      canSaveImage: saveImage !== undefined ? true : canSaveImageInBrowser(),
    }),
    [fetchImage, saveImage]
  )
  return <ImageSaveContext.Provider value={value}>{children}</ImageSaveContext.Provider>
}

export function useImageSave(): ImageSaveContextValue {
  return React.useContext(ImageSaveContext)
}

export function useSaveImage(): SaveImageHandler {
  return React.useContext(ImageSaveContext).saveImage
}

export function useCanSaveImage(): boolean {
  return React.useContext(ImageSaveContext).canSaveImage
}
