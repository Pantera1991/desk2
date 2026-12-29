import type { PhoneInbox } from '@desk2/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])) }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ ...env.names('Pressable', 'ScrollView', 'Text', 'View'), StyleSheet: { create: (s: unknown) => s }, Platform: { OS: 'android' }, useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }) }));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./BotFace', () => env.names('BotFace'));
vi.mock('./ListScreens', () => env.names('Limits'));
vi.mock('./Talks', () => env.names('TalkLine'));
vi.mock('./ui', () => ({
  C: {}, ICON: {}, NARROW: 400, STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(),
  ...env.names('Badge', 'Button', 'Count', 'Empty', 'Group', 'Icon', 'IconButton', 'Link', 'Mark', 'Page', 'Row', 'Scroll', 'SearchField', 'SwitchRow', 'T', 'Top'),
}));

import { HomeScreen } from './Home';
import { InboxScreen } from './Inbox';
import { inboxWords } from './inboxWords';
import type { Wait } from './logic';
import { words } from './words';

const w = words('en');
const none = () => {};
let shown: ReturnType<typeof mount>;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { shown.unmount(); vi.useRealTimers(); });

/** Two requests, one under the other. The first is answered, and the second, on the screen for long, moves under the finger. */
async function tapTwice(gap: number, name: string, screen: (left: string[], answer: (id: string) => void) => unknown) {
  let left = ['a', 'b'];
  const answered: string[] = [];
  shown = mount(() => screen(left, (id) => { answered.push(id); left = left.filter((x) => x !== id); }));
  const first = () => shown.all('Button').find((b) => b.props.label === name)!.props;
  first();
  await vi.advanceTimersByTimeAsync(5000);
  expect(first().disabled).toBe(false);
  first().onPress();
  first();
  await vi.advanceTimersByTimeAsync(gap);
  if (!first().disabled) first().onPress();
  expect(answered).toEqual(['a']);
  // The next one can be answered when it was looked at.
  await vi.advanceTimersByTimeAsync(5000);
  expect(first().disabled).toBe(false);
}

const start = (left: string[], answer: (id: string) => void) => (
  <HomeScreen
    w={w} locale="en" now={0} greeting="" note="" online loading={false} message={null} banner={null} busy={false} places={[]} talks={[]} usage={[]} toReview={0} listed={0} onList={none}
    waits={left.map((id): Wait => ({ id, request: id, kind: 'approval', title: id, text: '', code: `run ${id}`, whole: true }))} onAllow={(x) => answer(x.id)} onReject={(x) => answer(x.id)}
    onWait={none} onNew={none} onTalks={none} onTalk={none} onVoice={none} onOpen={none} onSessions={none} onAccounts={none} onMockups={none} onSearch={none}
  />
);
const notices = (kind: 'approval' | 'question') => (left: string[], answer: (id: string) => void) => {
  const rows = left.map((id) => ({
    id, chat: id, kind, name: id, project: '', agent: 'claude', child: false, at: 0, text: 'Which?', command: '', answers: kind === 'question' ? ['Yes'] : [], request: id, via: 'chat', cut: false, fresh: true, done: null, part: 'waiting', card: true, muted: false,
  }));
  return (
    <InboxScreen
      w={w} i={inboxWords('en')} locale="en" now={0} inbox={{ locked: false, rows, dots: [], muted: [], off: [] } as unknown as PhoneInbox} message={null} banner={null} bots={[]} rights online busy={false}
      onAnswer={(n) => answer(n.id)} onOpen={none} onRead={none} onSettings={none} onBack={none}
    />
  );
};

it.each([300, 600, 1000])('a second tap after %i ms does not answer the request that moved under the finger', async (gap) => {
  for (const [name, screen] of [[w.allow, start], [w.reject, start], [w.allow, notices('approval')], [w.reject, notices('approval')], ['Yes', notices('question')]] as const) {
    await tapTwice(gap, name, screen);
    shown.unmount();
  }
});
