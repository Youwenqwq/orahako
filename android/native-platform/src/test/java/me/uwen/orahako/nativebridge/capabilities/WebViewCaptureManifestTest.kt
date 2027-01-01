package me.uwen.orahako.nativebridge.capabilities

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

// Verifies the Android manifest and FileProvider contract required by Capacitor's
// BridgeWebChromeClient for `<input type="file" accept="image/*" capture>` flows.
//
// Without `<queries>` entries for IMAGE_CAPTURE / VIDEO_CAPTURE, Android 11+ package
// visibility makes `resolveActivity()` return null and silently skips camera capture.
// Without `<external-files-path path="Pictures/" />`, `FileProvider.getUriForFile()`
// throws when handing the temporary JPEG path to the system camera.
class WebViewCaptureManifestTest {

    private fun resolveModuleFile(relativePath: String): File {
        val candidates = listOf(
            File(relativePath),
            File("native-platform/$relativePath"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("$relativePath not found from ${File(".").absolutePath}")
    }

    @Test
    fun manifestDeclaresCameraPermissionCaptureQueriesAndFileProvider() {
        val manifest = resolveModuleFile("src/main/AndroidManifest.xml").readText()

        assertTrue(
            "AndroidManifest must declare CAMERA permission",
            manifest.contains("android:name=\"android.permission.CAMERA\""),
        )
        assertTrue(
            "AndroidManifest must declare <queries> for Android 11+ camera visibility",
            manifest.contains("<queries>"),
        )
        assertTrue(
            "AndroidManifest <queries> must include IMAGE_CAPTURE",
            manifest.contains("android:name=\"android.media.action.IMAGE_CAPTURE\""),
        )
        assertTrue(
            "AndroidManifest <queries> must include VIDEO_CAPTURE",
            manifest.contains("android:name=\"android.media.action.VIDEO_CAPTURE\""),
        )
        assertTrue(
            "AndroidManifest must bind FileProvider to @xml/file_paths",
            manifest.contains("android:resource=\"@xml/file_paths\""),
        )
    }

    @Test
    fun filePathsExposesExternalPicturesDirectoryForWebViewCapture() {
        val filePaths = resolveModuleFile("src/main/res/xml/file_paths.xml").readText()

        assertTrue(
            "file_paths.xml must expose external-files-path Pictures/ for WebView camera output",
            Regex("""<external-files-path\b[^>]*\bpath="Pictures/"[^>]*/>""").containsMatchIn(filePaths),
        )
    }
}
