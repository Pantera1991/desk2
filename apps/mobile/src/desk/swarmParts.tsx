import type { SwarmTone } from '@desk2/protocol';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { AgentIcon, C, Icon, ICON, IconButton, MEDIUM, Press, STRONG, T, themed, TOUCH } from './ui';

export { C } from './ui';

/** Small things that the screens of a swarm share. */
export const toneColor = (tone: SwarmTone): string => ({ work: C.done, wait: C.waiting, bad: C.minus, done: C.muted, idle: C.subtle })[tone];

/** An agent in its frame; the second frame says that it works now. */
export function SwarmLogo({ agent, size, live }: { agent: string; size: number; live?: boolean }) {
  const round = Math.round(size * 0.28);
  return (
    <View style={{ width: size, height: size }}>
      {live ? <View pointerEvents="none" style={{ position: 'absolute', top: -3, left: -3, right: -3, bottom: -3, borderRadius: round + 3, borderWidth: 1, borderColor: C.done, opacity: 0.5 }} /> : null}
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: round, borderWidth: 1, borderColor: C.edge, backgroundColor: C.raised }}>
        <AgentIcon agent={agent} size={Math.round(size * 0.62)} />
      </View>
    </View>
  );
}

/** A dot and a few words. */
export function Status({ tone, text, style }: { tone: SwarmTone; text: string; style?: StyleProp<ViewStyle> }) {
  const color = toneColor(tone);
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }, style]}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      <T look="sm" one color={tone === 'idle' ? C.muted : color} style={{ flexShrink: 1 }}>{text}</T>
    </View>
  );
}

/** A small button with its word, in the room of a finger. */
export function Pill({ d, label, say, bad, disabled, onPress }: { d?: string; label: string; say?: string; bad?: boolean; disabled?: boolean; onPress: () => void }) {
  const color = bad ? C.minus : C.text;
  return (
    <Press
      accessibilityRole="button" accessibilityLabel={say ?? label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      look={(pressed) => [s.pill, { opacity: disabled ? 0.42 : pressed ? 0.8 : 1 }]}
    >
      {d ? <Icon d={d} size={16} color={color} width={2} /> : null}
      <T look="sm" one color={color} style={STRONG}>{label}</T>
    </Press>
  );
}

/** The one thing to do at the bottom of a screen. */
export function MainButton({ d, label, disabled, onPress }: { d: string; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Press
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      look={(pressed) => [s.main, { opacity: disabled ? 0.42 : pressed ? 0.85 : 1 }]}
    >
      <Icon d={d} size={18} color={C.ink} width={2} />
      <T one color={C.ink} style={{ flexShrink: 1, fontSize: 16, lineHeight: 22, ...STRONG }}>{label}</T>
    </Press>
  );
}

export function Header({ title, note, back, onBack, children }: { title: string; note: string; back: string; onBack: () => void; children?: ReactNode }) {
  return (
    <View style={s.header}>
      <IconButton d={ICON.back} size={22} label={back} onPress={onBack} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T one accessibilityRole="header" style={STRONG}>{title}</T>
        {note ? <T look="xs" muted one accessibilityLiveRegion="polite">{note}</T> : null}
      </View>
      {children}
    </View>
  );
}

export function Block({ title, count, children, style }: { title?: string; count?: string | number; children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.block, style]}>
      {title ? (
        <View style={s.blockTop}>
          <T one accessibilityRole="header" style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, ...STRONG }}>{title}</T>
          {count === undefined ? null : <T look="sm" muted>{String(count)}</T>}
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** A name on the left, its value on the right. */
export function Fact({ name, first, children }: { name: string; first?: boolean; children: ReactNode }) {
  return (
    <View style={[s.fact, !first && s.ruled]}>
      <T look="sm" muted style={{ flexShrink: 0 }}>{name}</T>
      <View style={s.value}>{children}</View>
    </View>
  );
}

/** A few views of one thing in one frame; the chosen one stands out. */
export function Views<Id extends string>({ name, items, value, onPick, small }: { name: string; items: [Id, string][]; value: Id; onPick: (id: Id) => void; small?: boolean }) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={name} style={[s.views, small && s.smallViews]}>
      {items.map(([id, label]) => (
        <Pressable
          key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: id === value }} onPress={() => onPick(id)} hitSlop={{ top: 4, bottom: 4 }}
          style={[s.view, id === value && { backgroundColor: C.raised, borderColor: C.edge }]}
        >
          <T look="sm" one maxFontSizeMultiplier={1.15} color={id === value ? C.text : C.muted} style={MEDIUM}>{label}</T>
        </Pressable>
      ))}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  pill: { minHeight: TOUCH, flexShrink: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12, borderRadius: 8, backgroundColor: C.raised },
  main: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 20, borderRadius: 8, backgroundColor: C.cta },
  header: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4, paddingLeft: 4, paddingRight: 12 },
  block: { padding: 16, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.card },
  blockTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  fact: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  ruled: { borderTopWidth: 1, borderTopColor: C.line },
  value: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  views: { flexDirection: 'row', gap: 4, marginTop: 4, marginHorizontal: 16, marginBottom: 8, padding: 4, borderRadius: 12, backgroundColor: C.card },
  smallViews: { marginTop: 0, marginHorizontal: 0, marginBottom: 4 },
  view: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderRadius: 8, borderWidth: 1, borderColor: 'transparent' },
}));
