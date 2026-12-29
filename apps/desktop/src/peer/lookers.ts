/** The next request follows the answer at once; a computer that sends none in this time shows something else. */
const NEXT_MS = 5_000;

/** `open`: its reads that this window answers now; `busy`: what the core does for it now. */
interface Node { open: number; busy: number; until: number; timer?: ReturnType<typeof setTimeout> }

/**
 * The computers that work with this one now: their screen shows it, or they have just done something here. A paired computer
 * stays connected for what waits here, so the connection alone does not say that. The goodbye of a computer is only its
 * word: it hides nothing that still goes on.
 */
export class Lookers {
  private all: ReadonlySet<string> = new Set();
  private nodes = new Map<string, Node>();
  private listeners = new Set<() => void>();

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getSnapshot = () => this.all;

  private show(node: string, on: boolean) {
    if (this.all.has(node) === on) return;
    const next = new Set(this.all);
    if (on) next.add(node);
    else next.delete(node);
    this.all = next;
    this.listeners.forEach((l) => l());
  }
  private of(node: string): Node {
    const known = this.nodes.get(node) ?? { open: 0, busy: 0, until: 0 };
    this.nodes.set(node, known);
    return known;
  }
  /** Goes once nothing is open and its time is over. */
  private rest(node: string, now: Node) {
    clearTimeout(now.timer);
    if (now.open || now.busy) return;
    const end = () => { this.nodes.delete(node); this.show(node, false); };
    const left = now.until - Date.now();
    if (left > 0) now.timer = setTimeout(end, left);
    else end();
  }

  /** It reads the list or a conversation. Returns what to call with the answer; `bye`: it has said that it leaves. */
  asks(node: string): (bye?: boolean) => void {
    const now = this.of(node);
    now.open++;
    clearTimeout(now.timer);
    this.show(node, true);
    return (bye) => {
      now.open--;
      if (!bye) now.until = Date.now() + NEXT_MS;
      this.rest(node, now);
    };
  }
  /** It does something here: the core says when that begins (`busy`) and when it is over. */
  acted(node: string, busy: boolean) {
    const now = this.of(node);
    // A window that was drawn anew hears of an end without its beginning.
    now.busy = Math.max(0, now.busy + (busy ? 1 : -1));
    now.until = Date.now() + NEXT_MS;
    this.show(node, true);
    this.rest(node, now);
  }
}

export const lookers = new Lookers();
