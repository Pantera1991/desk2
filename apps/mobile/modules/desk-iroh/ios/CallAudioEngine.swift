import AVFoundation
import DeskIrohC
import Foundation

/// Full-duplex encrypted call audio over the existing iroh `desk/1` connection:
/// - `AVAudioSession` `.playAndRecord` + `.voiceChat` (earpiece / Bluetooth / headset by default,
///   `.defaultToSpeaker` only when `speaker == true`).
/// - Single continuously open `AVAudioEngine` with hardware VoiceProcessingIO (VPIO) AEC on both
///   input and output nodes + `AVAudioPlayerNode` attached to the same engine.
/// - 16 kHz mono IMA ADPCM (65.6 kbps each way, 4x smaller than PCM); audio is never saved or logged.
final class CallAudioEngine {
  static let sampleRate: Double = 16_000
  static let frameSamples = 320 // 20 ms
  static let tagAudioUp: UInt8 = 0x01
  static let tagBargeIn: UInt8 = 0x02
  static let tagMute: UInt8 = 0x03
  static let tagPing: UInt8 = 0x04
  static let tagAudioDown: UInt8 = 0x11
  static let tagSpeechEnd: UInt8 = 0x12
  static let tagEvent: UInt8 = 0x13
  static let tagPong: UInt8 = 0x14

  private static let indexTable: [Int] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8]
  private static let stepTable: [Int] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
  ]

  /// `carried` is the step index from frame to frame; starting each at zero gives a click 50 times a second.
  static func encodeAdpcm(_ samples: [Int16], carried: inout Int) -> Data {
    guard !samples.isEmpty else { return Data() }
    var predictor = Int(samples[0])
    var index = max(0, min(88, carried))
    let rest = samples.count - 1
    let oddFlag: UInt8 = (rest & 1) == 1 ? 1 : 0
    var out = Data(capacity: 4 + (rest + 1) / 2)
    out.append(UInt8(truncatingIfNeeded: predictor))
    out.append(UInt8(truncatingIfNeeded: predictor >> 8))
    out.append(UInt8(index))
    out.append(oddFlag)
    var pending: UInt8?
    for i in 1..<samples.count {
      let step = stepTable[index]
      var diff = Int(samples[i]) - predictor
      var nibble: UInt8 = 0
      if diff < 0 {
        nibble = 8
        diff = -diff
      }
      var delta = step >> 3
      if diff >= step { nibble |= 4; diff -= step; delta += step }
      if diff >= (step >> 1) { nibble |= 2; diff -= (step >> 1); delta += (step >> 1) }
      if diff >= (step >> 2) { nibble |= 1; delta += (step >> 2) }
      predictor = (nibble & 8) != 0 ? predictor - delta : predictor + delta
      predictor = max(-32768, min(32767, predictor))
      index = max(0, min(88, index + indexTable[Int(nibble)]))
      if let lo = pending {
        out.append(lo | (nibble << 4))
        pending = nil
      } else {
        pending = nibble
      }
    }
    if let lo = pending { out.append(lo) }
    carried = index
    return out
  }

  static func decodeAdpcm(_ bytes: UnsafePointer<UInt8>, count: Int) -> [Float] {
    guard count >= 4 else { return [] }
    var predictor = Int(Int16(bitPattern: UInt16(bytes[0]) | (UInt16(bytes[1]) << 8)))
    var index = Int(bytes[2])
    let oddFlag = Int(bytes[3])
    guard index <= 88, oddFlag <= 1 else { return [] }
    let nibbleBytes = count - 4
    let sampleNibbles = nibbleBytes * 2 - oddFlag
    guard sampleNibbles >= 0 else { return [] }
    var out = [Float]()
    out.reserveCapacity(1 + sampleNibbles)
    out.append(Float(predictor) / 32768.0)
    var emitted = 0
    for b in 0..<nibbleBytes {
      let v = bytes[4 + b]
      for shift in [UInt8(0), UInt8(4)] {
        if emitted >= sampleNibbles { break }
        let nibble = Int((v >> shift) & 0x0f)
        let step = stepTable[index]
        var delta = step >> 3
        if (nibble & 4) != 0 { delta += step }
        if (nibble & 2) != 0 { delta += (step >> 1) }
        if (nibble & 1) != 0 { delta += (step >> 2) }
        predictor = (nibble & 8) != 0 ? predictor - delta : predictor + delta
        predictor = max(-32768, min(32767, predictor))
        index = max(0, min(88, index + indexTable[nibble]))
        out.append(Float(predictor) / 32768.0)
        emitted += 1
      }
    }
    return out
  }

  private let lock = NSLock()
  private let sendLock = NSLock()
  private var stream: OpaquePointer?
  private let onEvent: (String) -> Void
  private let onLevel: (Double, String) -> Void
  private var running = true
  private var muted = false
  private var speaker: Bool
  private var activeGen: UInt32 = 0
  private var seq: UInt32 = 0
  private var highRttCount = 0
  private var pcmBuffer: [Int16] = []
  private var encoderStep = 0
  private var lastLevelAt: TimeInterval = 0
  private var lastDownLevelAt: TimeInterval = 0
  /// Nil: the person switched it off, so Desk gets no offer and the computer listens.
  private var ears: PhoneEars?

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private let pcmFormat16k = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!

  init(stream: OpaquePointer, speaker: Bool, phoneEars: Bool, onEvent: @escaping (String) -> Void, onLevel: @escaping (Double, String) -> Void) {
    self.stream = stream
    self.speaker = speaker
    self.onEvent = onEvent
    self.onLevel = onLevel
    if phoneEars { ears = PhoneEars { [weak self] in _ = self?.sendFrame(tag: PhoneEars.tagWords, data: $0) } }
  }

  func start() throws {
    try configureAudioSession(speaker: speaker)
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: pcmFormat16k)
    try? engine.inputNode.setVoiceProcessingEnabled(true)
    try? engine.outputNode.setVoiceProcessingEnabled(true)
    installInputTap()
    engine.prepare()
    try engine.start()
    player.play()

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in self?.recvLoop() }
    DispatchQueue.global(qos: .utility).async { [weak self] in self?.pingLoop() }
  }

  func setSpeaker(_ on: Bool) {
    lock.withLock { speaker = on }
    try? configureAudioSession(speaker: on)
  }

  func setMuted(_ on: Bool) {
    let changed = lock.withLock { () -> Bool in
      guard muted != on, running else { return false }
      muted = on
      return true
    }
    guard changed else { return }
    _ = sendFrame(tag: Self.tagMute, data: Data([on ? 1 : 0]))
    if on {
      engine.inputNode.removeTap(onBus: 0)
      ears?.muted()
      onLevel(0, "user")
    } else {
      installInputTap()
    }
  }

  func bargeIn() {
    lock.withLock {
      activeGen &+= 1
      flushPlayer()
    }
    onLevel(0, "agent")
    _ = sendFrame(tag: Self.tagBargeIn, data: Data())
  }

  func stop() {
    let toClose: OpaquePointer? = lock.withLock {
      guard running else { return nil }
      running = false
      let s = stream
      stream = nil
      return s
    }
    onLevel(0, "user")
    onLevel(0, "agent")
    ears?.close()
    engine.inputNode.removeTap(onBus: 0)
    player.stop()
    engine.stop()
    if let s = toClose {
      sendLock.withLock { desk_iroh_audio_close(s) }
    }
  }

  private func configureAudioSession(speaker: Bool) throws {
    let session = AVAudioSession.sharedInstance()
    var options: AVAudioSession.CategoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
    if speaker { options.insert(.defaultToSpeaker) }
    try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
    try session.setActive(true)
  }

  private func installInputTap() {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    let inputFormat = input.outputFormat(forBus: 0)
    let converter = AVAudioConverter(from: inputFormat, to: pcmFormat16k)
    input.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
      guard let self, let converter else { return }
      let ratio = Self.sampleRate / inputFormat.sampleRate
      let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
      guard let outBuf = AVAudioPCMBuffer(pcmFormat: self.pcmFormat16k, frameCapacity: capacity) else { return }
      var consumed = false
      var err: NSError?
      converter.convert(to: outBuf, error: &err) { _, status in
        if consumed {
          status.pointee = .noDataNow
          return nil
        }
        consumed = true
        status.pointee = .haveData
        return buffer
      }
      guard err == nil, let ch = outBuf.floatChannelData?[0], outBuf.frameLength > 0 else { return }
      let count = Int(outBuf.frameLength)
      var sumSq: Float = 0
      var chunk = [Int16]()
      chunk.reserveCapacity(count)
      for i in 0..<count {
        let s = max(-1.0, min(1.0, ch[i]))
        sumSq += s * s
        chunk.append(Int16((s * 32767.0).rounded()))
      }
      let now = Date().timeIntervalSince1970
      if now - self.lastLevelAt >= 0.08 {
        self.lastLevelAt = now
        let rms = Double(sqrt(sumSq / Float(count)))
        self.onLevel(min(1.0, rms / 0.08), "user")
      }
      self.pcmBuffer.append(contentsOf: chunk)
      while self.pcmBuffer.count >= Self.frameSamples {
        let slice = Array(self.pcmBuffer.prefix(Self.frameSamples))
        self.pcmBuffer.removeFirst(Self.frameSamples)
        let adpcm = Self.encodeAdpcm(slice, carried: &self.encoderStep)
        let number = self.lock.withLock { () -> UInt32 in
          let s = self.seq
          self.seq &+= 1
          return s
        }
        self.ears?.hear(number, slice)
        var frameSeq = number.bigEndian
        var payload = Data(capacity: 4 + adpcm.count)
        withUnsafeBytes(of: &frameSeq) { payload.append(contentsOf: $0) }
        payload.append(adpcm)
        if !self.sendFrame(tag: Self.tagAudioUp, data: payload) {
          self.onEvent("{\"kind\":\"fallback\",\"reason\":\"weak_link\"}")
          self.stop()
          return
        }
      }
    }
  }

  private func flushPlayer() {
    player.stop()
  }

  private func sendFrame(tag: UInt8, data: Data) -> Bool {
    sendLock.withLock {
      guard let s = lock.withLock({ running ? stream : nil }) else { return false }
      var err: UnsafeMutablePointer<CChar>?
      let ok = data.withUnsafeBytes { raw -> Bool in
        let ptr = raw.bindMemory(to: UInt8.self).baseAddress
        return desk_iroh_audio_send(s, tag, ptr, data.count, &err)
      }
      if let err { desk_iroh_free_string(err) }
      return ok
    }
  }

  private func recvLoop() {
    var buf = [UInt8](repeating: 0, count: 64 * 1024)
    while true {
      guard let s = lock.withLock({ running ? stream : nil }) else { break }
      var tag: UInt8 = 0
      var err: UnsafeMutablePointer<CChar>?
      let n = buf.withUnsafeMutableBufferPointer { ptr in
        desk_iroh_audio_recv(s, &tag, ptr.baseAddress, ptr.count, &err)
      }
      if let err { desk_iroh_free_string(err) }
      if n == -1 {
        if lock.withLock({ running }) { onEvent("{\"kind\":\"fallback\",\"reason\":\"stream_closed\"}") }
        break
      }
      if n < 0 {
        if lock.withLock({ running }) { onEvent("{\"kind\":\"fallback\",\"reason\":\"weak_link\"}") }
        break
      }
      let len = Int(n)
      switch tag {
      case Self.tagAudioDown:
        guard len > 8 else { continue }
        let gen = (UInt32(buf[0]) << 24) | (UInt32(buf[1]) << 16) | (UInt32(buf[2]) << 8) | UInt32(buf[3])
        let decision: Int = lock.withLock {
          if gen < activeGen { return -1 }
          if gen > activeGen {
            activeGen = gen
            flushPlayer()
            return 1
          }
          return 0
        }
        if decision < 0 { continue }
        let samples = buf.withUnsafeBufferPointer { ptr in
          Self.decodeAdpcm(ptr.baseAddress!.advanced(by: 8), count: len - 8)
        }
        guard !samples.isEmpty, let pcm = AVAudioPCMBuffer(pcmFormat: pcmFormat16k, frameCapacity: AVAudioFrameCount(samples.count)) else { continue }
        var sumSq: Float = 0
        for s in samples { sumSq += s * s }
        let rms = Double(sqrt(sumSq / Float(samples.count)))
        if rms == 0 && lock.withLock({ !player.isPlaying }) {
          onLevel(0, "agent")
          continue
        }
        let now = Date().timeIntervalSince1970
        if now - lastDownLevelAt >= 0.08 {
          lastDownLevelAt = now
          onLevel(min(1.0, rms / 0.08), "agent")
        }
        pcm.frameLength = AVAudioFrameCount(samples.count)
        if let ch = pcm.floatChannelData?[0] {
          for i in 0..<samples.count { ch[i] = samples[i] }
          lock.withLock {
            guard running, gen == activeGen else { return }
            if !player.isPlaying && engine.isRunning { player.play() }
            player.scheduleBuffer(pcm, completionHandler: nil)
          }
        }
      case Self.tagEvent:
        let jsonStr = String(decoding: buf.prefix(len), as: UTF8.self)
        if ears?.takes(jsonStr) == true { continue }
        if let data = jsonStr.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           obj["kind"] as? String == "barge_in" {
          let evGen = (obj["gen"] as? NSNumber)?.uint32Value ?? 0
          lock.withLock {
            let next = activeGen &+ 1
            activeGen = evGen > next ? evGen : next
            flushPlayer()
          }
          onLevel(0, "agent")
        }
        onEvent(jsonStr)
      case Self.tagPong:
        if len == 8 {
          var sentMs: UInt64 = 0
          for i in 0..<8 { sentMs = (sentMs << 8) | UInt64(buf[i]) }
          let nowMs = UInt64(Date().timeIntervalSince1970 * 1000)
          let rtt = nowMs >= sentMs ? nowMs - sentMs : 0
          if rtt > 2500 {
            highRttCount += 1
            if highRttCount >= 3 {
              onEvent("{\"kind\":\"fallback\",\"reason\":\"weak_link\"}")
              stop()
              return
            }
          } else {
            highRttCount = 0
          }
        }
      case Self.tagSpeechEnd:
        onLevel(0, "agent")
      default:
        break
      }
    }
    stop()
  }

  private func pingLoop() {
    while lock.withLock({ running }) {
      Thread.sleep(forTimeInterval: 3.0)
      guard lock.withLock({ running }) else { break }
      var ms = UInt64(Date().timeIntervalSince1970 * 1000).bigEndian
      let payload = withUnsafeBytes(of: &ms) { Data($0) }
      if !sendFrame(tag: Self.tagPing, data: payload) { break }
    }
  }
}
