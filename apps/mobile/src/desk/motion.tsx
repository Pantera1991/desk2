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
 * Locks its wrapper type at mount so changing `active` (response end, background/foreground, reduced motion)
 * never swaps `Animated.View` <-> `View`/`Fragment` and never remounts children.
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
  const [mount] = useState(() => {
    const A = active ? nativeAnimated() : null;
    return { A, anim: A ? new A.Value(0) : null, duration: duration ?? tokens.enter, easing: tokens.easeOut };
  });

  useEffect(() => {
    const { A, anim } = mount;
    if (!A || !anim) return;
    const t = A.timing(anim, {
      toValue: 1,
      duration: mount.duration,
      easing: mount.easing,
      useNativeDriver: true,
    });
    t.start();
    return () => { t.stop(); };
  }, [mount]);

  // If motion is turned off while an entrance is mid-flight, finish immediately without changing the wrapper.
  useEffect(() => {
    if (!active && mount.anim) mount.anim.setValue(1);
  }, [active, mount]);

  if (!mount.A || !mount.anim) return style ? <View style={style}>{children}</View> : <>{children}</>;

  const transforms: ({ translateY: AnimatedNs.AnimatedInterpolation<number> } | { scale: AnimatedNs.AnimatedInterpolation<number> })[] = [];
  if (fromY !== 0) {
    transforms.push({ translateY: mount.anim.interpolate({ inputRange: [0, 1], outputRange: [fromY, 0] }) });
  }
  if (fromScale !== undefined && fromScale !== 1) {
    transforms.push({ scale: mount.anim.interpolate({ inputRange: [0, 1], outputRange: [fromScale, 1] }) });
  }
  const AnimView = mount.A.View;
  return (
    <AnimView style={[style, { opacity: mount.anim, ...(transforms.length ? { transform: transforms } : null) }]}>
      {children}
    </AnimView>
  );
}

/**
 * Soft native-driver light pulse on the single active work label.
 * Keeps a stable wrapper across `active` toggles so background/foreground never remounts children;
 * stops the loop immediately and resets opacity to 1 whenever `active` is false.
 */
export function MotionPulse({ active, style, children }: { active: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const [mount] = useState(() => {
    const A = nativeAnimated();
    const canLoop = Boolean(A && typeof A.loop === 'function' && typeof A.sequence === 'function');
    return { A: canLoop ? A : null, anim: canLoop && A ? new A.Value(1) : null };
  });

  useEffect(() => {
    const { A, anim } = mount;
    if (!active || !A || !anim) {
      anim?.setValue(1);
      return;
    }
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
  }, [active, mount]);

  if (!mount.A || !mount.anim) return style ? <View style={style}>{children}</View> : <>{children}</>;
  const AnimView = mount.A.View;
  return <AnimView style={[style, { opacity: mount.anim }]}>{children}</AnimView>;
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
