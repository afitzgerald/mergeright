package com.fitzgeraldweb.mergeright

import android.content.Intent
import android.os.Bundle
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
