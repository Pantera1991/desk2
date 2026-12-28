import { agentsText, partsText, swarmOf, swarmRow, type FlowRun, type PhoneSwarmPlan, type PhoneSwarms, type PhoneUsage, type SwarmRow } from '@desk2/protocol';
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { swarmTr, swarmWords } from './swarmLogic';
import { Status, SwarmLogo } from './swarmParts';
import { AgentIcon, C, Empty, Group, Icon, ICON, IconButton, MEDIUM, Page, Row, Scroll, StateIcon, T, themed, Top } from './ui';
import type { Words } from './words';

/** The frame of a swarm: the signs of the agents in it, four at most. Two in a row: 9 + 1 + 9 fit in the 20 px inside. */
function Signs({ agents }: { agents: string[] }) {
  return <View style={s.signs}>{agents.slice(0, 4).map((id) => <AgentIcon key={id} agent={id} size={9} />)}</View>;
}

function End({ row }: { row: SwarmRow }) {
  if (row.status === 'queued' || row.status === 'error') return <View accessible accessibilityLabel={row.state} style={{ width: 20, alignItems: 'center' }}><Icon d={ICON.pause} size={16} color={C.subtle} /></View>;
  return <StateIcon state={row.status === 'finished' ? 'ready' : row.status} label={row.state} />;
}

/** A swarm in the tree of sessions: one row; its agents unfold under it. */
export function SwarmTreeRow({ w, locale, now, run, usage, online, sessions, onOpen, onSession }: {
  w: Words; locale: string; now: number; run: FlowRun; usage: PhoneUsage[]; online: boolean; sessions: ReadonlySet<string>; onOpen: () => void; onSession: (slug: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const words = useMemo(() => swarmWords(locale, w, usage), [locale, usage, w]);
  const { tr } = words;
  const swarm = useMemo(() => swarmOf(run, words, now), [now, run, words]);
  const row = swarmRow(run, swarm, words, now);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityLabel={[tr('Rój'), run.name, row.meta, online ? row.state : ''].filter(Boolean).join(', ')} onPress={onOpen} style={({ pressed }) => [s.row, pressed && { backgroundColor: C.raised }]}>
          <Signs agents={[...new Set(swarm.agents.map((a) => a.agent))]} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T one style={{ lineHeight: 20, ...MEDIUM }}>{run.name}</T>
            <T mono muted one style={{ fontSize: 12.5, lineHeight: 18 }}>{`${tr('Rój')} · ${row.meta}`}</T>
          </View>
          {online ? <End row={row} /> : null}
        </Pressable>
        <IconButton d={open ? ICON.down : ICON.right} size={18} label={open ? tr('Zwiń agentów roju') : tr('Rozwiń agentów roju')} onPress={() => setOpen(!open)} />
      </View>
      {open ? swarm.agents.map((a) => (
        <Pressable key={a.id} accessibilityRole="button" accessibilityLabel={`${a.name}, ${a.text}`} onPress={() => (a.slug && sessions.has(a.slug) ? onSession(a.slug) : onOpen())} style={({ pressed }) => [s.agent, pressed && { backgroundColor: C.raised }]}>
          <SwarmLogo agent={a.agent} size={20} />
          <T look="sm" one style={{ flex: 1, minWidth: 0 }}>{a.name}</T>
          <Status tone={a.tone} text={a.text} style={{ maxWidth: '55%' }} />
        </Pressable>
      )) : null}
    </>
  );
}

/** All the swarms: those at work and finished, and the plans that wait to be started. */
export function SwarmsScreen({ w, locale, now, data, usage, old, message, banner, onOpen, onPlan, onBack }: {
  w: Words; locale: string; now: number; data: PhoneSwarms | null; usage: PhoneUsage[];
  /** Desk on the computer is too old for swarms. */
  old: boolean; message: string | null; banner: ReactNode; onOpen: (run: FlowRun) => void; onPlan: (plan: PhoneSwarmPlan) => void; onBack: () => void;
}) {
  const words = useMemo(() => swarmWords(locale, w, usage), [locale, usage, w]);
  const tr = swarmTr(locale);
  const none = !data || (!data.runs.length && !data.plans.length);
  return (
    <Page>
      <Scroll middle={none}>
        {banner}
        <Top title={tr('Roje')} onBack={onBack} backLabel={w.back} />
        {old ? <Empty d={ICON.swarm} title={w.oldDesk} text={tr('Rój na telefonie wymaga nowszego Deska na komputerze. Zaktualizuj Deska, a roje pokażą się tutaj.')} />
          : !data ? <Empty text={message ?? w.loading} />
            : none ? <Empty d={ICON.swarm} title={tr('Nie ma teraz żadnego roju')} text={tr('Napisz agentowi, że ma podzielić zadanie między kilku agentów. Plan i przebieg zobaczysz tutaj.')} /> : null}
        {data?.plans.length ? (
          <Group name={tr('Do uruchomienia')}>
            {data.plans.map((p) => <Row key={`${p.project}\n${p.id}`} d={ICON.swarm} title={p.name} note={[p.projectName, agentsText(p.agents, tr), p.parts ? partsText(p.parts, tr) : ''].filter(Boolean).join(', ')} onPress={() => onPlan(p)} />)}
          </Group>
        ) : null}
        {data?.runs.length ? (
          <Group name={tr('W toku i gotowe')}>
            {data.runs.map((run) => {
              const row = swarmRow(run, swarmOf(run, words, now), words, now);
              return <Row key={run.id} left={<Signs agents={[...new Set(run.def.roles.map((r) => r.agent))]} />} title={run.name} note={row.badge} noteColor={row.tone === 'wait' ? C.waiting : undefined} right={<End row={row} />} onPress={() => onOpen(run)} />;
            })}
          </Group>
        ) : null}
      </Scroll>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  signs: { width: 28, height: 28, padding: 3, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', justifyContent: 'center', gap: 1, borderRadius: 8, borderWidth: 1, borderColor: C.edge, backgroundColor: C.raised },
  row: { flex: 1, minWidth: 0, minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 10 },
  agent: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 26, paddingRight: 12, borderRadius: 10 },
}));
