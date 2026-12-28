// Framework-agnostic call engine connecting `callModel`, `ChatStore`, and voice/TTS commands.
import type {
  ChatAgent,
  ChatEvent,
  ChatPermission,
  IncomingCallEvent,
  ScreenCapture,
  VoiceEvents,
  VoiceBargeInEvent,
  VoiceFinalEvent,
  VoiceLevelEvent,
  VoiceSpeakingEvent,
  VoiceStartOptions,
  VoiceStopOptions,
} from "@desk2/protocol";
import { CHAT_MODELS } from "./chatCatalog";
import type { SelectedModel } from "./chatChoices";
import type { ChatAttachment } from "./chatStore";
import type { EveningWords } from "./eveningWords";
import {
  callReducer,
  emptySentenceBuffer,
  evaluateBargeIn,
  extractReplySignal,
  flushSentenceBuffer,
  initialCallState,
  isValidCallCwd,
  pushSentenceChunk,
  splitSentences,
  type CallAction,
  type CallState,
  type SentenceBuffer,
} from "./callModel";
import { micLease, type MicGrant, type MicLease } from "./micLease";
import { resolveTtsEngineForAgent } from "./voiceDefaults";

export interface CallChatHandle {
  create(opts: {
    cwd: string;
    projectPath: string | null;
    projectName: string;
    perm: ChatPermission;
    title?: string;
    modelIdx?: number;
    selectedModel?: SelectedModel;
    account?: string;
  }): string;
  /** The own conversation of a bot that called and said `greeting`. */
  openBot?(botId: string, greeting: string): Promise<string>;
  /** `written`: typed, and the answer is not read out. */
  send(chatId: string, text: string, attachments?: ChatAttachment[], written?: boolean, botCall?: true): Promise<void>;
  interrupt(chatId: string): Promise<void>;
  flush(): void;
  isBusy(chatId: string): boolean;
}

export interface CallBackend {
  homeDir(): Promise<string>;
  voiceStart(opts?: VoiceStartOptions): Promise<unknown>;
  voiceStop(which?: VoiceStopOptions): Promise<void>;
  voiceSpeak(text: string, engine?: "zonos3" | "reverb" | "piper"): Promise<void>;
  voiceSpeakStop(): Promise<void>;
  /** Gets the local neural voice ready to speak, without a sound. */
  voiceWarm?(): Promise<void>;
  voiceCallStart(call: IncomingCallEvent): Promise<void>;
  /** Stops the paired phone ringing for this call (answered, declined or ignored here). */
  callPendingDismiss?(id: string): Promise<boolean>;
  botCallCheckRing?(id: string): Promise<void>;
  agentCallAnswer?(id: string): Promise<string>;
  agentCallSay?(id: string, text: string, written?: boolean): Promise<string>;
  /** Claude's own spoken conversation in that session; resolves when it listens, fails when there can be none. */
  agentCallTalk?(id: string): Promise<void>;
  /** Switches the microphone of that conversation off, or on again. */
  agentCallMute?(id: string): Promise<void>;
  agentCallEnd?(id: string): Promise<void>;
  agentCallFinish?(id: string, status: "declined" | "later" | "ended"): Promise<void>;
  /** Captures the live screen for Freefall (voice + screen vision) mode. */
  captureScreen?(): Promise<ScreenCapture>;
  /** Direct turn against Desk's built-in local llama-server (zero Ollama/CLI required). */
  /** What is for Desk itself ("Done for today"), in a conversation that is not about one session. */
  evening?: EveningWords;
  localChat?(
    history: { role: "user" | "assistant"; text: string }[],
    text: string,
    imagePath?: string | null,
  ): Promise<string>;
  onError?: (message: string) => void;
  /** Remarks for the session that a conversation was started from (`remarks.ts`). */
  remarks?: {
    live(chat: string | null, screen: boolean): Promise<void>;
    /** True: the sentence was a command about the remarks, already carried out. */
    heard(text: string): Promise<boolean>;
    send(chat: string): Promise<void>;
  };
}

/** What happens in the conversation that Claude leads itself in the session that called. */
export interface AgentTalkEvent {
  id: string;
  mode?: "thinking" | "listening" | "speaking" | "muted";
  /** "Ty: …" or "Claude: …"; at the end the reason, if there is one. */
  text?: string;
  ended?: boolean;
}

const IDLE_POLL_MS = 25;
const IDLE_POLLS = 200;
const ECHO_GUARD_WINDOW_MS = 5500;
const VOICE_DEDUPE_WINDOW_MS = 8000;
const WORKING = "Pracuję nad tym. Możesz się rozłączyć, zadzwonię, gdy skończę.";

/** For the assistant, before the words of the person: without a picture it must not guess. */
const blindNote = (why: string) =>
  `[Desk: nie widzisz teraz ekranu użytkownika. Powód: ${why} Nie zgaduj, co na nim jest, a gdy o to pyta, powiedz to wprost.]`;

const WHISPER_NOISE_PATTERNS = [
  "napisy stworzone przez",
  "napisy przygotowane przez",
  "tłumaczenie:",
  "subskrybuj",
  "dziękuję za uwagę",
  "dzięki za oglądanie",
  "thanks for watching",
  "thank you for watching",
  "amara.org",
  "mbc 뉴스",
];

function isWhisperNoise(raw: string): boolean {
  const clean = raw.trim().toLocaleLowerCase("pl").replace(/[.,!?;:…'"()[\]]+/g, "").trim();
  if (clean.length < 2) return true;
  return WHISPER_NOISE_PATTERNS.some((p) => clean.includes(p));
}

function foldEchoWord(word: string): string {
  return word
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/\p{Diacritic}+/gu, "");
}

function normalizeSpeechWords(text: string): string[] {
  return text
    .toLocaleLowerCase("pl")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter((w) => w.length >= 2);
}

function echoWordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const fa = foldEchoWord(a);
  const fb = foldEchoWord(b);
  if (fa === fb) return true;
  const minLen = Math.min(fa.length, fb.length);
  const maxLen = Math.max(fa.length, fb.length);
  if (minLen >= 4) {
    if (maxLen - minLen <= 3 && fa.slice(0, 4) === fb.slice(0, 4)) return true;
    if (minLen >= 6 && fa.slice(0, 6) === fb.slice(0, 6)) return true;
    if (maxLen - minLen <= 1) {
      let i = 0, j = 0, diffs = 0;
      while (i < fa.length && j < fb.length) {
        if (fa[i] === fb[j]) { i++; j++; }
        else {
          if (++diffs > 1) return false;
          if (fa.length > fb.length) i++;
          else if (fb.length > fa.length) j++;
          else { i++; j++; }
        }
      }
      if (diffs + (fa.length - i) + (fb.length - j) <= 1) return true;
    }
  }
  return false;
}

const DESKTOP_INTENT_STARTERS = new Set(["nie", "tak", "czekaj", "stop", "dobrze", "no", "yes", "wait"]);

/**
 * Rejects acoustic loudspeaker echo when STT transcribes Desk's own last TTS reply (including
 * garbled inflections, clipped endings or merged sentences), while never eating short user
 * answers ("tak", "nie", "czerwony", "yes", "no") right after Desk asks a question.
 */
export function isLikelySelfEcho(heard: string, lastSpoken: string, elapsedMs: number): boolean {
  if (!lastSpoken || elapsedMs < 0 || elapsedMs > ECHO_GUARD_WINDOW_MS) return false;
  const heardWords = normalizeSpeechWords(heard);
  const spokenWords = normalizeSpeechWords(lastSpoken);
  if (heardWords.length < 3 || spokenWords.length === 0) return false;
  if (
    DESKTOP_INTENT_STARTERS.has(foldEchoWord(heardWords[0])) &&
    !spokenWords.some((s) => echoWordsMatch(heardWords[0], s))
  ) {
    return false;
  }
  let pos = 0;
  let ordered = 0;
  let bag = 0;
  for (const h of heardWords) {
    if (spokenWords.some((s) => echoWordsMatch(h, s))) bag++;
    for (let i = pos; i < spokenWords.length; i++) {
      if (echoWordsMatch(h, spokenWords[i])) {
        ordered++;
        pos = i + 1;
        break;
      }
    }
  }
  return ordered / heardWords.length >= 0.6 || (heardWords.length >= 4 && bag / heardWords.length >= 0.65);
}

export class CallEngine {
  private state: CallState = initialCallState();
  private sentenceBuf: SentenceBuffer = emptySentenceBuffer();
  private listeners = new Set<() => void>();
  private locked = false;
  /** After a barge-in the rest of the interrupted reply is not spoken; cleared by the next user message. */
  private dropReply = false;
  private micGrant: MicGrant | null = null;
  private micCaptureId: number | null = null;
  private pendingVoiceLines: string[] = [];
  private localInFlight = false;
  /** The call whose session is working on what the person has said. */
  private sessionTurn: string | null = null;
  /** The agent called, not the person. */
  private agentCalled = false;
  /** The call in which Claude listens and speaks itself, so Desk does neither. */
  private talk: string | null = null;
  /** The chat of the session that this conversation was started from. */
  private notesFor: string | null = null;
  /** That conversation is connected, so it can be muted. */
  private talkReady = false;
  private lastSpokenText = "";
  private lastSpokenAt = 0;
  private lastVoiceSentNorm = "";
  private lastVoiceSentAt = 0;
  private pendingGreetingMic: { opts: VoiceStartOptions; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(
    private chat: CallChatHandle,
    private backend: CallBackend,
    private now: () => number = Date.now,
    private mic: MicLease = micLease,
  ) {}

  /** Starts the mic as the call's. */
  private micStart(opts: VoiceStartOptions): void {
    this.micGrant = this.mic.acquire("call");
    this.micCaptureId = null;
    void this.backend.voiceStart({ ...opts, owner: "call" }).catch((e) => this.reportError(e));
  }

  private cancelPendingGreetingMic(): void {
    if (this.pendingGreetingMic) {
      clearTimeout(this.pendingGreetingMic.timer);
      this.pendingGreetingMic = null;
    }
  }

  private flushPendingGreetingMic(): void {
    const pending = this.pendingGreetingMic;
    if (!pending) return;
    this.cancelPendingGreetingMic();
    if (this.state.phase === "active" && !this.state.muted) {
      this.micStart(pending.opts);
    }
  }

  /** Stops the mic only when the call still owns it (a live session may have taken it over). */
  private micStop(): void {
    this.cancelPendingGreetingMic();
    const grant = this.micGrant;
    this.micGrant = null;
    this.micCaptureId = null;
    if (grant && this.mic.release("call", grant.token)) void this.backend.voiceStop({ owner: "call" }).catch(() => {});
  }

  private stopTurn(): void {
    const chatId = this.state.chatId;
    if (chatId && this.chat.isBusy(chatId)) void this.chat.interrupt(chatId).catch(() => {});
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  getSnapshot = (): CallState => this.state;

  private dispatch(action: CallAction): void {
    const next = callReducer(this.state, action);
    if (next !== this.state) {
      this.state = next;
      this.listeners.forEach((cb) => cb());
    }
  }

  private reportError(e: unknown): void {
    this.dispatch({ type: "error", message: String(e) });
    this.backend.onError?.(String(e));
  }

  private preferredTtsEngine(): "zonos3" | "reverb" | "piper" | null {
    return resolveTtsEngineForAgent(this.state.call?.agent ?? "claude", this.agentCalled);
  }

  private recordSpoken(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    this.lastSpokenText = this.lastSpokenText
      ? `${this.lastSpokenText} ${clean}`.slice(-400)
      : clean.slice(-400);
    this.lastSpokenAt = this.now();
  }

  private speakText(text: string): void {
    const engine = this.preferredTtsEngine();
    if (!engine || !text.trim()) return;
    this.recordSpoken(text);
    void this.backend.voiceSpeak(text, engine).catch((e) => this.reportError(e));
  }

  private speakSentences(text: string): void {
    const engine = this.preferredTtsEngine();
    if (!engine) return;
    // ZONOS3-Mini and Reverb stream/split long answers themselves without pausing between sentences.
    if (engine === "zonos3" || engine === "reverb") return this.speakText(text);
    for (const sentence of splitSentences(text)) {
      this.recordSpoken(sentence);
      void this.backend.voiceSpeak(sentence, engine).catch((e) => this.reportError(e));
    }
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
    if (locked && (this.state.phase === "ringing" || this.state.phase === "active")) {
      this.end();
    }
  }

  setBargeIn(enabled: boolean): void {
    this.dispatch({ type: "set_barge_in", enabled });
  }

  tick(): void {
    this.dispatch({ type: "tick", at: this.now() });
  }

  /** Agent-side (or test button) entry point: emits `call://incoming`. */
  async triggerIncoming(call: IncomingCallEvent): Promise<void> {
    if (this.locked) return;
    try {
      await this.backend.voiceCallStart(call);
    } catch (e) {
      this.reportError(e);
    }
  }

  handleIncoming = (call: IncomingCallEvent): void => {
    if (this.locked) return;
    const busy = this.state.phase === "ringing" || this.state.phase === "active";
    if (busy && this.state.call?.id !== call.id) void this.backend.callPendingDismiss?.(call.id)?.catch(() => {});
    this.dispatch({ type: "incoming", call, at: this.now() });
    if (busy) return;
    this.agentCalled = true;
    // Warm the local neural voice while the phone rings so the greeting starts immediately.
    const preferred = this.preferredTtsEngine();
    if (preferred === "zonos3" || preferred === "reverb") void this.backend.voiceWarm?.().catch(() => {});
  };

  /** Another device answered, declined, or the backend expired this ring. Never echo a decline. */
  remoteHandled(id: string): void {
    if (this.state.phase === "ringing" && this.state.call?.id === id) {
      this.dispatch({type:"decline",at:this.now()});
    }
  }

  private async resolveCwd(call: IncomingCallEvent): Promise<{
    cwd: string;
    projectPath: string | null;
    projectName: string;
    perm: ChatPermission;
  } | null> {
    if (isValidCallCwd(call.cwd)) {
      const cwd = call.cwd.trim();
      const name = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
      return { cwd, projectPath: cwd, projectName: name, perm: "ask" };
    }
    let home = "";
    try {
      home = (await this.backend.homeDir()).trim();
    } catch (e) {
      this.reportError(e);
      return null;
    }
    if (!isValidCallCwd(home)) {
      this.reportError("Nie można ustalić katalogu domowego użytkownika.");
      return null;
    }
    return { cwd: home, projectPath: null, projectName: "", perm: "read" };
  }

  private isPhase(phase: CallState["phase"]): boolean {
    return this.state.phase === phase;
  }

  async answer(reply?: string): Promise<void> {
    const call = this.state.call;
    if (this.locked || !this.isPhase("ringing") || !call) return;
    const writtenReply = reply?.trim();
    if (reply !== undefined && (!writtenReply || !call.sessionSlug)) return;
    if (call.sessionSlug) {
      this.dispatch({ type: "error", message: null });
      if (!this.backend.agentCallAnswer) { this.reportError("Brak obsługi połączenia z sesją."); return; }
      try {
        const chatId = await this.backend.agentCallAnswer(call.id);
        if (this.locked || !this.isPhase("ringing") || this.state.call !== call) {
          void this.backend.agentCallEnd?.(call.id); return;
        }
        if (writtenReply) this.dispatch({ type: "set_muted", muted: true });
        this.dispatch({type:"answer",chatId,at:this.now()});
        const greeting = call.greeting?.trim() || call.reason;
        this.dispatch({type:"append_line",role:"a",text:greeting,at:this.now()});
        if (writtenReply) {
          await this.sendUserMessage(writtenReply, false);
        } else if (call.agent === "claude" && this.backend.agentCallTalk) {
          this.speakSentences(greeting);
          await this.startTalk(call.id);
        } else {
          if (!this.state.muted) this.micStart({language:"pl-PL"});
          this.speakSentences(greeting);
        }
      } catch (e) { this.reportError(e); }
      return;
    }
    // A bot has its own folder and rights.
    const resolved = call.botId ? null : await this.resolveCwd(call);
    if ((!resolved && !call.botId) || this.locked || !this.isPhase("ringing") || this.state.call !== call) return;
    if (call.botId && this.backend.botCallCheckRing) {
      try {
        await this.backend.botCallCheckRing(call.id);
      } catch (e) {
        this.reportError(e);
        return;
      }
      if (this.locked || !this.isPhase("ringing") || this.state.call !== call) return;
    }
    // One atomic claim decides who has the call: a phone that picked up first wins, and then
    // nothing happens here (no chat, no microphone, no first prompt).
    if (this.backend.callPendingDismiss) {
      let won = false;
      try {
        won = await this.backend.callPendingDismiss(call.id);
      } catch {
        won = false;
      }
      if (!this.isPhase("ringing") || this.state.call !== call) return;
      if (!won) {
        this.dispatch({ type: "decline", at: this.now() });
        return;
      }
    }
    const greeting = call.greeting?.trim() || call.reason.trim();
    let chatId: string;
    if (resolved) {
      chatId = this.chat.create({ ...resolved, title: call.title || "Rozmowa głosowa" });
    } else {
      try {
        if (!call.botId || !this.chat.openBot) throw new Error("Brak obsługi rozmowy z botem.");
        chatId = await this.chat.openBot(call.botId, greeting);
      } catch (e) {
        if (this.state.call === call) this.dispatch({ type: "decline", at: this.now() });
        this.reportError(e);
        return;
      }
      if (this.locked || !this.isPhase("ringing") || this.state.call !== call) return;
    }
    this.sentenceBuf = emptySentenceBuffer();
    this.dropReply = false;
    this.dispatch({ type: "answer", chatId, at: this.now() });
    if (!this.state.muted) this.micStart({ language: "pl-PL" });
    const initialPrompt = call.initialPrompt?.trim() ?? "";
    if (initialPrompt) {
      this.dispatch({ type: "append_line", role: "u", text: initialPrompt, at: this.now() });
    }
    if (greeting) {
      this.dispatch({ type: "append_line", role: "a", text: greeting, at: this.now() });
      this.speakSentences(greeting);
    }
    if (initialPrompt) {
      const sent = call.botId
        ? this.chat.send(chatId, initialPrompt, undefined, undefined, true)
        : this.chat.send(chatId, initialPrompt);
      void sent.catch((e) => this.reportError(e));
    }
  }

  /** Claude takes the conversation over. Where it cannot, Desk listens and reads the answers, as with the other agents. */
  private async startTalk(id: string): Promise<void> {
    const here = () => this.state.phase === "active" && this.state.call?.id === id;
    this.talk = id;
    this.talkReady = false;
    this.dispatch({ type: "set_listening", listening: false });
    this.dispatch({ type: "set_thinking", thinking: true });
    try {
      await this.backend.agentCallTalk?.(id);
    } catch {
      if (this.talk === id) this.talk = null;
      if (!here()) return;
      this.dispatch({ type: "set_thinking", thinking: false });
      this.dispatch({ type: "set_listening", listening: !this.state.muted });
      if (!this.state.muted) this.micStart({ language: "pl-PL" });
      return;
    }
    if (!here()) return;
    this.talkReady = true;
    this.dispatch({ type: "set_thinking", thinking: false });
    this.dispatch({ type: "set_listening", listening: !this.state.muted });
    // Switched off while it was connecting.
    if (this.state.muted) void this.backend.agentCallMute?.(id).catch((e) => this.reportError(e));
    else this.speakText("Słucham.");
  }

  handleAgentTalk = (ev: AgentTalkEvent): void => {
    if (this.talk !== ev.id || this.state.phase !== "active" || this.state.call?.id !== ev.id) return;
    if (ev.ended) {
      if (ev.text) this.reportError(ev.text);
      this.end();
      return;
    }
    const said = /^(Ty|Claude): ([\s\S]+)$/.exec(ev.text ?? "");
    if (said) this.dispatch({ type: "append_line", role: said[1] === "Ty" ? "u" : "a", text: said[2], at: this.now() });
    if (!ev.mode) return;
    if (this.state.muted !== (ev.mode === "muted")) this.dispatch({ type: "set_muted", muted: ev.mode === "muted" });
    this.dispatch({ type: "set_thinking", thinking: ev.mode === "thinking" });
    this.dispatch({ type: "set_speaking", speaking: ev.mode === "speaking" });
    this.dispatch({ type: "set_listening", listening: ev.mode === "listening" });
  };

  async startLive(
    call: IncomingCallEvent,
    wakeWord?: string,
    opts?: {
      chatId?: string;
      screenVision?: boolean;
      inline?: boolean;
      model?: string | null;
      account?: string | null;
      greeting?: string;
      /** The chat of a session: it gets the remarks said in this conversation. */
      notesFor?: string;
    },
  ): Promise<void> {
    if (this.locked || this.isPhase("active")) return;
    let chatId = opts?.chatId;
    if (!chatId && call.agent === "local") {
      chatId = `desk-local-${call.id}`;
    } else if (!chatId) {
      const resolved = await this.resolveCwd(call);
      if (!resolved || this.locked || this.isPhase("active")) return;
      const targetAgent = (call.agent || "claude") as ChatAgent;
      const exactIdx = opts?.model
        ? CHAT_MODELS.findIndex((m) => m.agent === targetAgent && m.id === opts.model)
        : -1;
      const agentIdx = CHAT_MODELS.findIndex((m) => m.agent === targetAgent);
      const modelIdx = exactIdx >= 0 ? exactIdx : agentIdx >= 0 ? agentIdx : 0;
      const selectedModel: SelectedModel | undefined =
        opts?.model && (targetAgent === "claude" || targetAgent === "codex" || targetAgent === "gemini" || targetAgent === "opencode")
          ? {
              agent: targetAgent,
              id: opts.model,
              name: opts.model,
              efforts: [],
              effort: null,
            }
          : undefined;
      chatId = this.chat.create({
        cwd: resolved.cwd,
        projectPath: resolved.projectPath,
        projectName: resolved.projectName,
        perm: resolved.perm,
        title: call.title || (opts?.screenVision ? "Freefall (Głos + Ekran)" : "Rozmowa na żywo"),
        ...(modelIdx > 0 ? { modelIdx } : {}),
        ...(selectedModel ? { selectedModel } : {}),
        ...(opts?.account ? { account: opts.account } : {}),
      });
    }
    this.agentCalled = false;
    this.notesFor = opts?.notesFor ?? null;
    if (this.notesFor) void this.backend.remarks?.live(this.notesFor, Boolean(opts?.screenVision)).catch((e) => this.reportError(e));
    this.sentenceBuf = emptySentenceBuffer();
    this.dropReply = false;
    this.pendingVoiceLines = [];
    this.localInFlight = false;
    this.lastSpokenText = "";
    this.lastSpokenAt = 0;
    this.lastVoiceSentNorm = "";
    this.lastVoiceSentAt = 0;
    this.dispatch({
      type: "start_live",
      call,
      chatId,
      at: this.now(),
      screenVision: Boolean(opts?.screenVision),
      inline: Boolean(opts?.inline),
    });
    const initialPrompt = call.initialPrompt?.trim() ?? "";
    const greeting = opts?.greeting?.trim() ?? "";
    if (!this.state.muted) {
      if (greeting && !initialPrompt && !wakeWord && this.preferredTtsEngine()) {
        this.cancelPendingGreetingMic();
        const micOpts: VoiceStartOptions = { language: "pl-PL" };
        this.pendingGreetingMic = {
          opts: micOpts,
          timer: setTimeout(() => this.flushPendingGreetingMic(), 2800),
        };
        const eng = this.preferredTtsEngine()!;
        this.recordSpoken(greeting);
        void this.backend.voiceSpeak(greeting, eng).catch((e) => {
          this.reportError(e);
          this.flushPendingGreetingMic();
        });
      } else {
        this.micStart({ language: "pl-PL", wakeWord });
      }
    }
    if (initialPrompt) {
      this.dispatch({ type: "append_line", role: "u", text: initialPrompt, at: this.now() });
      this.dispatch({ type: "set_thinking", thinking: true });
      void this.chat.send(chatId, initialPrompt).catch((e) => {
        this.dispatch({ type: "set_thinking", thinking: false });
        this.reportError(e);
      });
    }
  }

  toggleScreenVision(): void {
    this.setScreenVision(!this.state.screenVision);
  }

  setScreenVision(enabled: boolean): void {
    this.dispatch({ type: "set_screen_vision", enabled });
    // The core takes the pictures of remarks by itself, so it has to know too.
    if (this.notesFor) void this.backend.remarks?.live(this.notesFor, enabled).catch((e) => this.reportError(e));
  }

  setInline(inline: boolean): void {
    this.dispatch({ type: "set_inline", inline });
  }

  decline(): void {
    const ringing = this.state.phase === "ringing" ? this.state.call : null;
    if (ringing?.sessionSlug) void this.backend.agentCallFinish?.(ringing.id, "declined").catch(e=>this.reportError(e));
    else if (ringing) void this.backend.callPendingDismiss?.(ringing.id)?.catch(() => {});
    this.stopTurn();
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.dispatch({ type: "decline", at: this.now() });
  }

  later(): void {
    const call=this.state.call;
    if (this.state.phase!=="ringing" || !call) return;
    if (call.sessionSlug) void this.backend.agentCallFinish?.(call.id,"later").catch(e=>this.reportError(e));
    else void this.backend.callPendingDismiss?.(call.id)?.catch(()=>{});
    this.dispatch({type:"decline",at:this.now()});
  }

  /** Whether the conversation that runs in this window gives its remarks to this chat. */
  takesRemarksFor(chat: string): boolean {
    return this.isPhase("active") && this.notesFor === chat;
  }

  end(): void {
    const notesFor = this.notesFor;
    this.notesFor = null;
    if (notesFor) {
      void this.backend.remarks?.live(null, false).catch(() => {});
      // A locked Desk hands nothing out, so then they stay on the list.
      if (!this.locked) void this.backend.remarks?.send(notesFor);
    }
    if (this.state.call?.sessionSlug) void this.backend.agentCallEnd?.(this.state.call.id).catch(e=>this.reportError(e));
    this.talk = null;
    this.stopTurn();
    this.sentenceBuf = emptySentenceBuffer();
    this.pendingVoiceLines = [];
    this.localInFlight = false;
    this.lastSpokenText = "";
    this.lastSpokenAt = 0;
    this.lastVoiceSentNorm = "";
    this.lastVoiceSentAt = 0;
    void this.backend.voiceSpeakStop().catch(() => {});
    this.micStop();
    this.dispatch({ type: "end", at: this.now() });
  }

  reset(): void {
    this.dispatch({ type: "reset" });
  }

  clearError(): void {
    this.dispatch({ type: "error", message: null });
  }

  toggleMute(): void {
    this.dispatch({ type: "toggle_mute" });
    if (this.state.phase !== "active") return;
    if (this.talk) {
      // While it connects there is nothing to switch yet: startTalk does it then.
      if (this.talkReady) void this.backend.agentCallMute?.(this.talk).catch((e) => this.reportError(e));
      return;
    }
    if (this.state.muted) this.micStop();
    else this.micStart({ language: "pl-PL" });
  }

  async sendUserMessage(rawText: string, speakReply = true, fromVoice = false): Promise<void> {
    const text = rawText.trim();
    const chatId = this.state.chatId;
    if (!text || this.state.phase !== "active" || !chatId) return;
    const call = this.state.call;
    const botCall = call?.botId ? true : undefined;
    if (fromVoice && !this.state.call?.sessionSlug) {
      if (isWhisperNoise(text)) return;
      const norm = normalizeSpeechWords(text).join(" ");
      const now = this.now();
      if (norm && norm === this.lastVoiceSentNorm && now - this.lastVoiceSentAt < VOICE_DEDUPE_WINDOW_MS) {
        return;
      }
      this.chat.flush();
      // While the agent is actively executing a turn/tool call, drop stray room-noise VAD finals
      // instead of queuing duplicate voice chunks into an infinite feedback loop.
      if (this.chat.isBusy(chatId) && !this.state.speaking) {
        return;
      }
      this.lastVoiceSentNorm = norm;
      this.lastVoiceSentAt = now;
    }
    const answer = this.state.call?.sessionSlug ? null : this.backend.evening?.(text);
    if (answer) {
      this.dispatch({ type: "append_line", role: "u", text, at: this.now() });
      const said = await answer;
      if (this.state.phase !== "active" || this.state.chatId !== chatId) return;
      this.dispatch({ type: "append_line", role: "a", text: said, at: this.now() });
      if (speakReply) this.speakText(said);
      return;
    }
    if (this.state.call?.agent === "local") {
      if (fromVoice && this.notesFor && (await this.backend.remarks?.heard(text).catch(() => false))) return;
      if (this.localInFlight) {
        if (fromVoice) {
          this.pendingVoiceLines.push(text);
        }
        return;
      }
      this.localInFlight = true;
      this.dispatch({ type: "error", message: null });
      this.sentenceBuf = emptySentenceBuffer();
      void this.backend.voiceSpeakStop().catch(() => {});
      const history = this.state.lines.map((l) => ({
        role: (l.role === "a" ? "assistant" : "user") as "user" | "assistant",
        text: l.text,
      }));
      this.dispatch({ type: "append_line", role: "u", text, at: this.now() });
      this.dispatch({ type: "set_thinking", thinking: true });
      try {
        if (!this.backend.localChat) throw new Error("Wbudowany serwer lokalny Desk nie jest dostępny.");
        const { shot, refused, news } = await this.lookAtScreen();
        const answered = await this.backend.localChat(history, refused ? `${blindNote(refused)}\n${text}` : text, shot?.path || null);
        // The small model may forget to say it, so Desk says it once itself.
        const reply = answered && news ? `Nie widzę ekranu. ${refused} ${answered}` : answered;
        this.dispatch({ type: "set_thinking", thinking: false });
        if (reply && this.state.phase === "active" && this.state.chatId === chatId) {
          this.dispatch({ type: "append_line", role: "a", text: reply, at: this.now() });
          if (speakReply) {
            this.lastSpokenText = "";
            // Pass the complete reply in one voiceSpeak call so Reverb-TTS pipelines
            // sentence #2 while sentence #1 plays (eliminating pauses between sentences).
            this.speakText(reply);
          }
        }
      } catch (e) {
        this.dispatch({ type: "set_thinking", thinking: false });
        this.reportError(e);
      } finally {
        this.localInFlight = false;
        if (this.pendingVoiceLines.length > 0 && this.state.phase === "active" && this.state.chatId === chatId) {
          const queued = this.pendingVoiceLines.join(" ").trim();
          this.pendingVoiceLines = [];
          if (queued) {
            void this.sendUserMessage(queued, speakReply, true);
          }
        }
      }
      return;
    }
    this.dispatch({ type: "error", message: null });
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.dispatch({ type: "append_line", role: "u", text, at: this.now() });
    if (this.state.call?.sessionSlug) {
      // The session takes one thing at a time: what is added to a running job goes right after it.
      if (this.sessionTurn === chatId) this.pendingVoiceLines.push(text);
      else await this.saySession(chatId, text, speakReply);
      return;
    }
    this.dispatch({ type: "set_thinking", thinking: true });
    this.chat.flush();
    if (this.chat.isBusy(chatId)) {
      await this.chat.interrupt(chatId).catch(() => {});
      // The chat ignores a send while the interrupted turn is still closing: wait for it, or the words are lost.
      if (!(await this.waitIdle(chatId))) {
        this.dispatch({ type: "set_thinking", thinking: false });
        this.reportError("Agent jeszcze kończy poprzednią odpowiedź. Powiedz to jeszcze raz.");
        return;
      }
      if (this.state.phase !== "active" || this.state.chatId !== chatId) return;
    }
    this.dropReply = false;
    let wireText = text;
    const attachments: ChatAttachment[] = [];
    const { shot, refused } = await this.lookAtScreen();
    if (shot) {
      if (shot.path) attachments.push({ path: shot.path, external: true, image: shot.pngBase64 || null });
      const ctx = [shot.targetApp, shot.targetWindow].filter(Boolean).join(" — ");
      wireText = `[Freefall · aktywny podgląd ekranu${ctx ? `: ${ctx}` : ""}]\n${wireText}`;
    } else if (refused) {
      wireText = `${blindNote(refused)}\n${wireText}`;
    }
    if (this.state.phase !== "active" || this.state.chatId !== chatId || this.state.call !== call) return;
    const sendPromise = attachments.length || !speakReply || botCall
      ? this.chat.send(chatId, wireText, attachments, !speakReply, botCall)
      : this.chat.send(chatId, wireText);
    await sendPromise.catch((e) => {
      this.dispatch({ type: "set_thinking", thinking: false });
      this.reportError(e);
    });
  }

  /** The picture for this turn, or why there is none. `news`: the person has not been told about it in this call yet. */
  private async lookAtScreen(): Promise<{ shot?: ScreenCapture; refused?: string; news?: boolean }> {
    if (!this.state.screenVision || !this.backend.captureScreen) return {};
    const known = this.state.screenProblem;
    try {
      const shot = await this.backend.captureScreen();
      this.dispatch({ type: "set_screen_problem", reason: null });
      return { shot };
    } catch (e) {
      const refused = e instanceof Error ? e.message : String(e);
      this.dispatch({ type: "set_screen_problem", reason: refused });
      return { refused, news: refused !== known };
    }
  }

  /** Gives the words to the session that called and waits as long as it works. After hanging up it calls back itself. */
  private async saySession(chatId: string, text: string, speakReply: boolean): Promise<void> {
    const here = () => this.state.phase === "active" && this.state.chatId === chatId;
    const answer = (said: string) => {
      this.dispatch({ type: "append_line", role: "a", text: said, at: this.now() });
      if (speakReply) this.speakSentences(said);
    };
    this.sessionTurn = chatId;
    this.pendingVoiceLines = [];
    try {
      if (!this.backend.agentCallSay) throw new Error("Brak obsługi połączenia z sesją.");
      for (let words = text; words; words = this.pendingVoiceLines.splice(0).join(" ")) {
        this.dispatch({ type: "set_thinking", thinking: true });
        let reply: string | null = null;
        let told = false;
        while (reply === null) {
          try {
            reply = await this.backend.agentCallSay(chatId, words, !speakReply);
          } catch (e) {
            if (String(e) !== "timeout") throw e;
            if (!here()) return;
            words = ""; // collect the same running turn, never resend the user's words
            if (!told) answer(WORKING);
            told = true;
          }
        }
        if (!here()) return;
        this.dispatch({ type: "set_thinking", thinking: false });
        if (reply) answer(reply);
      }
    } catch (e) {
      if (!here()) return;
      this.dispatch({ type: "set_thinking", thinking: false });
      this.reportError(e);
    } finally {
      if (this.sessionTurn === chatId) this.sessionTurn = null;
    }
  }

  private async waitIdle(chatId: string): Promise<boolean> {
    for (let i = 0; i < IDLE_POLLS; i++) {
      this.chat.flush();
      if (!this.chat.isBusy(chatId)) return true;
      await new Promise<void>((r) => setTimeout(r, IDLE_POLL_MS));
    }
    this.chat.flush();
    return !this.chat.isBusy(chatId);
  }

  handleVoiceState = (ev: VoiceEvents["voice://state"]): void => {
    if (ev.held) return;
    if (ev.owner === "call" && ev.captureId !== undefined) {
      if (ev.listening) {
        if (this.mic.bindCapture("call", ev.captureId, this.micGrant?.token)) {
          this.micCaptureId = ev.captureId;
        }
      } else if (this.micCaptureId === ev.captureId) {
        this.micCaptureId = null;
      }
    }
  };

  handleVoiceFinal = (ev: VoiceFinalEvent): void => {
    if (this.state.phase !== "active" || this.state.muted) return;
    if (ev.holdId != null || !this.mic.holds("call", this.micGrant?.token)) return;
    if (!this.mic.accepts("call", ev, this.micCaptureId)) return;
    if (this.state.speaking) return;
    if (isLikelySelfEcho(ev.text, this.lastSpokenText, this.now() - this.lastSpokenAt)) return;
    void this.sendUserMessage(ev.text, true, true);
  };

  handleVoiceLevel = (ev: VoiceLevelEvent): void => {
    if (!this.mic.holds("call", this.micGrant?.token)) return;
    if (this.state.phase === "active") {
      this.dispatch({ type: "set_mic_level", level: this.state.muted || ev.muted ? 0 : ev.level });
    }
    const decision = evaluateBargeIn({
      phase: this.state.phase,
      bargeInEnabled: this.state.bargeInEnabled,
      speaking: this.state.speaking,
      muted: this.state.muted || ev.muted,
      level: ev.level,
      hotFrames: this.state.hotFrames,
    });
    this.dispatch({ type: "set_hot_frames", hotFrames: decision.hotFrames });
    if (decision.trigger) {
      // Stop the agent's turn too, or its next deltas queue new sentences right after the one that was cut.
      this.dropReply = true;
      this.stopTurn();
      this.sentenceBuf = emptySentenceBuffer();
      this.dispatch({ type: "finish_reply_stream" });
      this.dispatch({ type: "set_speaking", speaking: false });
      this.dispatch({ type: "set_listening", listening: true });
      void this.backend.voiceSpeakStop().catch(() => {});
      if (this.mic.holds("call", this.micGrant?.token)) {
        void this.backend.voiceStart({ language: "pl-PL", owner: "call" }).catch((e) => this.reportError(e));
      }
    }
  };

  handleVoiceError = (ev: VoiceEvents["voice://error"]): void => {
    if (this.state.phase !== "active") return;
    if (ev.owner != null && ev.owner !== "call") return;
    if (ev.message) this.reportError(ev.message);
  };

  handleVoiceSpeaking = (ev: VoiceSpeakingEvent): void => {
    this.dispatch({ type: "set_speaking", speaking: ev.state === "start" });
    if (ev.state === "end") {
      this.lastSpokenAt = this.now();
      this.flushPendingGreetingMic();
    }
  };

  /** Backend `CutIn` / barge-in silenced Desk's TTS: drop the rest of the queued reply immediately. */
  handleVoiceBargeIn = (ev: VoiceBargeInEvent): void => {
    if (this.state.phase !== "active") return;
    if (ev.owner != null && ev.owner !== "call") return;
    this.dropReply = true;
    this.stopTurn();
    this.sentenceBuf = emptySentenceBuffer();
    this.dispatch({ type: "finish_reply_stream" });
    this.dispatch({ type: "set_speaking", speaking: false });
    this.dispatch({ type: "set_listening", listening: true });
  };

  handleChatEvent = (ev: ChatEvent): void => {
    if (this.state.phase !== "active") return;
    const signal = extractReplySignal(ev, this.state.chatId);
    if (signal.kind === "none") return;
    if (signal.kind === "delta") {
      if (this.dropReply) return;
      this.dispatch({ type: "stream_reply_delta", text: signal.text, at: this.now() });
      const pushed = pushSentenceChunk(this.sentenceBuf, signal.text);
      this.sentenceBuf = pushed.rest;
      for (const sentence of pushed.sentences) {
        this.speakText(sentence);
      }
      return;
    }
    if (signal.kind === "end") {
      const flushed = flushSentenceBuffer(this.sentenceBuf);
      this.sentenceBuf = flushed.rest;
      if (flushed.sentence) {
        this.speakText(flushed.sentence);
      }
      this.dispatch({ type: "finish_reply_stream" });
      if (this.pendingVoiceLines.length > 0 && this.state.phase === "active" && this.state.chatId) {
        const queued = this.pendingVoiceLines.join(" ").trim();
        this.pendingVoiceLines = [];
        if (queued) {
          this.dispatch({ type: "set_thinking", thinking: true });
          void this.chat.send(this.state.chatId, queued, undefined, undefined, this.state.call?.botId ? true : undefined).catch((e) => {
            this.dispatch({ type: "set_thinking", thinking: false });
            this.reportError(e);
          });
        }
      }
      return;
    }
    this.dispatch({ type: "set_thinking", thinking: false });
    this.sentenceBuf = emptySentenceBuffer();
    void this.backend.voiceSpeakStop().catch(() => {});
    this.dispatch({ type: "append_line", role: "a", text: signal.message, at: this.now() });
  };

  showBotCallNotice(message: string): void {
    this.dispatch({ type: "append_line", role: "a", text: message, at: this.now() });
  }

  /** Surface ChatStore startup/transport errors directly inside the active Live UI. */
  reportChatError(chatId: string, message: string): void {
    if (this.state.phase !== "active" || this.state.chatId !== chatId || !message) return;
    if (this.state.error === message) return;
    this.dispatch({ type: "set_thinking", thinking: false });
    this.reportError(message);
  }
}
