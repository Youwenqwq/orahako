import AppKit
import UniformTypeIdentifiers

@MainActor
enum NativeFiles {
    static func perform(_ method: String, payload: [String: Any], in view: NSView?) async throws -> [String: Any] {
        guard let view, let window = view.window, window.attachedSheet == nil else {
            throw BridgeFailure("CAPABILITY_ERROR", "Open the main app window and close any existing dialog before saving.")
        }
        let images = method == "saveImageToGallery"
        let content: Data
        let type: UTType
        let rawMime = payload["mimeType"] as? String
        if images {
            guard let rawMime, let imageType = UTType(mimeType: rawMime), imageType.conforms(to: .image),
                  let base64 = payload["base64"] as? String,
                  let bytes = Data(base64Encoded: base64), !bytes.isEmpty else {
                throw BridgeFailure("INVALID_ARGUMENT", "An image MIME type and base64 image data are required.")
            }
            type = imageType
            content = bytes
        } else {
            guard let value = payload["content"] as? String else {
                throw BridgeFailure("INVALID_ARGUMENT", "Text file content is required.")
            }
            type = rawMime.flatMap { UTType(mimeType: $0) } ?? .plainText
            content = Data(value.utf8)
        }

        let preferredDirectory = FileManager.default.urls(for: images ? .picturesDirectory : .downloadsDirectory,
                                                          in: .userDomainMask).first
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.directoryURL = preferredDirectory
        panel.nameFieldStringValue = fileName(payload["fileName"] as? String, type: type, isImage: images)
        panel.canCreateDirectories = true
        let response = await withCheckedContinuation { continuation in
            panel.beginSheetModal(for: window) { continuation.resume(returning: $0) }
        }
        guard response == .OK, let url = panel.url else {
            throw BridgeFailure("USER_CANCELLED", "File export was cancelled.")
        }
        do {
            try await Task.detached(priority: .userInitiated) { try content.write(to: url, options: .atomic) }.value
        } catch {
            throw BridgeFailure("CAPABILITY_ERROR", "Unable to save the file. Check the chosen location and try again.")
        }
        if images { return ["uri": url.absoluteString] }

        let share = payload["share"] as? Bool ?? true
        if share, view.window?.isVisible == true {
            let picker = NSSharingServicePicker(items: [url])
            picker.show(relativeTo: view.bounds, of: view, preferredEdge: .minY)
        }
        let parent = url.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath()
        let downloads = preferredDirectory?.standardizedFileURL.resolvingSymlinksInPath()
        return ["fileName": url.lastPathComponent, "savedToDownloads": parent == downloads,
                "shared": share && view.window?.isVisible == true]
    }

    private static func fileName(_ value: String?, type: UTType, isImage: Bool) -> String {
        let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:"))
        let source = value ?? (isImage ? "orahako" : "orahako-export")
        let clean = source.components(separatedBy: forbidden).joined(separator: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        let name = clean.isEmpty ? "orahako" : clean
        let ext = type.preferredFilenameExtension ?? (isImage ? "png" : "txt")
        return (name as NSString).pathExtension.isEmpty ? "\(name).\(ext)" : name
    }
}
