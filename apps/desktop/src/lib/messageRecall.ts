import { isAccountNote } from "./accountNote";
import { isImage, renumberMarks } from "./attachments";
import type { Turn, UserTurn } from "./chatModel";
import type { PickedAttachment } from "./chatStore";
import { isCiNote } from "./ciNote";
import { isDiskNote } from "./diskPauses";
import { isUpdateNote } from "./updateNote";

/** Images of messages sent from this window: a conversation keeps only their paths. A few are enough to correct the last message. */
const IMAGES = 8;
const sent = new Map<string, PickedAttachment>();

export function keepSentImages(attachments: PickedAttachment[]) {
  for (const a of attachments.filter(isImage)) {
    sent.delete(a.path);
    sent.set(a.path, a);
  }
  for (const path of [...sent.keys()].slice(0, -IMAGES)) sent.delete(path);
}

const byDesk = (text: string) => isDiskNote(text) || isUpdateNote(text) || isAccountNote(text) || isCiNote(text);

/** The messages that the arrow up brings back, oldest first: those of the owner, a repeated one once. */
export const recallable = (turns: Turn[]): UserTurn[] =>
  turns
    .filter((t): t is UserTurn => t.role === "user" && !!t.text.trim() && !byDesk(t.text))
    .filter((t, i, all) => t.text !== all[i + 1]?.text);

const absolute = (path: string) => /^([\\/]|[a-z]:[\\/])/i.test(path);
/** Desk's own pictures of the screen are only for a conversation without tools. */
const ofScreen = (path: string) => /[\\/]live[\\/]live-\d+\.png$/.test(path);

/** A sent message as a draft. When one of its images is gone, the marks go too and the images are sent as files. */
export function asDraft({ text, attachments }: UserTurn): { text: string; attachments: PickedAttachment[] } {
  let marks = 0;
  renumberMarks(text, (n) => (marks = Math.max(marks, n)));
  const whole = marks <= attachments.filter((path) => sent.has(path)).length;
  return {
    text: whole ? text : renumberMarks(text, () => null).trim(),
    attachments: attachments.flatMap((path): PickedAttachment[] => {
      const image = whole && sent.get(path);
      if (image) return [image];
      return absolute(path) && !ofScreen(path) ? [{ path, external: true, image: null }] : [];
    }),
  };
}
