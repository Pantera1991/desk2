import * as SecureStore from 'expo-secure-store';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Appearance, AppState, Easing } from 'react-native';
import { setColors, type LookId } from './desk/colors';

/** The letters of Desk on the computer. The files are built into the app (`expo-font` in app.json), under one name for all weights. */
export const FONTS = { sans: 'Inter', mono: 'JetBrains Mono' };

const bezier = (x1: number, y1: number, x2: number, y2: number) =>
  typeof Easing?.bezier === 'function' ? Easing.bezier(x1, y1, x2, y2) : undefined;

/** Shared chat motion timings (ms) and curves; matches desktop `styles/motion.css`. */
export const MOTION = {
  fast: 140,
  base: 200,
  enter: 240,
  count: 260,
  easeOut: bezier(0.22, 1, 0.36, 1),
  easeStd: bezier(0.2, 0, 0, 1),
  easeExit: bezier(0.3, 0, 0.8, 0.15),
} as const;

const KEY = 'desk2.theme';

interface ThemeContextValue {
  look: LookId;
  setLook: (look: LookId) => void;
  reducedMotion: boolean;
  appActive: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [look, setLook] = useState<LookId>('obsidian');
  const [reducedMotion, setReducedMotion] = useState(false);
  const [appActive, setAppActive] = useState(() => (AppState?.currentState ?? 'active') === 'active');
  setColors(look);

  useEffect(() => {
    let active = true;
    SecureStore.getItemAsync(KEY).then((v) => { if (active && v === 'light') setLook(v); }).catch(() => {});
    AccessibilityInfo?.isReduceMotionEnabled?.().then((v) => { if (active) setReducedMotion(v); }).catch(() => {});
    const motionSub = AccessibilityInfo?.addEventListener?.('reduceMotionChanged', setReducedMotion);
    const appSub = AppState?.addEventListener?.('change', (state) => {
      if (active) setAppActive(state === 'active');
    });
    return () => {
      active = false;
      motionSub?.remove?.();
      appSub?.remove?.();
    };
  }, []);

  // The questions, the keyboard and the pickers of the phone itself follow the theme of Desk.
  useEffect(() => { Appearance?.setColorScheme?.(look === 'light' ? 'light' : 'dark'); }, [look]);

  const value = useMemo<ThemeContextValue>(() => ({
    look,
    setLook: (next) => {
      setLook(next);
      SecureStore.setItemAsync(KEY, next).catch(() => {});
    },
    reducedMotion,
    appActive,
  }), [look, reducedMotion, appActive]);

  return React.createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}

/** True only when motion is allowed by system settings and the app is in the foreground. Safe outside ThemeProvider. */
export function useMotionActive(): boolean {
  const ctx = useContext(ThemeContext);
  if (!ctx) return false;
  return !ctx.reducedMotion && ctx.appActive;
}
