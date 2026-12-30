import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Notice, PeerComputer, RemoteDevice } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isOn } from "@/lib/notices";
import { SHOW_LOOSE } from "@/lib/keptChats";
import { OPEN_PEER } from "@/phone/useOwnerEvents";
import { useDesk } from "@/state/deskContext";
import { peersApi, peerTransport, type PeerTransport } from "./peerApi";
import { lookers } from "./lookers";
import { fixtureDevices, fixturePeers } from "./peerFixture";
import { PeerLink, type PeerState } from "./peerLink";
import { isTalk } from "./peerThreads";
import { peerChatId, PeerWatch, peerRows, readPeerChat, type PeerNews } from "./peerWatch";

export type PairStep = "code" | null;
export interface Peers {
  computers: PeerComputer[];
  /** The computer whose work is on the screen; null: this one. */
  on: PeerComputer | null;
  link: PeerLink | null;
  /** `slug`: the session or the conversation to show there. */
  choose: (id: string | null, slug?: string) => void;
  /** Asked for from a notice, until the screen has shown it. */
  wanted: React.MutableRefObject<string | null>;
  forget: (id: string) => Promise<void>;
  refresh: () => Promise<unknown>;
  pairing: boolean;
  setPairing: (open: boolean) => void;
  news: ReadonlyMap<string, PeerNews>;
  notices: Notice[];
  /** Cards of the other computers that were put away here. */
  putAway: (ids: readonly string[]) => void;
  answerNotice: (n: Notice, how: { allow: boolean } | { text: string }) => Promise<void>;
  seenNotice: (chat: string) => void;
}

const NOBODY: PeerComputer[] = [];
const NONE: Peers = {
  computers: [], on: null, link: null, choose: () => {}, wanted: { current: null }, forget: async () => {}, refresh: async () => {}, pairing: false, setPairing: () => {},
  news: new Map(), notices: [], putAway: () => {}, answerNotice: async () => {}, seenNotice: () => {},
};
const Context = createContext<Peers | null>(null);
/** Outside the main window there are no other computers. */
export const usePeers = (): Peers => useContext(Context) ?? NONE;

const NO_STATE: PeerState = { link: "connecting", about: null, route: null, slow: false, lostAt: null, back: null, board: null, talks: null, outgoing: [], watched: [] };
const quiet = () => () => {};
export function usePeerState(link: PeerLink | null): PeerState {
  return useSyncExternalStore(link?.subscribe ?? quiet, link?.getSnapshot ?? (() => NO_STATE));
}

const CHOSEN = "desk2.peer-on";
const storage = () => { try { return localStorage; } catch { return null; } };
const QUERY = ["peers"];
const isMain = () => isTauriRuntime() && getCurrentWebview().label === "main";

/** Everything paired with this computer. The core tells of every change, so nothing asks again and again. */
export function useDevicesHere(): RemoteDevice[] {
  const { data } = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, enabled: isTauriRuntime(), staleTime: 60_000 });
  return data ?? (isTauriRuntime() ? NO_DEVICES : fixtureDevices());
}
const NO_DEVICES: RemoteDevice[] = [];

/** Keeps that list also while no screen shows it: `phone/peerHost.ts` tells a computer from it what it may do. */
function KeepDevices() {
  const qc = useQueryClient();
  useDevicesHere();
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const off = listen<RemoteDevice[]>("remote://status", (e) => qc.setQueryData(["remote-devices"], e.payload));
    const acted = listen<{ node: string; busy: boolean }>("remote://acted", (e) => lookers.acted(e.payload.node, e.payload.busy), { target: "main" });
    for (const one of [off, acted]) one.catch(() => {});
    return () => { for (const one of [off, acted]) void one.then((fn) => fn()).catch(() => {}); };
  }, [qc]);
  return null;
}

export function PeersProvider({ children }: { children: ReactNode }) {
  const { locked, layout } = useDesk();
  const qc = useQueryClient();
  const [sample] = useState(() => (isTauriRuntime() ? null : fixturePeers()));
  const transport: PeerTransport = sample?.transport ?? peerTransport;
  const { data } = useQuery({ queryKey: QUERY, queryFn: peersApi.list, enabled: isMain(), staleTime: Infinity });
  const computers = data ?? sample?.computers ?? NOBODY;
  const [chosen, setChosen] = useState<string | null>(() => sample?.on ?? (isMain() ? storage()?.getItem(CHOSEN) ?? null : null));
  const [pairing, setPairing] = useState(false);
  const wanted = useRef<string | null>(null);
  const on = computers.find((c) => c.id === chosen) ?? null;

  const id = on?.id ?? null;
  const link = useMemo(() => (id ? new PeerLink(id, transport, isTauriRuntime() ? storage() : null) : null), [id, transport]);
  // Nothing is asked of the chosen computer while the lock covers its work or nobody sees the window.
  const [seen, setSeen] = useState(() => !document.hidden);
  useEffect(() => {
    const look = () => setSeen(!document.hidden);
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  useEffect(() => {
    if (!link || locked || !seen) return;
    link.start();
    return () => link.stop();
  }, [link, locked, seen]);

  const watch = useMemo(() => new PeerWatch(transport), [transport]);
  const ids = locked ? "" : computers.map((c) => c.id).join("\n");
  useEffect(() => { watch.follow(ids ? ids.split("\n") : []); }, [watch, ids]);
  useEffect(() => () => watch.follow([]), [watch]);
  const news = useSyncExternalStore(watch.subscribe, watch.getSnapshot);

  const [put, setPut] = useState<ReadonlySet<string>>(new Set());
  const putAway = useCallback((away: readonly string[]) => setPut((old) => new Set([...old, ...away])), []);
  const names = useMemo(() => new Map(computers.map((c) => [c.id, c.name])), [computers]);
  // What is on the screen asks there; a card of it would only stand in the way.
  const { watched, about, link: stands } = usePeerState(link);
  const notices = useMemo(() => {
    const open = new Set(watched.map((slug) => peerChatId(id ?? "", slug)));
    return peerRows(names, news, put).map((n) => (open.has(n.chat) ? { ...n, card: false } : n));
  }, [names, news, put, watched, id]);
  // What waits there is also told by the system, once, when nobody looks at Desk.
  const told = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!isMain()) return;
    const waits = notices.filter((n) => n.part === "waiting" && n.fresh);
    const before = told.current;
    told.current = new Set([...(before ?? []), ...waits.map((n) => n.id)]);
    if (!before || document.hasFocus()) return;
    for (const n of waits) if (!before.has(n.id) && layout && isOn(layout, "mac", n.kind)) void invoke("peers_tell", { chat: n.chat, title: n.name, place: n.computer ?? "", body: n.text }).catch(() => {});
  }, [notices, layout]);

  const choose = useCallback((next: string | null, slug?: string) => {
    if (slug) wanted.current = slug;
    setChosen(next);
    if (isTauriRuntime()) {
      if (next) storage()?.setItem(CHOSEN, next);
      else storage()?.removeItem(CHOSEN);
    }
    if (next) watch.nudge(next);
  }, [watch]);
  // A click on a card or on a notification of the system.
  useEffect(() => {
    const open = (e: Event) => {
      const at = readPeerChat((e as CustomEvent<string>).detail);
      if (!at) return;
      choose(at.computer, at.slug);
      window.location.hash = isTalk(at.slug) ? "#/rozmowa" : "#/sessions";
    };
    window.addEventListener(OPEN_PEER, open);
    return () => window.removeEventListener(OPEN_PEER, open);
  }, [choose]);
  // A conversation of this computer was asked for, by a notice or by what has just made it: Rozmowy turn back to it.
  useEffect(() => {
    const here = () => choose(null);
    window.addEventListener(SHOW_LOOSE, here);
    return () => window.removeEventListener(SHOW_LOOSE, here);
  }, [choose]);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: QUERY }), [qc]);
  const forget = useCallback(async (gone: string) => {
    if (isTauriRuntime()) await peersApi.forget(gone);
    setChosen((now) => (now === gone ? null : now));
    if (storage()?.getItem(CHOSEN) === gone) storage()?.removeItem(CHOSEN);
    await refresh();
  }, [refresh]);

  const answerNotice = useCallback(async (n: Notice, how: { allow: boolean } | { text: string }) => {
    const at = readPeerChat(n.chat);
    if (!at) return;
    await transport.ask(at.computer, { kind: "noticeAnswer", id: n.id.slice(`peer:${at.computer}:`.length), ...how });
  }, [transport]);
  const seenNotice = useCallback((chat: string) => {
    const at = readPeerChat(chat);
    if (at) void transport.ask(at.computer, { kind: "noticeSeen", chat: at.slug }).catch(() => {});
  }, [transport]);

  // How it stands there may have changed its name or version.
  useEffect(() => { if ((about || stands === "old") && isTauriRuntime()) void refresh(); }, [about, stands, refresh]);

  const value = useMemo<Peers>(() => ({ computers, on, link, choose, wanted, forget, refresh, pairing, setPairing, news, notices, putAway, answerNotice, seenNotice }),
    [computers, on, link, choose, forget, refresh, pairing, news, notices, putAway, answerNotice, seenNotice]);
  return <Context.Provider value={value}><KeepDevices />{children}</Context.Provider>;
}
