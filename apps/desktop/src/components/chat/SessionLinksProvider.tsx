import { useMemo, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionInfo } from "@desk2/protocol";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { useClosedRecords } from "@/lib/closedProjects";
import { belongsToProject } from "@/lib/contextMenu";
import { sessionOverrides } from "@/lib/sessionOverrides";
import { pastTiles } from "@/lib/keptChats";
import { chatStart, closedHolders, sessionTarget, type ClosedHolder, type Holder } from "@/lib/sessionLinks";
import { tileChatId } from "@/lib/tileChat";
import { useOpenSession } from "@/routes/flow/flowData";
import { sessionTitle } from "@/routes/sessionsModel";
import { useChatsCore } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { useResumeSession } from "@/state/resume";
import { SessionButton, SessionLinksContext, type PastProps, type SessionLinks } from "./SessionLink";

/** The same list as "/resume": only a conversation that is there can be gone back to. */
function Past({ slug, conversation, title }: PastProps) {
  const tr = useTr();
  const toast = useToast();
  const resume = useResumeSession();
  const { data } = useQuery({ queryKey: ["session-history"], queryFn: () => api.sessionHistoryListing(false), staleTime: 30_000 });
  const past = data?.sessions.find((s) => s.id === conversation);
  if (!past) return slug;
  return (
    <SessionButton
      slug={slug}
      title={tr("{title} · zamknięta, otworzy się z historii").replace("{title}", title || past.title)}
      onOpen={() => void resume(past, "chat").catch((e) => toast(String(e)))}
    />
  );
}

/** What the links in a conversation know about the sessions of Desk. `own`: the tile of this chat, never a link in it. */
export function SessionLinksProvider({ own, children }: { own?: string | null; children: ReactNode }) {
  const tr = useTr();
  const qc = useQueryClient();
  const { store, kept } = useChatsCore();
  const { sessions, hiddenSessions, layout, agents } = useDesk();
  const records = useClosedRecords();
  const open = useOpenSession();
  const openRef = useRef(open);
  openRef.current = open;

  const links = useMemo<SessionLinks>(() => {
    const hiddenProjects = layout?.hiddenProjects ?? [];
    const hiddenProject = (path: string) => hiddenProjects.some((root) => belongsToProject(path, root));
    const visibleSlept = (layout?.slept ?? []).filter((s) => !hiddenProject(s.path));
    const shown = new Map<string, { info: SessionInfo; slept: boolean }>([
      ...visibleSlept.map((s) => [s.slug, { info: { ...s, account: s.account ?? undefined, born: s.born ?? undefined }, slept: true }] as const),
      ...[...(sessions ?? []), ...(hiddenSessions ?? [])].map((s) => [s.slug, { info: s, slept: false }] as const),
    ]);
    const holder = (s: SessionInfo, slept: boolean): Holder => {
      const chat = store.get(tileChatId(s.slug));
      const chatSince = chat?.chat.turns[0]?.at ?? (slept ? chatStart(kept.pack(s.slug)) : undefined);
      // A conversation gone back to from the history is older than the session that goes on with it.
      // A sleeping session from an older saved layout without `born` must not claim dated mentions blindly.
      const since = Math.min(s.born ?? (slept ? Number.POSITIVE_INFINITY : 0), chatSince ?? Number.POSITIVE_INFINITY);
      const title = sessionTitle(s, layout?.titles ?? {}, undefined, chat && sessionOverrides([chat], agents ?? []).get(s.slug), tr);
      return { since, title };
    };
    const past = pastTiles();
    // Read once for a slug: a kept chat can be large. A new list of sessions reads again.
    const found = new Map<string, ClosedHolder[]>();
    const closed = (slug: string, live: boolean) => {
      const key = `${live} ${slug}`;
      let holders = found.get(key);
      if (!holders) found.set(key, (holders = closedHolders(slug, records, live ? null : kept.pack(slug), past)));
      return holders;
    };
    return {
      find: (slug, at) => {
        if (slug === own) return null;
        const live = shown.get(slug);
        // It runs or sleeps, but its project is off the list: there is no place to show it in.
        if (!live && (qc.getQueryData<SessionInfo[]>(["sessions"])?.some((s) => s.slug === slug) || layout?.slept?.some((s) => s.slug === slug))) return null;
        const now = live ? holder(live.info, live.slept) : null;
        if (now && now.since <= at) return sessionTarget(at, now, []);
        return sessionTarget(at, now, closed(slug, !!live));
      },
      open: (slug) => void openRef.current(slug).catch((e) => console.error("open session", slug, e)),
      Past,
    };
  }, [own, sessions, hiddenSessions, layout?.slept, layout?.hiddenProjects, layout?.titles, agents, records, store, kept, qc, tr]);

  return <SessionLinksContext.Provider value={links}>{children}</SessionLinksContext.Provider>;
}
