import { afterEach, describe, expect, it, vi } from 'vitest';

const state = {
  os: 'android',
  opened: [] as string[],
};

vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  get Platform() { return { OS: state.os }; },
  Linking: { openURL: async (url: string) => { state.opened.push(url); } },
}));
vi.mock('../desk/ui', () => ({ Card: 'Card', Group: 'Group', Row: 'Row' }));

import { UpdateRow } from './UpdateRow';
import { words } from '../desk/words';
import { createRuntime } from '../testing/hookRuntime';

const originalChannel = process.env.EXPO_PUBLIC_DESK_CHANNEL;

afterEach(() => {
  state.os = 'android';
  state.opened = [];
  if (originalChannel === undefined) delete process.env.EXPO_PUBLIC_DESK_CHANNEL;
  else process.env.EXPO_PUBLIC_DESK_CHANNEL = originalChannel;
});

describe('UpdateRow', () => {
  const w = words('en');
  const render = (props: Parameters<typeof UpdateRow>[0]) => createRuntime().render(() => UpdateRow(props));

  it('renders nothing in the dev build via channel env', () => {
    process.env.EXPO_PUBLIC_DESK_CHANNEL = 'dev';
    expect(render({ w, group: w.updates })).toBeNull();
  });

  it('renders nothing when running as the dev Android package, even if channel says play', () => {
    process.env.EXPO_PUBLIC_DESK_CHANNEL = 'play';
    expect(render({ w, group: w.updates, androidPackage: 'app.desk2.mobile.dev' })).toBeNull();
  });

  it('renders the Play update row for the store Android package', () => {
    process.env.EXPO_PUBLIC_DESK_CHANNEL = 'play';
    const tree = render({ w, group: w.updates, androidPackage: 'app.desk2.mobile' }) as any;
    expect(tree).not.toBeNull();
    expect(tree.type).toBe('Group');
    expect(tree.props.name).toBe(w.updates);
  });
});
