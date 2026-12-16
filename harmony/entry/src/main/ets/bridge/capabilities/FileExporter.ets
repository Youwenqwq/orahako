import { common } from '@kit.AbilityKit'
import { fileIo, picker } from '@kit.CoreFileKit'

export function safeDownloadFileName(rawName: string): string {
  const cleaned = rawName.trim().replace(/[\\/:*?"<>|\x00-\x1F]/g, '_')
  const withoutTraversal = cleaned.split('/').join('_').split('..').join('_')
  return withoutTraversal.length > 0 ? withoutTraversal.substring(0, 255) : `download_${Date.now()}`
}

export async function exportFileWithPicker(
  context: common.UIAbilityContext,
  sourcePath: string,
  fileName: string,
  allowCancel: boolean = false,
): Promise<string> {
  const options = new picker.DocumentSaveOptions()
  options.newFileNames = [fileName]
  const separator = fileName.lastIndexOf('.')
  // A release HAP already has a complete filename. Do not ask the picker to infer a suffix.
  if (!fileName.endsWith('.hap') && separator > 0 && separator < fileName.length - 1) {
    const extension = fileName.substring(separator + 1)
    options.fileSuffixChoices = [`${extension.toUpperCase()}|${extension}`]
  }
  let target: fileIo.File | null = null
  try {
    const uris = await new picker.DocumentViewPicker(context).save(options)
    const targetUri = uris[0]
    if (!targetUri && allowCancel) return ''
    if (!targetUri) throw new Error('No destination was selected')
    target = fileIo.openSync(targetUri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC)
    await fileIo.copyFile(sourcePath, target.fd)
    return targetUri
  } catch (error) {
    throw new Error(String(error))
  } finally {
    if (target !== null) {
      try {
        fileIo.closeSync(target)
      } catch {
        // Preserve the export result.
      }
    }
  }
}
