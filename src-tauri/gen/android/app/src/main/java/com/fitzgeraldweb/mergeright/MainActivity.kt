package com.fitzgeraldweb.mergeright

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.annotation.Keep

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null) {
      forwardLink(intent)
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Added after WryActivity's history callback, so it runs first. The page closes its open
    // menu or top sheet (installAndroidBack in ui/app.js); otherwise the WebView's Back runs.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.mergerightAndroidBack?.() === true") { handled ->
          if (handled == "true") return@evaluateJavascript
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
        }
      }
    })
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    forwardLink(intent)
  }

  private fun forwardLink(intent: Intent) {
    if (intent.action == Intent.ACTION_VIEW) {
      intent.dataString?.let(::openLink)
    }
  }

  @Keep
  private external fun openLink(url: String)
}
