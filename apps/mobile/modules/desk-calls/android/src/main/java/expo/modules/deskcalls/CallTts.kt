package expo.modules.deskcalls

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import expo.modules.kotlin.Promise
import java.util.ArrayDeque
import java.util.IllformedLocaleException
import java.util.Locale
import java.util.Queue

/**
 * Call-scoped Android TextToSpeech that always tags playback with
 * `USAGE_VOICE_COMMUNICATION` + `CONTENT_TYPE_SPEECH` (plus legacy `STREAM_VOICE_CALL`),
 * so Android routes the voice through the active communication device (earpiece, wired headset,
 * Bluetooth headset, or loudspeaker) instead of `USAGE_MEDIA`.
 */
internal class CallTts(
  private val context: Context,
  private val onDone: (String) -> Unit,
  private val onStopped: (String) -> Unit,
  private val onError: (String) -> Unit,
) {
  private enum class State { PENDING, READY, FAILED }
  private data class PendingUtterance(val id: String, val text: String, val language: String)

  private val lock = Any()
  private var state = State.PENDING
  private var tts: TextToSpeech? = null
  private val pendingUtterances: Queue<PendingUtterance> = ArrayDeque()
  private val pendingVoiceQueries: Queue<Promise> = ArrayDeque()

  private val commAttributes: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

  private fun ensureInitLocked() {
    if (tts != null) return
    val appCtx = context.applicationContext ?: context
    var instance: TextToSpeech? = null
    instance = TextToSpeech(appCtx) { status ->
      synchronized(lock) {
        val engine = instance
        if (tts !== engine) {
          try { engine?.shutdown() } catch (_: Throwable) {}
          return@synchronized
        }
        if (status == TextToSpeech.SUCCESS && engine != null) {
          state = State.READY
          engine.setAudioAttributes(commAttributes)
          engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String) {}
            override fun onDone(utteranceId: String) { this@CallTts.onDone(utteranceId) }
            override fun onStop(utteranceId: String, interrupted: Boolean) { this@CallTts.onStopped(utteranceId) }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String) { this@CallTts.onError(utteranceId) }
          })
          while (pendingVoiceQueries.isNotEmpty()) {
            pendingVoiceQueries.poll()?.resolve(readVoicesLocked(engine))
          }
          while (pendingUtterances.isNotEmpty()) {
            val u = pendingUtterances.poll() ?: continue
            speakLocked(engine, u.id, u.text, u.language)
          }
        } else {
          state = State.FAILED
          while (pendingVoiceQueries.isNotEmpty()) {
            pendingVoiceQueries.poll()?.resolve(emptyList<Map<String, String>>())
          }
          while (pendingUtterances.isNotEmpty()) {
            val u = pendingUtterances.poll() ?: continue
            onError(u.id)
          }
        }
      }
    }
    tts = instance
  }

  fun speak(id: String, text: String, language: String) {
    if (text.isEmpty() || text.length > TextToSpeech.getMaxSpeechInputLength()) {
      onError(id)
      return
    }
    synchronized(lock) {
      ensureInitLocked()
      when (state) {
        State.READY -> {
          val engine = tts
          if (engine == null) onError(id) else speakLocked(engine, id, text, language)
        }
        State.FAILED -> onError(id)
        State.PENDING -> pendingUtterances.add(PendingUtterance(id, text, language))
      }
    }
  }

  fun stop() {
    synchronized(lock) {
      pendingUtterances.clear()
      try { tts?.stop() } catch (_: Throwable) {}
    }
  }

  fun getVoices(promise: Promise) {
    synchronized(lock) {
      ensureInitLocked()
      when (state) {
        State.READY -> promise.resolve(tts?.let { readVoicesLocked(it) } ?: emptyList<Map<String, String>>())
        State.FAILED -> promise.resolve(emptyList<Map<String, String>>())
        State.PENDING -> pendingVoiceQueries.add(promise)
      }
    }
  }

  fun shutdown() {
    synchronized(lock) {
      pendingUtterances.clear()
      while (pendingVoiceQueries.isNotEmpty()) {
        pendingVoiceQueries.poll()?.resolve(emptyList<Map<String, String>>())
      }
      try { tts?.stop() } catch (_: Throwable) {}
      try { tts?.shutdown() } catch (_: Throwable) {}
      tts = null
      state = State.PENDING
    }
  }

  private fun readVoicesLocked(engine: TextToSpeech): List<Map<String, String>> {
    return try {
      engine.voices.orEmpty().map { voice ->
        mapOf(
          "identifier" to voice.name,
          "name" to voice.name,
          "language" to voice.locale.toLanguageTag(),
        )
      }
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun resolveLocale(engine: TextToSpeech, language: String): Locale {
    val clean = language.trim().replace('_', '-')
    if (clean.isEmpty()) return Locale.getDefault()
    val candidates = buildList {
      val full = Locale.forLanguageTag(clean)
      if (full.language.isNotEmpty()) add(full)
      val primary = clean.split('-').firstOrNull().orEmpty()
      if (primary.isNotEmpty()) {
        try {
          add(Locale.Builder().setLanguage(primary).build())
        } catch (_: IllformedLocaleException) {}
      }
    }
    for (loc in candidates) {
      val avail = try { engine.isLanguageAvailable(loc) } catch (_: Throwable) { TextToSpeech.LANG_NOT_SUPPORTED }
      if (avail != TextToSpeech.LANG_MISSING_DATA && avail != TextToSpeech.LANG_NOT_SUPPORTED) {
        return loc
      }
    }
    return Locale.getDefault()
  }

  private fun speakLocked(engine: TextToSpeech, id: String, text: String, language: String) {
    try {
      engine.setAudioAttributes(commAttributes)
      engine.setLanguage(resolveLocale(engine, language))
      val params = Bundle().apply {
        putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_VOICE_CALL)
      }
      val rc = engine.speak(text, TextToSpeech.QUEUE_ADD, params, id)
      if (rc != TextToSpeech.SUCCESS) {
        onError(id)
      }
    } catch (_: Throwable) {
      onError(id)
    }
  }
}
