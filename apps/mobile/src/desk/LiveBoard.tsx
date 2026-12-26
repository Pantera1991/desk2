import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import {
  computeSliderTickRatio,
  describeBoard,
  describeBoardChange,
  diffSuffixLabel,
  evaluateComparison,
  formatBoardAmount,
  formatPricingFormula,
  getSlidersMap,
  pluralPl,
  winnerBadgeLabel,
  type BoardCompareElement,
  type BoardElement,
  type BoardListElement,
  type BoardMark,
  type BoardNoteElement,
  type BoardSliderElement,
  type BoardState,
  type BoardTasksElement,
  type BoardTimelineElement,
} from '@desk2/protocol';
import { FONTS, useTheme } from '../theme';
import { C, themed } from './colors';

export interface MobileLiveBoardProps {
  state: BoardState;
  onSliderChange?: (sliderId: string, value: number) => void;
  /** Override theme reducedMotion (useful in preview or tests). */
  reducedMotion?: boolean;
  /** Compact header when embedded inside a card. */
  compact?: boolean;
  /** Optional subtitle in header (e.g. speaker state). */
  subtitle?: string;
  locale?: 'pl' | 'en';
}

const STROKE_LEN = 120;

const AnimatedPath =
  typeof Animated?.createAnimatedComponent === 'function'
    ? Animated.createAnimatedComponent(Path)
    : null;

/** Hand-drawn SVG path that animates from start to end unless reducedMotion is on. */
function HandPath({
  d,
  color,
  strokeWidth = 2.4,
  reducedMotion,
  duration = 320,
}: {
  d: string;
  color: string;
  strokeWidth?: number;
  reducedMotion: boolean;
  duration?: number;
}) {
  const [progress] = useState(() => new Animated.Value(reducedMotion ? 0 : STROKE_LEN));

  useEffect(() => {
    if (reducedMotion || !AnimatedPath) {
      progress.setValue(0);
      return;
    }
    progress.setValue(STROKE_LEN);
    const anim = Animated.timing(progress, {
      toValue: 0,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    anim.start();
    return () => anim.stop();
  }, [d, duration, progress, reducedMotion]);

  if (reducedMotion || !AnimatedPath) {
    return (
      <Path
        d={d}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    );
  }

  return (
    <AnimatedPath
      d={d}
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      strokeDasharray={`${STROKE_LEN} ${STROKE_LEN}`}
      strokeDashoffset={progress}
    />
  );
}

function HandCheckMark({ color, reducedMotion }: { color: string; reducedMotion: boolean }) {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" accessibilityElementsHidden>
      <HandPath d="M4.5 12.8 C7 15.2 8.4 16.9 9.7 18.2 C12.4 13.6 15.6 9.2 19.6 5.4" color={color} strokeWidth={2.5} reducedMotion={reducedMotion} />
    </Svg>
  );
}

function HandCircleMark({ color, reducedMotion }: { color: string; reducedMotion: boolean }) {
  return (
    <View pointerEvents="none" style={styles.circleOverlay}>
      <Svg width="100%" height="100%" viewBox="0 0 220 72" preserveAspectRatio="none" fill="none" accessibilityElementsHidden>
        <HandPath
          d="M18 11 C68 3 162 4 204 12 C216 20 215 54 202 62 C156 69 54 68 14 58 C4 48 6 19 23 11"
          color={color}
          strokeWidth={2.6}
          reducedMotion={reducedMotion}
          duration={420}
        />
      </Svg>
    </View>
  );
}

function HandArrowMark({ color, reducedMotion }: { color: string; reducedMotion: boolean }) {
  return (
    <Svg width={26} height={18} viewBox="0 0 32 20" fill="none" accessibilityElementsHidden>
      <HandPath d="M2 10.4 C9 9.5 19 9.8 27 10.1" color={color} strokeWidth={2.4} reducedMotion={reducedMotion} duration={260} />
      <HandPath d="M21 4.8 C23.8 7.2 26 8.8 28.2 10.1 C25.6 11.7 23.4 13.4 20.6 15.6" color={color} strokeWidth={2.4} reducedMotion={reducedMotion} duration={240} />
    </Svg>
  );
}

function HandBracketMark({ color, reducedMotion }: { color: string; reducedMotion: boolean }) {
  return (
    <Svg width={18} height={36} viewBox="0 0 18 40" fill="none" accessibilityElementsHidden>
      <HandPath
        d="M3 4 C9 4 11 8 11 13 C11 17 13 19.5 16 20 C13 20.5 11 23 11 27 C11 32 9 36 3 36"
        color={color}
        strokeWidth={2.2}
        reducedMotion={reducedMotion}
        duration={360}
      />
    </Svg>
  );
}

function HandUnderlineMark({ color, reducedMotion }: { color: string; reducedMotion: boolean }) {
  return (
    <Svg width={132} height={10} viewBox="0 0 140 12" fill="none" accessibilityElementsHidden>
      <HandPath
        d="M2 7.8 C34 4.8 92 5.4 138 7.2"
        color={color}
        strokeWidth={2.4}
        reducedMotion={reducedMotion}
        duration={280}
      />
    </Svg>
  );
}

function markColor(tone?: BoardMark['tone']): string {
  if (tone === 'done') return C.done;
  if (tone === 'waiting') return C.waiting;
  return C.accent;
}

function marksOn(marks: readonly BoardMark[], targetId: string): BoardMark[] {
  return marks.filter((m) => m.targetId === targetId);
}

function TasksBlock({
  element,
  marks,
  reducedMotion,
  locale,
}: {
  element: BoardTasksElement;
  marks: readonly BoardMark[];
  reducedMotion: boolean;
  locale: 'pl' | 'en';
}) {
  const pl = locale === 'pl';
  const s = styles;
  const waitingTotal =
    element.items.filter((i) => i.status === 'waiting').length + (element.more?.waiting ?? 0);
  const groups: Array<{ key: 'done' | 'working' | 'waiting'; label: string; color: string; bg: string; edge: string }> = [
    { key: 'done', label: pl ? 'Skończone' : 'Done', color: C.done, bg: C.doneTint, edge: C.doneEdge },
    { key: 'working', label: pl ? 'W toku' : 'In progress', color: C.accent, bg: C.tint, edge: C.edge },
    {
      key: 'waiting',
      label: pl
        ? `${pluralPl(waitingTotal, 'Czeka', 'Czekają', 'Czeka')} na decyzję`
        : 'Waiting for decision',
      color: C.waiting,
      bg: C.waitingTint,
      edge: C.waitingEdge,
    },
  ];

  return (
    <View style={s.section}>
      {element.title ? <Text style={s.sectionTitle}>{element.title}</Text> : null}

      {groups.map((g) => {
        const items = element.items.filter((i) => i.status === g.key);
        const overflow = element.more?.[g.key] ?? 0;
        if (items.length === 0 && overflow === 0) return null;

        return (
          <View key={g.key} style={s.group}>
            <View style={s.groupHead}>
              <View style={[s.statusDot, { backgroundColor: g.color }]} />
              <Text style={s.groupLabel}>{g.label}</Text>
              <Text style={s.groupCount}>{items.length + overflow}</Text>
            </View>
            <View style={s.taskList}>
              {items.map((item) => {
                const itemMarks = marksOn(marks, item.id);
                const hasCheck = itemMarks.some((m) => m.kind === 'check');
                const hasCircle = itemMarks.some((m) => m.kind === 'circle');
                const hasArrow = itemMarks.some((m) => m.kind === 'arrow');
                const hasUnderline = itemMarks.some((m) => m.kind === 'underline');
                const circleMark = itemMarks.find((m) => m.kind === 'circle');
                const isStarting = element.startingId === item.id;
                const isRecoiled = element.recoiledId === item.id;

                return (
                  <View
                    key={item.id}
                    style={[
                      s.taskRow,
                      {
                        borderColor: hasCircle ? C.waitingLine : isStarting ? C.accent : g.edge,
                        backgroundColor: g.bg,
                      },
                      isStarting ? s.taskRowStarting : null,
                      isRecoiled ? s.taskRowRecoiled : null,
                    ]}
                    accessibilityLabel={`${item.title}, ${g.label}${item.subtitle ? `, ${item.subtitle}` : ''}`}
                  >
                    {hasCircle ? (
                      <HandCircleMark color={markColor(circleMark?.tone ?? 'waiting')} reducedMotion={reducedMotion} />
                    ) : null}
                    <View style={s.taskRowBody}>
                      <View style={s.taskRowTitleLine}>
                        {hasArrow ? <HandArrowMark color={C.accent} reducedMotion={reducedMotion} /> : null}
                        <Text style={s.taskTitle} numberOfLines={2}>{item.title}</Text>
                      </View>
                      {hasUnderline ? <HandUnderlineMark color={C.accent} reducedMotion={reducedMotion} /> : null}
                      {item.subtitle ? <Text style={s.taskNote} numberOfLines={2}>{item.subtitle}</Text> : null}
                    </View>
                    {hasCheck ? (
                      <View style={s.markSlot}>
                        <HandCheckMark color={C.done} reducedMotion={reducedMotion} />
                      </View>
                    ) : g.key === 'working' ? (
                      <View style={[s.workingBadge, { borderColor: C.accent }]}>
                        <Text style={[s.workingBadgeText, { color: C.accentText }]}>w toku</Text>
                      </View>
                    ) : null}
                  </View>
                );
              })}
              {overflow > 0 ? <Text style={s.moreText}>+{overflow} pozostałych</Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function CompareBlock({
  element,
  sliders,
  marks,
  reducedMotion,
  locale,
}: {
  element: BoardCompareElement;
  sliders: ReadonlyMap<string, BoardSliderElement>;
  marks: readonly BoardMark[];
  reducedMotion: boolean;
  locale: 'pl' | 'en';
}) {
  const pl = locale === 'pl';
  const s = styles;
  const evaluation = useMemo(() => evaluateComparison(element, sliders), [element, sliders]);
  const slider = element.sliderId ? sliders.get(element.sliderId) : undefined;
  const bracketMark = marks.find((m) => m.kind === 'bracket');
  const canHighlight = evaluation.better !== 'none' && !evaluation.missingQuantity;
  const showWinner = canHighlight && (element.showWinner ?? true);
  const showBracket = canHighlight && ((element.showBracket ?? true) || Boolean(bracketMark));
  const badge = winnerBadgeLabel(evaluation.better, evaluation.unit, locale);
  const diffWord = diffSuffixLabel(evaluation.better, locale);
  const qtyUnit = slider?.unit ?? element.quantityUnit ?? '';
  const contextText =
    evaluation.quantity !== null
      ? `${pl ? 'dla' : 'for'} ${evaluation.quantity}${qtyUnit ? ` ${qtyUnit}` : ''}`
      : '';

  return (
    <View style={s.section}>
      <View style={s.sectionHead}>
        <Text style={s.sectionTitle}>{element.title}</Text>
        {contextText ? <Text style={s.compareContext}>{contextText}</Text> : null}
      </View>

      {/* Mobile uses horizontal bars with generous text size for legibility */}
      <View style={s.compareList}>
        {evaluation.items.map((row) => {
          const itemMarks = marksOn(marks, row.id);
          const hasCheck = row.isChosen || itemMarks.some((m) => m.kind === 'check');
          const hasCircle = itemMarks.some((m) => m.kind === 'circle');
          const showArrow = showWinner && !evaluation.isTie && row.isWinner;
          const highlight = showWinner && row.isWinner && !evaluation.isTie;

          return (
            <View
              key={row.id}
              style={[
                s.compareRow,
                highlight ? s.compareRowBest : null,
                hasCheck ? s.compareRowChecked : null,
              ]}
              accessibilityLabel={`${row.label}: ${formatBoardAmount(row.value, evaluation.unit)}${highlight && badge ? `, ${badge.toLowerCase()}` : ''}${hasCheck ? (pl ? ', wybrana' : ', chosen') : ''}`}
            >
              {hasCircle ? <HandCircleMark color={C.waiting} reducedMotion={reducedMotion} /> : null}
              <View style={s.compareRowTop}>
                <View style={s.compareLabelWrap}>
                  {showArrow ? <HandArrowMark color={C.done} reducedMotion={reducedMotion} /> : null}
                  <Text style={s.compareLabel}>{row.label}</Text>
                  {highlight && badge && !hasCheck ? (
                    <Text style={s.winnerTag}>{badge}</Text>
                  ) : null}
                  {hasCheck ? <HandCheckMark color={C.done} reducedMotion={reducedMotion} /> : null}
                </View>
                <Text style={[s.compareAmount, highlight ? { color: C.plusText } : null]}>
                  {formatBoardAmount(row.value, evaluation.unit)}
                </Text>
              </View>

              <View style={s.barTrack}>
                <View
                  style={[
                    s.barFill,
                    {
                      width: `${row.percent}%`,
                      backgroundColor: hasCheck || highlight ? C.done : C.accent,
                    },
                  ]}
                />
              </View>

              <Text style={s.compareFormula}>
                {row.pricing.kind === 'formula'
                  ? formatPricingFormula(row.pricing, evaluation.unit, pl ? 'paczkę' : 'ea')
                  : row.detail ?? formatPricingFormula(row.pricing, evaluation.unit)}
              </Text>
            </View>
          );
        })}
      </View>

      {canHighlight && evaluation.isTie ? (
        <View style={s.tiePill}>
          <Text style={s.tieText}>
            {pl
              ? `Remis (${formatBoardAmount(evaluation.items[0]?.value ?? 0, evaluation.unit)})`
              : `Tie (${formatBoardAmount(evaluation.items[0]?.value ?? 0, evaluation.unit)})`}
          </Text>
        </View>
      ) : showBracket && evaluation.savings > 0 && evaluation.runnerUpId && evaluation.winnerId ? (
        <View
          style={s.savingsRow}
          accessibilityLabel={`${formatBoardAmount(evaluation.savings, evaluation.unit)}${diffWord ? ` ${diffWord}` : ''}`}
        >
          <HandBracketMark color={markColor(bracketMark?.tone ?? 'waiting')} reducedMotion={reducedMotion} />
          <View style={s.savingsCopy}>
            <Text style={s.savingsAmount}>
              {formatBoardAmount(evaluation.savings, evaluation.unit)}
              {diffWord ? ` ${diffWord}` : ''}
            </Text>
            <Text style={s.savingsDetail}>
              {evaluation.items.find((r) => r.id === evaluation.winnerId)?.label} vs{' '}
              {evaluation.items.find((r) => r.id === evaluation.runnerUpId)?.label}
            </Text>
          </View>
        </View>
      ) : null}

      {element.source ? <Text style={s.sourceText}>{element.source}</Text> : null}
    </View>
  );
}

const MOBILE_THUMB = 18;
const MOBILE_THUMB_HALF = MOBILE_THUMB / 2;

function SliderBlock({
  element,
  onChange,
}: {
  element: BoardSliderElement;
  onChange?: (sliderId: string, value: number) => void;
}) {
  const s = styles;
  const [trackWidth, setTrackWidth] = useState(240);
  const span = Math.max(1, element.max - element.min);
  const valueRatio = computeSliderTickRatio(element.value, element.min, element.max);
  const usableWidth = Math.max(0, trackWidth - MOBILE_THUMB);
  const thumbLeft = valueRatio * usableWidth;
  const fillWidth = MOBILE_THUMB_HALF + thumbLeft;
  const unitText = element.unit ? ` ${element.unit}` : '';

  const snap = (raw: number) => {
    const clamped = Math.min(element.max, Math.max(element.min, raw));
    const steps = Math.round((clamped - element.min) / element.step);
    return Math.min(element.max, Math.max(element.min, element.min + steps * element.step));
  };

  const emit = (next: number) => {
    if (!onChange) return;
    const snapped = snap(next);
    if (snapped !== element.value) onChange(element.id, snapped);
  };

  const onAction = (e: AccessibilityActionEvent) => {
    const name = e.nativeEvent?.actionName;
    if (name === 'increment') emit(element.value + element.step);
    if (name === 'decrement') emit(element.value - element.step);
  };

  const onTrackLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent?.layout?.width;
    if (typeof w === 'number' && w > 0) setTrackWidth(w);
  };

  const ticks = (element.ticks?.length ? element.ticks : [element.min, element.max]).filter(
    (v) => v >= element.min && v <= element.max,
  );
  const presets = (element.ticks?.length ? element.ticks : [100, 200, 300, 450])
    .filter((v) => v >= element.min && v <= element.max)
    .slice(0, 5);

  return (
    <View
      style={s.sliderCard}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={`${element.label}: ${element.value}${unitText}`}
      accessibilityValue={{ min: element.min, max: element.max, now: element.value, text: `${element.value}${unitText}` }}
      accessibilityActions={[
        { name: 'increment', label: `Zwiększ o ${element.step}` },
        { name: 'decrement', label: `Zmniejsz o ${element.step}` },
      ]}
      onAccessibilityAction={onAction}
    >
      <View style={s.sliderHead}>
        <Text style={s.sliderLabel}>{element.label}</Text>
        <Text style={s.sliderValue}>
          {element.value}{unitText}
        </Text>
      </View>

      <View style={s.sliderControls}>
        <Pressable
          style={s.stepButton}
          onPress={() => emit(element.value - element.step)}
          disabled={!onChange || element.value <= element.min}
          accessibilityRole="button"
          accessibilityLabel={`Zmniejsz ${element.label} o ${element.step}`}
        >
          <Text style={s.stepButtonText}>−{element.step}</Text>
        </Pressable>

        <View style={s.trackColumn}>
          <Pressable
            style={s.trackHitArea}
            onLayout={onTrackLayout}
            onPress={(e) => {
              const x = e.nativeEvent?.locationX;
              if (typeof x !== 'number' || trackWidth <= 0) return;
              const ratio =
                usableWidth > 0
                  ? Math.min(1, Math.max(0, (x - MOBILE_THUMB_HALF) / usableWidth))
                  : Math.min(1, Math.max(0, x / trackWidth));
              emit(element.min + ratio * span);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Ustaw ${element.label} na pasku`}
          >
            <View style={s.sliderTrack}>
              <View style={[s.sliderFill, { width: fillWidth }]} />
            </View>
            <View pointerEvents="none" style={[s.sliderThumb, { left: thumbLeft }]} />
          </Pressable>

          {ticks.length > 0 ? (
            <View style={s.ticksRow} accessibilityElementsHidden>
              {ticks.map((tick) => {
                const ratio = computeSliderTickRatio(tick, element.min, element.max);
                const isStart = ratio <= 0.001;
                const isEnd = ratio >= 0.999;
                const posStyle = isStart
                  ? { left: 0 }
                  : isEnd
                    ? { right: 0 }
                    : { left: MOBILE_THUMB_HALF + ratio * usableWidth, transform: [{ translateX: -18 }], width: 36, textAlign: 'center' as const };
                return (
                  <Text
                    key={tick}
                    testID={`tick-${tick}`}
                    style={[s.tickLabel, posStyle]}
                  >
                    {tick}
                  </Text>
                );
              })}
            </View>
          ) : null}
        </View>

        <Pressable
          style={s.stepButton}
          onPress={() => emit(element.value + element.step)}
          disabled={!onChange || element.value >= element.max}
          accessibilityRole="button"
          accessibilityLabel={`Zwiększ ${element.label} o ${element.step}`}
        >
          <Text style={s.stepButtonText}>+{element.step}</Text>
        </Pressable>
      </View>

      {presets.length > 0 && onChange ? (
        <View style={s.presetRow}>
          {presets.map((val) => {
            const active = val === element.value;
            return (
              <Pressable
                key={val}
                style={[s.presetButton, active ? s.presetButtonActive : null]}
                onPress={() => emit(val)}
                accessibilityRole="button"
                accessibilityLabel={`Ustaw ${val}${unitText}`}
                accessibilityState={{ selected: active }}
              >
                <Text style={[s.presetText, active ? s.presetTextActive : null]}>{val}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function ListBlock({
  element,
  marks,
  reducedMotion,
}: {
  element: BoardListElement;
  marks: readonly BoardMark[];
  reducedMotion: boolean;
}) {
  const s = styles;
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{element.title}</Text>
      <View style={s.listWrap}>
        {element.items.map((item) => {
          const itemMarks = marksOn(marks, item.id);
          const hasCheck = itemMarks.some((m) => m.kind === 'check');
          const hasArrow = itemMarks.some((m) => m.kind === 'arrow');
          return (
            <View key={item.id} style={s.listRow}>
              <View style={s.listLeft}>
                {hasArrow ? <HandArrowMark color={C.accent} reducedMotion={reducedMotion} /> : <View style={s.bullet} />}
                <View style={s.listCopy}>
                  <Text style={s.listText}>{item.label}</Text>
                  {item.detail ? <Text style={s.taskNote}>{item.detail}</Text> : null}
                </View>
              </View>
              {hasCheck ? <HandCheckMark color={C.done} reducedMotion={reducedMotion} /> : null}
            </View>
          );
        })}
        {element.more ? <Text style={s.moreText}>+{element.more} pozostałych</Text> : null}
      </View>
    </View>
  );
}

function TimelineBlock({ element }: { element: BoardTimelineElement }) {
  const s = styles;
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{element.title}</Text>
      <View style={s.timelineWrap}>
        {element.items.map((item) => {
          const dotColor = item.status === 'done' ? C.done : item.status === 'waiting' ? C.waiting : C.accent;
          return (
            <View key={item.id} style={s.timelineRow}>
              <View style={[s.timelineDot, { backgroundColor: dotColor }]} />
              <View style={s.timelineCopy}>
                {item.time ? <Text style={s.timelineWhen}>{item.time}</Text> : null}
                <Text style={s.listText}>{item.label}</Text>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function NoteBlock({ element }: { element: BoardNoteElement }) {
  const s = styles;
  const accent = element.status === 'done' ? C.done : element.status === 'working' ? C.waiting : C.accent;
  const bg = element.status === 'done' ? C.doneTint : element.status === 'working' ? C.waitingTint : C.tint;
  return (
    <View style={[s.noteCard, { borderLeftColor: accent, backgroundColor: bg }]}>
      <View style={s.noteHead}>
        <Text style={s.noteTitle}>{element.title}</Text>
        {element.statusLabel ? <Text style={[s.noteStatus, { color: accent }]}>{element.statusLabel}</Text> : null}
      </View>
      {element.text ? <Text style={s.noteText}>{element.text}</Text> : null}
    </View>
  );
}

/**
 * Mobile Live Board rendered with Desk tokens and react-native-svg hand marks.
 * Uses horizontal bars for offer comparison and >= 48px touch controls for sliders.
 */
export function LiveBoard({
  state,
  onSliderChange,
  reducedMotion: reducedProp,
  compact = false,
  subtitle,
  locale = 'pl',
}: MobileLiveBoardProps) {
  const pl = locale === 'pl';
  const theme = useTheme();
  const reducedMotion = reducedProp ?? theme.reducedMotion;
  const s = styles;

  const prevStateRef = useRef<BoardState | null>(null);
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    const announcement = prev ? describeBoardChange(prev, state, locale) : describeBoard(state, locale);
    if (announcement && typeof AccessibilityInfo?.announceForAccessibility === 'function') {
      AccessibilityInfo.announceForAccessibility(announcement);
    }
  }, [locale, state]);

  const sliders = useMemo(() => getSlidersMap(state), [state]);
  const boardLabel = useMemo(() => describeBoard(state, locale), [locale, state]);
  const hasCompare = state.elements.some((e) => e.kind === 'compare');
  const extraWaiting = state.strip
    ? hasCompare
      ? Math.max(0, state.strip.waiting - 1)
      : state.strip.waiting
    : 0;

  // Display compare before its linked slider on mobile so bars sit right under the title,
  // with the >=48px thumb controls directly beneath the bars.
  const orderedElements = useMemo(() => {
    const compares = state.elements.filter((e) => e.kind === 'compare');
    const other = state.elements.filter((e) => e.kind !== 'compare');
    const sliderIds = new Set(compares.map((c) => c.sliderId).filter(Boolean));
    const linkedSliders = other.filter((e) => e.kind === 'slider' && sliderIds.has(e.id));
    const rest = other.filter((e) => !(e.kind === 'slider' && sliderIds.has(e.id)));
    return [...compares, ...linkedSliders, ...rest];
  }, [state.elements]);

  return (
    <View style={[s.root, compact ? s.rootCompact : null]} accessibilityLabel={boardLabel}>
      {!compact ? (
        <View style={s.header}>
          <View style={s.headerCopy}>
            <Text style={s.title}>{state.title || (pl ? 'Żywa tablica' : 'Live Board')}</Text>
            {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}
          </View>
          {state.interrupted ? (
            <View style={s.interruptedPill}>
              <Text style={s.interruptedText}>{pl ? 'Przerwano' : 'Interrupted'}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {state.strip ? (
        <View
          style={s.stripBar}
          accessibilityLabel={
            pl
              ? `Sprawy: ${state.strip.done} ${pluralPl(state.strip.done, 'skończona', 'skończone', 'skończonych')}, ${state.strip.working} w toku${extraWaiting > 0 ? `, ${extraWaiting} ${pluralPl(extraWaiting, 'czeka', 'czekają', 'czeka')}` : ''}`
              : `Tasks: ${state.strip.done} done, ${state.strip.working} working${extraWaiting > 0 ? `, ${extraWaiting} waiting` : ''}`
          }
        >
          <Text style={s.stripPill}>
            {state.strip.done} {pl ? pluralPl(state.strip.done, 'skończona', 'skończone', 'skończonych') : 'done'}
          </Text>
          <Text style={s.stripDot}>·</Text>
          <Text style={s.stripPill}>{state.strip.working} {pl ? 'w toku' : 'working'}</Text>
          {extraWaiting > 0 ? (
            <>
              <Text style={s.stripDot}>·</Text>
              <Text style={[s.stripPill, { color: C.waiting }]}>
                {extraWaiting}{' '}
                {pl
                  ? hasCompare
                    ? `jeszcze ${pluralPl(extraWaiting, 'czeka', 'czekają', 'czeka')}`
                    : pluralPl(extraWaiting, 'czeka', 'czekają', 'czeka')
                  : hasCompare
                    ? 'more waiting'
                    : 'waiting'}
              </Text>
            </>
          ) : null}
          {state.strip.highlight ? <Text style={s.stripHighlight}>{state.strip.highlight}</Text> : null}
        </View>
      ) : null}

      <View style={s.body}>
        {orderedElements.length === 0 ? (
          <Text style={s.emptyText}>{pl ? 'Tablica jest pusta.' : 'The board is empty.'}</Text>
        ) : (
          orderedElements.map((el: BoardElement) => {
            switch (el.kind) {
              case 'tasks':
                return <TasksBlock key={el.id} element={el} marks={state.marks} reducedMotion={reducedMotion} locale={locale} />;
              case 'compare':
                return <CompareBlock key={el.id} element={el} sliders={sliders} marks={state.marks} reducedMotion={reducedMotion} locale={locale} />;
              case 'slider':
                return <SliderBlock key={el.id} element={el} onChange={onSliderChange} />;
              case 'list':
                return <ListBlock key={el.id} element={el} marks={state.marks} reducedMotion={reducedMotion} />;
              case 'timeline':
                return <TimelineBlock key={el.id} element={el} />;
              case 'note':
                return <NoteBlock key={el.id} element={el} />;
            }
          })
        )}
      </View>
    </View>
  );
}

const styles = themed(() =>
  StyleSheet.create({
    root: {
      backgroundColor: C.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: C.edge,
      padding: 16,
      gap: 14,
    },
    rootCompact: {
      borderRadius: 12,
      padding: 12,
      gap: 12,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    headerCopy: {
      flex: 1,
      gap: 2,
    },
    title: {
      fontFamily: FONTS.sans,
      fontSize: 18,
      lineHeight: 24,
      fontWeight: '600',
      color: C.text,
    },
    subtitle: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      lineHeight: 18,
      color: C.muted,
    },
    interruptedPill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: C.waitingTint,
      borderWidth: 1,
      borderColor: C.waitingEdge,
    },
    interruptedText: {
      fontFamily: FONTS.sans,
      fontSize: 12,
      fontWeight: '600',
      color: C.waiting,
    },
    stripBar: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: C.raised,
      borderWidth: 1,
      borderColor: C.line,
    },
    stripPill: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.muted,
      fontWeight: '500',
    },
    stripDot: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.subtle,
    },
    stripHighlight: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.accentText,
      fontWeight: '600',
      marginLeft: 4,
    },
    body: {
      gap: 16,
    },
    emptyText: {
      fontFamily: FONTS.sans,
      fontSize: 15,
      color: C.muted,
      paddingVertical: 8,
    },
    section: {
      gap: 10,
    },
    sectionHead: {
      gap: 4,
    },
    sectionTitle: {
      fontFamily: FONTS.sans,
      fontSize: 16,
      lineHeight: 22,
      fontWeight: '600',
      color: C.text,
    },
    compareContext: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      color: C.muted,
    },
    group: {
      gap: 6,
    },
    groupHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    statusDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    groupLabel: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      fontWeight: '600',
      color: C.muted,
    },
    groupCount: {
      fontFamily: FONTS.mono,
      fontSize: 12,
      color: C.subtle,
    },
    taskList: {
      gap: 8,
    },
    taskRow: {
      position: 'relative',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 12,
      borderWidth: 1,
      gap: 10,
    },
    taskRowStarting: {
      transform: [{ translateX: 6 }],
    },
    taskRowRecoiled: {
      opacity: 0.92,
    },
    circleOverlay: {
      position: 'absolute',
      top: -4,
      left: -4,
      right: -4,
      bottom: -4,
    },
    taskRowBody: {
      flex: 1,
      gap: 2,
    },
    taskRowTitleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    taskTitle: {
      flex: 1,
      fontFamily: FONTS.sans,
      fontSize: 15,
      lineHeight: 21,
      fontWeight: '500',
      color: C.text,
    },
    taskNote: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      lineHeight: 18,
      color: C.muted,
    },
    markSlot: {
      width: 24,
      height: 24,
      alignItems: 'center',
      justifyContent: 'center',
    },
    workingBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      borderWidth: 1,
    },
    workingBadgeText: {
      fontFamily: FONTS.sans,
      fontSize: 12,
      fontWeight: '500',
    },
    moreText: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.muted,
      paddingLeft: 4,
    },
    compareList: {
      gap: 10,
    },
    compareRow: {
      position: 'relative',
      backgroundColor: C.raised,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.line,
      padding: 12,
      gap: 8,
    },
    compareRowBest: {
      borderColor: C.doneEdge,
      backgroundColor: C.doneTint,
    },
    compareRowChecked: {
      borderColor: C.done,
    },
    compareRowTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    compareLabelWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flex: 1,
    },
    compareLabel: {
      fontFamily: FONTS.sans,
      fontSize: 16,
      fontWeight: '600',
      color: C.text,
    },
    winnerTag: {
      fontFamily: FONTS.sans,
      fontSize: 12,
      fontWeight: '600',
      color: C.plusText,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: C.doneTint,
    },
    compareAmount: {
      fontFamily: FONTS.mono,
      fontSize: 18,
      fontWeight: '600',
      color: C.text,
      fontVariant: ['tabular-nums'],
    },
    barTrack: {
      height: 12,
      borderRadius: 6,
      backgroundColor: C.track,
      overflow: 'hidden',
    },
    barFill: {
      height: 12,
      borderRadius: 6,
    },
    compareFormula: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.muted,
    },
    tiePill: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: C.tint,
      borderWidth: 1,
      borderColor: C.edge,
    },
    tieText: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      fontWeight: '500',
      color: C.accentText,
    },
    savingsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: C.doneTint,
      borderWidth: 1,
      borderColor: C.doneEdge,
    },
    savingsCopy: {
      gap: 2,
    },
    savingsAmount: {
      fontFamily: FONTS.sans,
      fontSize: 16,
      fontWeight: '600',
      color: C.plusText,
    },
    savingsDetail: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.muted,
    },
    sourceText: {
      fontFamily: FONTS.sans,
      fontSize: 12,
      color: C.subtle,
    },
    sliderCard: {
      backgroundColor: C.raised,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.edge,
      padding: 12,
      gap: 10,
    },
    sliderHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    sliderLabel: {
      fontFamily: FONTS.sans,
      fontSize: 15,
      fontWeight: '500',
      color: C.text,
    },
    sliderValue: {
      fontFamily: FONTS.mono,
      fontSize: 16,
      fontWeight: '600',
      color: C.accentText,
      fontVariant: ['tabular-nums'],
    },
    sliderControls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    stepButton: {
      minWidth: 48,
      minHeight: 48,
      paddingHorizontal: 10,
      borderRadius: 12,
      backgroundColor: C.card,
      borderWidth: 1,
      borderColor: C.edge,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepButtonText: {
      fontFamily: FONTS.mono,
      fontSize: 14,
      fontWeight: '600',
      color: C.text,
    },
    trackColumn: {
      flex: 1,
      gap: 2,
    },
    trackHitArea: {
      position: 'relative',
      minHeight: 48,
      justifyContent: 'center',
    },
    sliderTrack: {
      height: 6,
      borderRadius: 999,
      backgroundColor: C.track,
      overflow: 'hidden',
    },
    sliderFill: {
      height: 6,
      borderRadius: 999,
      backgroundColor: C.accent,
    },
    sliderThumb: {
      position: 'absolute',
      top: 15,
      width: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: C.accent,
      borderWidth: 2,
      borderColor: C.card,
    },
    ticksRow: {
      position: 'relative',
      height: 16,
    },
    tickLabel: {
      position: 'absolute',
      top: 0,
      fontFamily: FONTS.mono,
      fontSize: 11,
      color: C.subtle,
    },
    presetRow: {
      flexDirection: 'row',
      gap: 8,
    },
    presetButton: {
      flex: 1,
      minHeight: 48,
      borderRadius: 10,
      backgroundColor: C.card,
      borderWidth: 1,
      borderColor: C.line,
      alignItems: 'center',
      justifyContent: 'center',
    },
    presetButtonActive: {
      backgroundColor: C.tint,
      borderColor: C.accent,
    },
    presetText: {
      fontFamily: FONTS.mono,
      fontSize: 14,
      fontWeight: '500',
      color: C.muted,
    },
    presetTextActive: {
      color: C.accentText,
      fontWeight: '600',
    },
    listWrap: {
      gap: 8,
    },
    listRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      backgroundColor: C.raised,
      borderWidth: 1,
      borderColor: C.line,
      gap: 8,
    },
    listLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    bullet: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.accent,
    },
    listCopy: {
      flex: 1,
      gap: 2,
    },
    listText: {
      fontFamily: FONTS.sans,
      fontSize: 15,
      lineHeight: 20,
      color: C.text,
    },
    timelineWrap: {
      gap: 10,
    },
    timelineRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
    },
    timelineDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
      marginTop: 5,
    },
    timelineCopy: {
      flex: 1,
      gap: 2,
    },
    timelineWhen: {
      fontFamily: FONTS.mono,
      fontSize: 12,
      color: C.muted,
    },
    noteCard: {
      borderLeftWidth: 3,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 4,
    },
    noteHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    noteTitle: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      fontWeight: '600',
      color: C.text,
    },
    noteStatus: {
      fontFamily: FONTS.sans,
      fontSize: 12,
      fontWeight: '600',
    },
    noteText: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      lineHeight: 20,
      color: C.text,
    },
  }),
);
