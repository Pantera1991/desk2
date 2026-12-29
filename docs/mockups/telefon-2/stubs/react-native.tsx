// react-native in the browser: react-native-web, with the parts of a real phone that it leaves out: the platform, the
// sizes of the system (letters, keyboard, bars), the "Back" of Android and the questions of the system.
import React, { useEffect, useState, type ReactNode } from 'react';
import * as Web from 'react-native-web';
export * from 'react-native-web';

const S = () => (window as any).__scene as { os: 'android' | 'ios'; letters: number };
export const Platform = {
  ...(Web as any).Platform,
  get OS() { return S().os; }, get Version() { return S().os === 'android' ? 36 : '27.0'; },
  select: (o: any) => o[S().os] ?? o.native ?? o.default,
};

/** Larger letters, as the owner set them in the phone. */
const bigger = (style: any, limit?: number) => {
  const by = Math.min(S().letters, limit || 9);
  const flat = (Web as any).StyleSheet.flatten(style) ?? {};
  if (by === 1) return flat;
  return { ...flat, ...(flat.fontSize && { fontSize: flat.fontSize * by }), ...(flat.lineHeight && { lineHeight: flat.lineHeight * by }) };
};
export const useWindowDimensions = () => ({ ...(Web as any).useWindowDimensions(), fontScale: S().letters });
export const PixelRatio = { ...(Web as any).PixelRatio, get: () => (Web as any).PixelRatio.get(), getFontScale: () => S().letters };
const Inside = React.createContext(false);
export function Text({ style, maxFontSizeMultiplier, allowFontScaling, adjustsFontSizeToFit, minimumFontScale, ...rest }: any) {
  const inside = React.useContext(Inside);
  const W = (Web as any).Text;
  return <Inside.Provider value><W {...rest} dir={undefined} style={inside && !style ? undefined : bigger(style, allowFontScaling === false ? 1 : maxFontSizeMultiplier)} /></Inside.Provider>;
}

/** The keyboard: drawn under the app while something is written. */
let height = 0;
const watch = new Set<(h: number) => void>();
export const setKeyboard = (h: number) => { if (h === height) return; height = h; watch.forEach((run) => run(h)); };
export const onKeyboard = (run: (h: number) => void) => { watch.add(run); };
const useKeyboard = () => { const [h, set] = useState(height); useEffect(() => { watch.add(set); return () => void watch.delete(set); }, []); return h; };
export const Keyboard = {
  dismiss: () => { (document.activeElement as HTMLElement | null)?.blur(); setKeyboard(0); }, isVisible: () => height > 0,
  addListener: (name: string, run: (e: any) => void) => { const on = (h: number) => { if (/Show/.test(name) === h > 0) run({ endCoordinates: { height: h } }); }; watch.add(on); return { remove: () => void watch.delete(on) }; },
};
export function KeyboardAvoidingView({ behavior, keyboardVerticalOffset, style, children, ...rest }: any) {
  const h = useKeyboard();
  const V = (Web as any).View;
  return <V {...rest} style={[style, h ? { paddingBottom: h } : null]}>{children}</V>;
}
export const TextInput = React.forwardRef(function TextInput({ style, maxFontSizeMultiplier, allowFontScaling, onFocus, onBlur, ...rest }: any, ref: any) {
  const W = (Web as any).TextInput;
  return (
    <W
      {...rest} ref={ref} style={[bigger(style), { outlineStyle: 'none' }]} rows={rest.multiline ? 1 : undefined}
      onFocus={(e: any) => { setKeyboard((window as any).__scene.keyboard); onFocus?.(e); }} onBlur={(e: any) => { setTimeout(() => { if (!/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) setKeyboard(0); }); onBlur?.(e); }}
    />
  );
});

/** What a finger can reach: the check of the buttons reads it from here. */
export const Pressable = React.forwardRef(function Pressable({ hitSlop, android_ripple, dataSet, ...rest }: any, ref: any) {
  const W = (Web as any).Pressable;
  const slop = typeof hitSlop === 'number' ? { top: hitSlop, bottom: hitSlop, left: hitSlop, right: hitSlop } : hitSlop;
  return <W {...rest} ref={ref} hitSlop={hitSlop} dataSet={{ ...dataSet, press: '1', ...(slop && { slop: [slop.top ?? 0, slop.right ?? 0, slop.bottom ?? 0, slop.left ?? 0].join(' ') }) }} />;
});

const backs: (() => boolean)[] = [];
export const BackHandler = { addEventListener: (_: string, run: () => boolean) => { backs.push(run); return { remove: () => { const i = backs.indexOf(run); if (i >= 0) backs.splice(i, 1); } }; }, exitApp: () => {} };
/** The gesture "Back" of the phone. */
export const goBack = () => { for (let i = backs.length - 1; i >= 0; i -= 1) if (backs[i]()) return true; return false; };

export const Alert = { alert: (title: string, text?: string, buttons?: any[]) => { const yes = buttons?.find((b) => b.style !== 'cancel'); if (!buttons || window.confirm(`${title}\n\n${text ?? ''}`)) yes?.onPress?.(); } };
export const AppState = { currentState: 'active', isAvailable: true, addEventListener: () => ({ remove: () => {} }) };
export const Settings = { get: () => undefined, set: () => {} };
export const Linking = { openURL: async () => {}, openSettings: async () => {}, getInitialURL: async () => null, canOpenURL: async () => true, addEventListener: () => ({ remove: () => {} }) };
export const Vibration = { vibrate: () => {}, cancel: () => {} };
export const AccessibilityInfo = { ...(Web as any).AccessibilityInfo, announceForAccessibility: () => {}, isReduceMotionEnabled: async () => !!(window as any).__scene.still, isScreenReaderEnabled: async () => false, addEventListener: () => ({ remove: () => {} }) };
export const PermissionsAndroid = { PERMISSIONS: {}, RESULTS: { GRANTED: 'granted' }, check: async () => true, request: async () => 'granted', requestMultiple: async () => ({}) };
export const NativeModules = {}, TurboModuleRegistry = { get: () => null, getEnforcing: () => null };
export const requireNativeComponent = () => () => null;
export type { ReactNode };
