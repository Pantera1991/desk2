/** The next request follows the answer at once; a computer that sends none in this time shows something else. */
const NEXT_MS = 5_000;

/**
 * The computers whose screen shows this one now. A paired computer stays connected for what waits here, so the connection
 * alone does not say that somebody works.
 */
export class Lookers {
  private all: ReadonlySet<string> = new Set();
  private ends = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  /** Its newest request: an older one that ends says nothing about now. */
  private newest = new Map<string, number>();
  private n = 0;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getSnapshot = () => this.all;

  private set(node: string, on: boolean) {
    clearTimeout(this.ends.get(node));
    this.ends.delete(node);
    if (this.all.has(node) === on) return;
    const next = new Set(this.all);
    if (on) next.add(node);
    else next.delete(node);
    this.all = next;
    this.listeners.forEach((l) => l());
  }
  /** It has asked for the list. Returns what to call once it has its answer. */
  asks(node: string): () => void {
    const ask = ++this.n;
    this.newest.set(node, ask);
    this.set(node, true);
    return () => { if (this.newest.get(node) === ask) this.answered(node); };
  }
  private answered(node: string) {
    if (!this.all.has(node)) return;
    clearTimeout(this.ends.get(node));
    this.ends.set(node, setTimeout(() => this.set(node, false), NEXT_MS));
  }
  left(node: string) { this.set(node, false); }
}

export const lookers = new Lookers();
