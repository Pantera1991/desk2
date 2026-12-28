import { agentsText, castOf, endHours, mostAtOnce, partsText, planOf, seatsOf, swarmFill as fill, type FlowView, type PhoneUsage } from '@desk2/protocol';
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { swarmWords, usedOf } from './swarmLogic';
import { Block, Fact, Header, MainButton, SwarmLogo } from './swarmParts';
import { C, Icon, ICON, MEDIUM, Option, Page, Sheet, STRONG, T, themed, TOUCH } from './ui';
import type { Words } from './words';

const hourText = (text: string) => text.replace(/^0/, '');

/** Before the start: how the task is split, how many work at once, who checks it, when it ends and on which accounts. */
export function SwarmPlanScreen({ w, locale, plan, usage, can, options, busy, offline, noRight, onStart, onBack }: {
  w: Words; locale: string; plan: FlowView; usage: PhoneUsage[]; can: boolean; busy: boolean;
  /** Desk on the computer takes the number at once and the hour; without that the plan sets them. */
  options: boolean;
  /** Stands in place of "Run" while the computer does not answer. */
  offline?: ReactNode; noRight?: string;
  onStart: (maxSessions: number, endAt: string) => void; onBack: () => void;
}) {
  const words = useMemo(() => swarmWords(locale, w, usage), [locale, usage, w]);
  const { tr, agent } = words;
  const [now] = useState(() => Date.now());
  const [wanted, setWanted] = useState<number | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [tasks, setTasks] = useState(false);
  const def = plan.def!;
  const most = mostAtOnce(def, words);
  const { hours, first, own } = endHours(def, now);
  const atOnce = Math.min(wanted ?? def.maxSessions, most);
  const endAt = end ?? first;
  const hour = options ? hourText(endAt) : own ? hourText(own) : tr('nie ustalono');
  const { parts, lanes, count } = planOf(def, words);
  const cast = castOf(def);
  const checks = [...new Set(cast.checks.map((r) => r.agent))];
  const leader = cast.lead?.name ?? 'Lider';
  const warnings = [...plan.warnings, ...(plan.git ? [] : [tr('Projekt nie ma gita: agenci zmieniają pliki od razu w jego folderze.')])];
  const all: { name: string; agent?: string; text: string }[] = [...def.roles.map((r) => ({ name: r.name, agent: r.agent, text: r.task })), ...(def.tasks ?? []).map((t) => ({ name: t.title, text: [t.detail, t.files.join(', ')].filter(Boolean).join('\n') }))];
  const step = (d: string, label: string, off: boolean, to: number) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: off }} disabled={off} hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }} onPress={() => setWanted(to)} style={[s.step, off && { opacity: 0.42 }]}>
      <Icon d={d} size={14} width={2} color={C.muted} />
    </Pressable>
  );
  return (
    <Page bottom>
      <Header title={def.name} note={parts.length ? fill(tr('Plan: {n}, {m}'), agentsText(count, tr), partsText(parts.length, tr)) : [tr('Plan'), plan.projectName].join(', ')} back={w.back} onBack={onBack} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={s.body}>
        <Block title={tr('Podział na części')}>
          {parts.length ? (
            <View style={{ gap: 8, marginTop: 12 }}>
              {lanes.map((lane) => (
                <View key={lane.ids[0]} style={{ gap: 4 }}>
                  {lane.ids.map((id, i) => {
                    const part = parts.find((p) => p.id === id)!;
                    return (
                      <View key={id} accessible accessibilityLabel={[i ? tr('potem') : '', part.name, agent(part.agent)].filter(Boolean).join(', ')} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {i ? <View style={{ marginLeft: 8 }}><Icon d={ICON.arrow} size={14} width={2} color={C.muted} /></View> : null}
                        <View style={s.part}><SwarmLogo agent={part.agent} size={20} /><T look="sm" one style={{ flex: 1, ...MEDIUM }}>{part.name}</T></View>
                      </View>
                    );
                  })}
                </View>
              ))}
            </View>
          ) : <T muted style={[s.text, { marginTop: 8 }]}>{def.maxTasks ? fill(tr('{n} podzieli zadanie po starcie, najwyżej na {m} części.'), leader, def.maxTasks) : fill(tr('{n} podzieli zadanie na części po starcie.'), leader)}</T>}
          {lanes.some((l) => l.ids.length > 1) ? (
            <T look="xs" muted style={{ marginTop: 12, lineHeight: 18 }}>{lanes.every((l) => l.shared || l.ids.length < 2) ? tr('Strzałka: te same pliki, więc druga część czeka na pierwszą.') : tr('Strzałka: druga część czeka na pierwszą.')}</T>
          ) : null}
        </Block>
        <Block>
          <Fact first name={tr('Pracuje naraz')}>
            <View style={s.steps}>
              {step(ICON.minus, tr('Mniej agentów naraz'), !options || atOnce <= 1, atOnce - 1)}
              <T look="sm" accessibilityLiveRegion="polite" style={{ minWidth: 20, textAlign: 'center', ...STRONG }}>{String(atOnce)}</T>
              {step(ICON.plus, tr('Więcej agentów naraz'), !options || atOnce >= most, atOnce + 1)}
            </View>
          </Fact>
          <Fact name={tr('Sprawdza')}>{checks.length ? <SwarmLogo agent={checks[0]} size={20} /> : null}<T look="sm" one style={{ flexShrink: 1 }}>{checks.map(agent).join(', ') || tr('nikt osobno')}</T></Fact>
          <Fact name={tr('Najpóźniej o')}>
            <Pressable accessibilityRole="button" accessibilityLabel={`${tr('Najpóźniej o')} ${hour}`} accessibilityState={{ disabled: !options }} disabled={!options} hitSlop={6} onPress={() => setChoosing(true)} style={[s.hour, !options && { opacity: 0.42 }]}>
              <T look="sm">{hour}</T><Icon d={ICON.down} size={14} color={C.muted} />
            </Pressable>
          </Fact>
          {options ? null : <T look="xs" muted style={{ paddingBottom: 12 }}>{tr('Liczbę agentów i godzinę ustala plan.')}</T>}
          <View style={s.accounts}>
            <T look="sm" muted>{tr('Konta i ile z nich zajęte')}</T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 8 }}>
              {seatsOf(def).map((seat) => {
                const used = usedOf(usage, seat);
                return (
                  <View key={`${seat.agent}:${seat.account ?? ''}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <SwarmLogo agent={seat.agent} size={16} /><T look="sm">{words.account?.(seat.account ?? '', seat.agent) || agent(seat.agent)}</T><T look="sm" muted>{used === null ? tr('nie wiadomo') : `${used}%`}</T>
                  </View>
                );
              })}
            </View>
          </View>
        </Block>
        {warnings.length ? <Block style={{ gap: 8 }}>{warnings.map((text) => <View key={text} style={{ flexDirection: 'row', gap: 8 }}><Icon d={ICON.warning} size={16} color={C.waiting} /><T look="sm" style={{ flex: 1 }}>{text}</T></View>)}</Block> : null}
        <Block style={{ paddingVertical: 4 }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: tasks }} onPress={() => setTasks(!tasks)} style={s.fold}>
            <T look="sm" muted style={{ flex: 1 }}>{fill(tr('Zadania sesji ({n})'), all.length)}</T><Icon d={tasks ? ICON.down : ICON.right} size={16} color={C.subtle} />
          </Pressable>
          {tasks && def.goal && def.goal !== def.name ? <View style={s.task}><T selectable look="sm">{def.goal}</T></View> : null}
          {tasks ? all.map((t, i) => (
            <View key={i} style={s.task}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{t.agent ? <SwarmLogo agent={t.agent} size={20} /> : null}<T look="sm" style={STRONG}>{t.name}</T></View>
              <T selectable look="sm" muted>{t.text}</T>
            </View>
          )) : null}
        </Block>
      </ScrollView>
      <View style={s.bottom}>
        {offline ?? <MainButton d={ICON.play} label={tr('Uruchom')} disabled={!can || busy} onPress={() => onStart(atOnce, endAt)} />}
        {!offline && noRight ? <T look="xs" muted style={{ paddingTop: 8 }}>{noRight}</T> : null}
      </View>
      {choosing ? (
        <Sheet title={tr('Najpóźniej o')} closeLabel={w.close} onClose={() => setChoosing(false)}>
          {hours.map((h) => <Option key={h} role="radio" title={hourText(h)} on={h === endAt} onPress={() => { setEnd(h); setChoosing(false); }} />)}
        </Sheet>
      ) : null}
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  body: { gap: 12, paddingTop: 4, paddingHorizontal: 16, paddingBottom: 16 },
  bottom: { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 16, borderTopWidth: 1, borderTopColor: C.line },
  text: { fontSize: 14, lineHeight: 20 },
  part: { flex: 1, minWidth: 0, height: 36, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, borderRadius: 8, borderWidth: 1, borderColor: C.line, backgroundColor: C.raised },
  steps: { height: 36, flexDirection: 'row', alignItems: 'center', borderRadius: 8, borderWidth: 1, borderColor: C.edge },
  step: { width: 48, height: 36, alignItems: 'center', justifyContent: 'center' },
  hour: { height: 36, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: C.edge, backgroundColor: C.raised },
  accounts: { gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: C.line },
  fold: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8 },
  task: { gap: 4, paddingVertical: 12, borderTopWidth: 1, borderTopColor: C.line },
}));
