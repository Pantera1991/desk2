import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  createEmptyBoard,
  describeBoard,
  evaluateComparison,
  formatBoardAmount,
  getSlidersMap,
  restoreBoard,
  serializeBoard,
  setBoardSliderValue,
  type BoardCompareElement,
  type BoardState,
} from '@desk2/protocol';
import { FONTS } from '../theme';
import { C, themed } from './colors';
import { LiveBoard } from './LiveBoard';

export interface LiveBoardCardProps {
  /** Initial board state or serialized JSON snapshot saved with a conversation turn. */
  initialState: BoardState | string;
  /** Optional title override; defaults to "Tablica z tej rozmowy". */
  heading?: string;
  /** Start expanded instead of folded. */
  defaultOpen?: boolean;
  /** Called whenever the user adjusts a slider inside the reopened board. */
  onChange?: (next: BoardState, serialized: string) => void;
  reducedMotion?: boolean;
}

function resolveInitial(input: BoardState | string): BoardState {
  if (typeof input === 'string') {
    const parsed = restoreBoard(input);
    if (parsed) return parsed;
    return { ...createEmptyBoard('Tablica z tej rozmowy'), folded: true };
  }
  return input;
}

function summarize(state: BoardState): string {
  if (state.foldedSummary) return state.foldedSummary;
  const compare = state.elements.find((e): e is BoardCompareElement => e.kind === 'compare');
  if (compare) {
    const sliders = getSlidersMap(state);
    const ev = evaluateComparison(compare, sliders);
    const best = ev.items.find((r) => r.id === ev.winnerId);
    if (best) {
      const suffix = ev.quantity !== null ? ` przy ${ev.quantity} ${compare.quantityUnit ?? ''}`.trimEnd() : '';
      return `${best.label}: ${formatBoardAmount(best.value, ev.unit)}${suffix}`;
    }
  }
  return describeBoard(state);
}

/**
 * Standalone mobile conversation card "Tablica z tej rozmowy".
 * Stage 2 wires this into ChatScreen turns without changing ChatScreen in Stage 1.
 */
export function LiveBoardCard({
  initialState,
  heading = 'Tablica z tej rozmowy',
  defaultOpen = false,
  onChange,
  reducedMotion,
}: LiveBoardCardProps) {
  const [board, setBoard] = useState<BoardState>(() => resolveInitial(initialState));
  const [open, setOpen] = useState(defaultOpen);
  const s = styles;

  const summary = useMemo(() => summarize(board), [board]);

  const handleSliderChange = (sliderId: string, value: number) => {
    setBoard((prev) => {
      const next = setBoardSliderValue(prev, sliderId, value);
      onChange?.(next, serializeBoard(next));
      return next;
    });
  };

  return (
    <View style={s.card}>
      <View style={s.topRow}>
        <View style={s.copy}>
          <Text style={s.heading}>{heading}</Text>
          <Text style={s.summary} numberOfLines={2}>{summary}</Text>
        </View>
        <Pressable
          style={s.toggleButton}
          onPress={() => setOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={open ? 'Zwiń tablicę' : 'Otwórz tablicę'}
        >
          <Text style={s.toggleText}>{open ? 'Zwiń' : 'Otwórz'}</Text>
        </Pressable>
      </View>

      {open ? (
        <View style={s.body}>
          <LiveBoard state={{ ...board, folded: false }} onSliderChange={handleSliderChange} reducedMotion={reducedMotion} compact />
        </View>
      ) : null}
    </View>
  );
}

const styles = themed(() =>
  StyleSheet.create({
    card: {
      backgroundColor: C.p1,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: C.edge,
      padding: 12,
      gap: 12,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    copy: {
      flex: 1,
      gap: 2,
    },
    heading: {
      fontFamily: FONTS.sans,
      fontSize: 15,
      lineHeight: 20,
      fontWeight: '600',
      color: C.text,
    },
    summary: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      lineHeight: 18,
      color: C.muted,
    },
    toggleButton: {
      minWidth: 84,
      minHeight: 48,
      paddingHorizontal: 14,
      borderRadius: 12,
      backgroundColor: C.card,
      borderWidth: 1,
      borderColor: C.edge,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toggleText: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      fontWeight: '600',
      color: C.text,
    },
    body: {
      paddingTop: 2,
    },
  }),
);
