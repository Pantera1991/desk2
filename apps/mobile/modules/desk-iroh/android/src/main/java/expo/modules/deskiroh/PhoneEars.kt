package expo.modules.deskiroh

import android.annotation.TargetApi
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException

/**
 * The sound of a call on its way to the recognizer. Desk says where a sentence begins and ends; the sound from before
 * its order is kept here for a moment, because the order comes later than the first word.
 */
internal class EarSound(private val keep: Int = KEEP_FRAMES) {
  companion object {
    /** 5 s: Desk wants up to 1.5 s from before a sentence, and a slow network adds its delay. */
    const val KEEP_FRAMES = 250
    val END = ByteArray(0)
  }

  /** `sound` ends with `END`. */
  class Sentence(val id: Int) {
    val sound = LinkedBlockingQueue<ByteArray>()
    @Volatile var ended = false
  }

  private val recent = ArrayDeque<Pair<Int, ByteArray>>()
  private var open: Sentence? = null

  @Synchronized
  fun add(seq: Int, samples: ShortArray, count: Int) {
    val bytes = ByteArray(count * 2)
    ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(samples, 0, count)
    recent.addLast(seq to bytes)
    if (recent.size > keep) recent.removeFirst()
    open?.sound?.add(bytes)
  }

  /** Null: the beginning of the sentence is not here any more. */
  @Synchronized
  fun open(id: Int, from: Int): Sentence? {
    close(open?.id ?: 0)
    val first = recent.firstOrNull()?.first ?: return null
    if (first > from) return null
    val sentence = Sentence(id)
    recent.forEach { (seq, bytes) -> if (seq >= from) sentence.sound.add(bytes) }
    open = sentence
    return sentence
  }

  @Synchronized
  fun close(id: Int) {
    val sentence = open?.takeIf { it.id == id } ?: return
    open = null
    sentence.ended = true
    sentence.sound.add(END)
  }

  /** No more sound comes: the microphone is muted or the call is over. */
  @Synchronized
  fun clear() {
    recent.clear()
    close(open?.id ?: 0)
  }
}

/** What the recognizer has said about one sentence so far. */
internal class EarWords {
  private val whole = StringBuilder()
  private var partial = ""

  fun partial(text: String?) {
    if (!text.isNullOrBlank()) partial = text.trim()
  }

  /** A finished piece. Google sends the last one empty when the words came as a partial result before. */
  fun piece(text: String?) {
    val words = if (text.isNullOrBlank()) partial else text.trim()
    partial = ""
    if (words.isEmpty()) return
    if (whole.isNotEmpty()) whole.append(' ')
    whole.append(words)
  }

  fun all(): String {
    piece(null)
    return whole.toString()
  }
}

/**
 * Turns the sentences of a call into words with the speech recognition of Android, from the sound that the call
 * records anyway: the microphone is not opened again, so there is no beep and no change of the earpiece.
 *
 * The recognition on the device is used when it has the language. Otherwise it is the ordinary service of the phone,
 * and that one usually sends the sound to its maker (Google).
 *
 * The protocol is described in `remote_audio/ears.rs` of the desktop.
 */
internal class PhoneEars(private val context: Context, private val send: (ByteArray) -> Unit) {
  companion object {
    const val TAG_WORDS = 0x05
    const val READY = 0
    const val WORDS = 1
    const val NOTHING = 2
    const val FAILED = 3
    const val OFF = 4

    /** Desk waits 2.5 s for the words. After this the recognizer must be free for the next sentence. */
    private const val ANSWER_LIMIT_MS = 4_000L
    private const val SUPPORT_LIMIT_MS = 3_000L
    /** The limit of one frame in Desk is 1024 bytes. */
    private const val MAX_TEXT_BYTES = 1_000

    fun message(what: Int, id: Int = 0, text: String = ""): ByteArray {
      val bytes = text.toByteArray(Charsets.UTF_8)
      if (bytes.size > MAX_TEXT_BYTES) return message(FAILED, id)
      return ByteBuffer.allocate(5 + bytes.size).put(what.toByte()).putInt(id).put(bytes).array()
    }
  }

  private class Listening(val sentence: EarSound.Sentence, val source: ParcelFileDescriptor) {
    val words = EarWords()
  }

  private val main = Handler(Looper.getMainLooper())
  private val sound = EarSound()
  /** Sending waits for the network, and the main thread must not. */
  private val sender = Executors.newSingleThreadExecutor()
  @Volatile private var ready = false
  @Volatile private var closed = false

  // Only on the main thread.
  private var language = "pl-PL"
  private var place = EarPlace.NONE
  private var recognizer: SpeechRecognizer? = null
  private var now: Listening? = null
  private val waiting = ArrayDeque<EarSound.Sentence>()

  /** Every frame that goes to Desk. */
  fun hear(seq: Int, samples: ShortArray, count: Int) {
    if (ready) sound.add(seq, samples, count)
  }

  fun muted() = sound.clear()

  /** True when the event was for the recognition and not for the screen. */
  fun takes(event: JSONObject): Boolean {
    val id = event.optInt("id")
    when (event.optString("kind")) {
      "ears_offer" -> main.post { prepare(event.optString("lang", language)) }
      "ears_open" -> {
        val sentence = if (ready) sound.open(id, event.optInt("from")) else null
        if (sentence == null) tell(message(FAILED, id))
        else main.post { waiting.addLast(sentence); next() }
      }
      "ears_close" -> {
        sound.close(id)
        val drop = event.optBoolean("drop")
        main.post { if (drop) forget(id) else limit(id) }
      }
      else -> return false
    }
    return true
  }

  fun close() {
    closed = true
    ready = false
    sound.clear()
    sender.shutdown()
    main.post {
      waiting.clear()
      release()
    }
  }

  private fun tell(message: ByteArray) {
    try { sender.execute { send(message) } } catch (_: RejectedExecutionException) {}
  }

  private fun prepare(lang: String) {
    // Before Android 13 a recognizer can only listen to the microphone itself.
    if (closed || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    language = lang
    checkDevice { has ->
      place = EarPlace.of(has, SpeechRecognizer.isRecognitionAvailable(context))
      if (!closed && place != EarPlace.NONE) {
        ready = true
        tell(message(READY))
      }
    }
  }

  @TargetApi(Build.VERSION_CODES.TIRAMISU)
  private fun checkDevice(done: (Boolean) -> Unit) {
    var answered = false
    var asked: SpeechRecognizer? = null
    fun answer(has: Boolean) {
      if (answered) return
      answered = true
      asked?.destroy()
      done(has)
    }
    try {
      if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) return answer(false)
      val device = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      asked = device
      main.postDelayed({ answer(false) }, SUPPORT_LIMIT_MS)
      device.checkRecognitionSupport(order(), { main.post(it) }, object : RecognitionSupportCallback {
        override fun onSupportResult(support: RecognitionSupport) = answer(speaks(support.installedOnDeviceLanguages, language))
        override fun onError(error: Int) = answer(false)
      })
    } catch (_: Throwable) {
      answer(false)
    }
  }

  private fun order() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)

  private fun next() {
    if (closed || now != null || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val sentence = waiting.removeFirstOrNull() ?: return
    if (!ready) {
      tell(message(FAILED, sentence.id))
      return next()
    }
    var source: ParcelFileDescriptor? = null
    try {
      val (read, write) = ParcelFileDescriptor.createPipe()
      source = read
      feed(sentence, write)
      val listening = Listening(sentence, read)
      now = listening
      val service = recognizer ?: (
        if (place == EarPlace.DEVICE) SpeechRecognizer.createOnDeviceSpeechRecognizer(context) else SpeechRecognizer.createSpeechRecognizer(context)
      ).also { recognizer = it }
      service.setRecognitionListener(Listener(listening))
      service.startListening(
        order()
          .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, read)
          .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
          .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
          .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, CallAudioEngine.SAMPLE_RATE)
          // A pause inside a sentence does not end it: only the end of the sound does.
          .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE),
      )
      if (sentence.ended) limit(sentence.id)
    } catch (_: Throwable) {
      if (now == null) {
        try { source?.close() } catch (_: Throwable) {}
        tell(message(FAILED, sentence.id))
      } else {
        finish(FAILED, again = true)
      }
    }
  }

  /** The pipe takes only two seconds of sound, so it is filled from its own thread. */
  private fun feed(sentence: EarSound.Sentence, pipe: ParcelFileDescriptor) {
    Thread({
      try {
        ParcelFileDescriptor.AutoCloseOutputStream(pipe).use { out ->
          while (true) {
            val bytes = sentence.sound.take()
            if (bytes.isEmpty()) break
            out.write(bytes)
          }
        }
      } catch (_: Throwable) {
        // The recognizer closed its end: it has finished, or failed and says so by itself.
      }
    }, "desk-call-ears").start()
  }

  private fun limit(id: Int) {
    main.postDelayed({ if (now?.sentence?.id == id) finish(FAILED, again = true) }, ANSWER_LIMIT_MS)
  }

  /** What Desk took for a sentence was too short to be one. */
  private fun forget(id: Int) {
    waiting.removeAll { it.id == id }
    if (now?.sentence?.id == id) finish(null, again = true)
  }

  /** `again`: this recognizer may still be busy or broken, so the next sentence gets a new one. */
  private fun finish(what: Int?, text: String = "", again: Boolean = false) {
    val done = now ?: return
    now = null
    if (again) release()
    // Also ends the thread that fills it.
    try { done.source.close() } catch (_: Throwable) {}
    if (what != null) tell(message(what, done.sentence.id, text))
    next()
  }

  private fun release() {
    val left = now
    now = null
    try { left?.source?.close() } catch (_: Throwable) {}
    try { recognizer?.destroy() } catch (_: Throwable) {}
    recognizer = null
  }

  private inner class Listener(private val listening: Listening) : RecognitionListener {
    private fun mine() = now === listening
    private fun text(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()

    private fun done() {
      if (!mine()) return
      // This service ended the sentence at a pause. The computer has the whole of it.
      if (!listening.sentence.ended) return finish(FAILED, again = true)
      val words = listening.words.all()
      if (words.isEmpty()) finish(NOTHING) else finish(WORDS, words)
    }

    override fun onPartialResults(partialResults: Bundle?) = listening.words.partial(text(partialResults))
    override fun onSegmentResults(segmentResults: Bundle) = listening.words.piece(text(segmentResults))
    override fun onEndOfSegmentedSession() = done()

    override fun onResults(results: Bundle?) {
      listening.words.piece(text(results))
      done()
    }

    override fun onError(error: Int) {
      if (!mine()) return
      when (error) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> finish(NOTHING)
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
          // Without the language on the device the ordinary service is next, and after it the computer.
          place = EarPlace.of(false, place == EarPlace.DEVICE && SpeechRecognizer.isRecognitionAvailable(context))
          if (place == EarPlace.NONE) {
            ready = false
            tell(message(OFF))
          }
          finish(FAILED, again = true)
        }
        else -> finish(FAILED, again = true)
      }
    }

    override fun onReadyForSpeech(params: Bundle?) {}
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onEvent(eventType: Int, params: Bundle?) {}
  }
}

/** Where the phone turns sound into words. On the device comes first: then the sound does not leave it. */
internal enum class EarPlace {
  DEVICE, SERVICE, NONE;

  companion object {
    fun of(device: Boolean, service: Boolean) = if (device) DEVICE else if (service) SERVICE else NONE
  }
}

/** A tag like "pl" stands for every region of the language. */
internal fun speaks(languages: List<String>, wanted: String): Boolean {
  val plain = { tag: String -> tag.replace('_', '-').lowercase() }
  return languages.any { plain(it) == plain(wanted) || plain(it) == plain(wanted).substringBefore('-') }
}
