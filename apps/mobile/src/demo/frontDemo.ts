import type { FrontSnapshot } from '@desk2/protocol';

const DEMO_BEFORE_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#FAF8F3"/><rect width="320" height="28" fill="#EFEAE0"/><text x="14" y="18" font-family="sans-serif" font-size="11" font-weight="700" fill="#264B37">Flower Shop · Cart</text><rect x="14" y="122" width="330" height="32" rx="8" fill="#264B37" stroke="#C53030" stroke-width="2"/><text x="26" y="142" font-family="sans-serif" font-size="12" font-weight="600" fill="#FFFFFF">Pay and place order →</text></svg>',
  );

const DEMO_AFTER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#FAF8F3"/><rect width="320" height="28" fill="#EFEAE0"/><text x="14" y="18" font-family="sans-serif" font-size="11" font-weight="700" fill="#264B37">Flower Shop · Cart</text><rect x="14" y="122" width="292" height="32" rx="8" fill="#264B37" stroke="#2F855A" stroke-width="2"/><text x="160" y="142" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="600" fill="#FFFFFF">Pay and place order</text></svg>',
  );

/** Demo FrontSnapshot for the flower-shop project in `apps/mobile/src/demo` (no real names or accounts). */
export function demoFrontSnapshot(locale: string): FrontSnapshot {
  const en = locale.toLowerCase().startsWith('en');
  return {
    project: {
      root: '/demo/flower-shop',
      dir: '',
      label: 'React + Vite',
      start: 'pnpm dev',
      screens: 6,
      sizes: ['desktop', 'phone'],
      themes: ['light', 'dark'],
      languages: ['pl', 'en'],
      dataModes: ['normal', 'empty'],
      allowed: true,
    },
    run: {
      id: 'demo-run-1',
      scope: 'all',
      changedFiles: [],
      phase: 'done',
      startedAt: 1_700_000_000_000,
      ms: 42_000,
      states: 6,
      views: 48,
      checked: 48,
      changed: 4,
      problems: 2,
      skipped: [],
    },
    states: [
      {
        id: 'st-cart',
        screen: en ? 'Cart' : 'Koszyk',
        name: '',
        steps: [{ act: 'open', target: '/cart' }],
        files: ['src/pages/Cart.tsx'],
      },
      {
        id: 'st-catalog',
        screen: en ? 'Catalog' : 'Katalog',
        name: '',
        steps: [{ act: 'open', target: '/catalog' }],
        files: ['src/pages/Catalog.tsx'],
      },
    ],
    views: [
      {
        id: 'v-cart-phone',
        state: 'st-cart',
        size: 'phone',
        theme: 'light',
        language: en ? 'en' : 'pl',
        data: 'normal',
        status: 'problem',
        changed: true,
        shot: { name: 'demo-cart-before', width: 390, height: 844 },
        before: { name: 'demo-cart-before', width: 390, height: 844 },
      },
      {
        id: 'v-catalog-phone',
        state: 'st-catalog',
        size: 'phone',
        theme: 'dark',
        language: en ? 'en' : 'pl',
        data: 'normal',
        status: 'problem',
        changed: false,
        shot: { name: 'demo-catalog-before', width: 390, height: 844 },
      },
    ],
    problems: [
      {
        id: 'demo-prob-1',
        kind: 'off-screen',
        severity: 'high',
        title: {
          pl: 'Przycisk „Zapłać” wychodzi poza ekran telefonu',
          en: 'The “Pay” button extends past the phone screen',
        },
        places: [{ view: 'v-cart-phone', rects: [{ x: 14, y: 122, width: 330, height: 32 }] }],
        file: 'src/pages/Cart.tsx',
        line: 84,
        status: 'new',
      },
      {
        id: 'demo-prob-2',
        kind: 'text-cut',
        severity: 'medium',
        title: {
          pl: 'Nazwa filtru bukietów jest ucięta na małym ekranie',
          en: 'Bouquet filter label is cut off on small screens',
        },
        places: [{ view: 'v-catalog-phone', rects: [{ x: 12, y: 64, width: 140, height: 24 }] }],
        file: 'src/pages/Catalog.tsx',
        line: 42,
        status: 'new',
      },
    ],
  };
}

export function getDemoMobileShot(shotName: string): string {
  return shotName.includes('after') ? DEMO_AFTER_SVG : DEMO_BEFORE_SVG;
}
