import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush, mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])) }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  ...env.names('Image', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'),
  PanResponder: { create: () => ({ panHandlers: {} }) },
  StyleSheet: { create: (s: unknown) => s },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  ...env.names('Circle', 'Line', 'Path', 'Polyline', 'Rect', 'Text'),
}));
vi.mock('../theme', () => ({ FONTS: {} }));
vi.mock('./ui', () => ({ TOUCH: 48, Press: 'Pressable',
  C: { bg: '#000', text: '#fff', muted: '#999', ink: '#000', cta: '#fff', accent: '#0af', done: '#0f0', minus: '#f00', waiting: '#fa0', p1: '#111', p2: '#222', p3: '#333' },
  ICON: {},
  STRONG: {},
  themed: (make: () => unknown) => make(),
  ...env.names('Icon'),
}));
vi.mock('./chatKit', () => ({ TOUCH: 48, Press: 'Pressable',
  NUMBERS: {},
  CopyAct: 'CopyAct',
  Txt: ({ children, ...rest }: { children?: unknown }) => ({ type: 'Text', props: { ...rest, children } }),
}));

import { MobileChatCard } from './ChatCards';
import { words } from './words';

let runtime: ReturnType<typeof mount> | undefined;
afterEach(() => {
  runtime?.unmount();
  runtime = undefined;
});

describe('MobileChatCard', () => {
  const w = words('pl');

  it('renders decision card and sends reply text once on double tap', async () => {
    const onSendText = vi.fn();
    const raw = JSON.stringify({
      karta: 'sprawy',
      tytul: 'Co czeka',
      pozycje: [{ id: 'a', gdzie: 'Filtr', pytanie: 'Włączyć?', krotko: 'Filtr', opcje: ['Tak', 'Nie'] }],
    });
    runtime = mount(() => <MobileChatCard w={w} raw={raw} onCopy={async () => true} actions={{ onSendText, locale: 'pl' }} />);
    await flush();
    const tak = runtime.all('Pressable').find((el) => JSON.stringify(el.props.children).includes('Tak'))!;
    tak.props.onPress();
    await flush();
    const send = runtime.all('Pressable').find((el) => JSON.stringify(el.props.children).includes('Wyślij odpowiedź'))!;
    send.props.onPress();
    send.props.onPress();
    expect(onSendText).toHaveBeenCalledTimes(1);
    expect(onSendText).toHaveBeenCalledWith('Filtr: tak');
  });

  it('falls back safely to text for invalid JSON', async () => {
    runtime = mount(() => <MobileChatCard w={w} raw='{"karta":"prace","tekst":"Tekst awaryjny",' onCopy={async () => true} actions={{ locale: 'pl' }} />);
    await flush();
    const text = runtime.texts().join(' ');
    expect(text).toContain('Tekst awaryjny');
    expect(text).toContain('błędne dane');
  });

  it('renders all remaining card kinds without crashing', async () => {
    const samples = [
      { karta: 'prace', tytul: 'Prace', pozycje: [{ nazwa: 'Zadanie', stan: 'trwa', kroki: [2, 4], teraz: 'Koduje' }] },
      { karta: 'wykres', tytul: 'Wykres', jednostka: 'min', os: ['pn', 'wt'], serie: [{ nazwa: 'A', v: [4, 2] }] },
      { karta: 'os', tytul: 'Oś', od: 600, do: 700, pozycje: [{ nazwa: 'Kod', od: 605, do: 650, rodzaj: 'praca' }] },
      { karta: 'porownanie', tytul: 'Porównanie', przed: 'a.png', po: 'b.png', zmiany: ['Nowy układ'] },
      { karta: 'schemat', tytul: 'Schemat', wezly: [{ id: 'a', nazwa: 'A', opis: 'Opis A' }, { id: 'b', nazwa: 'B', opis: 'Opis B' }], linie: [['a', 'b', 'dane']] },
      { karta: 'rysunek', tytul: 'Rysunek', w: 400, h: 240, opis: 'Prosty prostokąt', kreski: [['l', 10, 10, 200, 10]] },
    ];
    for (const sample of samples) {
      runtime = mount(() => <MobileChatCard w={w} raw={JSON.stringify(sample)} onCopy={async () => true} actions={{ locale: 'pl' }} />);
      await flush();
      expect(runtime.texts().join(' ')).toContain(sample.tytul);
      runtime.unmount();
      runtime = undefined;
    }
  });
});
