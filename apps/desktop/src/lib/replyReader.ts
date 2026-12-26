// Reads the agent's answer, one JSON object, while it is still being written. A value is handed over only when it is
// whole: its last bracket is there and so is the comma or the bracket after it. Whatever does not fit ends the reading,
// and nothing that comes later counts. Pure, no DOM, no Tauri.

const SPACE = /\s/;
const FENCE = /^```(?:json)?[^\S\n]*\n?/i;

/** Where the JSON value that starts at `from` ends; null while it is not whole. */
function endOf(text: string, from: number): number | null {
  const first = text[from];
  if (first === '"') {
    for (let i = from + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === '"') return i + 1;
    }
    return null;
  }
  if (first !== "{" && first !== "[") {
    for (let i = from; i < text.length; i++) if (/[\s,\]}]/.test(text[i])) return i;
    return null;
  }
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = endOf(text, i);
      if (end === null) return null;
      i = end - 1;
    } else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return null;
}

class Broken extends Error {}

export class ReplyReader {
  /** The things of the list `actions` that are whole, as they came. */
  readonly items: unknown[] = [];
  /** The other fields that are whole. */
  readonly fields: Record<string, unknown> = Object.create(null);
  /** Names in the order in which they came, `actions` too. */
  readonly order: string[] = [];
  /** It is not one JSON object. Nothing more is read. */
  broken = false;
  private text = "";
  private at = 0;
  private stage: "start" | "key" | "comma" | "item" | "closed" = "start";
  private fenced = false;

  constructor(private readonly list: string) {}

  /** Everything written so far, from the beginning. */
  feed(text: string): void {
    if (this.broken) return;
    // What was read must not change afterwards.
    if (!text.startsWith(this.text)) {
      this.broken = true;
      return;
    }
    this.text = text;
    try {
      while (this.step());
    } catch {
      this.broken = true;
    }
  }

  /** There will be no more: what is not whole now never will be. */
  end(text: string): void {
    this.feed(text);
    if (this.stage !== "closed" || (this.fenced && !this.text.trimEnd().endsWith("```"))) this.broken = true;
  }

  private skip(from = this.at): number {
    while (from < this.text.length && SPACE.test(this.text[from])) from++;
    return from;
  }

  /** Reads one thing more; false when the rest is not whole yet. */
  private step(): boolean {
    const { text } = this;
    const at = this.skip();
    if (at >= text.length) return false;
    const c = text[at];
    switch (this.stage) {
      case "start": {
        if (c === "`" && !this.fenced) {
          // The end of the line, or the bracket, tells that the fence is whole.
          if (/^`{1,3}(?:j(?:s(?:on?)?)?)?\s*$/i.test(text.slice(at))) return false;
          const fence = FENCE.exec(text.slice(at));
          if (!fence) throw new Broken();
          this.fenced = true;
          this.at = at + fence[0].length;
          return true;
        }
        if (c !== "{") throw new Broken();
        this.stage = "key";
        this.at = at + 1;
        return true;
      }
      case "key": {
        if (c === "}" && this.order.length === 0) return this.close(at);
        if (c !== '"') throw new Broken();
        const end = endOf(text, at);
        if (end === null) return false;
        const colon = this.skip(end);
        const value = this.skip(colon + 1);
        if (value >= text.length) {
          if (colon < text.length && text[colon] !== ":") throw new Broken();
          return false;
        }
        if (text[colon] !== ":") throw new Broken();
        const name = JSON.parse(text.slice(at, end)) as string;
        if (this.order.includes(name)) throw new Broken();
        if (name === this.list && text[value] === "[") {
          this.order.push(name);
          this.stage = "item";
          this.at = value + 1;
          return true;
        }
        const whole = endOf(text, value);
        if (whole === null) return false;
        this.fields[name] = JSON.parse(text.slice(value, whole));
        this.order.push(name);
        this.stage = "comma";
        this.at = whole;
        return true;
      }
      case "item": {
        if (c === "]" && this.items.length === 0) {
          this.stage = "comma";
          this.at = at + 1;
          return true;
        }
        const end = endOf(text, at);
        if (end === null) return false;
        const after = this.skip(end);
        if (after >= text.length) return false;
        if (text[after] !== "," && text[after] !== "]") throw new Broken();
        const item = JSON.parse(text.slice(at, end)) as unknown;
        this.items.push(item);
        if (text[after] === "]") this.stage = "comma";
        this.at = after + 1;
        return true;
      }
      case "comma": {
        if (c === "}") return this.close(at);
        if (c !== ",") throw new Broken();
        this.stage = "key";
        this.at = at + 1;
        return true;
      }
      case "closed": {
        const rest = text.slice(at).trimEnd();
        if (!this.fenced || !"```".startsWith(rest)) throw new Broken();
        return false;
      }
    }
  }

  private close(at: number): boolean {
    this.stage = "closed";
    this.at = at + 1;
    return true;
  }
}
