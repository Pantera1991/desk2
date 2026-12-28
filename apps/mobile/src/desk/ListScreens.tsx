import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { plainLine, splitRun, type PhoneBot, type PhoneBots, type PhoneUsage } from '@desk2/protocol';
import { BotFace } from './BotFace';
import { deciding } from './chatLogic';
import type { News } from './inboxLogic';
import { ago, agentName, lasted } from './logic';
import { RunSign } from './RunCard';
import { Button, C, Empty, Group, Icon, IconButton, ICON, Mark, MEDIUM, NewsDot, Page, Row, Scroll, STRONG, T, themed, Top } from './ui';
import type { Words } from './words';

export type Tab = 'start' | 'sessions' | 'talks' | 'mockups' | 'more';

/** The left bar of the computer, laid at the bottom. */
export function Tabs({ w, tab, waiting, toReview, onOpen }: { w: Words; tab: Tab | null; waiting: number; toReview: number; onOpen: (tab: Tab) => void }) {
  const insets = useSafeAreaInsets();
  const all: [Tab, string, string][] = [
    ['start', w.tabStart, ICON.home], ['sessions', w.tabSessions, ICON.sessions], ['talks', w.talks, ICON.chat], ['mockups', w.tabMockups, ICON.mockups], ['more', w.tabMore, ICON.grid],
  ];
  return (
    <View accessibilityRole="tablist" accessibilityLabel={w.mainScreens} style={[s.tabs, { paddingBottom: insets.bottom, paddingLeft: 4 + insets.left, paddingRight: 4 + insets.right }]}>
      {all.map(([id, name, icon]) => {
        const on = id === tab;
        const count = id === 'start' ? waiting : id === 'mockups' ? toReview : 0;
        const say = id === 'start' ? w.waitCount(count) : w.toReview(count);
        return (
          <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={count ? `${name}, ${say}` : name} onPress={() => onOpen(id)} style={s.tab}>
            {on ? <View style={s.line} /> : null}
            <View style={[s.tabIcon, on && { backgroundColor: C.raised, borderColor: C.edge }]}>
              <Icon d={icon} color={on ? C.text : C.muted} />
              {count ? <View style={[s.count, { backgroundColor: id === 'start' ? C.waiting : C.muted }]}><T color={C.bg} maxFontSizeMultiplier={1.1} style={{ fontSize: 11, lineHeight: 14, ...STRONG }}>{count > 99 ? '99+' : String(count)}</T></View> : null}
            </View>
            <T one color={on ? C.text : C.muted} maxFontSizeMultiplier={1.2} style={{ fontSize: 11.5, lineHeight: 14, ...MEDIUM }}>{name}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

export const botWorks = (bot: PhoneBot) => bot.state === 'working' || bot.last?.status === 'running';

export function botLine(bot: PhoneBot, w: Words): string {
  if (bot.state === 'waiting') return w.isWaiting;
  if (bot.state === 'working') return w.botRunning;
  if (bot.paused) return w.paused;
  if (!bot.last) return bot.schedule || w.botNever;
  if (bot.last.status === 'running') return w.botRunning;
  if (bot.last.title) return [bot.last.title, bot.last.lead].filter(Boolean).join(' · ');
  const plain = bot.last.status === 'failed' ? w.botFailed : bot.last.status === 'skipped' ? w.botSkipped : w.isReady;
  // An older Desk sends the answer with the header that it keeps for itself.
  return plainLine(splitRun(bot.last.summary, bot.last.status).answer) || plain;
}

/** The last run, when the row is about it: what it amounts to and when, then what it says first. */
function reportOf(bot: PhoneBot) {
  return bot.state !== 'waiting' && bot.state !== 'working' && !bot.paused && bot.last?.status !== 'running' && bot.last?.title ? bot.last : null;
}

function ReportNote({ last, when }: { last: NonNullable<PhoneBot['last']>; when: string }) {
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {last.state ? <RunSign state={last.state} size={16} /> : null}
        <T look="sm" one color={last.status === 'failed' ? C.minus : C.text} style={{ flexShrink: 1 }}>{`${last.title} · ${when}`}</T>
      </View>
      {last.lead ? <T look="sm" one muted>{last.lead}</T> : null}
    </View>
  );
}

export function BotsScreen({ w, locale, now, data, news, banner, online, message, busy, onOpen, onTeam, onDot, onNew, onRun, onMenu, onBack }: {
  w: Words; locale: string; now: number; data: PhoneBots | null; news?: News; banner: ReactNode; online: boolean; message: string | null; busy: boolean;
  onOpen: (bot: PhoneBot) => void; onTeam: () => void; onDot: () => void; onNew: () => void; onRun: (bot: PhoneBot) => void; onMenu: (bot: PhoneBot) => void; onBack: () => void;
}) {
  const bots = data?.bots ?? [];
  // An older Desk only lists and runs them.
  const writes = !!data && data.dot !== undefined;
  const add = () => <Button kind="main" d={ICON.plus} label={w.newBot} disabled={!online} onPress={onNew} />;
  return (
    <Page>
      <Scroll middle={!bots.length && !data?.dot}>
        {banner}
        <Top title={w.tabBots} count={data ? bots.length : undefined} onBack={onBack} backLabel={w.back}>
          {writes ? <IconButton d={ICON.plus} label={w.newBot} disabled={!online} onPress={onNew} /> : null}
        </Top>
        {data?.dot || (writes && bots.length) ? (
          <Group>
            {writes && bots.length ? <Row d={ICON.team} title={w.team} note={w.teamNote(bots.length)} onPress={onTeam} /> : null}
            {data?.dot ? <Row left={<Mark agent="dot" />} title={data.dot.name} note={data.dot.connected ? 'ChatGPT' : w.dotOff} onPress={data.dot.connected ? onDot : undefined} /> : null}
          </Group>
        ) : null}
        {bots.length ? (
          <Group>
            {bots.map((bot) => {
              const unread = news?.has(`bot:${bot.id}`) ? news : undefined;
              const muted = news?.muted(`bot:${bot.id}`) ? news.words.mutedBot : '';
              const report = reportOf(bot);
              const when = report ? ago(report.started, now, w, locale) : '';
              const said = report ? [report.title, when, report.lead] : [botLine(bot, w)];
              return (
                <View key={bot.id} style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 4 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {unread ? <NewsDot /> : null}
                    <Row
                      bold={!!unread} after={muted || undefined}
                      label={unread || report ? [bot.name, unread?.words.news, muted, ...said].filter(Boolean).join(', ') : undefined}
                      tight right={null} left={<BotFace bot={bot} row busy={botWorks(bot)} dot={bot.paused ? C.subtle : bot.state === 'waiting' ? C.waiting : C.done} />} title={bot.name}
                      note={report ? <ReportNote last={report} when={when} /> : botLine(bot, w)}
                      noteColor={bot.state === 'waiting' ? C.waiting : !bot.paused && bot.last?.status === 'failed' ? C.minus : undefined} onPress={() => onOpen(bot)}
                    />
                  </View>
                  <IconButton d={ICON.play} label={`${w.runNow}: ${bot.name}`} disabled={!online || busy || bot.last?.status === 'running'} onPress={() => onRun(bot)} />
                  {writes ? <IconButton d={ICON.more} label={w.moreFor(bot.name)} onPress={() => onMenu(bot)} /> : null}
                </View>
              );
            })}
          </Group>
        ) : message || !data ? <Empty text={message ?? w.loading} /> : <Empty d={ICON.bot} title={w.noBotsTitle} text={w.noBots}>{writes ? add() : null}</Empty>}
      </Scroll>
    </Page>
  );
}

const DAY = 86_400_000;

/** In how long, and from a day on: when. */
export function renewed(then: number, now: number, w: Words, locale: string): string {
  if (then <= now) return '';
  if (then - now < DAY) return w.resetsIn(lasted(Math.max(60_000, Math.ceil((then - now) / 60_000) * 60_000), w));
  return w.resets(new Date(then).toLocaleString(locale === 'en' ? 'en-GB' : 'pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
}

/** From this age on an account says when its numbers are from, as on the computer. */
const OLD_MS = 15 * 60_000;

/** "14:05" today, else "23 gru, 14:05". */
function readAt(then: number, now: number, locale: string): string {
  const at = new Date(then);
  const tag = locale === 'en' ? 'en-GB' : 'pl-PL';
  const time = at.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now).toDateString() ? time : `${at.toLocaleDateString(tag, { day: 'numeric', month: 'short' })}, ${time}`;
}

/** Countdown matching Desk 1 (`src/usage.ts` `resetsIn`): "30 min", "2 h 0 min", "4 d 4 h". */
function resetCountdown(then: number, now: number): string {
  const min = Math.max(0, Math.round((then - now) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** Per-window reset line matching Desk 1: "reset 14:00 · za 2 h 0 min", "resets Mon 16:00 · in 4 d 4 h", or unknown / ended. */
export function windowResetLine(resetsAtSec: number, now: number, w: Words, locale: string): string {
  if (!resetsAtSec || resetsAtSec <= 0) return w.resetUnknown;
  const then = resetsAtSec * 1000;
  if (then <= now) return w.windowEnded;
  const at = new Date(then);
  const tag = locale === 'en' ? 'en-GB' : 'pl-PL';
  const hm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const when = at.toDateString() === new Date(now).toDateString()
    ? hm
    : `${at.toLocaleDateString(tag, { weekday: 'short' })} ${hm}`;
  return w.resetAt(when, resetCountdown(then, now));
}

const isGeminiCli = (a: PhoneUsage) => a.agent === 'gemini' && !a.api;

/**
 * How much of each account is used. `short`: for the first screen, the accounts with a reading and one limit of each.
 * `lost`: the computer does not answer now, so every reading says when it was made.
 */
export function Limits({ w, now, accounts, short, lost, locale = 'pl' }: { w: Words; now: number; accounts: PhoneUsage[]; short?: boolean; lost?: boolean; locale?: string }) {
  const visible = accounts.filter((a) => !isGeminiCli(a));
  const shown = short ? visible.filter((a) => a.windows.length) : visible;
  return (
    <>
      {shown.map((a, i) => {
        const same = visible.filter((b) => b.agent === a.agent);
        const name = same.length > 1 ? `${agentName(a.agent, w)} · ${a.name || w.account}` : agentName(a.agent, w);
        const all = short ? deciding(a.windows).slice(0, 1) : a.all ?? a.windows;
        const why = short ? '' : a.api ? w.apiNoLimit : w.usageProblems[a.problem ?? ''] ?? '';
        const from = all.length && a.checkedAt && (lost || now - a.checkedAt * 1000 > OLD_MS) ? w.asOf(readAt(a.checkedAt * 1000, now, locale)) : '';
        const note = [why, from].filter(Boolean).join(' ');
        return (
          <View key={`${a.agent}:${a.account}`} style={[s.limit, i > 0 && { borderTopWidth: 1, borderTopColor: C.line }]}>
            <Mark agent={a.agent} />
            <View style={{ flex: 1, minWidth: 0, gap: short ? 0 : 8 }}>
              {short && all.length ? null : <T one style={{ lineHeight: 20, ...MEDIUM }}>{name}</T>}
              {all.map((v) => {
                const expired = v.resetsAt > 0 && v.resetsAt * 1000 <= now;
                const used = expired ? 0 : Math.min(100, Math.max(0, Math.round(v.usedPercent)));
                const value = expired ? '—' : `${used}%`;
                const group = v.group === 'Claude and GPT' ? w.claudeGpt : v.group;
                const label = [group, v.label === '5h' ? w.hours5 : v.label === '7d' ? w.week : v.label].filter(Boolean).join(' · ');
                const resetLine = windowResetLine(v.resetsAt, now, w, locale);
                const shortSub = [label, resetLine].filter(Boolean).join(' · ');
                return (
                  <View key={`${v.group ?? ''}:${v.label}`} accessible accessibilityLabel={[short ? name : '', label, value, resetLine].filter(Boolean).join(', ')}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
                      {short ? <T one style={{ flexShrink: 1, lineHeight: 20, ...MEDIUM }}>{name}</T> : <T look="sm" muted style={{ flexShrink: 1 }}>{label}</T>}
                      <T mono look="sm" style={{ lineHeight: 20, ...MEDIUM }}>{value}</T>
                    </View>
                    <View style={s.track}><View style={{ height: 4, borderRadius: 2, width: `${used}%`, backgroundColor: used > 70 ? C.waiting : C.muted }} /></View>
                    <T look="sm" muted>{short ? shortSub : resetLine}</T>
                  </View>
                );
              })}
              {note || !all.length ? <T look="sm" muted>{note || w.noReading}</T> : null}
            </View>
          </View>
        );
      })}
    </>
  );
}

export function UsageScreen({ w, locale, now, accounts, banner, message, onBack }: { w: Words; locale: string; now: number; accounts: PhoneUsage[] | null; banner: ReactNode; message: string | null; onBack: () => void }) {
  const visible = accounts ? accounts.filter((a) => !isGeminiCli(a)) : null;
  const some = !!visible?.length;
  return (
    <Page>
      <Scroll middle={!some}>
        {banner}
        <Top title={w.tabUsage} onBack={onBack} backLabel={w.back} />
        {/* Old numbers stay, with what keeps newer ones away. The banner of a computer that is off says it already. */}
        {some && message && !banner ? <T look="sm" muted style={{ marginBottom: 10 }}>{message}</T> : null}
        {some ? <Group><Limits w={w} now={now} locale={locale} lost={!!message || !!banner} accounts={visible!} /></Group> : accounts && !message ? <Empty d={ICON.user} title={w.noAccountsTitle} text={w.noUsage} /> : <Empty text={message ?? w.loading} />}
      </Scroll>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  tabs: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: C.line, backgroundColor: C.bg },
  tab: { flex: 1, height: 57, alignItems: 'center', justifyContent: 'center', gap: 3 },
  line: { position: 'absolute', top: -1, width: 26, height: 2, borderRadius: 2, backgroundColor: C.text },
  tabIcon: { width: 52, height: 28, borderRadius: 9, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  count: { position: 'absolute', top: -4, right: 3, minWidth: 17, height: 17, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  limit: { flexDirection: 'row', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  track: { height: 4, borderRadius: 2, marginTop: 6, marginBottom: 5, backgroundColor: C.track, overflow: 'hidden' },
}));
