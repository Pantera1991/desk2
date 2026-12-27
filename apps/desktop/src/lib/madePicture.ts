import type { ToolBlock } from "./chatModel";

/** A picture that an agent had made with `make_picture`, as the tool of Desk answered. */
export interface MadePicture {
  id: string;
  version: number;
  name: string;
  /** Whose limit it used, for example "Google (Antigravity)". */
  from: string;
  /** How many more this conversation may have; null: Desk did not say. */
  left: number | null;
}
export interface PictureStep {
  /** "16:9" */
  shape: string;
  made: MadePicture[];
  /** What Desk said for the person when there is no picture. */
  failed: string;
}

const TOOL = /make_picture\b/;
/** An ACP agent may tell the kind of a step and put the tool only in its fields. */
const FIELD = /"(?:ToolName|title)":"[^"\\]*make_picture"/;
const SHAPE = /^\d{1,2}:\d{1,2}$/;

/** Null: the step was about something else, or its answer cannot be read and it is shown as any other. */
export function pictureStep(b: ToolBlock): PictureStep | null {
  // Codex calls tools from inside a script, so there the name stands in the code.
  if (!TOOL.test(b.name === "exec" ? b.input : b.name) && !FIELD.test(b.input)) return null;
  const asked = /shape\\?["']?\s*:\s*\\?["'](\d+:\d+)/.exec(b.input)?.[1] ?? "";
  const shape = SHAPE.test(asked) ? asked : "16:9";
  if (b.status === "running") return { shape, made: [], failed: "" };
  // The answer may be wrapped in other JSON, with its quotes escaped.
  const text = (b.output ?? "").replace(/\\+(["\\/])/g, "$1");
  const made = [...text.matchAll(/"picture":\s*"([a-z0-9._-]+)"/gi)].map(({ 1: id, index }): MadePicture => {
    const end = text.indexOf("}", index);
    const answer = text.slice(text.lastIndexOf("{", index), end < 0 ? undefined : end);
    const word = (key: string) => new RegExp(`"${key}":\\s*"([^"]*)"`).exec(answer)?.[1] ?? "";
    const number = (key: string) => new RegExp(`"${key}":\\s*(\\d+)`).exec(answer)?.[1];
    const left = number("leftInChat");
    return { id: id!, version: Number(number("version") ?? 1), name: word("name"), from: word("from"), left: left === undefined ? null : Number(left) };
  });
  if (made.length) return { shape, made, failed: "" };
  if (b.status !== "error") return null;
  // The first line is for the person, the next one tells the agent what to do.
  return { shape, made: [], failed: text.split(/\n|\\n/)[0]!.replace(/^(?:Error:\s*)+/i, "").trim() };
}
