import { invoke } from "@tauri-apps/api/core";
import type { PeerAsk, PeerComputer, PeerFault, PeerInfo, PeerLinkAsk, PeerRights, PeerRoute, PhoneRights } from "@desk2/protocol";

export interface PeerAbout { name: string; os: PeerComputer["os"]; locked: boolean; version: string; peer: PeerInfo; rights: PhoneRights; route: PeerRoute | null }
export interface PeerShown { id: string; name: string; os: PeerComputer["os"]; signs: string }

/** The core does the connecting (`src-tauri/src/peer/client.rs`). A test puts another Desk in its place. */
export interface PeerTransport {
  look(id: string): Promise<PeerAbout>;
  ask(id: string, ask: PeerAsk): Promise<{ data: unknown; route: PeerRoute | null }>;
  /** Sends a file of this computer and answers its place there. */
  sendFile(id: string, path: string): Promise<string>;
  /** Tells whether Desk itself saw the press. */
  hold(id: string, request: string, question: string, option: string): Promise<boolean>;
}

export const peerTransport: PeerTransport = {
  look: (id) => invoke("peers_look", { id }),
  ask: (id, ask) => invoke("peers_ask", { id, ask }),
  sendFile: (id, path) => invoke("peers_send_file", { id, path }),
  hold: (id, request, question, option) => invoke("peers_hold", { id, request, question, option }),
};

export const peersApi = {
  list: () => invoke<PeerComputer[]>("peers_list"),
  pair: (code: string) => invoke<PeerShown>("peers_pair", { code }),
  pairWait: () => invoke<"waiting" | "allowed" | "refused" | "sealed">("peers_pair_wait"),
  pairStop: () => invoke<void>("peers_pair_stop"),
  forget: (id: string) => invoke<void>("peers_forget", { id }),
  /** The side with the agents: the code, the question and its answer. No rights: no. */
  code: () => invoke<{ payload: string; expiresAt: number }>("remote_pairing", { kind: "computer" }),
  asked: () => invoke<PeerLinkAsk | null>("remote_link"),
  answer: (id: string, rights: PeerRights | null) =>
    invoke<boolean>("remote_link_answer", { id, rights: rights && { screen: false, power: false, unlock: false, ...rights } }),
};

/** Everything that fails here is a `PeerFault`; anything else is a fault of the page. */
export function faultOf(e: unknown): PeerFault {
  if (e && typeof e === "object" && "code" in e && "message" in e) return e as PeerFault;
  return { code: "action", message: e instanceof Error ? e.message : String(e) };
}

/** 32 hexadecimal digits, as the other side wants them. */
export const newKey = () => crypto.randomUUID().replaceAll("-", "");
