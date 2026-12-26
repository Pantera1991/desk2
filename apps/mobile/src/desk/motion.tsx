import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as RN from 'react-native';
import type { Animated as AnimatedNs, StyleProp, ViewStyle } from 'react-native';
import * as Theme from '../theme';

const { View } = RN;
const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

const FALLBACK_MOTION = { fast: 140, base: 200, enter: 240, count: 260, easeOut: undefined, easeStd: undefined, easeExit: undefined };

/** Reads shared motion tokens safely even in unit tests with a minimal `../theme` mock. */
export function motionTokens() {
  return has(Theme, 'MOTION') && Theme.MOTION ? Theme.MOTION : FALLBACK_MOTION;
}

/** True when motion is enabled by system preference and the app is active. */
export function useChatMotion(): boolean {
  return has(Theme, 'useMotionActive') && typeof Theme.useMotionActive === 'function' ? Theme.useMotionActive() : false;
}

function nativeAnimated(): typeof AnimatedNs | null {
  if (!has(RN, 'Animated')) return null;
  const A = RN.Animated;
  if (!A || typeof A.Value !== 'function' || typeof A.View === 'undefined' || typeof A.timing !== 'function') return null;
  return A;
}

/**
 * Native-driver entrance (`opacity` + `translateY` + optional `scale`).
 * Renders a plain `View` with zero animation cost when `active` is false (old turns, reduced motion, backgrounded app).
 */
export function MotionEnter({
  active,
  fromY = 8,
  fromScale,
  duration,
  style,
  children,
}: {
  active: boolean;
  fromY?: number;
  fromScale?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const tokens = motionTokens();
  const A = active ? nativeAnimated() : null;
  const run = Boolean(A);
  const [anim] = useState(() => (A ? new A.Value(0) : null));

  useEffect(() => {
    if (!A || !anim) return;
    const t = A.timing(anim, {
      toValue: 1,
      duration: duration ?? tokens.enter,
      easing: tokens.easeOut,
      useNativeDriver: true,
    });
    t.start();
    return () => { t.stop(); };
  }, [A, anim, duration, tokens.easeOut, tokens.enter]);

  if (!run || !A || !anim) return style ? <View style={style}>{children}</View> : <>{children}</>;

  const transforms: ({ translateY: AnimatedNs.AnimatedInterpolation<number> } | { scale: AnimatedNs.AnimatedInterpolation<number> })[] = [];
  if (fromY !== 0) {
    transforms.push({ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [fromY, 0] }) });
  }
  if (fromScale !== undefined && fromScale !== 1) {
    transforms.push({ scale: anim.interpolate({ inputRange: [0, 1], outputRange: [fromScale, 1] }) });
  }
  const AnimView = A.View;
  return (
    <AnimView style={[style, { opacity: anim, ...(transforms.length ? { transform: transforms } : null) }]}>
      {children}
    </AnimView>
  );
}

/**
 * Soft native-driver light pulse on the single active work label.
 * Stops immediately when `active` is false (reduced motion, backgrounded app, or finished).
 */
export function MotionPulse({ active, style, children }: { active: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const A = active ? nativeAnimated() : null;
  const run = Boolean(A && typeof A.loop === 'function' && typeof A.sequence === 'function');
  const [anim] = useState(() => (run && A ? new A.Value(1) : null));

  useEffect(() => {
    if (!run || !A || !anim) return;
    const loop = A.loop(
      A.sequence([
        A.timing(anim, { toValue: 0.56, duration: 820, useNativeDriver: true }),
        A.timing(anim, { toValue: 1, duration: 820, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      anim.setValue(1);
    };
  }, [A, anim, run]);

  if (!run || !A || !anim) return style ? <View style={style}>{children}</View> : <>{children}</>;
  const AnimView = A.View;
  return <AnimView style={[style, { opacity: anim }]}>{children}</AnimView>;
}

/** Smoothly rolls line-count integers over `MOTION.count` only when `animate` is true and value changes live. */
export function useAnimatedCount(target: number, animate: boolean): number {
  const [shown, setShown] = useState(target);
  const prevRef = useRef(target);
  const mountedRef = useRef(false);

  useEffect(() => {
    const startVal = prevRef.current;
    prevRef.current = target;
    if (!mountedRef.current) {
      mountedRef.current = true;
      setShown(target);
      return;
    }
    if (!animate || startVal === target || typeof requestAnimationFrame !== 'function') {
      setShown(target);
      return;
    }
    let raf = 0;
    const dur = motionTokens().count;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(Math.round(startVal + (target - startVal) * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, animate]);

  return shown;
}
