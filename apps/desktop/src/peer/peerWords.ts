import type { PeerComputer } from "@desk2/protocol";
import { isMac } from "@/lib/platform";
import { faultOf } from "./peerApi";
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

export const noConsentsText = (name: string, tr: Tr) => fill(tr("Ten komputer nie ma prawa odpowiadać na prośby. Zmienisz to na {name}: „Zdalnie i telefon”, „Twoje komputery”."), { name });
export const noFilesText = (name: string, tr: Tr) => fill(tr("Ten komputer nie ma prawa wysyłać plików. Zmienisz to na {name}: „Zdalnie i telefon”, „Twoje komputery”."), { name });

/** What the core writes for itself, always in English. Whatever else it says is already in words for a person. */
const FOR_ITSELF = /^(?:not a (?:valid request|file from this phone)|not available|the file came in the wrong order)/;
/** Why the other computer did not do something, in the language of this window. `about`: which right it takes. */
export function faultText(e: unknown, name: string, tr: Tr, about?: "consents" | "files"): string {
  const { code, message } = faultOf(e);
  const say = (text: string) => fill(tr(text), { name });
  switch (code) {
    case "offline": return say("Brak połączenia z {name}.");
    case "locked": return say("Desk na {name} jest zablokowany");
    case "unauthorized": case "unknown": return say("{name} odłączył ten komputer");
    case "forbidden": return about === "consents" ? noConsentsText(name, tr) : about === "files" ? noFilesText(name, tr) : say("{name} nie pozwala na to z tego komputera.");
    case "busy": return say("{name} ma teraz za dużo pracy. Spróbuj za chwilę.");
    case "file": if (/os error/.test(message)) return say("Nie mogę odczytać tego pliku."); break;
    case "bad_request": case "too_large": case "internal": return say("Nie udało się tego zrobić na {name}.");
  }
  return !message || FOR_ITSELF.test(message) ? say("Nie udało się tego zrobić na {name}.") : message;
}

/** Polish has three forms: 1, 2–4, the rest. */
const form = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? few : many);
export const worksText = (n: number, tr: Tr) => fill(tr(form(n, "{n} pracuje", "{n} pracują", "{n} pracuje")), { n });
export const waitsText = (n: number, tr: Tr) => fill(tr(form(n, "{n} czeka", "{n} czekają", "{n} czeka")), { n });
export function backText({ minutes, finished, waiting }: NonNullable<PeerState["back"]>, tr: Tr): string {
  const done = finished ? fill(tr(form(finished, "Przez {m} min agenci skończyli {n} pracę.", "Przez {m} min agenci skończyli {n} prace.", "Przez {m} min agenci skończyli {n} prac.")), { m: minutes, n: finished }) : "";
  const waits = waiting ? fill(tr(form(waiting, "{n} prośba czeka na Ciebie.", "{n} prośby czekają na Ciebie.", "{n} próśb czeka na Ciebie.")), { n: waiting }) : "";
  return [tr("Znowu połączono."), done, waits].filter(Boolean).join(" ");
}
