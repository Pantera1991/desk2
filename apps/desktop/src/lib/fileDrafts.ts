import { useSyncExternalStore } from "react";

/**
 * Edits of files that are not saved yet, kept outside the screens that show them (M-42): another screen, another
 * session or a closed tab does not end an edit. They also wait for the next start of Desk and are the same in all
 * its windows.
 */
export interface FileDraft {
  /** The project or worktree the file is in. */
  project: string;
  rel: string;
  source: string;
  /** The text on the disk that the edit began from. */
  base: string;
  at: number;
  /** Whether it waits for the next start of Desk. */
  kept: boolean;
}

const PREFIX = "desk.fileDraft.v1:";
const WRITE_AFTER_MS = 300;

/** Hidden names that hold no secrets, as in phone.rs. */
const OPEN_HIDDEN = new Set([".github", ".gitignore", ".gitattributes", ".editorconfig", ".nvmrc", ".worktrees"]);
const SECRET_NAME = /^(id_|credentials|secrets?\b|service[-_]?account|passwords?\b|auth\.json$)|\.(env|pem|key|p8|p12|pfx|jks|keystore|kdbx|tfvars|mobileprovision)(\.|$)/;

/** Files that can hold keys and passwords, and everything in a hidden folder: their texts stay in the memory only. */
function secretFile(rel: string): boolean {
  return rel.toLowerCase().split(/[\\/]/).some((part) => (/^\.[^.]/.test(part) && !OPEN_HIDDEN.has(part)) || SECRET_NAME.test(part));
}

const keyOf = (project: string, rel: string) => `${PREFIX}${project}\0${rel}`;
const flat = (text: string) => text.replace(/\r\n?/g, "\n");
/** Whether two texts differ at most in the ends of their lines: a text field knows only LF. */
export const sameText = (a: string, b: string) => a === b || flat(a) === flat(b);

let drafts: Map<string, FileDraft> | null = null;
let list: FileDraft[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
const unwritten = new Set<string>();
const listeners = new Set<() => void>();

function parse(raw: string | null): FileDraft | null {
  try {
    const d = JSON.parse(raw ?? "null") as FileDraft | null;
    return d && [d.project, d.rel, d.source, d.base].every((x) => typeof x === "string") ? { ...d, at: Number(d.at) || 0, kept: true } : null;
  } catch {
    return null;
  }
}

function all(): Map<string, FileDraft> {
  if (drafts) return drafts;
  drafts = new Map();
  try {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(PREFIX))) {
      const draft = parse(localStorage.getItem(key));
      if (draft && !secretFile(draft.rel)) drafts.set(key, draft);
      else localStorage.removeItem(key);
    }
  } catch {
    // Without a storage the drafts live as long as the window.
  }
  relist();
  return drafts;
}

function relist() {
  list = [...(drafts?.values() ?? [])].sort((a, b) => a.at - b.at);
}

function changed() {
  relist();
  for (const listener of listeners) listener();
}

/** Writes what waits. A draft that does not fit stays in the memory and says so. */
export function flushFileDrafts(): void {
  clearTimeout(timer);
  timer = undefined;
  let other = false;
  for (const key of unwritten) {
    const draft = all().get(key);
    let kept = false;
    try {
      if (draft && !secretFile(draft.rel)) {
        localStorage.setItem(key, JSON.stringify(draft));
        kept = true;
      } else {
        localStorage.removeItem(key);
      }
    } catch {
      // No room: an older text of this draft must not come back instead of it.
      try { localStorage.removeItem(key); } catch { /* the storage is gone */ }
    }
    if (draft && draft.kept !== kept) {
      all().set(key, { ...draft, kept });
      other = true;
    }
  }
  unwritten.clear();
  if (other) changed();
}

function write(key: string) {
  unwritten.add(key);
  timer ??= setTimeout(flushFileDrafts, WRITE_AFTER_MS);
}

export function fileDraft(project: string, rel: string): FileDraft | undefined {
  return all().get(keyOf(project, rel));
}

/** Drafts of one project, the last edited one at the end. */
export function fileDraftsIn(project: string): FileDraft[] {
  all();
  return list.filter((d) => d.project === project);
}

/** The text of an editor. The same one as on the disk is no draft. */
export function keepFileDraft(project: string, rel: string, source: string, base: string): void {
  if (!project || !rel) return;
  if (sameText(source, base)) return dropFileDraft(project, rel);
  const key = keyOf(project, rel);
  const old = all().get(key);
  if (old && old.source === source && old.base === base) return;
  all().set(key, { project, rel, source, base, at: Date.now(), kept: old?.kept ?? !secretFile(rel) });
  write(key);
  changed();
}

export function dropFileDraft(project: string, rel: string): void {
  const key = keyOf(project, rel);
  if (!all().delete(key)) return;
  write(key);
  changed();
}

/** `saved` is on the disk now. What was typed meanwhile stays a draft. */
export function fileDraftSaved(project: string, rel: string, saved: string): void {
  const draft = fileDraft(project, rel);
  if (draft) keepFileDraft(project, rel, draft.source, saved);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Every file with changes that are not saved. */
export function useFileDrafts(): FileDraft[] {
  return useSyncExternalStore(subscribe, () => { all(); return list; });
}

if (typeof window !== "undefined") {
  // Another window of Desk edits files too.
  window.addEventListener("storage", (e) => {
    if (!e.key?.startsWith(PREFIX) || unwritten.has(e.key)) return;
    const draft = parse(e.newValue);
    if (draft) all().set(e.key, draft);
    else all().delete(e.key);
    changed();
  });
  for (const leaving of ["beforeunload", "pagehide", "desk-goodbye"]) window.addEventListener(leaving, flushFileDrafts);
}
