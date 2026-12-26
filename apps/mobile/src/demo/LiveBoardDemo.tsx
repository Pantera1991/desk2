import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  createBoardSession,
  createDemoInitialBoard,
  DEMO_SCENE_CUES,
  enqueueBoardSteps,
  interruptBoard,
  restoreBoard,
  revealBoardSentence,
  serializeBoard,
  setBoardSliderValue,
  startBoardTurn,
  type BoardSession,
} from '@desk2/protocol';
import { FONTS, useTheme } from '../theme';
import { C, themed } from '../desk/colors';
import { LiveBoard } from '../desk/LiveBoard';
import { LiveBoardCard } from '../desk/LiveBoardCard';

function makeInitialSession(): BoardSession {
  return createBoardSession(createDemoInitialBoard());
}

function advanceCue(session: BoardSession, cueIndex: number): BoardSession {
  const cue = DEMO_SCENE_CUES[cueIndex];
  if (!cue) return session;
  if (cue.interrupt) return interruptBoard(session);
  if (!cue.steps?.length) return session;
  let next = startBoardTurn(session);
  const pinned = cue.steps.map((step) => ({ ...step, at: 0 }));
  next = enqueueBoardSteps(next, pinned);
  return revealBoardSentence(next, 0);
}

/**
 * Standalone mobile preview of the full Live Board mockup scene driven strictly by
 * `@desk2/protocol` steps, with zero network or Tauri dependencies.
 */
export function LiveBoardDemo({ onExit }: { onExit?: () => void }) {
  const { look, setLook, reducedMotion } = useTheme();
  const [session, setSession] = useState<BoardSession>(makeInitialSession);
  const [cueIndex, setCueIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const [forceReduced, setForceReduced] = useState<boolean | undefined>(undefined);
  const s = styles;

  const effectiveReduced = forceReduced ?? reducedMotion;
  const activeCue = cueIndex >= 0 ? DEMO_SCENE_CUES[cueIndex] : null;
  const finished = cueIndex >= DEMO_SCENE_CUES.length - 1;

  useEffect(() => {
    if (!playing) return;
    if (finished) {
      setPlaying(false);
      return;
    }
    const nextIdx = cueIndex + 1;
    const delay = effectiveReduced ? 450 : 1200;
    const timer = setTimeout(() => {
      setSession((prev) => advanceCue(prev, nextIdx));
      setCueIndex(nextIdx);
    }, delay);
    return () => clearTimeout(timer);
  }, [cueIndex, effectiveReduced, finished, playing]);

  const stepForward = () => {
    if (finished) return;
    const nextIdx = cueIndex + 1;
    setSession((prev) => advanceCue(prev, nextIdx));
    setCueIndex(nextIdx);
  };

  const replay = () => {
    setPlaying(false);
    setSession(makeInitialSession());
    setCueIndex(-1);
  };

  const triggerInterrupt = () => {
    setPlaying(false);
    setSession((prev) => interruptBoard(prev));
  };

  const saveAndRestore = () => {
    const json = serializeBoard(session.state);
    setSavedSnapshot(json);
    const restored = restoreBoard(json);
    if (restored) {
      setSession((prev) => ({ ...prev, state: restored }));
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content}>
      <View style={s.topBar}>
        <View style={s.topCopy}>
          <Text style={s.heading}>Żywa tablica — podgląd</Text>
          <Text style={s.caption}>
            Krok {Math.max(0, cueIndex + 1)} / {DEMO_SCENE_CUES.length}
            {activeCue ? ` · ${activeCue.speaker === 'user' ? 'Człowiek' : 'Desk'}` : ' · Stan ze Startu (bez AI)'}
          </Text>
        </View>
        {onExit ? (
          <Pressable style={s.controlBtn} onPress={onExit} accessibilityRole="button" accessibilityLabel="Zamknij podgląd">
            <Text style={s.controlText}>Wyjdź</Text>
          </Pressable>
        ) : null}
      </View>

      {activeCue ? (
        <View style={s.captionBox}>
          <Text style={s.speakerTag}>{activeCue.speaker === 'user' ? 'Ty' : 'Desk'}</Text>
          <Text style={s.captionText}>{activeCue.caption}</Text>
        </View>
      ) : null}

      <View style={s.controlsRow}>
        <Pressable
          style={[s.controlBtn, s.primaryBtn]}
          onPress={() => {
            if (finished) replay();
            setPlaying((p) => !p);
          }}
          accessibilityRole="button"
          accessibilityLabel={playing ? 'Pauza' : 'Odtwórz scenę'}
        >
          <Text style={s.primaryText}>{playing ? 'Pauza' : 'Odtwórz'}</Text>
        </Pressable>

        <Pressable
          style={s.controlBtn}
          onPress={stepForward}
          disabled={finished}
          accessibilityRole="button"
          accessibilityLabel="Następny krok"
        >
          <Text style={s.controlText}>Krok</Text>
        </Pressable>

        <Pressable style={s.controlBtn} onPress={replay} accessibilityRole="button" accessibilityLabel="Jeszcze raz">
          <Text style={s.controlText}>Jeszcze raz</Text>
        </Pressable>
      </View>

      <View style={s.controlsRow}>
        <Pressable style={s.controlBtn} onPress={triggerInterrupt} accessibilityRole="button" accessibilityLabel="Przerwij">
          <Text style={s.controlText}>Przerwij</Text>
        </Pressable>

        <Pressable
          style={s.controlBtn}
          onPress={() => setLook(look === 'light' ? 'obsidian' : 'light')}
          accessibilityRole="button"
          accessibilityLabel="Zmień motyw"
        >
          <Text style={s.controlText}>{look === 'light' ? 'Ciemny' : 'Jasny'}</Text>
        </Pressable>

        <Pressable
          style={s.controlBtn}
          onPress={() => setForceReduced((prev) => !(prev ?? reducedMotion))}
          accessibilityRole="button"
          accessibilityLabel="Ograniczony ruch"
        >
          <Text style={s.controlText}>{effectiveReduced ? 'Ruch: min' : 'Ruch: pełny'}</Text>
        </Pressable>

        <Pressable style={s.controlBtn} onPress={saveAndRestore} accessibilityRole="button" accessibilityLabel="Zapisz i odtwórz">
          <Text style={s.controlText}>Zapisz</Text>
        </Pressable>
      </View>

      {session.state.folded ? (
        <LiveBoardCard
          initialState={session.state}
          reducedMotion={effectiveReduced}
          onChange={(next) => setSession((prev) => ({ ...prev, state: next }))}
        />
      ) : (
        <LiveBoard
          state={session.state}
          reducedMotion={effectiveReduced}
          subtitle={activeCue ? (activeCue.speaker === 'user' ? 'Mówi człowiek' : 'Mówi Desk') : 'Dane ze Startu'}
          onSliderChange={(id, val) => setSession((prev) => ({ ...prev, state: setBoardSliderValue(prev.state, id, val) }))}
        />
      )}

      {savedSnapshot ? (
        <Text style={s.snapshotInfo}>Zapisano i odtworzono stan ({savedSnapshot.length} znaków JSON)</Text>
      ) : null}
    </ScrollView>
  );
}

const styles = themed(() =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: C.bg,
    },
    content: {
      padding: 16,
      gap: 12,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    topCopy: {
      flex: 1,
      gap: 2,
    },
    heading: {
      fontFamily: FONTS.sans,
      fontSize: 18,
      fontWeight: '600',
      color: C.text,
    },
    caption: {
      fontFamily: FONTS.sans,
      fontSize: 13,
      color: C.muted,
    },
    captionBox: {
      backgroundColor: C.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.edge,
      padding: 12,
      gap: 4,
    },
    speakerTag: {
      fontFamily: FONTS.sans,
      fontSize: 12,
      fontWeight: '600',
      color: C.accentText,
    },
    captionText: {
      fontFamily: FONTS.sans,
      fontSize: 15,
      lineHeight: 21,
      color: C.text,
    },
    controlsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    controlBtn: {
      minHeight: 48,
      minWidth: 72,
      paddingHorizontal: 14,
      borderRadius: 12,
      backgroundColor: C.card,
      borderWidth: 1,
      borderColor: C.edge,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtn: {
      backgroundColor: C.cta,
      borderColor: C.cta,
    },
    controlText: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      fontWeight: '600',
      color: C.text,
    },
    primaryText: {
      fontFamily: FONTS.sans,
      fontSize: 14,
      fontWeight: '600',
      color: C.ink,
    },
    snapshotInfo: {
      fontFamily: FONTS.mono,
      fontSize: 12,
      color: C.muted,
    },
  }),
);
