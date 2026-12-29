package app.parsiword.mobile

import android.content.Intent
import android.os.Bundle
import android.graphics.Color
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // The dialog plugin uses GET_CONTENT for imports. A Markdown workspace
  // needs the original URI and the provider's write grant across launches.
  private val documentRequests = mutableSetOf<Int>()

  @Suppress("DEPRECATION")
  override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
    val types = intent.getStringArrayExtra(Intent.EXTRA_MIME_TYPES).orEmpty()
    val textDocument = types.any { it == "text/plain" || it == "text/markdown" } ||
      intent.type == "text/markdown" || intent.type == "text/plain"
    if (textDocument && intent.hasCategory(Intent.CATEGORY_OPENABLE) &&
        (intent.action == Intent.ACTION_GET_CONTENT || intent.action == Intent.ACTION_CREATE_DOCUMENT)) {
      if (intent.action == Intent.ACTION_GET_CONTENT) intent.action = Intent.ACTION_OPEN_DOCUMENT
      intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or
        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      documentRequests.add(requestCode)
    }
    super.startActivityForResult(intent, requestCode, options)
  }

  @Suppress("DEPRECATION")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    if (documentRequests.remove(requestCode) && resultCode == RESULT_OK && data != null) {
      val grants = data.flags and
        (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      data.data?.let { uri ->
        if (grants != 0 && uri.scheme == "content") {
          try {
            contentResolver.takePersistableUriPermission(uri, grants)
          } catch (_: SecurityException) {
            // Some providers only offer a session grant. The draft is still recoverable.
          }
        }
      }
    }
    super.onActivityResult(requestCode, resultCode, data)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Keep the editor and export controls clear of Android's status/navigation bars.
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(Color.parseColor("#f5f7f6"))
    val paddedInsets = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(paddedInsets)
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      // The WebView is already inside this safe rectangle. Passing the same
      // bars/cutout on would add them again through CSS safe-area-inset-*.
      // Consume only that padding; keyboard insets must still reach children.
      WindowInsetsCompat.Builder(insets)
        .setInsets(paddedInsets, Insets.NONE)
        .setInsetsIgnoringVisibility(paddedInsets, Insets.NONE)
        .setDisplayCutout(null)
        .setInsets(WindowInsetsCompat.Type.ime(), insets.getInsets(WindowInsetsCompat.Type.ime()))
        .build()
    }
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = true
      isAppearanceLightNavigationBars = true
    }
    ViewCompat.requestApplyInsets(content)
  }
}
