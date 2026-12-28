package expo.modules.deskiroh

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Build
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Full-duplex encrypted call audio over the existing iroh `desk/1` connection:
 * - Single continuously open `AudioRecord` with hardware `AcousticEchoCanceler` (no repeated
 *   start/stop chimes); see `openRecorder` for its source.
 * - `AudioTrack(USAGE_VOICE_COMMUNICATION)` in `MODE_IN_COMMUNICATION` so answered calls play in
 *   the top earpiece (or headset/Bluetooth) and the Speaker button toggles loudspeaker cleanly.
 * - 16 kHz mono IMA ADPCM (65.6 kbps each way, 4x smaller than PCM); audio is never saved or logged.
 */
internal class CallAudioEngine(
  private val context: Context,
  private val streamPtr: Long,
  initialSpeaker: Boolean,
  /** False: the person switched it off, so Desk gets no offer and the computer listens. */
  phoneEars: Boolean,
  private val onEvent: (String) -> Unit,
  private val onLevel: (Double, String) -> Unit,
) {
  companion object {
    const val SAMPLE_RATE = 16_000
    const val FRAME_SAMPLES = 320 // 20 ms
    const val TAG_AUDIO_UP = 0x01
    const val TAG_BARGE_IN = 0x02
    const val TAG_MUTE = 0x03
    const val TAG_PING = 0x04
    const val TAG_AUDIO_DOWN = 0x11
    const val TAG_SPEECH_END = 0x12
    const val TAG_EVENT = 0x13
    const val TAG_PONG = 0x14

    private val INDEX_TABLE = intArrayOf(-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8)
    private val STEP_TABLE = intArrayOf(
      7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
      73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
      494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
      2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
      10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
    )

    /**
     * Bit-exact IMA ADPCM encoder matching desktop `remote_audio.rs`. `step[0]` carries the step index
     * from frame to frame; starting each at zero gives a click 50 times a second.
     */
    fun encodeAdpcm(samples: ShortArray, count: Int, step: IntArray): ByteArray {
      if (count <= 0) return ByteArray(0)
      var predictor = samples[0].toInt()
      var index = step[0].coerceIn(0, 88)
      val rest = count - 1
      val oddFlag = if ((rest and 1) == 1) 1 else 0
      val out = ByteArray(4 + (rest + 1) / 2)
      out[0] = (predictor and 0xff).toByte()
      out[1] = ((predictor ushr 8) and 0xff).toByte()
      out[2] = index.toByte()
      out[3] = oddFlag.toByte()
      var outPos = 4
      var pending = -1
      for (i in 1 until count) {
        val size = STEP_TABLE[index]
        var diff = samples[i].toInt() - predictor
        var nibble = 0
        if (diff < 0) {
          nibble = 8
          diff = -diff
        }
        var delta = size shr 3
        if (diff >= size) {
          nibble = nibble or 4
          diff -= size
          delta += size
        }
        if (diff >= (size shr 1)) {
          nibble = nibble or 2
          diff -= (size shr 1)
          delta += (size shr 1)
        }
        if (diff >= (size shr 2)) {
          nibble = nibble or 1
          delta += (size shr 2)
        }
        predictor = if ((nibble and 8) != 0) predictor - delta else predictor + delta
        if (predictor > 32767) predictor = 32767 else if (predictor < -32768) predictor = -32768
        index += INDEX_TABLE[nibble]
        if (index < 0) index = 0 else if (index > 88) index = 88

        if (pending >= 0) {
          out[outPos++] = (pending or (nibble shl 4)).toByte()
          pending = -1
        } else {
          pending = nibble
        }
      }
      if (pending >= 0) out[outPos] = pending.toByte()
      step[0] = index
      return out
    }

    /** Bit-exact IMA ADPCM decoder matching desktop `remote_audio.rs`. */
    fun decodeAdpcm(packet: ByteArray, offset: Int = 0, length: Int = packet.size - offset): ShortArray {
      if (length < 4 || offset < 0 || offset + length > packet.size) return ShortArray(0)
      var predictor = (packet[offset].toInt() and 0xff) or (packet[offset + 1].toInt() shl 8)
      var index = packet[offset + 2].toInt() and 0xff
      val oddFlag = packet[offset + 3].toInt() and 0xff
      if (index > 88 || oddFlag > 1) return ShortArray(0)
      val nibbleBytes = length - 4
      val sampleNibbles = nibbleBytes * 2 - oddFlag
      if (sampleNibbles < 0) return ShortArray(0)
      val out = ShortArray(1 + sampleNibbles)
      out[0] = predictor.toShort()
      var emitted = 0
      for (b in 0 until nibbleBytes) {
        val v = packet[offset + 4 + b].toInt() and 0xff
        for (shift in intArrayOf(0, 4)) {
          if (emitted >= sampleNibbles) break
          val nibble = (v ushr shift) and 0x0f
          val step = STEP_TABLE[index]
          var delta = step shr 3
          if ((nibble and 4) != 0) delta += step
          if ((nibble and 2) != 0) delta += (step shr 1)
          if ((nibble and 1) != 0) delta += (step shr 2)
          predictor = if ((nibble and 8) != 0) predictor - delta else predictor + delta
          if (predictor > 32767) predictor = 32767 else if (predictor < -32768) predictor = -32768
          index += INDEX_TABLE[nibble]
          if (index < 0) index = 0 else if (index > 88) index = 88
          out[1 + emitted] = predictor.toShort()
          emitted++
        }
      }
      return out
    }
  }

  private val running = AtomicBoolean(true)
  private val muted = AtomicBoolean(false)
  private val activeGen = AtomicInteger(0)
  private val sendLock = Any()
  private val audioLock = Any()
  @Volatile private var speaker = initialSpeaker
  @Volatile private var record: AudioRecord? = null
  @Volatile private var aec: AcousticEchoCanceler? = null
  @Volatile private var track: AudioTrack? = null
  @Volatile private var audioFocusRequest: Any? = null
  @Volatile private var highRttCount = 0
  private val closed = AtomicBoolean(false)
  private val ears = if (phoneEars) PhoneEars(context) { sendFrame(PhoneEars.TAG_WORDS, it) } else null

  private var captureThread: Thread? = null
  private var recvThread: Thread? = null
  private var pingThread: Thread? = null

  fun start() {
    applyRoute(true, speaker)
    val sessionId = openRecorder()
    openTrack(sessionId)

    recvThread = Thread({ recvLoop() }, "desk-call-audio-rx").apply { start() }
    captureThread = Thread({ captureLoop() }, "desk-call-audio-tx").apply { start() }
    pingThread = Thread({ pingLoop() }, "desk-call-audio-ping").apply { start() }
  }

  fun setSpeaker(on: Boolean) {
    val changed = speaker != on
    speaker = on
    if (!running.get()) return
    applyRoute(true, on)
    if (changed && !muted.get()) openRecorder()
  }

  fun setMuted(on: Boolean) {
    val changed = muted.getAndSet(on) != on
    if (!changed || !running.get()) return
    sendFrame(TAG_MUTE, byteArrayOf(if (on) 1 else 0))
    if (on) {
      closeRecorder()
      ears?.muted()
      onLevel(0.0, "user")
    } else {
      openRecorder()
    }
  }

  fun bargeIn() {
    if (!running.get()) return
    activeGen.incrementAndGet()
    flushTrack()
    onLevel(0.0, "agent")
    sendFrame(TAG_BARGE_IN, ByteArray(0))
  }

  fun stop() {
    if (!running.getAndSet(false)) return
    onLevel(0.0, "user")
    onLevel(0.0, "agent")
    closeStreamOnce()
    ears?.close()
    closeRecorder()
    closeTrack()
    applyRoute(false, false)
    captureThread?.interrupt()
    recvThread?.interrupt()
    pingThread?.interrupt()
  }

  private fun closeStreamOnce() {
    if (closed.compareAndSet(false, true)) {
      try { NativeBridge.audioClose(streamPtr) } catch (_: Throwable) {}
    }
  }

  private fun sendFrame(tag: Int, payload: ByteArray): Boolean {
    if (!running.get() || closed.get()) return false
    return try {
      synchronized(sendLock) {
        if (!running.get() || closed.get()) return false
        NativeBridge.audioSend(streamPtr, tag, payload)
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  /**
   * The noise reduction phones make for people on a call takes away most of the sound above 2 kHz,
   * and with it the consonants a speech model needs. So with the earpiece or a headset the source is
   * the one for speech recognition. The loudspeaker needs the full echo removal of a call.
   */
  @SuppressLint("MissingPermission")
  private fun openRecorder(): Int = synchronized(audioLock) {
    if (!running.get() || muted.get()) return AudioManager.AUDIO_SESSION_ID_GENERATE
    closeRecorderLocked()
    val minBuf = AudioRecord.getMinBufferSize(
      SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    ).coerceAtLeast(FRAME_SAMPLES * 2 * 4)
    val rec = AudioRecord(
      if (speaker) MediaRecorder.AudioSource.VOICE_COMMUNICATION else MediaRecorder.AudioSource.VOICE_RECOGNITION,
      SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      minBuf,
    )
    if (rec.state != AudioRecord.STATE_INITIALIZED) {
      rec.release()
      throw IllegalStateException("AudioRecord init failed")
    }
    val sessionId = rec.audioSessionId
    if (AcousticEchoCanceler.isAvailable()) {
      aec = AcousticEchoCanceler.create(sessionId)?.apply { enabled = true }
    }
    rec.startRecording()
    record = rec
    sessionId
  }

  private fun closeRecorder() = synchronized(audioLock) { closeRecorderLocked() }

  private fun closeRecorderLocked() {
    try { aec?.release() } catch (_: Throwable) {}
    aec = null
    try { record?.stop() } catch (_: Throwable) {}
    try { record?.release() } catch (_: Throwable) {}
    record = null
  }

  private fun openTrack(sessionId: Int) = synchronized(audioLock) {
    closeTrackLocked()
    val minBuf = AudioTrack.getMinBufferSize(
      SAMPLE_RATE,
      AudioFormat.CHANNEL_OUT_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    ).coerceAtLeast(FRAME_SAMPLES * 2 * 4)
    val attrs = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build()
    val fmt = AudioFormat.Builder()
      .setSampleRate(SAMPLE_RATE)
      .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
      .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
      .build()
    val builder = AudioTrack.Builder()
      .setAudioAttributes(attrs)
      .setAudioFormat(fmt)
      .setBufferSizeInBytes(minBuf)
      .setTransferMode(AudioTrack.MODE_STREAM)
    if (sessionId != AudioManager.AUDIO_SESSION_ID_GENERATE) {
      builder.setSessionId(sessionId)
    }
    val tr = builder.build()
    tr.play()
    track = tr
  }

  private fun flushTrack() = synchronized(audioLock) {
    try {
      track?.pause()
      track?.flush()
    } catch (_: Throwable) {}
  }

  private fun closeTrack() = synchronized(audioLock) { closeTrackLocked() }

  private fun closeTrackLocked() {
    try { track?.pause() } catch (_: Throwable) {}
    try { track?.flush() } catch (_: Throwable) {}
    try { track?.release() } catch (_: Throwable) {}
    track = null
  }

  private fun captureLoop() {
    val pcm = ShortArray(FRAME_SAMPLES)
    val step = IntArray(1)
    var seq = 0
    var lastLevelAt = 0L
    while (running.get()) {
      if (muted.get()) {
        try { Thread.sleep(40) } catch (_: InterruptedException) { break }
        continue
      }
      val rec = record
      if (rec == null) {
        try { Thread.sleep(40) } catch (_: InterruptedException) { break }
        continue
      }
      val read = try {
        rec.read(pcm, 0, FRAME_SAMPLES, AudioRecord.READ_BLOCKING)
      } catch (_: Throwable) {
        -1
      }
      if (read <= 0) {
        if (!running.get()) break
        try { Thread.sleep(10) } catch (_: InterruptedException) { break }
        continue
      }
      val now = System.currentTimeMillis()
      if (now - lastLevelAt >= 80) {
        lastLevelAt = now
        var sumSq = 0.0
        for (i in 0 until read) {
          val v = pcm[i] / 32768.0
          sumSq += v * v
        }
        val rms = sqrt(sumSq / read)
        onLevel(min(1.0, rms / 0.08), "user")
      }
      ears?.hear(seq, pcm, read)
      val adpcm = encodeAdpcm(pcm, read, step)
      val payload = ByteArray(4 + adpcm.size)
      ByteBuffer.wrap(payload, 0, 4).order(ByteOrder.BIG_ENDIAN).putInt(seq++)
      System.arraycopy(adpcm, 0, payload, 4, adpcm.size)
      if (!sendFrame(TAG_AUDIO_UP, payload)) {
        if (running.get()) onEvent("""{"kind":"fallback","reason":"weak_link"}""")
        break
      }
    }
  }

  private fun recvLoop() {
    var lastDownLevelAt = 0L
    while (running.get()) {
      val frame = try {
        NativeBridge.audioRecv(streamPtr)
      } catch (_: Throwable) {
        if (running.get()) onEvent("""{"kind":"fallback","reason":"weak_link"}""")
        break
      }
      if (frame == null) {
        if (running.get()) onEvent("""{"kind":"fallback","reason":"stream_closed"}""")
        break
      }
      if (frame.isEmpty()) continue
      val tag = frame[0].toInt() and 0xff
      when (tag) {
        TAG_AUDIO_DOWN -> {
          if (frame.size <= 9) continue
          val gen = ByteBuffer.wrap(frame, 1, 4).order(ByteOrder.BIG_ENDIAN).int
          var accepted = false
          var flushed = false
          while (true) {
            val cur = activeGen.get()
            if (gen < cur) break
            if (gen == cur) {
              accepted = true
              break
            }
            if (activeGen.compareAndSet(cur, gen)) {
              accepted = true
              flushed = true
              break
            }
          }
          if (!accepted) continue
          if (flushed) flushTrack()
          val pcm = decodeAdpcm(frame, 9, frame.size - 9)
          if (pcm.isNotEmpty()) {
            var sumSq = 0.0
            for (i in pcm.indices) {
              val v = pcm[i] / 32768.0
              sumSq += v * v
            }
            val rms = sqrt(sumSq / pcm.size)
            val tr = track
            // Pure-zero hush frame only flushes the buffer — keep track paused until real speech.
            if (rms == 0.0 && tr?.playState != AudioTrack.PLAYSTATE_PLAYING) {
              onLevel(0.0, "agent")
              continue
            }
            val now = System.currentTimeMillis()
            if (now - lastDownLevelAt >= 80) {
              lastDownLevelAt = now
              onLevel(min(1.0, rms / 0.08), "agent")
            }
            if (tr != null && running.get() && activeGen.get() == gen) {
              try {
                if (tr.playState != AudioTrack.PLAYSTATE_PLAYING) tr.play()
                if (activeGen.get() == gen) {
                  tr.write(pcm, 0, pcm.size, AudioTrack.WRITE_BLOCKING)
                }
              } catch (_: Throwable) {}
            }
          }
        }
        TAG_EVENT -> {
          val jsonStr = String(frame, 1, frame.size - 1, Charsets.UTF_8)
          try {
            val obj = JSONObject(jsonStr)
            if (ears?.takes(obj) == true) continue
            if (obj.optString("kind") == "barge_in") {
              val evGen = obj.optInt("gen", 0)
              while (true) {
                val cur = activeGen.get()
                val next = if (evGen > cur + 1) evGen else cur + 1
                if (activeGen.compareAndSet(cur, next)) break
              }
              flushTrack()
              onLevel(0.0, "agent")
            }
          } catch (_: Throwable) {}
          onEvent(jsonStr)
        }
        TAG_PONG -> {
          if (frame.size == 9) {
            val sentAt = ByteBuffer.wrap(frame, 1, 8).order(ByteOrder.BIG_ENDIAN).long
            val rtt = System.currentTimeMillis() - sentAt
            if (rtt > 2500) {
              highRttCount++
              if (highRttCount >= 3) {
                onEvent("""{"kind":"fallback","reason":"weak_link"}""")
                break
              }
            } else {
              highRttCount = 0
            }
          }
        }
        TAG_SPEECH_END -> {
          onLevel(0.0, "agent")
        }
      }
    }
    stop()
  }

  private fun pingLoop() {
    while (running.get()) {
      try { Thread.sleep(3000) } catch (_: InterruptedException) { break }
      if (!running.get()) break
      val payload = ByteArray(8)
      ByteBuffer.wrap(payload).order(ByteOrder.BIG_ENDIAN).putLong(System.currentTimeMillis())
      if (!sendFrame(TAG_PING, payload)) break
    }
  }

  private fun applyRoute(active: Boolean, useSpeaker: Boolean) {
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    try {
      if (!active) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          (audioFocusRequest as? AudioFocusRequest)?.let { audio.abandonAudioFocusRequest(it) }
          audioFocusRequest = null
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          audio.clearCommunicationDevice()
        } else {
          @Suppress("DEPRECATION")
          audio.isSpeakerphoneOn = false
        }
        audio.mode = AudioManager.MODE_NORMAL
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest == null) {
        val attrs = AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
          .setAudioAttributes(attrs)
          .build()
        audioFocusRequest = req
        audio.requestAudioFocus(req)
      }
      audio.mode = AudioManager.MODE_IN_COMMUNICATION
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val devices = audio.availableCommunicationDevices
        val externalHeadset = devices.firstOrNull {
          it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        val target = when {
          useSpeaker -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
          externalHeadset != null -> externalHeadset
          else -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
        }
        if (target != null) audio.setCommunicationDevice(target) else audio.clearCommunicationDevice()
      } else {
        @Suppress("DEPRECATION")
        val hasExternal = audio.isBluetoothScoOn || audio.isWiredHeadsetOn
        @Suppress("DEPRECATION")
        audio.isSpeakerphoneOn = useSpeaker && !hasExternal
      }
    } catch (_: Throwable) {
      // Best-effort on emulators without an earpiece.
    }
  }
}
