import AVFoundation
import Foundation
import Speech

/// The sound of a call on its way to the recognizer. Desk says where a sentence begins and ends; the sound from before
/// its order is kept here for a moment, because the order comes later than the first word.
final class EarSound {
  /// 5 s: Desk wants up to 1.5 s from before a sentence, and a slow network adds its delay.
  static let keepFrames = 250

  final class Sentence {
    let id: Int
    /// Sound that waits until the recognizer takes it.
    fileprivate var early: [[Int16]] = []
    fileprivate var taker: (([Int16]?) -> Void)?
    fileprivate(set) var ended = false
    init(id: Int) { self.id = id }
  }

  private let lock = NSLock()
  private let keep: Int
  private var recent: [(seq: UInt32, samples: [Int16])] = []
  private var current: Sentence?

  init(keep: Int = EarSound.keepFrames) { self.keep = keep }

  func add(_ seq: UInt32, _ samples: [Int16]) {
    lock.withLock {
      recent.append((seq, samples))
      if recent.count > keep { recent.removeFirst() }
      guard let current else { return }
      if let taker = current.taker { taker(samples) } else { current.early.append(samples) }
    }
  }

  /// Nil: the beginning of the sentence is not here any more.
  func open(_ id: Int, from: UInt32) -> Sentence? {
    lock.withLock {
      end(current)
      guard let first = recent.first, first.seq <= from else { return nil }
      let sentence = Sentence(id: id)
      sentence.early = recent.filter { $0.seq >= from }.map(\.samples)
      current = sentence
      return sentence
    }
  }

  func close(_ id: Int) {
    lock.withLock { if current?.id == id { end(current) } }
  }

  /// No more sound comes: the microphone is muted or the call is over.
  func clear() {
    lock.withLock {
      recent.removeAll()
      end(current)
    }
  }

  /// Gives everything that has come so far and then what comes; nil is the end. `taker` is called under a lock.
  func take(_ sentence: Sentence, _ taker: @escaping ([Int16]?) -> Void) {
    lock.withLock {
      sentence.early.forEach(taker)
      sentence.early = []
      if sentence.ended { taker(nil) } else { sentence.taker = taker }
    }
  }

  func hasEnded(_ sentence: Sentence) -> Bool { lock.withLock { sentence.ended } }

  private func end(_ sentence: Sentence?) {
    current = nil
    guard let sentence, !sentence.ended else { return }
    sentence.ended = true
    sentence.taker?(nil)
    sentence.taker = nil
  }
}

/// What the recognizer has said about one sentence so far.
struct EarWords {
  private var whole: [String] = []

  /// After a pause iOS can begin the text again. `finished`: this piece will not change any more.
  mutating func heard(_ text: String, finished: Bool) -> String {
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let before = whole.joined(separator: " ")
    // Some versions give the whole sentence at the end, not only its last piece.
    let plain = { (text: String) in text.lowercased().filter { $0.isLetter || $0.isNumber } }
    let all = before.isEmpty || plain(words).hasPrefix(plain(before)) ? words : [before, words].filter { !$0.isEmpty }.joined(separator: " ")
    if finished { whole = all.isEmpty ? [] : [all] }
    return all
  }
}

/// Turns the sentences of a call into words with the speech recognition of iOS, from the sound that the call records
/// anyway: the microphone is not opened again and the audio session does not change.
///
/// Sound stays on the iPhone when it has the language for that. Otherwise iOS sends it to Apple.
///
/// The protocol is described in `remote_audio/ears.rs` of the desktop.
final class PhoneEars {
  static let tagWords: UInt8 = 0x05
  enum What: UInt8 { case ready = 0, words, nothing, failed, off }

  /// Desk waits 2.5 s for the words. After this the recognizer must be free for the next sentence.
  private static let answerLimit: TimeInterval = 4
  /// The limit of one frame in Desk is 1024 bytes.
  private static let maxTextBytes = 1_000
  /// `kAFAssistantErrorDomain`: there was no speech in the sound.
  private static let noSpeech = 1110

  private final class Listening {
    let sentence: EarSound.Sentence
    let request = SFSpeechAudioBufferRecognitionRequest()
    var task: SFSpeechRecognitionTask?
    var words = EarWords()
    init(_ sentence: EarSound.Sentence) { self.sentence = sentence }
  }

  private let send: (Data) -> Void
  /// Everything below, and sending, which waits for the network.
  private let queue = DispatchQueue(label: "desk.call.ears", qos: .userInitiated)
  private let sound = EarSound()
  private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
  private let lock = NSLock()
  private var isReady = false

  // Only on the queue.
  private var recognizer: SFSpeechRecognizer?
  private var now: Listening?
  private var waiting: [EarSound.Sentence] = []
  private var closed = false

  init(send: @escaping (Data) -> Void) { self.send = send }

  private var ready: Bool {
    get { lock.withLock { isReady } }
    set { lock.withLock { isReady = newValue } }
  }

  /// Every frame that goes to Desk.
  func hear(_ seq: UInt32, _ samples: [Int16]) {
    if ready { sound.add(seq, samples) }
  }

  func muted() { sound.clear() }

  /// True when the event was for the recognition and not for the screen.
  func takes(_ json: String) -> Bool {
    guard json.contains("\"ears_"),
      let event = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
      let kind = event["kind"] as? String
    else { return false }
    let id = event["id"] as? Int ?? 0
    switch kind {
    case "ears_offer":
      let language = event["lang"] as? String ?? "pl-PL"
      queue.async { self.prepare(language) }
    case "ears_open":
      let sentence = ready ? sound.open(id, from: UInt32(clamping: event["from"] as? Int ?? 0)) : nil
      queue.async {
        guard let sentence else { return self.tell(.failed, id) }
        self.waiting.append(sentence)
        self.next()
      }
    case "ears_close":
      sound.close(id)
      let drop = event["drop"] as? Bool ?? false
      queue.async { if drop { self.forget(id) } else { self.limit(id) } }
    default:
      return false
    }
    return true
  }

  func close() {
    ready = false
    sound.clear()
    queue.async {
      self.closed = true
      self.waiting = []
      self.now?.task?.cancel()
      self.now = nil
      self.recognizer = nil
    }
  }

  static func message(_ what: What, _ id: Int = 0, _ text: String = "") -> Data {
    let words = Data(text.utf8)
    if words.count > maxTextBytes { return message(.failed, id) }
    var data = Data([what.rawValue])
    withUnsafeBytes(of: UInt32(clamping: id).bigEndian) { data.append(contentsOf: $0) }
    data.append(words)
    return data
  }

  private func tell(_ what: What, _ id: Int = 0, _ text: String = "") {
    if !closed { send(Self.message(what, id, text)) }
  }

  private func prepare(_ language: String) {
    // The call asked for the permission before it began. Without it the computer listens.
    guard !closed, SFSpeechRecognizer.authorizationStatus() == .authorized,
      let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)), recognizer.isAvailable
    else { return }
    let answers = OperationQueue()
    answers.underlyingQueue = queue
    recognizer.queue = answers
    self.recognizer = recognizer
    ready = true
    tell(.ready)
  }

  private func next() {
    guard !closed, now == nil, !waiting.isEmpty else { return }
    let sentence = waiting.removeFirst()
    guard let recognizer, recognizer.isAvailable else {
      tell(.failed, sentence.id)
      return next()
    }
    let listening = Listening(sentence)
    now = listening
    let request = listening.request
    request.shouldReportPartialResults = true
    request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
    request.taskHint = .dictation
    request.addsPunctuation = true
    listening.task = recognizer.recognitionTask(with: request) { [weak self, weak listening] result, error in
      guard let self, let listening, self.now === listening else { return }
      if let result {
        let words = listening.words.heard(result.bestTranscription.formattedString, finished: result.speechRecognitionMetadata != nil)
        if result.isFinal {
          // It ended the sentence at a pause. The computer has the whole of it.
          if !self.sound.hasEnded(listening.sentence) { return self.finish(.failed) }
          return self.finish(words.isEmpty ? .nothing : .words, words)
        }
      }
      if let error { self.finish((error as NSError).code == Self.noSpeech ? .nothing : .failed) }
    }
    let format = self.format
    sound.take(sentence) { samples in
      guard let samples else { return request.endAudio() }
      guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
        let channel = buffer.floatChannelData?[0]
      else { return }
      buffer.frameLength = AVAudioFrameCount(samples.count)
      for (i, sample) in samples.enumerated() { channel[i] = Float(sample) / 32768 }
      request.append(buffer)
    }
    if sound.hasEnded(sentence) { limit(sentence.id) }
  }

  private func limit(_ id: Int) {
    queue.asyncAfter(deadline: .now() + Self.answerLimit) { [weak self] in
      if self?.now?.sentence.id == id { self?.finish(.failed) }
    }
  }

  /// What Desk took for a sentence was too short to be one.
  private func forget(_ id: Int) {
    waiting.removeAll { $0.id == id }
    if now?.sentence.id == id { finish(nil) }
  }

  private func finish(_ what: What?, _ text: String = "") {
    guard let done = now else { return }
    now = nil
    if what != .words { done.task?.cancel() }
    if let what { tell(what, done.sentence.id, text) }
    next()
  }
}
