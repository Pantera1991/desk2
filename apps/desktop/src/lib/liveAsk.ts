// The questions of Ekran na żywo in its chat: one after another, the answer passed on while it is being written. A question
// that nobody waits for any more is stopped once and ends before the next one goes out, so a stop meant for one answer
// never hits another.
import type { ChatStore } from "./chatStore";
import type { AgentTurn } from "./chatModel";
import { newAgentReply } from "./screenLive";

type Chats = Pick<ChatStore, "get" | "send" | "interrupt" | "subscribe">;

export interface LiveQuestion {
  prompt: string;
  images: string[];
  /** The session is still on; otherwise the question fails. */
  alive(): boolean;
  /** Somebody still waits for the answer; otherwise it is empty. */
  wanted(): boolean;
  /** Everything written so far, whenever there is more of it. */
  heard?(textSoFar: string): void;
}

/** How long the answer that was stopped may take to end. */
const SETTLE_MS = 15_000;

const over = () => new Error("Sesja została zatrzymana");

export class LiveAsk {
  private last: Promise<unknown> = Promise.resolve();
  private running: { id: string; stopped: boolean } | null = null;

  constructor(private readonly chats: Chats) {}

  ask(id: string, q: LiveQuestion): Promise<string> {
    const answer = this.last.then(() => this.run(id, q));
    this.last = answer.catch(() => {});
    return answer;
  }

  /** Stops the answer that is being written, if there is one. */
  interrupt(): void {
    const turn = this.running;
    if (!turn || turn.stopped) return;
    turn.stopped = true;
    void this.chats.interrupt(turn.id);
  }

  private async run(id: string, q: LiveQuestion): Promise<string> {
    const { chats } = this;
    const busy = () => chats.get(id)?.chat.busy === true;
    await this.until(() => !busy() || !q.alive() || !q.wanted(), SETTLE_MS);
    if (!q.alive()) throw over();
    if (!q.wanted()) return "";
    const thread = chats.get(id);
    if (!thread) throw new Error("Rozmowa z agentem została zamknięta");
    if (thread.chat.busy) throw new Error("Agent jeszcze odpowiada na poprzednią wiadomość");
    const before = thread.chat.turns.length;
    let told = "";
    const turn = (this.running = { id, stopped: false });
    try {
      await chats.send(id, q.prompt, q.images);
      // The turn ends when the thread is no longer busy, also after a stop.
      await this.until(() => {
        if (!q.alive()) {
          this.interrupt();
          return true;
        }
        if (!q.wanted()) this.interrupt();
        else if (!turn.stopped) {
          const reply = chats.get(id)?.chat.turns.slice(before).find((t): t is AgentTurn => t.role === "agent");
          const text = reply?.blocks.map((b) => (b.kind === "text" ? b.text : "")).join("") ?? "";
          if (text.length > told.length) q.heard?.((told = text));
        }
        return !busy();
      });
    } finally {
      this.running = null;
    }
    if (!q.alive()) throw over();
    if (!q.wanted()) return "";
    const now = chats.get(id);
    if (!now) throw new Error("Rozmowa z agentem została zamknięta");
    return newAgentReply(now.chat, before);
  }

  private until(done: () => boolean, most?: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let off = () => {};
      let ended = false;
      const end = () => {
        ended = true;
        clearTimeout(timer);
        off();
        resolve();
      };
      const check = () => void (!ended && done() && end());
      off = this.chats.subscribe(check);
      if (most !== undefined) timer = setTimeout(end, most);
      check();
    });
  }
}
