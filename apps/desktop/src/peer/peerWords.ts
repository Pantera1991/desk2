import type { PeerComputer } from "@desk2/protocol";
import { isMac } from "@/lib/platform";
import type { PeerState } from "./peerLink";

type Tr = (text: string) => string;
export const fill = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all));

/** This side may be Windows or Linux too. */
export const backHere = (tr: Tr) => (isMac() ? tr("Wróć na tego Maca") : tr("Wróć na ten komputer"));
export const HERE = () => (isMac() ? "Ten Mac" : "Ten komputer");
export const OS_NAMES: Record<PeerComputer["os"], string> = { macos: "macOS", windows: "Windows", linux: "Linux" };
export const ROUTES: Record<"lan" | "direct" | "relay", string> = { lan: "sieć domowa", direct: "przez internet", relay: "przez przekaźnik" };

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
export function whenText(ms: number, tr: Tr, lang: string, now = Date.now()): string {
  const [at, today] = [new Date(ms), new Date(now)];
  const yesterday = new Date(now - 24 * 3600_000);
  const day = sameDay(at, today) ? "" : sameDay(at, yesterday) ? tr("wczoraj") : at.toLocaleDateString(lang === "en" ? "en-GB" : "pl-PL", { day: "numeric", month: "long" });
  return day ? fill(tr("{day} o {time}"), { day, time: hhmm(ms) }) : hhmm(ms);
}
export const seconds = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toLocaleString([], { maximumFractionDigits: 1 })} s` : `${ms} ms`);

/** Polish has three forms: 1, 2–4, the rest. */
const form = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? few : many);
export const worksText = (n: number, tr: Tr) => fill(tr(form(n, "{n} pracuje", "{n} pracują", "{n} pracuje")), { n });
export const waitsText = (n: number, tr: Tr) => fill(tr(form(n, "{n} czeka", "{n} czekają", "{n} czeka")), { n });
export function backText({ minutes, finished, waiting }: NonNullable<PeerState["back"]>, tr: Tr): string {
  const done = finished ? fill(tr(form(finished, "Przez {m} min agenci skończyli {n} pracę.", "Przez {m} min agenci skończyli {n} prace.", "Przez {m} min agenci skończyli {n} prac.")), { m: minutes, n: finished }) : "";
  const waits = waiting ? fill(tr(form(waiting, "{n} prośba czeka na Ciebie.", "{n} prośby czekają na Ciebie.", "{n} próśb czeka na Ciebie.")), { n: waiting }) : "";
  return [tr("Znowu połączono."), done, waits].filter(Boolean).join(" ");
}
