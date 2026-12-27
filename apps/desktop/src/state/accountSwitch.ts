import type { Account, Layout, SessionInfo } from "@desk2/protocol";
import { legacySessionKey, storedSessionKey } from "./sessionParity";

interface SwitchHost {
  list: () => Promise<SessionInfo[]>;
  /** Extra instance numbers already taken (e.g. sleeping or in-flight tiles) for `(session.path, "claude")`. */
  takenInstances?: () => readonly number[];
  kill: (slug: string) => Promise<void>;
  prepare: (path: string, fromAccount: string, toAccount: string, resume?: string) => Promise<string | null>;
  /** Resume only the conversation prepared for this switch. */
  open: (session: SessionInfo, resume?: string) => Promise<string>;
  save: (previous: SessionInfo, next: SessionInfo) => Promise<void>;
}

const accountOf = (s: Pick<SessionInfo, "account">) => s.account || "claude-default";

/** Called only after the account picker and a separate explicit confirmation. */
export async function switchClaudeAccount(
  session: SessionInfo, account: string, accounts: readonly Account[], confirmed: boolean,
  resume: string | undefined, host: SwitchHost,
): Promise<string | null> {
  if (!confirmed) return null;
  if (session.agent !== "claude") throw new Error("Konto można zmienić tylko w sesji Claude.");
  if (!accounts.some((a) => a.agent === "claude" && a.id === account)) throw new Error("Wybrane konto Claude nie jest już dostępne.");
  if (account === accountOf(session)) return null;
  if (resume !== undefined && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(resume)) {
    throw new Error("Nieprawidłowy identyfikator rozmowy. Sesja nie została zakończona.");
  }
  const occupies = (live: readonly SessionInfo[], instance: number) =>
    live.some((s) => s.slug !== session.slug && s.path === session.path && s.agent === "claude" && s.instance === instance && accountOf(s) === account);
  const firstFreeInstance = (live: readonly SessionInfo[]) => {
    const used = new Set<number>([
      ...live.filter((s) => s.slug !== session.slug && s.path === session.path && s.agent === "claude").map((s) => s.instance),
      ...(host.takenInstances?.() ?? []),
    ]);
    let n = 0;
    while (used.has(n)) n++;
    return n;
  };
  const checkCurrent = (live: readonly SessionInfo[]) => {
    const current = live.find((s) => s.slug === session.slug);
    if (!current || current.path !== session.path || current.agent !== session.agent || current.instance !== session.instance || current.account !== session.account) {
      throw new Error("Ta sesja zmieniła się lub została zakończona. Otwórz ponownie wybór konta.");
    }
  };
  const initialLive = await host.list();
  checkCurrent(initialLive);
  const targetInstance = occupies(initialLive, session.instance) ? firstFreeInstance(initialLive) : session.instance;
  const next = { ...session, account, instance: targetInstance };
  const prepared = (await host.prepare(session.path, accountOf(session), account, resume)) ?? undefined;
  if (resume !== undefined && prepared !== resume) {
    throw new Error("Nie udało się potwierdzić zapisanej rozmowy. Sesja nie została zakończona.");
  }
  // The snapshot can take time; the tile and target must still match.
  const latestLive = await host.list();
  checkCurrent(latestLive);
  if (occupies(latestLive, next.instance)) {
    throw new Error("Ta sesja działa już na wybranym koncie. Wybierz jej kafelek.");
  }
  await host.kill(session.slug);
  let slug: string;
  try {
    slug = await host.open(next, prepared);
  } catch (error) {
    // Recover the original tile, never a different account or another tile.
    try { await host.open(session, prepared); }
    catch (recovery) { throw new Error(`Nie udało się przełączyć konta: ${String(error)}. Nie udało się też przywrócić sesji: ${String(recovery)}`); }
    throw error;
  }
  await host.save(session, { ...next, slug });
  return slug;
}

/** Move only the replaced identity; retain its lane, tab, title and proportions. `project`: its new sessions start at this account too. */
export function switchedTileLayout(layout: Layout, previous: SessionInfo, next: SessionInfo, project = true): Partial<Layout> {
  const oldKey = storedSessionKey(previous);
  const classicKey = legacySessionKey(previous);
  const key = storedSessionKey(next);
  const nextClassicKey = legacySessionKey(next);
  const movedInstance = previous.instance !== next.instance;
  const replace = (value: string) =>
    value === previous.slug ? next.slug
      : value === oldKey || (!movedInstance && value === classicKey) ? key
        : value;
  const byKey = <T>(map: Record<string, T> | undefined): Record<string, T> => Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [replace(k), v]));
  return {
    lanes: layout.lanes.map((lane) => lane.map(replace)),
    autostart: layout.autostart.map(replace),
    sizes: byKey(layout.sizes),
    titles: byKey(layout.titles),
    cards: byKey(layout.cards),
    tabs: Object.fromEntries(Object.entries(layout.tabs ?? {}).map(([k, v]) => [k, replace(v)])),
    ...(layout.sessionOrder && { sessionOrder: layout.sessionOrder.map(replace) }),
    minimized: (layout.minimized ?? []).map(replace),
    hiddenSessionSlugs: (layout.hiddenSessionSlugs ?? []).filter((slug) => slug !== previous.slug && slug !== next.slug),
    tileAccounts: { ...layout.tileAccounts, [nextClassicKey]: next.account! },
    ...(project && { projectAccounts: { ...layout.projectAccounts, [next.path]: next.account! } }),
  };
}
