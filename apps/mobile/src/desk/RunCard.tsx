import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { caseText, clipText, plainLine, readRun, type PhoneBotRun, type ReportCase, type RunState, type RunView } from '@desk2/protocol';
import { Act, CopyAct, NUMBERS, Tap, Txt } from './chatKit';
import { ago } from './logic';
import { Markdown } from './Markdown';
import { C, Icon, ICON, Spinner, themed } from './ui';
import type { Words } from './words';

/** A run of a bot, as on the computer (`components/bots/RunCard.tsx`): its whole report, or why there is none. */

type Group = 'urgent' | 'important' | 'info';
const GROUPS: Group[] = ['urgent', 'important', 'info'];

interface Acts {
  w: Words;
  busy: boolean;
  onRun: () => void;
  /** Sends the bot a question about a case or about the report. */
  onDiscuss: (what: string) => void;
  onCopy: (text: string) => Promise<boolean>;
}

const signs = (): Record<Exclude<RunState, 'running'>, [string, string]> => ({
  urgent: [ICON.warning, C.waiting], important: [ICON.alert, C.text], calm: [ICON.done, C.done], quiet: [ICON.done, C.done],
  denied: [ICON.lock, C.waiting], failed: [ICON.failed, C.minus], skipped: [ICON.skipped, C.muted], report: [ICON.file, C.muted],
});

export function RunSign({ state, size = 24 }: { state: RunState; size?: number }) {
  if (state === 'running') return <Spinner size={size - 4} />;
  // A newer Desk may name a state that this phone does not know.
  const [d, color] = signs()[state] ?? signs().report;
  return <Icon d={d} size={size} color={color} />;
}

const noReport = (state: RunState) => state === 'running' || state === 'skipped' || state === 'denied' || state === 'failed';

/** A message of at most 8 KB is what the computer takes from the phone. */
const asked = (what: string) => clipText(what, 3500, 8000);

function Case({ w, item, onDiscuss, onCopy }: Pick<Acts, 'w' | 'onDiscuss' | 'onCopy'> & { item: ReportCase }) {
  const name = item.title || plainLine(item.text);
  return (
    <View style={s.case}>
      {item.title ? <Txt strong selectable>{plainLine(item.title)}</Txt> : null}
      {item.text ? <Markdown w={w} text={item.text} onCopy={onCopy} /> : null}
      {item.action ? <Markdown w={w} text={`**${w.runs.action}** ${item.action}`} onCopy={onCopy} /> : null}
      {item.command ? (
        <View style={s.command}>
          <Txt selectable mono size="sm" style={{ flex: 1 }}>{item.command}</Txt>
          <CopyAct icon label={w.copy} done={w.copied} say={w.runs.copyCommand} text={item.command} onCopy={onCopy} />
        </View>
      ) : null}
      {item.source ? <Markdown w={w} text={item.source} onCopy={onCopy} /> : null}
      <Act kind="text" d={ICON.chat} label={w.runs.discuss} say={`${w.runs.discuss}: ${name}`} style={{ alignSelf: 'flex-end' }}
        onPress={() => onDiscuss(asked(`${w.runs.about} ${caseText(item, w.runs.action)}`))} />
    </View>
  );
}

function GroupHead({ group, w, count }: { group: Group; w: Words; count: number }) {
  const [d, color] = group === 'urgent' ? [ICON.warning, C.waiting] : group === 'important' ? [ICON.alert, C.text] : [ICON.info, C.muted];
  return (
    <View style={s.groupHead}>
      <Icon d={d} size={18} color={color} />
      <Txt strong accessibilityRole="header">{w.runs[group]}</Txt>
      <Txt muted style={NUMBERS}>{String(count)}</Txt>
    </View>
  );
}

/** The whole report inline: the lead, every group fully expanded, then all sections in their order. */
function Report({ w, view, onDiscuss, onCopy }: Pick<Acts, 'w' | 'onDiscuss' | 'onCopy'> & { view: RunView }) {
  const { report } = view;
  return (
    <View style={{ gap: 16 }}>
      {report.lead ? <Markdown w={w} text={report.lead} onCopy={onCopy} /> : null}
      {GROUPS.filter((g) => report[g].length).map((g) => (
        <View key={g}>
          <GroupHead group={g} w={w} count={report[g].length} />
          {report[g].map((c, i) => <Case key={i} w={w} item={c} onDiscuss={onDiscuss} onCopy={onCopy} />)}
        </View>
      ))}
      {report.sections.map((part, i) => (
        <Markdown key={part.id || `loose-${i}`} w={w} text={part.markdown} onCopy={onCopy} />
      ))}
    </View>
  );
}

/** What the card says when there is no finished report. */
function Trouble({ w, run, view, busy, onRun, onCopy }: Omit<Acts, 'onDiscuss'> & { run: PhoneBotRun; view: RunView }) {
  const [raw, setRaw] = useState(false);
  const { state, text } = view;
  const answer = text.answer ? <Markdown w={w} text={text.answer} onCopy={onCopy} /> : null;
  const done = view.outOfTime?.done;
  const partial = state === 'denied' ? answer : done ? <Markdown w={w} text={done} onCopy={onCopy} /> : null;
  if (state === 'running') return answer ?? <Txt>{w.runs.soon}</Txt>;
  if (state === 'skipped') {
    return (
      <View style={{ gap: 12 }}>
        <Txt>{w.runs.notWorked}</Txt>
        <Act label={w.runNow} disabled={busy} onPress={onRun} />
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {state === 'denied' ? <Txt>{w.runs.denied(text.denied)}</Txt> : (
        <>
          {run.what ? <Txt selectable>{run.what}</Txt> : null}
          {run.advice ? <Txt><Txt strong>{w.runs.todo}</Txt>{` ${run.advice}`}</Txt> : null}
        </>
      )}
      <Act kind="main" label={w.runs.again} disabled={busy} onPress={onRun} />
      {partial ? (
        <View style={{ gap: 8 }}>
          <Txt strong accessibilityRole="header">{w.runs.partial}</Txt>
          {partial}
        </View>
      ) : null}
      {state === 'failed' && text.answer ? (
        <>
          <Act kind="text" d={ICON.down} label={w.runs.details} onPress={() => setRaw(!raw)} />
          {raw ? <Txt selectable mono size="sm" muted>{text.answer}</Txt> : null}
        </>
      ) : null}
    </View>
  );
}

export function RunCard({ w, locale, now, run, busy, onRun, onDiscuss, onCopy }: Acts & { locale: string; now: number; run: PhoneBotRun }) {
  const view = readRun(run);
  const { state, report } = view;
  const written = !noReport(state);
  const others = state === 'urgent' ? report.count - report.urgent.length : 0;
  return (
    <View style={s.card} accessibilityLabel={`${w.runs.label}: ${run.title}`}>
      <View style={s.head}>
        <RunSign state={state} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt size="lg" strong accessibilityRole="header">{run.title}</Txt>
          <Txt size="sm" muted>{others > 0 ? `${run.trigger} · ${w.runs.others(others)}` : run.trigger}</Txt>
        </View>
        <Txt size="sm" muted style={NUMBERS}>{ago(run.started, now, w, locale)}</Txt>
      </View>
      {run.notes.map((note) => <Txt key={note} size="sm" color={C.waiting}>{note}</Txt>)}
      {written ? <Report w={w} view={view} onDiscuss={onDiscuss} onCopy={onCopy} /> : <Trouble w={w} run={run} view={view} busy={busy} onRun={onRun} onCopy={onCopy} />}
      {written ? (
        <View style={s.foot}>
          <Act kind="text" d={ICON.chat} label={w.runs.discussAll} onPress={() => onDiscuss(asked(`${w.runs.aboutAll}\n\n${view.text.answer}`))} />
          <CopyAct icon label={w.copy} done={w.copied} say={w.runs.copy} text={view.text.answer} onCopy={onCopy} />
          <Tap d={ICON.refresh} label={w.runs.again} disabled={busy} onPress={onRun} />
        </View>
      ) : null}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  card: { gap: 16, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: C.line, backgroundColor: C.p1 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  case: { gap: 8, paddingTop: 12, paddingBottom: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.edge },
  command: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, borderRadius: 8, backgroundColor: C.p3 },
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
}));
