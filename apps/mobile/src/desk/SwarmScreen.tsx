import {
  changeOf, clockAt, foundText, ownAnswer, swarmFill as fill, swarmOf, swarmPosts, swarmTroubles,
  type FlowRun, type PhoneUsage, type Swarm, type SwarmAct, type SwarmAgent, type SwarmChange, type SwarmFilter, type SwarmPost, type SwarmReady, type SwarmSide, type SwarmTrouble, type SwarmWords,
} from '@desk2/protocol';
import { memo, useCallback, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { FONTS } from '../theme';
import { groupsOf, stateOf, swarmWords } from './swarmLogic';
import { useSettled } from './settled';
import { Block, Fact, Header, MainButton, Pill, Status, SwarmLogo, toneColor, Views } from './swarmParts';
import { SwarmReplay, useReplay } from './SwarmReplay';
import { C, Empty, Icon, ICON, IconButton, Keyboard, MEDIUM, Page, Send, STRONG, T, themed, TOUCH } from './ui';
import type { Words } from './words';

type Tab = 'agents' | 'messages' | 'replay';
/** The newest messages; the rest after a tap. */
const SHOWN = 100;

interface RowProps { a: SwarmAgent; words: SwarmWords; live: boolean; held: boolean; can: boolean; opens: boolean; first: boolean; onStop: (a: SwarmAgent, stop: boolean) => void; onOpen: (slug: string) => void }
const SHOWN_OF: (keyof SwarmAgent)[] = ['id', 'name', 'agent', 'text', 'tone', 'limit', 'account', 'role', 'slug', 'stopped'];
/** Drawn again only when what it says has changed: a replay moves ten times a second. */
const AgentRow = memo(function AgentRow({ a, words, live, held, can, opens, first, onStop, onOpen }: RowProps) {
  const { tr } = words;
  const limit = a.limit == null ? tr('limit: nie wiadomo') : fill(tr('{n}, {m}'), fill(tr('{n}% limitu'), a.limit), a.account);
  return (
    <View style={[s.agent, !first && s.ruled]}>
      <Pressable accessibilityRole={opens ? 'button' : 'text'} accessibilityLabel={[a.name, a.text, limit].join(', ')} disabled={!opens} onPress={() => onOpen(a.slug!)} style={({ pressed }) => [s.who, pressed && { opacity: 0.7 }]}>
        <SwarmLogo agent={a.agent} size={32} live={a.tone === 'work'} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T one style={s.name}>{a.name}</T>
          <Status tone={a.tone} text={a.text} />
          <T look="xs" muted one>{limit}</T>
        </View>
      </Pressable>
      {live && a.role && a.stopped ? <View style={s.end}><IconButton d={ICON.play} size={18} label={fill(tr('Wznów: {n}'), a.name)} disabled={!can || held} onPress={() => onStop(a, false)} /></View> : null}
      {live && a.role && !a.stopped && a.tone !== 'done' ? <View style={s.end}><IconButton d={ICON.stop} size={16} label={fill(tr('Zatrzymaj: {n}'), a.name)} disabled={!can} onPress={() => onStop(a, true)} /></View> : null}
    </View>
  );
}, (x, y) => x.words === y.words && x.live === y.live && x.held === y.held && x.can === y.can && x.opens === y.opens && x.first === y.first && x.onStop === y.onStop && x.onOpen === y.onOpen && SHOWN_OF.every((k) => x.a[k] === y.a[k]));

/** A question of an agent with its answers. */
function Question({ t, agent, words, can, note, onAnswer, onOwn }: { t: SwarmTrouble; agent?: SwarmAgent; words: SwarmWords; can: boolean; note?: string; onAnswer: (text: string) => void; onOwn: () => void }) {
  const { tr } = words;
  return (
    <View style={s.question}>
      <View style={s.asker}>
        {agent ? <SwarmLogo agent={agent.agent} size={20} /> : null}
        <T look="sm" one style={{ flexShrink: 1, ...STRONG }}>{agent?.name ?? tr('Jedna zmiana')}</T>
        <Status tone="wait" text={t.badge} style={{ flexShrink: 0 }} />
      </View>
      <View>
        <T selectable style={s.asked}>{t.title}</T>
        {t.text ? <T selectable muted style={s.text}>{t.text}</T> : null}
      </View>
      <Answers t={t.question!} words={words} can={can} onAnswer={onAnswer} onOwn={onOwn} />
      {note ? <T look="xs" muted>{note}</T> : null}
    </View>
  );
}

function Answers({ t, words, can, onAnswer, onOwn }: { t: NonNullable<SwarmTrouble['question']>; words: SwarmWords; can: boolean; onAnswer: (text: string) => void; onOwn: () => void }) {
  const button = (label: string, own: boolean, run: () => void) => (
    <Pressable
      key={own ? '' : label} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !can }} disabled={!can} onPress={run}
      style={({ pressed }) => [s.answer, own && { borderColor: C.line }, { opacity: can ? pressed ? 0.7 : 1 : 0.42 }]}
    >
      <T color={own ? C.muted : C.text} style={s.text}>{label}</T>
    </Pressable>
  );
  return <View style={s.answers}>{t.options.map((o) => button(o, false, () => onAnswer(o)))}{ownAnswer(t) ? button(words.tr('Własna odpowiedź'), true, onOwn) : null}</View>;
}

/** What is joined already: a line of the colour of each part. */
function Joined({ swarm, reason, words }: { swarm: Swarm; reason: string; words: SwarmWords }) {
  const { tr } = words;
  return (
    <Block title={tr('Jedna zmiana')} count={swarm.total ? fill(tr('{n} z {m} w środku'), swarm.joined, swarm.total) : tr('części jeszcze nie ma')} style={{ gap: 12 }}>
      {swarm.total ? <View style={{ flexDirection: 'row', gap: 4 }}>{swarm.parts.map((p) => <View key={p.id} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: p.joined ? C.done : p.tone === 'idle' ? C.edge : p.tone === 'done' ? C.muted : toneColor(p.tone) }} />)}</View> : null}
      {swarm.change.tone === 'bad' || swarm.change.testing ? <Status tone={swarm.change.tone} text={swarm.change.text} /> : null}
      {reason ? <T look="xs" muted>{reason}</T> : null}
    </Block>
  );
}

function Result({ change, words }: { change: SwarmChange; words: SwarmWords }) {
  const { tr } = words;
  const [open, setOpen] = useState(false);
  const count = (added: number, removed: number) => <><T mono look="sm" color={C.plusText}>{`+${added}`}</T><T mono look="sm" color={C.minusText}>{`−${removed}`}</T></>;
  return (
    <>
      <Block>
        <T selectable accessibilityRole="header" style={s.sentence}>{change.title}</T>
        {change.done.length ? (
          <View style={{ gap: 8, marginTop: 12 }}>
            {change.done.map((text, i) => <View key={i} style={{ flexDirection: 'row', gap: 8 }}><View style={{ paddingTop: 2 }}><Icon d={ICON.check} size={16} width={2.5} color={C.done} /></View><T selectable style={[s.text, { flex: 1 }]}>{text}</T></View>)}
          </View>
        ) : null}
      </Block>
      <Block>
        <Fact first name={tr('Testy')}><T look="sm" color={change.tests.good ? C.done : C.waiting}>{change.tests.text}</T></Fact>
        <Fact name={tr('Sprawdził')}>{change.checked ? <SwarmLogo agent={change.checked.agent} size={20} /> : null}<T look="sm" one style={{ flexShrink: 1 }}>{change.checked?.names ?? tr('nikt osobno')}</T></Fact>
        {change.found == null ? null : <Fact name={tr('Uwagi')}><T look="sm">{foundText(change.found, tr)}</T></Fact>}
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${open ? tr('Schowaj pliki') : tr('Zobacz pliki')}, ${change.files.length}`} disabled={!change.files.length} onPress={() => setOpen(!open)}>
          <Fact name={tr('Pliki')}><T mono look="sm">{String(change.files.length)}</T>{count(change.added, change.removed)}{change.files.length ? <Icon d={open ? ICON.down : ICON.right} size={14} color={C.subtle} /> : null}</Fact>
        </Pressable>
        {open ? change.files.map((f) => (
          <View key={f.path} style={[s.file, s.ruled]}><T selectable mono look="xs" style={{ flex: 1 }}>{f.path}</T>{count(f.added, f.removed)}</View>
        )) : null}
      </Block>
    </>
  );
}

const Side = ({ side }: { side: SwarmSide }) => (
  <View style={s.side}>
    {side.agent ? <SwarmLogo agent={side.agent} size={20} /> : null}
    <T look="xs" one color={side.agent ? C.text : C.muted} style={{ flexShrink: 1, ...MEDIUM }}>{side.name}</T>
  </View>
);

function Board({ posts, filter, onFilter, words, open, can, onAnswer, onOwn }: {
  posts: SwarmPost[]; filter: SwarmFilter; onFilter: (f: SwarmFilter) => void; words: SwarmWords;
  /** The questions that still wait for an answer. */
  open: ReadonlySet<number>; can: boolean; onAnswer: (question: number, text: string) => void; onOwn: (question: number) => void;
}) {
  const { tr } = words;
  const [more, setMore] = useState(false);
  const shown = more ? posts : posts.slice(-SHOWN);
  return (
    <>
      <Views small name={tr('Filtr wiadomości')} value={filter} onPick={onFilter} items={[['all', tr('Wszystko')], ['handover', tr('Przekazania')], ['question', tr('Pytania')]]} />
      <Block style={{ paddingVertical: 4 }}>
        {shown.length < posts.length ? <Pressable accessibilityRole="button" onPress={() => setMore(true)} style={s.earlier}><T look="sm" muted style={MEDIUM}>{tr('Wcześniejsze wiadomości')}</T></Pressable> : null}
        {shown.map((m, i) => (
          <View key={m.seq} style={[s.post, i > 0 && s.ruled]}>
            <View style={s.sides}>
              <Side side={m.from} /><Icon d={ICON.arrow} size={12} color={C.subtle} /><Side side={m.to} />
              <T mono look="xs" color={C.subtle} style={{ marginLeft: 'auto' }}>{clockAt(m.at)}</T>
            </View>
            <T selectable color={m.kind === 'error' ? C.minus : C.text} style={s.text}>{m.text}</T>
            {m.items.map((title, n) => <T key={n} selectable muted look="sm">{`${n + 1}. ${title}`}</T>)}
            {m.kind === 'question' && m.question && open.has(m.question.id) ? <Answers t={m.question} words={words} can={can} onAnswer={(text) => onAnswer(m.question!.id, text)} onOwn={() => onOwn(m.question!.id)} /> : null}
          </View>
        ))}
        {posts.length ? null : <T muted style={{ paddingVertical: 24, textAlign: 'center', fontSize: 14 }}>{filter === 'question' ? tr('Nikt o nic nie pyta.') : tr('Jeszcze nic tu nie ma.')}</T>}
      </Block>
    </>
  );
}

/** Where the owner writes: to everyone, an answer in own words, or what to correct in the finished change. */
function Field({ hint, words, w, can, onSend, onDrop, field }: { hint: string; words: SwarmWords; w: Words; can: boolean; onSend: (text: string) => Promise<boolean>; onDrop?: () => void; field: RefObject<ComponentRef<typeof TextInput> | null> }) {
  const [draft, setDraft] = useState('');
  const send = async () => {
    const text = draft.trim();
    if (!text || !can) return;
    // What could not be sent stays in the field.
    if (await onSend(text)) setDraft('');
  };
  return (
    <View style={s.field}>
      <TextInput ref={field} multiline value={draft} onChangeText={setDraft} placeholder={hint} accessibilityLabel={hint} placeholderTextColor={C.subtle} style={s.input} />
      {onDrop ? <IconButton d={ICON.close} size={18} label={w.cancel} onPress={onDrop} /> : null}
      <Send label={words.tr('Wyślij')} disabled={!can || !draft.trim()} onPress={() => { void send(); }} />
    </View>
  );
}

export interface SwarmScreenProps {
  w: Words; locale: string; now: number;
  run: FlowRun; usage: PhoneUsage[];
  /** What this phone may do now: `lead` stops, resumes and writes, `decide` answers, merges and orders a correction. */
  can: { lead: boolean; decide: boolean };
  /** What Desk on the computer can do with a swarm. */
  ready: SwarmReady;
  /** Stands in place of the field and the button while the computer does not answer. */
  offline?: ReactNode;
  /** The phone lacks the right to decide. */
  noRight?: string;
  /** Slugs of the sessions that are still open. */
  sessions: ReadonlySet<string>;
  onAct: (act: SwarmAct) => Promise<boolean>; onOpen: (slug: string) => void; onEnd: () => void; onBack: () => void;
}

/** One swarm on the phone: who does what, one board, the whole way again and, at the end, one change. */
export function SwarmScreen({ w, locale, now, run, usage, can, ready, offline, noRight, sessions, onAct, onOpen, onEnd, onBack }: SwarmScreenProps) {
  const words = useMemo(() => swarmWords(locale, w, usage), [locale, usage, w]);
  const { tr } = words;
  const [tab, setTab] = useState<Tab>('agents');
  const [filter, setFilter] = useState<SwarmFilter>('all');
  /** The question that the owner answers in own words. */
  const [own, setOwn] = useState<number | null>(null);
  const replay = useReplay(run, now);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const low = useRef(true);

  // The moment is only seen where it can be led. Whole seconds: nothing on the screen is finer.
  const at = tab === 'replay' && replay.at !== null ? Math.round(replay.at / 1000) * 1000 : null;
  const current = useMemo(() => swarmOf(run, words, now), [now, run, words]);
  const swarm = useMemo(() => (at === null ? current : swarmOf(run, words, now, at)), [at, current, now, run, words]);
  const change = useMemo(() => changeOf(run, words), [run, words]);
  const troubles = useMemo(() => swarmTroubles(run, current, words), [current, run, words]);
  const posts = useMemo(() => (tab === 'messages' ? swarmPosts(run, current, filter, words) : []), [current, filter, run, tab, words]);
  const live = at === null && !swarm.over;
  const questions = troubles.filter((t) => t.question);
  const open = useMemo(() => new Set(run.questions.filter((q) => q.answer == null && !current.over).map((q) => q.id)), [current.over, run]);
  const answering = own !== null && open.has(own) ? own : null;
  const groups = groupsOf(run, swarm, words, live);
  const asked = useSettled([tab, posts.length, ...questions.map((t) => t.key)].join('\n'));
  const placed = useSettled([questions.length, ...groups.map((g) => [g.id, ...g.agents.map((a) => a.id)].join(' '))].join('\n'));

  const latest = useRef({ onAct, onOpen });
  latest.current = { onAct, onOpen };
  // The same functions all the time, so that a row is drawn again only when its agent changes.
  const stop = useCallback((a: SwarmAgent, halt: boolean) => { if (a.role) void latest.current.onAct(halt ? { do: 'stopRole', role: a.role } : { do: 'resumeRole', role: a.role }); }, []);
  const openSession = useCallback((slug: string) => latest.current.onOpen(slug), []);
  const answer = (question: number, text: string) => { void onAct({ do: 'answer', question, text }); };
  const write = (question: number) => { setOwn(question); field.current?.focus(); };
  const pick = (next: Tab) => { low.current = true; setTab(next); if (next !== 'replay') replay.go(null); scroll.current?.scrollTo({ y: 0, animated: false }); };

  const agents = groups.map((g) => (
    <Block key={g.id} title={g.name} count={g.agents.length} style={{ paddingBottom: 4 }}>
      {g.agents.map((a, i) => <AgentRow key={a.id} a={a} words={words} live={live} held={swarm.stopped} can={can.lead && ready.stopOne && placed} opens={!!a.slug && sessions.has(a.slug)} first={!i} onStop={stop} onOpen={openSession} />)}
    </Block>
  ));

  const body = () => {
    if (tab === 'messages') return <Board posts={posts} filter={filter} onFilter={setFilter} words={words} open={open} can={can.decide && asked} onAnswer={answer} onOwn={write} />;
    if (tab === 'replay') return <><Block style={{ gap: 12 }}><SwarmReplay run={run} swarm={current} replay={replay} words={words} /></Block>{agents}</>;
    if (change) return <Result change={change} words={words} />;
    return (
      <>
        {questions.map((t) => (
          <Question key={t.key} t={t} agent={current.agents.find((a) => a.id === t.who)} words={words} can={can.decide && asked} note={noRight} onAnswer={(text) => answer(t.question!.id, text)} onOwn={() => write(t.question!.id)} />
        ))}
        {troubles.filter((t) => t.kind === 'approval').map((t) => {
          const slug = current.agents.find((a) => a.id === t.who)?.slug;
          return (
            <View key={t.key} style={s.question}>
              <Status tone="wait" text={t.badge} />
              <T style={s.text}>{t.title}</T>
              {slug && sessions.has(slug) ? <Pill label={tr('Otwórz sesję')} onPress={() => openSession(slug)} /> : null}
            </View>
          );
        })}
        <Joined swarm={current} reason={run.reason} words={words} />
        {agents}
        {current.stopped ? <Pressable accessibilityRole="button" accessibilityState={{ disabled: !can.lead }} disabled={!can.lead} onPress={onEnd} style={[s.earlier, !can.lead && { opacity: 0.42 }]}><T look="sm" color={C.minus} style={MEDIUM}>{tr('Zakończ rój')}</T></Pressable> : null}
      </>
    );
  };

  const { main } = run;
  const footer = () => {
    if (offline) return offline;
    if (current.over) {
      if (!change) return null;
      const testing = main?.state === 'testing';
      if (tab === 'messages' && main?.state !== 'merged') return <Field key="fix" field={field} w={w} words={words} hint={ready.fix ? tr('Napisz, co poprawić…') : tr('Ta wersja Deska jeszcze tego nie umie.')} can={can.decide && ready.fix && !testing} onSend={(text) => onAct({ do: 'fix', text })} />;
      if (!main) return <T look="xs" muted style={{ paddingVertical: 8, textAlign: 'center' }}>{tr('Zmiany są już w folderze projektu.')}</T>;
      if (main.state === 'merged') {
        return (
          <View style={s.merged}>
            <Icon d={ICON.check} size={18} width={2.5} color={C.done} /><T one accessibilityLiveRegion="polite" color={C.done} style={{ flex: 1, ...STRONG }}>{fill(tr('Scalone do {n}'), main.branch)}</T>
            <Pill d={ICON.undo} label={tr('Cofnij')} disabled={!can.decide || !ready.merge} onPress={() => { void onAct({ do: 'unmerge' }); }} />
          </View>
        );
      }
      return (
        <>
          {main.state === 'refused' ? <T look="sm" accessibilityLiveRegion="assertive" color={C.minus} style={{ paddingBottom: 8 }}>{main.reason || tr('Nie udało się scalić.')}</T> : null}
          <MainButton d={ICON.merge} label={testing ? tr('Scalam…') : fill(tr('Scal do {n}'), main.branch)} disabled={!can.decide || !ready.merge || testing} onPress={() => { void onAct({ do: 'merge' }); }} />
          {noRight || !ready.merge ? <T look="xs" muted style={{ paddingTop: 8 }}>{noRight ?? tr('Ta wersja Deska jeszcze tego nie umie.')}</T> : null}
        </>
      );
    }
    return (
      <Field
        field={field} w={w} words={words} hint={answering !== null ? tr('Twoja odpowiedź…') : tr('Napisz do wszystkich…')} can={answering !== null ? can.decide : can.lead} onDrop={answering !== null ? () => setOwn(null) : undefined}
        onSend={async (text) => { const sent = await onAct(answering !== null ? { do: 'answer', question: answering, text } : { do: 'say', text }); if (sent) setOwn(null); return sent; }}
      />
    );
  };
  const bottom = footer();

  return (
    <Page bottom>
      <Header title={run.name} note={stateOf(run, current, troubles, words, now, at)} back={w.back} onBack={onBack}>
        {current.over ? null : current.stopped
          ? <Pill d={ICON.play} label={tr('Wznów')} say={tr('Wznów wszystkich')} disabled={!can.lead} onPress={() => { void onAct({ do: 'resume' }); }} />
          : <Pill bad d={ICON.stop} label={tr('Zatrzymaj')} say={tr('Zatrzymaj wszystkich')} disabled={!can.lead} onPress={() => { void onAct({ do: 'pause' }); }} />}
      </Header>
      <Views name={tr('Widok')} value={tab} onPick={pick} items={[['agents', change ? tr('Zmiana') : tr('Agenci')], ['messages', tr('Wiadomości')], ['replay', tr('Przebieg')]]} />
      <Keyboard>
        <ScrollView
          ref={scroll} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={s.body} scrollEventThrottle={100}
          // The board stands at its newest words until the owner scrolls up.
          onContentSizeChange={() => { if (tab === 'messages' && low.current) scroll.current?.scrollToEnd({ animated: false }); }}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => { low.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 60; }}
        >
          {body()}
        </ScrollView>
        {bottom ? <View style={s.bottom}>{bottom}</View> : null}
      </Keyboard>
    </Page>
  );
}

/** Till the first answer of the computer, or in place of it. */
export const SwarmMissing = ({ w, name, message, onBack }: { w: Words; name: string; message: string; onBack: () => void }) => (
  <Page bottom><Header title={name} note="" back={w.back} onBack={onBack} /><Empty text={message} /></Page>
);

const s = themed(() => StyleSheet.create({
  body: { gap: 12, paddingTop: 4, paddingHorizontal: 16, paddingBottom: 16 },
  bottom: { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 16, borderTopWidth: 1, borderTopColor: C.line },
  ruled: { borderTopWidth: 1, borderTopColor: C.line },
  agent: { minHeight: 72, flexDirection: 'row', alignItems: 'center' },
  // The sign, not its room for a finger, ends where the lines end.
  end: { marginRight: -12 },
  who: { flex: 1, minWidth: 0, minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 12, paddingRight: 12 },
  name: { fontSize: 14, lineHeight: 20, ...STRONG },
  text: { fontSize: 14, lineHeight: 20 },
  question: { gap: 8, padding: 16, borderRadius: 12, borderWidth: 1, borderColor: C.waitingLine, backgroundColor: C.card },
  asker: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  asked: { fontSize: 16, lineHeight: 24, ...MEDIUM },
  answers: { minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  answer: { minHeight: TOUCH, minWidth: 0, flexShrink: 1, maxWidth: '100%', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, backgroundColor: C.raised, borderWidth: 1, borderColor: C.line },
  sentence: { fontSize: 14, lineHeight: 20, ...STRONG },
  file: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  post: { gap: 4, paddingVertical: 12 },
  sides: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  side: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  earlier: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  merged: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8 },
  field: { minHeight: 48, flexDirection: 'row', alignItems: 'flex-end', paddingVertical: 2, paddingLeft: 16, paddingRight: 4, borderRadius: 16, backgroundColor: C.field, borderWidth: 1, borderColor: C.edge },
  input: { flex: 1, minHeight: TOUCH, maxHeight: 120, paddingTop: 11, paddingBottom: 11, color: C.text, fontFamily: FONTS.sans, fontSize: 16, lineHeight: 21 },
}));
