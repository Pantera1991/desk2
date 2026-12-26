import { createContext, useContext, type ComponentType } from "react";
import { useTr } from "@/dc/useTr";
import { splitSlugs, type SessionTarget } from "@/lib/sessionLinks";

/** A closed session found by its slug: a link once its conversation is in the history. */
export interface PastProps { slug: string; conversation: string; title: string }

export interface SessionLinks {
  /** Where the mention of a slug leads; null: it stays text. */
  find: (slug: string, at: number) => SessionTarget | null;
  open: (slug: string) => void;
  Past: ComponentType<PastProps>;
}

export const SessionLinksContext = createContext<SessionLinks | null>(null);
/** When what is shown was written; an answer still being written: now. */
export const MentionedAt = createContext(Number.POSITIVE_INFINITY);

function hasTextSelection(): boolean {
  const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
  return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
}

export function SessionButton({ slug, title, onOpen }: { slug: string; title: string; onOpen: () => void }) {
  return (
    // The tile of a chat takes the focus on a click: without this it would take it back at once.
    <button
      type="button"
      className="chat-file-link chat-session-link"
      title={title || undefined}
      onClick={(e) => {
        e.stopPropagation();
        // Mouse drag-select releases with detail > 0 and a non-empty selection; keyboard activation has detail === 0.
        if (e.detail > 0 && hasTextSelection()) return;
        onOpen();
      }}
    >
      {slug}
    </button>
  );
}

export function SessionLink({ slug }: { slug: string }) {
  const links = useContext(SessionLinksContext);
  const at = useContext(MentionedAt);
  const tr = useTr();
  const target = links?.find(slug, at);
  if (!links || !target) return slug;
  if (target.kind === "closed") return <links.Past slug={slug} conversation={target.conversation} title={target.title} />;
  return <SessionButton slug={slug} title={target.title || tr("Otwórz sesję")} onOpen={() => links.open(slug)} />;
}

/** A text of a tool row, with the sessions named in it as links. */
export function SlugText({ text }: { text: string }) {
  return splitSlugs(text).map((part, i) => (part.slug ? <SessionLink key={i} slug={part.text} /> : part.text));
}
