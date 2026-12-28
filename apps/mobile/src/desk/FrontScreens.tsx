import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import {
  selectOpenProblems,
  selectSortedProblems,
  type FrontKind,
  type FrontProblem,
  type FrontRect,
  type FrontStoreState,
  type FrontView,
} from '@desk2/protocol';
import { C, themed } from './colors';
import { Button, Icon, ICON, MEDIUM, Page, Scroll, Segment, STRONG, T, Top, TOUCH } from './ui';

export interface MobileFrontShotLoader {
  /** Loads a small/thumbnail image URI on demand (cropped by `problemId` or full view by `name`). */
  loadShot: (opts: { name?: string; problemId?: string; rect?: FrontRect }) => Promise<string | null>;
}

export interface MobileFrontActions {
  onFixAll: (problemIds: string[]) => Promise<void>;
  onFixOne: (problemId: string) => Promise<void>;
  onKeep: (problemId: string) => Promise<void>;
  onUndoKeep: (problemId: string) => Promise<void>;
  onOpenOnComputer?: () => void;
}

const WHY_TEXT: Record<FrontKind, { pl: string; en: string }> = {
  'page-wide': {
    pl: 'Strona jest szersza niż ekran, więc użytkownik musi przewijać ją w bok.',
    en: 'The page is wider than the screen, forcing horizontal scrolling.',
  },
  'text-cut': {
    pl: 'Część napisu jest ucięta i nie da się przeczytać całego komunikatu.',
    en: 'Part of the text is cut off and cannot be read in full.',
  },
  'text-spill': {
    pl: 'Tekst wychodzi poza ramkę lub przycisk i psuje układ ekranu.',
    en: 'Text spills outside its box or button and breaks the layout.',
  },
  'text-ellipsis': {
    pl: 'Ważna etykieta została skrócona wielokropkiem.',
    en: 'An important label is truncated with an ellipsis.',
  },
  overlap: {
    pl: 'Elementy nachodzą na siebie, zasłaniając tekst lub przycisk.',
    en: 'Elements overlap each other, covering text or a button.',
  },
  'off-screen': {
    pl: 'Przycisk albo panel wystaje poza krawędź ekranu i trudno z niego skorzystać.',
    en: 'A button or panel extends past the screen edge and is hard to use.',
  },
  contrast: {
    pl: 'Napis ma za słaby kontrast z tłem i trudno go przeczytać.',
    en: 'The text has too little contrast against the background.',
  },
  'touch-target': {
    pl: 'Przycisk na telefonie jest zbyt mały, żeby wygodnie w niego trafić palcem.',
    en: 'The tap target on a phone is too small to hit comfortably.',
  },
  'broken-image': {
    pl: 'Obrazek się nie wczytuje i zostawia pustą ramkę.',
    en: 'An image fails to load and leaves an empty frame.',
  },
  blank: {
    pl: 'Ekran otwiera się pusty zamiast pokazać treść.',
    en: 'The screen opens blank instead of showing content.',
  },
  loading: {
    pl: 'Ekran utknął na wczytywaniu i nie pokazuje treści.',
    en: 'The screen is stuck loading and never shows content.',
  },
  leak: {
    pl: 'Na ekranie widać surowe słowa z kodu (np. „undefined” lub „NaN”).',
    en: 'Raw technical words from code (like “undefined” or “NaN”) are visible.',
  },
  'no-name': {
    pl: 'Przycisk lub pole nie ma dostępnej nazwy dla czytnika ekranu.',
    en: 'A button or field has no accessible name for screen readers.',
  },
  'odd-one': {
    pl: 'Ten widok wygląda inaczej niż pozostałe warianty tego samego ekranu.',
    en: 'This view looks noticeably different from other variants of the same screen.',
  },
  'js-error': {
    pl: 'Podczas otwierania ekranu wystąpił błąd programu w przeglądarce.',
    en: 'A JavaScript error occurred while opening this screen.',
  },
  'request-failed': {
    pl: 'Żądanie o dane nie powiodło się, więc część ekranu nie działa.',
    en: 'A data request failed, leaving part of the screen broken.',
  },
  'dead-click': {
    pl: 'Kliknięcie przycisku nic nie robi albo blokuje je niewidoczna warstwa.',
    en: 'Tapping the button does nothing or is blocked by an invisible layer.',
  },
};

function isEn(locale: string): boolean {
  return locale.toLowerCase().startsWith('en');
}

function L(locale: string, pl: string, en: string): string {
  return isEn(locale) ? en : pl;
}

function viewsCount(n: number, locale: string): string {
  if (isEn(locale)) return `${n} ${n === 1 ? 'view' : 'views'}`;
  if (n === 1) return '1 widok';
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} widoki`;
  return `${n} widoków`;
}

function issuesBadge(n: number, locale: string): string {
  if (n === 0) return 'OK';
  if (isEn(locale)) return `${n} ${n === 1 ? 'issue' : 'issues'}`;
  if (n === 1) return '1 uwaga';
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} uwagi`;
  return `${n} uwag`;
}

function durationShort(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * Lazy small-image loader for mobile: reserves exact space immediately so text is readable at once
 * on a slow connection, and requests a small (`thumb: true`) shot only when this screen opens.
 */
function FrontLazyShot({
  shotName,
  problemId,
  rect,
  loader,
  locale,
  caption,
}: {
  shotName?: string;
  problemId?: string;
  rect?: FrontRect;
  loader: MobileFrontShotLoader;
  locale: string;
  caption?: string;
}) {
  const hasTarget = Boolean(shotName || problemId);
  const [uri, setUri] = useState<string | null>(null);
  const [loading, setLoading] = useState(hasTarget);

  useEffect(() => {
    let alive = true;
    if (!hasTarget) {
      setUri(null);
      setLoading(false);
      return;
    }
    setUri(null);
    setLoading(true);
    void loader
      .loadShot({ name: shotName, problemId, rect })
      .then((res) => {
        if (!alive) return;
        setUri(res);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setUri(null);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [hasTarget, shotName, problemId, loader, rect]);

  return (
    <View style={s.shotBox} testID="front-shot-slot">
      {uri ? (
        <Image
          source={{ uri }}
          style={s.shotImg}
          resizeMode="cover"
          accessibilityLabel={caption || L(locale, 'Wycinek ekranu', 'Screen crop')}
        />
      ) : (
        <View style={s.shotPlaceholder}>
          <T look="xs" muted>
            {loading
              ? L(locale, 'Wczytuję podgląd zdjęcia…', 'Loading preview image…')
              : L(locale, 'Podgląd niedostępny', 'Preview unavailable')}
          </T>
        </View>
      )}
    </View>
  );
}

/**
 * Mobile Front 3-screen flow matching docs/mockups/front-ekrany.html:
 * 1. Project result (top problems + "Napraw wszystkie")
 * 2. Single problem (cropped image, why it bothers, "Napraw", "To celowe")
 * 3. Before & after ("Przed | Po poprawce")
 */
export function FrontMobileFlow({
  projectName,
  state,
  loader,
  actions,
  locale,
  onBack,
  initialProblemId = null,
}: {
  projectName: string;
  state: FrontStoreState;
  loader: MobileFrontShotLoader;
  actions: MobileFrontActions;
  locale: string;
  onBack: () => void;
  initialProblemId?: string | null;
}) {
  const [mode, setMode] = useState<'result' | 'problem' | 'compare'>(
    initialProblemId ? 'problem' : 'result',
  );
  const [problemId, setProblemId] = useState<string | null>(initialProblemId);
  const [compareSide, setCompareSide] = useState<'before' | 'after'>('after');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const sorted = selectSortedProblems(state);
  const open = selectOpenProblems(state);
  const activeProblem: FrontProblem | null = problemId ? state.problems[problemId] ?? null : null;
  const firstPlace = activeProblem?.places[0];
  const activeView: FrontView | undefined = firstPlace ? state.views[firstPlace.view] : undefined;
  const activeState = activeView ? state.states[activeView.state] : undefined;

  const runAct = async (fn: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      after?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : L(locale, 'Nie udało się wykonać polecenia.', 'Could not run command.'));
    } finally {
      setBusy(false);
    }
  };

  // ---- View 3: Before & After ----
  if (mode === 'compare' && activeProblem) {
    const shotName =
      compareSide === 'before'
        ? activeView?.before?.name ?? activeView?.shot?.name
        : activeView?.shot?.name;
    return (
      <Page>
        <Top
          title={L(locale, 'Naprawione', 'Fixed')}
          note={L(
            locale,
            `${viewsCount(activeProblem.places.length, locale)} przeszło ponownie`,
            `${viewsCount(activeProblem.places.length, locale)} passed again`,
          )}
          backLabel={L(locale, 'Wróć', 'Back')}
          onBack={() => setMode('result')}
        >
          <View style={[s.badge, s.badgeOk]}>
            <T look="xs" color={C.done} style={STRONG}>
              OK
            </T>
          </View>
        </Top>
        <Scroll>
          <View style={s.body}>
            <Segment
              name={L(locale, 'Porównanie przed i po', 'Before and after')}
              value={compareSide}
              onPick={(id) => setCompareSide(id === 'before' ? 'before' : 'after')}
              items={[
                { id: 'before', label: L(locale, 'Przed', 'Before') },
                { id: 'after', label: L(locale, 'Po poprawce', 'After fix') },
              ]}
            />

            <FrontLazyShot
              shotName={shotName}
              rect={compareSide === 'before' ? firstPlace?.rects[0] : undefined}
              loader={loader}
              locale={locale}
              caption={
                compareSide === 'before'
                  ? L(locale, 'Przed', 'Before')
                  : L(locale, 'Po poprawce', 'After fix')
              }
            />

            <View style={s.card}>
              <T style={STRONG}>{L(locale, 'Co zmienił agent', 'What the agent changed')}</T>
              <T muted style={{ lineHeight: 20 }}>
                {isEn(locale) ? activeProblem.title.en : activeProblem.title.pl}
              </T>
            </View>

            {actions.onOpenOnComputer ? (
              <Button
                kind="quiet"
                label={L(locale, 'Otwórz na komputerze', 'Open on computer')}
                onPress={actions.onOpenOnComputer}
              />
            ) : null}
          </View>
        </Scroll>
      </Page>
    );
  }

  // ---- View 2: Single Problem ----
  if (mode === 'problem' && activeProblem) {
    const title = isEn(locale) ? activeProblem.title.en : activeProblem.title.pl;
    const why = isEn(locale) ? WHY_TEXT[activeProblem.kind].en : WHY_TEXT[activeProblem.kind].pl;
    const screenName = activeState?.screen ?? '';
    const isFixed = activeProblem.status === 'fixed';
    const isKept = activeProblem.status === 'kept';
    const sevLabel =
      activeProblem.severity === 'high'
        ? L(locale, 'Krytyczny', 'Critical')
        : activeProblem.severity === 'medium'
          ? L(locale, 'Ważny', 'Important')
          : L(locale, 'Drobny', 'Minor');

    return (
      <Page>
        <Top
          title={title}
          note={[screenName, viewsCount(activeProblem.places.length, locale)].filter(Boolean).join(' · ')}
          backLabel={L(locale, 'Wróć', 'Back')}
          onBack={() => {
            setError('');
            setMode('result');
          }}
        >
          <View style={[s.badge, isFixed ? s.badgeOk : activeProblem.severity === 'high' ? s.badgeBad : s.badgeWarn]}>
            <T
              look="xs"
              color={isFixed ? C.done : activeProblem.severity === 'high' ? C.minus : C.waiting}
              style={STRONG}
            >
              {isFixed ? L(locale, 'Naprawione', 'Fixed') : sevLabel}
            </T>
          </View>
        </Top>
        <Scroll>
          <View style={s.body}>
            <FrontLazyShot
              shotName={activeView?.shot?.name}
              problemId={activeProblem.id}
              rect={firstPlace?.rects[0]}
              loader={loader}
              locale={locale}
              caption={title}
            />

            <View style={s.card}>
              <T style={STRONG}>{L(locale, 'Dlaczego to przeszkadza', 'Why this matters')}</T>
              <T muted style={{ lineHeight: 20 }}>
                {why}
              </T>
              {activeProblem.file ? (
                <T mono look="xs" color={C.accent}>
                  {activeProblem.line ? `${activeProblem.file}:${activeProblem.line}` : activeProblem.file}
                </T>
              ) : null}
            </View>

            {error ? (
              <T look="xs" color={C.minus}>
                {error}
              </T>
            ) : null}

            <View style={s.actionsCol}>
              {!isFixed ? (
                <Button
                  kind="main"
                  disabled={busy}
                  label={busy ? L(locale, 'Naprawiam…', 'Fixing…') : L(locale, 'Napraw', 'Fix')}
                  onPress={() =>
                    void runAct(
                      () => actions.onFixOne(activeProblem.id),
                      () => {
                        if (activeView?.before || activeView?.shot) {
                          setCompareSide('after');
                          setMode('compare');
                        }
                      },
                    )
                  }
                />
              ) : null}

              {activeView?.before && activeView?.shot ? (
                <Button
                  kind="quiet"
                  label={L(locale, 'Zobacz przed i po', 'View before & after')}
                  onPress={() => {
                    setCompareSide('after');
                    setMode('compare');
                  }}
                />
              ) : null}

              {!isFixed && !isKept ? (
                <Button
                  kind="quiet"
                  disabled={busy}
                  label={L(locale, 'To celowe', 'Intentional')}
                  onPress={() => void runAct(() => actions.onKeep(activeProblem.id))}
                />
              ) : isKept ? (
                <Button
                  kind="quiet"
                  disabled={busy}
                  label={L(locale, 'Cofnij „To celowe”', 'Undo intentional')}
                  onPress={() => void runAct(() => actions.onUndoKeep(activeProblem.id))}
                />
              ) : null}
            </View>
          </View>
        </Scroll>
      </Page>
    );
  }

  // ---- View 1: Project Result ----
  const checkedViews = state.run?.checked ?? state.viewOrder.length;
  const runDur = state.run?.ms ? ` (${durationShort(state.run.ms)})` : '';
  const totalAffectedViews = open.reduce((sum, p) => sum + p.places.length, 0);

  return (
    <Page>
      <Top
        title={projectName}
        note={`${L(locale, 'Ekrany', 'Screens')} · ${viewsCount(checkedViews, locale)}${runDur}`}
        backLabel={L(locale, 'Wróć', 'Back')}
        onBack={onBack}
      >
        <View style={[s.badge, open.length > 0 ? s.badgeBad : s.badgeOk]}>
          <T look="xs" color={open.length > 0 ? C.minus : C.done} style={STRONG}>
            {issuesBadge(open.length, locale)}
          </T>
        </View>
      </Top>
      <Scroll>
        <View style={s.body}>
          <View style={s.card}>
            <View style={s.cardHead}>
              <T style={STRONG}>{L(locale, 'Najważniejsze', 'Top issues')}</T>
              {totalAffectedViews > 0 ? (
                <T look="xs" muted>
                  {viewsCount(totalAffectedViews, locale)}
                </T>
              ) : null}
            </View>

            {sorted.length === 0 ? (
              <T muted>{L(locale, 'Nic nie znaleziono.', 'No issues found.')}</T>
            ) : (
              <View style={s.probList}>
                {sorted.map((p) => {
                  const title = isEn(locale) ? p.title.en : p.title.pl;
                  const firstView = p.places[0] ? state.views[p.places[0].view] : undefined;
                  const firstScreen = firstView ? state.states[firstView.state]?.screen : '';
                  const dotColor =
                    p.status === 'fixed'
                      ? C.done
                      : p.status === 'kept'
                        ? C.subtle
                        : p.severity === 'high' || p.status === 'back'
                          ? C.minus
                          : C.waiting;
                  return (
                    <Pressable
                      key={p.id}
                      accessibilityRole="button"
                      onPress={() => {
                        setError('');
                        setProblemId(p.id);
                        setMode(p.status === 'fixed' && firstView?.before ? 'compare' : 'problem');
                      }}
                      style={({ pressed }) => [s.probRow, pressed && { backgroundColor: C.raised }]}
                    >
                      <View style={[s.dot, { backgroundColor: dotColor }]} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <T style={MEDIUM}>{title}</T>
                        <T look="xs" muted>
                          {[firstScreen, viewsCount(p.places.length, locale)].filter(Boolean).join(' · ')}
                        </T>
                      </View>
                      <Icon d={ICON.right} size={16} color={C.subtle} />
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>

          {error ? (
            <T look="xs" color={C.minus}>
              {error}
            </T>
          ) : null}

          {open.length > 0 ? (
            <View style={s.actionsCol}>
              <Button
                kind="main"
                disabled={busy}
                label={
                  busy
                    ? L(locale, 'Wysyłam do agenta…', 'Sending to agent…')
                    : L(locale, `Napraw wszystkie (${open.length})`, `Fix all (${open.length})`)
                }
                onPress={() => void runAct(() => actions.onFixAll(open.map((p) => p.id)))}
              />
              <T look="xs" muted style={{ textAlign: 'center' }}>
                {L(
                  locale,
                  'Agent naprawi listę na komputerze i sprawdzi ponownie.',
                  'The agent will fix this list on your computer and check again.',
                )}
              </T>
            </View>
          ) : null}
        </View>
      </Scroll>
    </Page>
  );
}

/**
 * Compact entry row shown in a project session list to open the Screens map.
 * Returns null when `state` is null (older Desk or project without a recognized front).
 */
export function FrontSummaryEntry({
  state,
  locale,
  onPress,
}: {
  state: FrontStoreState | null | undefined;
  locale: string;
  onPress: () => void;
}) {
  if (!state) return null;
  const open = selectOpenProblems(state).length;
  const checked = state.run?.checked ?? state.viewOrder.length;
  const label = `${L(locale, 'Ekrany', 'Screens')} · ${viewsCount(checked, locale)} · ${issuesBadge(open, locale)}`;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [s.entryRow, pressed && { backgroundColor: C.raised }]}
    >
      <View style={[s.dot, { backgroundColor: open > 0 ? C.minus : C.done, marginTop: 0 }]} />
      <T look="xs" style={[MEDIUM, { flex: 1 }]} one>
        {label}
      </T>
      <Icon d={ICON.right} size={14} color={C.subtle} />
    </Pressable>
  );
}

const s = themed(() =>
  StyleSheet.create({
    body: {
      padding: 16,
      gap: 12,
    },
    card: {
      backgroundColor: C.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.line,
      padding: 12,
      gap: 8,
    },
    cardHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    probList: {
      gap: 4,
    },
    probRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: TOUCH,
      paddingVertical: 8,
      paddingHorizontal: 8,
      borderRadius: 8,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      marginTop: 2,
    },
    badge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      borderWidth: 1,
    },
    badgeBad: {
      backgroundColor: C.minusTint,
      borderColor: C.minusEdge,
    },
    badgeWarn: {
      backgroundColor: C.waitingTint,
      borderColor: C.waitingEdge,
    },
    badgeOk: {
      backgroundColor: C.doneTint,
      borderColor: C.doneEdge,
    },
    shotBox: {
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.edge,
      backgroundColor: C.card,
      overflow: 'hidden',
      minHeight: 168,
    },
    shotImg: {
      width: '100%',
      height: 184,
    },
    shotPlaceholder: {
      minHeight: 168,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 16,
    },
    actionsCol: {
      gap: 8,
    },
    entryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: TOUCH,
      paddingVertical: 8,
      paddingHorizontal: 12,
      marginTop: 4,
      borderRadius: 8,
      backgroundColor: C.card,
      borderWidth: 1,
      borderColor: C.line,
    },
  }),
);
