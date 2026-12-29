import type { PhoneBotRun } from '@desk2/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])) }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'View'),
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 }, Platform: { OS: 'android' }, useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }), Linking: { openURL: async () => {} },
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', ...env.names('Defs', 'LinearGradient', 'Rect', 'Stop') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./ui', () => ({ C: {}, ICON: {}, TOUCH: 48, NARROW: 400, Press: 'Pressable', Alive: 'Alive', STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), ...env.names('Icon', 'Spinner') }));

import { RunCard, RunSign } from './RunCard';
import { words } from './words';

const w = words('en');
const now = new Date(2026, 11, 25, 12, 0).getTime();
const report = `claude / opus / high: auto
Tokeny: 12
The shop works, but payments need a look.

## Pilne
- **Card payments fail.** 14 failed tries. Zrób: switch the gateway. \`shop gateway backup\`

## Ważne
- **The mail queue grows.** 120 messages wait.

## Do wiadomości
- The backup went through.

## Numbers
Orders: 41.`;
const run = (more: Partial<PhoneBotRun> = {}): PhoneBotRun =>
  ({ id: 'r1', status: 'ok', trigger: 'Schedule', started: now - 60_000, ended: now, summary: report, title: '1 urgent case', notes: [], ...more });

let shown: ReturnType<typeof mount>;
afterEach(() => shown?.unmount());
const spies = () => ({ onRun: vi.fn(), onDiscuss: vi.fn(), onCopy: vi.fn(async (_: string) => true) });
function card(of: PhoneBotRun) {
  const on = spies();
  shown = mount(() => <RunCard w={w} locale="en" now={now} run={of} busy={false} {...on} />);
  return { ...shown, on, said: () => shown.texts().join('\n') };
}

describe('the card of a run', () => {
  it('shows all groups fully expanded inline', () => {
    const { said, texts, press, on } = card(run());
    expect(texts()).toEqual(expect.arrayContaining(['1 urgent case', 'Urgent', 'Card payments fail', 'The mail queue grows', 'Important', 'For information']));
    expect(said()).toContain('switch the gateway.');
    expect(said()).toContain('The backup went through.');
    expect(said()).toContain('Orders: 41.');
    press('Discuss: Card payments fail').onPress();
    expect(on.onDiscuss).toHaveBeenCalledWith('Let us discuss this case from the report: Card payments fail. 14 failed tries. Action: switch the gateway.');
  });

  it('says why a run failed and offers to run it again', () => {
    const { said, press, on } = card(run({ status: 'failed', summary: '-32603: no output', title: 'No report', what: 'The model did not answer.', advice: 'run it again.' }));
    expect(said()).toContain('The model did not answer.');
    expect(said()).toContain('run it again.');
    expect(said()).not.toContain('-32603');
    press('Technical details').onPress();
    expect(said()).toContain('-32603: no output');
    press('Run again').onPress();
    expect(on.onRun).toHaveBeenCalled();
  });

  it('shows what a run out of time had done', () => {
    const summary = 'claude / opus / high: auto\nTimed out after 30 minutes. The model was writing when it was stopped.\nSteps done: 4 (running commands).\n\nThe last thing the bot wrote:\n\nTwo sources checked.';
    const { said } = card(run({ status: 'failed', summary, title: 'No report', what: 'Desk stops a run after 30 minutes. The model was writing when it was stopped.', advice: 'run it again.' }));
    expect(said()).toContain('The model was writing when it was stopped.');
    expect(said()).toContain(w.runs.partial);
    expect(said()).toContain('Two sources checked.');
    expect(said()).not.toContain('claude / opus');
  });

  it('keeps a title with stars or two lines free of Markdown signs', () => {
    const { texts } = card(run({ summary: '## Pilne\n- **Error in src/*.ts\nsecond line.** Look.' }));
    expect(texts().join('\n')).not.toContain('**');
    expect(texts()).toContain('Error in src/*.ts second line');
  });

  it('asks about a long report within what the computer takes', () => {
    const { press, on } = card(run({ summary: `## Pilne\n- ${'ż'.repeat(9000)}\n\n## Notes\n${'€'.repeat(9000)}` }));
    press(`Discuss: ${'ż'.repeat(9000)}`).onPress();
    press('Discuss in chat').onPress();
    for (const [said] of on.onDiscuss.mock.calls) expect(Buffer.byteLength(said as string)).toBeLessThanOrEqual(8192);
    expect(on.onDiscuss).toHaveBeenCalledTimes(2);
  });

  it('shows partial work of a denied or running report without truncation', () => {
    const { said, all } = card(run({ status: 'failed', summary: 'claude / opus / high: auto\nTokeny: 1\nBrak uprawnień: Bash\nHalf of the report.' }));
    expect(said()).toContain('Half of the report.');
    expect(all('Modal')).toHaveLength(0);
  });

  it('shows a running report without truncation', () => {
    const { said, all } = card(run({ status: 'running', summary: 'Half of the report.' }));
    expect(said()).toContain('Half of the report.');
    expect(all('Modal')).toHaveLength(0);
  });

  it('keeps the warnings of the run on the card', () => {
    const { texts } = card(run({ notes: ['It was due at 7:00.'] }));
    expect(texts().filter((t) => t === 'It was due at 7:00.')).toHaveLength(1);
  });

  it('draws a state that a newer Desk may send', () => {
    shown = mount(() => <RunSign state={'later' as never} />);
    expect(shown.all('Icon')).toHaveLength(1);
  });

  it('shows a report without cases as a document', () => {
    const { texts, all } = card(run({ summary: '## Opinions\n\nA calm week.', title: 'Report' }));
    expect(texts()).toEqual(expect.arrayContaining(['Report', 'Opinions', 'A calm week.']));
    expect(all('Modal')).toHaveLength(0);
  });

  it('shows a report longer than 420 chars with all three groups and sections fully inline', () => {
    const long = [
      '## Pilne',
      '- **Urgent case one.** ' + 'x'.repeat(200),
      '- **Urgent case two.** ' + 'y'.repeat(100),
      '',
      '## Ważne',
      '- **Important case.** ' + 'z'.repeat(150),
      '',
      '## Do wiadomości',
      '- Info case one. ' + 'a'.repeat(80),
      '- Info case two. ' + 'b'.repeat(80),
      '',
      '## Section Alpha',
      'Some text in section alpha. ' + 'c'.repeat(100),
      '',
      '## Section Beta',
      'Some text in section beta. ' + 'd'.repeat(100),
    ].join('\n');
    expect(long.length).toBeGreaterThan(420);
    const { said, texts, all } = card(run({ summary: long, title: 'Long report' }));
    // All three groups are present with their cases
    expect(texts()).toEqual(expect.arrayContaining(['Urgent', 'Important', 'For information']));
    expect(said()).toContain('Urgent case one');
    expect(said()).toContain('Urgent case two');
    expect(said()).toContain('Important case');
    expect(said()).toContain('Info case one.');
    expect(said()).toContain('Info case two.');
    // All sections are present
    expect(said()).toContain('Section Alpha');
    expect(said()).toContain('Section Beta');
    expect(said()).toContain('Some text in section alpha.');
    expect(said()).toContain('Some text in section beta.');
    // No read button, no Modal
    expect(all('Modal')).toHaveLength(0);
    expect(all('Pressable').filter((p) => p.props.accessibilityLabel === 'Read the whole report')).toHaveLength(0);
  });
});
