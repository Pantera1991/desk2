import type { Lang } from "@/i18n";
import { compareSemver } from "./changelog";
import { SCREEN_ROUTE, type Screen } from "./nav";
import { linkedTab, type OptionTab } from "./optionTabs";

/** What people read about a version, from `src/whats-new/<version>.json`. How to write one: docs/RELEASE.md. */
export interface NewsText { title: string; text: string; limit?: string }
export interface NewsItem extends Record<Lang, NewsText> {
  /** A screen, a section of Opcje or "shield"; without it the icon of `show`. */
  icon?: string;
  /** Where „Pokaż” leads: a screen, or `opcje/<section>`. */
  show?: string;
}
export interface VersionNotes { top: NewsItem[]; faster?: NewsItem[]; phone?: NewsItem[]; fixes?: Record<Lang, string>[] }

/** A news item with the version it came in. */
export type Dated<T> = { version: string; item: T };

const FILES = import.meta.glob<VersionNotes>("../whats-new/*.json", { import: "default" });
const fileOf = (version: string) => `../whats-new/${version}.json`;

/** Versions that have a description, the newest first. */
export const DESCRIBED: readonly string[] = Object.keys(FILES).map((f) => f.slice(fileOf("").indexOf(".json"), -".json".length)).sort((a, b) => compareSemver(b, a));

export const loadNotes = (version: string): Promise<VersionNotes> => FILES[fileOf(version)]();

/** The version whose news this Desk can show; the preview in a browser has no version of its own. */
export const shownVersion = (version: string, preview: boolean, described = DESCRIBED) => (preview ? described[0] ?? version : version);

/** Described versions that came after the last read one. Whoever never read any gets only the newest. */
export function unseenVersions(current: string, lastSeen: string, described = DESCRIBED): string[] {
  const here = described.filter((v) => compareSemver(v, current) <= 0);
  return lastSeen ? here.filter((v) => compareSemver(v, lastSeen) > 0) : here.slice(0, 1);
}

/** One item from each version in turn, starting with the newest, so no version is left out of the short list. */
export function mixTops(notes: Dated<VersionNotes>[]): Dated<NewsItem>[] {
  const longest = Math.max(0, ...notes.map((n) => n.item.top.length));
  return Array.from({ length: longest }, (_, i) => notes.flatMap(({ version, item }) => (item.top[i] ? [{ version, item: item.top[i] }] : []))).flat();
}

/** Where „Pokaż” leads, or null when there is no such screen or section. */
export function newsTarget(show: string | undefined): { screen: Screen; tab?: OptionTab } | null {
  if (!show) return null;
  const [screen, section] = show.split("/");
  if (!Object.hasOwn(SCREEN_ROUTE, screen)) return null;
  if (section === undefined) return { screen: screen as Screen };
  const tab = screen === "opcje" ? linkedTab({ tab: section }) : undefined;
  return tab ? { screen: "opcje", tab } : null;
}

/** „26 grudnia”; a day of another year has its year. */
export function newsDate(date: string | null, lang: Lang, long = false, now = new Date()): string {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime())) return date ?? "";
  const thisYear = day.getUTCFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(lang, {
    timeZone: "UTC", day: "numeric", month: long || thisYear ? "long" : "short", ...((long || !thisYear) && { year: "numeric" }),
  }).format(day);
}
