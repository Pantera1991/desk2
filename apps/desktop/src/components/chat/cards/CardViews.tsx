import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  computeWykresScale,
  formatCardDecimal1,
  formatDuration,
  formatMinutesClock,
  formatSprawyReply,
  osRatio,
  pracaStatusLabel,
  rysunekStrokePath,
  summarizeOs,
  userSketchPath,
  type OsCard,
  type PraceCard,
  type PorownanieCard,
  type RysunekCard,
  type SchematCard,
  type SprawyCard,
  type UserSketchStroke,
  type WykresCard,
} from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { usePrefs } from "@/state/prefs";
import { CARD_ICON_PATHS, CardIcon, schematIconPath } from "./cardIcons";
import type { ChatCardEnv } from "./ChatCardContext";
import type { CardDraftState } from "./cardState";
import { renderSketchPngBase64 } from "./sketchExport";

type UpdateDraft = (updater: (prev: CardDraftState) => CardDraftState) => void;

const STATUS_ICON = {
  gotowe: CARD_ICON_PATHS.ok,
  trwa: CARD_ICON_PATHS.trwa,
  stoi: CARD_ICON_PATHS.stoi,
} as const;

export function SprawyView({
  card,
  draft,
  updateDraft,
  stale,
  env,
}: {
  card: SprawyCard;
  draft: CardDraftState;
  updateDraft: UpdateDraft;
  stale: boolean;
  env: ChatCardEnv;
}) {
  const tr = useTr();
  const baseId = useId();
  const sendingRef = useRef(false);
  const replyLines = formatSprawyReply(card, draft.choices);
  const locked = stale || Boolean(draft.sentLines) || draft.sending;
  const unanswered = card.pozycje.length - replyLines.length;

  const pick = (id: string, option: string) => {
    if (locked) return;
    updateDraft((prev) => ({
      ...prev,
      choiceHistory: [...prev.choiceHistory.slice(-30), [id, prev.choices[id]]],
      choices: {
        ...prev.choices,
        [id]: prev.choices[id] === option ? "" : option,
      },
    }));
  };

  const undo = () => {
    if (locked) return;
    updateDraft((prev) => {
      if (!prev.choiceHistory.length) return prev;
      const [id, previous] = prev.choiceHistory[prev.choiceHistory.length - 1]!;
      const nextChoices = { ...prev.choices };
      if (previous) nextChoices[id] = previous;
      else delete nextChoices[id];
      return {
        ...prev,
        choiceHistory: prev.choiceHistory.slice(0, -1),
        choices: nextChoices,
      };
    });
  };

  const send = () => {
    // Guard synchronously against rapid double-click before React re-renders.
    if (locked || sendingRef.current || !replyLines.length || !env.sendMessage) return;
    sendingRef.current = true;
    const text = replyLines.join("\n");
    updateDraft((prev) => {
      if (prev.sentLines || prev.sending) return prev;
      return { ...prev, sending: true, sentLines: replyLines };
    });
    try {
      env.sendMessage(text);
      updateDraft((prev) => ({ ...prev, sending: false }));
    } catch (err) {
      sendingRef.current = false;
      updateDraft((prev) => ({ ...prev, sending: false, sentLines: null }));
      throw err;
    }
  };

  return (
    <>
      <ul className="gs">
        {card.pozycje.map((item) => {
          const labelId = `${baseId}-${item.id}`;
          const chosen = draft.choices[item.id] || "";
          return (
            <li key={item.id}>
              <div className="gs-t">
                <span className="gmut">{item.gdzie}</span>
                <p id={labelId}>{item.pytanie}</p>
              </div>
              <div className="gs-o" role="group" aria-labelledby={labelId}>
                {item.opcje.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className="gp"
                    aria-pressed={chosen === opt}
                    disabled={locked}
                    onClick={() => pick(item.id, opt)}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {stale ? (
        <p className="gn">{tr("Te sprawy są już zamknięte. Żeby do nich wrócić, napisz w rozmowie.")}</p>
      ) : draft.sentLines ? (
        <p className="gn">{tr("Wysłane. Decyzję zmienisz kolejną wiadomością.")}</p>
      ) : replyLines.length ? (
        <div className="gw">
          <span className="gmut">{env.busy ? tr("Do kolejki") : tr("Wyślesz")}</span>
          <p className="gw-t" aria-live="polite">{replyLines.join("\n")}</p>
          <div className="grz">
            <button type="button" className="gp gl" disabled={!env.sendMessage || draft.sending} onClick={send}>
              {tr("Wyślij odpowiedź")}
            </button>
            <button type="button" className="gp" onClick={undo}>
              {tr("Cofnij wybór")}
            </button>
            {unanswered > 0 && (
              <span className="gmut">{tr("Bez odpowiedzi")}: {unanswered}</span>
            )}
          </div>
        </div>
      ) : (
        <p className="gn">{tr("Wybierz odpowiedzi. Zanim coś wyślesz, zobaczysz całą wiadomość.")}</p>
      )}
    </>
  );
}

export function PraceView({ card }: { card: PraceCard }) {
  const { lang } = usePrefs();
  const locale = lang === "en" ? "en" : "pl";
  return (
    <ul className="gpr">
      {card.pozycje.map((p, idx) => (
        <li key={`${p.nazwa}-${idx}`} data-s={p.stan}>
          <span className="gpr-i">
            <CardIcon path={STATUS_ICON[p.stan]} size={16} />
          </span>
          <div className="gpr-t">
            <div className="gpr-g">
              <strong>{p.nazwa}</strong>
              {p.model && <span className="gmut gpr-m">{p.model}</span>}
            </div>
            {p.teraz && <p className="gmut">{p.teraz}</p>}
          </div>
          <div className="gpr-p">
            <span>{pracaStatusLabel(p.stan, locale)}</span>
            <span className="gbar" aria-hidden="true">
              {Array.from({ length: Math.min(12, Math.max(1, p.kroki[1])) }, (_, i) => {
                const ratio = p.kroki[0] / Math.max(1, p.kroki[1]);
                const barCount = Math.min(12, Math.max(1, p.kroki[1]));
                const lit = i < Math.round(ratio * barCount);
                return <i key={i} data-on={lit ? "" : undefined} />;
              })}
            </span>
            <span className="gmut gnum">
              {p.kroki[0]} {locale === "en" ? "of" : "z"} {p.kroki[1]}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function SeriesMarker({ index, cx, cy, r = 4.5 }: { index: number; cx: number; cy: number; r?: number }) {
  const cls = `gz s${index % 6}`;
  const mod = index % 4;
  if (mod === 1) {
    return <rect x={cx - r + 0.5} y={cy - r + 0.5} width={2 * r - 1} height={2 * r - 1} rx={1} className={cls} />;
  }
  if (mod === 2) {
    const pts = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
    return <polygon points={pts} className={cls} />;
  }
  if (mod === 3) {
    const pts = `${cx},${cy - r} ${cx + r},${cy + r - 1} ${cx - r},${cy + r - 1}`;
    return <polygon points={pts} className={cls} />;
  }
  return <circle cx={cx} cy={cy} r={r} className={cls} />;
}

export function WykresView({ card }: { card: WykresCard }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const locale = lang === "en" ? "en" : "pl";
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next > 180) setWidth((prev) => (Math.abs(next - prev) > 3 ? next : prev));
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const scale = computeWykresScale(card);
  const n = card.os.length;
  const padL = 36;
  const padR = 88;
  const padT = 24;
  const padB = 24;
  const h = 210;
  const plotW = Math.max(80, width - padL - padR - 8);
  const xAt = (i: number) => (n <= 1 ? padL + plotW / 2 : padL + 8 + (i * plotW) / (n - 1));
  const yAt = (v: number) => padT + ((scale.max - v) / Math.max(0.001, scale.max - scale.min)) * (h - padT - padB);
  const every = width < 430 ? Math.max(1, Math.ceil(n / 4)) : Math.max(1, Math.ceil(n / 6));
  const unit = card.jednostka ?? "";
  const shownIdx = active ?? n - 1;
  const valueText = `${card.os[shownIdx] ?? ""}: ${card.serie.map((s) => `${s.nazwa} ${formatCardDecimal1(s.v[shownIdx] ?? 0, locale)}${unit ? ` ${unit}` : ""}`).join(", ")}`;

  const pickByPointer = (e: PointerEvent<HTMLDivElement>) => {
    if (n <= 1) return setActive(0);
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * width;
    const ratio = (x - xAt(0)) / Math.max(1, xAt(n - 1) - xAt(0));
    setActive(Math.max(0, Math.min(n - 1, Math.round(ratio * (n - 1)))));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const cur = active ?? n - 1;
    let next: number | null = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = cur - 1;
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") next = cur + 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    if (next !== null) {
      e.preventDefault();
      setActive(Math.max(0, Math.min(n - 1, next)));
    }
  };

  return (
    <>
      <div className="god" aria-live="polite">
        {active === null ? (
          <span className="gmut">{tr("Najedź na wykres albo użyj strzałek ← →")}</span>
        ) : (
          <>
            <strong>{card.os[active]}</strong>
            {card.serie.map((s, idx) => (
              <span key={s.nazwa}>
                <svg width={10} height={10} viewBox="0 0 10 10" aria-hidden="true">
                  <SeriesMarker index={idx} cx={5} cy={5} r={4} />
                </svg>
                {s.nazwa} <b>{formatCardDecimal1(s.v[active] ?? 0, locale)}{unit ? ` ${unit}` : ""}</b>
              </span>
            ))}
          </>
        )}
      </div>
      <div
        ref={wrapRef}
        className="gwy"
        tabIndex={0}
        role="slider"
        aria-label={`${card.tytul}${unit ? `, ${unit}` : ""}. ${tr("Strzałki zmieniają punkt.")}`}
        aria-valuemin={1}
        aria-valuemax={n}
        aria-valuenow={shownIdx + 1}
        aria-valuetext={valueText}
        onPointerMove={pickByPointer}
        onPointerDown={pickByPointer}
        onPointerLeave={() => setActive(null)}
        onFocus={() => { if (active === null && n > 0) setActive(n - 1); }}
        onKeyDown={onKeyDown}
      >
        <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h} aria-hidden="true">
          {scale.ticks.map((v) => (
            <g key={v}>
              <line x1={padL} x2={width - padR} y1={yAt(v)} y2={yAt(v)} className="gsi" />
              <text x={padL - 8} y={yAt(v) + 4} textAnchor="end">
                {Number.isInteger(v) ? String(v) : formatCardDecimal1(v, locale)}
              </text>
            </g>
          ))}
          {card.os.map((label, i) =>
            i % every === 0 ? (
              <text key={`${label}-${i}`} x={xAt(i)} y={h - 5} textAnchor="middle">
                {label}
              </text>
            ) : null,
          )}
          {card.uwaga && (
            <g>
              <line x1={xAt(card.uwaga[0])} x2={xAt(card.uwaga[0])} y1={padT} y2={yAt(scale.min)} className="guw" />
              <text x={xAt(card.uwaga[0]) + 6} y={padT + 8}>{card.uwaga[1]}</text>
            </g>
          )}
          {active !== null && (
            <line x1={xAt(active)} x2={xAt(active)} y1={padT} y2={yAt(scale.min)} className="gkr" />
          )}
          {card.serie.map((s, idx) => (
            <g key={s.nazwa}>
              <polyline
                className={`gli s${idx % 6}`}
                points={s.v.map((v, j) => `${xAt(j)},${yAt(v)}`).join(" ")}
              />
              <SeriesMarker index={idx} cx={xAt(n - 1)} cy={yAt(s.v[n - 1] ?? 0)} />
              {active !== null && active !== n - 1 && (
                <SeriesMarker index={idx} cx={xAt(active)} cy={yAt(s.v[active] ?? 0)} />
              )}
              <text className="gna" x={xAt(n - 1) + 10} y={yAt(s.v[n - 1] ?? 0) + 4}>
                {s.nazwa}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </>
  );
}

export function OsView({ card }: { card: OsCard }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const locale = lang === "en" ? "en" : "pl";
  const [active, setActive] = useState<number | null>(null);
  const summary = summarizeOs(card);
  const current = active === null ? null : card.pozycje[active] ?? null;

  return (
    <>
      <div className="god" aria-live="polite">
        {current ? (
          <>
            <strong>{current.nazwa}</strong>
            <span>{formatMinutesClock(current.od)}–{formatMinutesClock(current.do)}</span>
            <span><b>{formatDuration(current.do - current.od, locale)}</b></span>
          </>
        ) : (
          <span className="gmut">
            {tr("Praca")}: <b>{formatDuration(summary.totalWorkMin, locale)}</b>
            {summary.totalWaitMin > 0 ? <> · {tr("Czekanie")}: <b>{formatDuration(summary.totalWaitMin, locale)}</b></> : null}
          </span>
        )}
      </div>
      <div className="gos">
        {card.pozycje.map((p, idx) => {
          const left = osRatio(p.od, summary.rangeStart, summary.rangeEnd) * 100;
          const right = osRatio(p.do, summary.rangeStart, summary.rangeEnd) * 100;
          const w = Math.max(1.5, right - left);
          return (
            <div className="gos-w" key={`${p.nazwa}-${idx}`}>
              <span className="gos-n">{p.nazwa}</span>
              <span className="gos-t">
                <button
                  type="button"
                  className="gos-o"
                  data-r={p.rodzaj}
                  style={{ left: `${left}%`, width: `${w}%` }}
                  aria-label={`${p.nazwa}, ${formatMinutesClock(p.od)}–${formatMinutesClock(p.do)}, ${formatDuration(p.do - p.od, locale)}`}
                  onPointerEnter={() => setActive(idx)}
                  onFocus={() => setActive(idx)}
                  onPointerLeave={() => setActive(null)}
                  onBlur={() => setActive(null)}
                />
              </span>
            </div>
          );
        })}
        <div className="gos-w gos-g" aria-hidden="true">
          <span />
          <span className="gos-t">
            {summary.ticks.map((m) => (
              <i key={m} style={{ left: `${osRatio(m, summary.rangeStart, summary.rangeEnd) * 100}%` }}>
                {formatMinutesClock(m)}
              </i>
            ))}
          </span>
        </div>
      </div>
      <div className="gle">
        <span><i data-r="praca" />{tr("praca agenta")}</span>
        <span><i data-r="czeka" />{tr("czekanie na Ciebie")}</span>
      </div>
    </>
  );
}

type ResolvedMedia = { kind: "image" | "frame"; url: string } | null;

function MediaSlot({ media, alt, emptyLabel }: { media: ResolvedMedia; alt: string; emptyLabel: string }) {
  if (!media) return <div className="gpbox">{emptyLabel}</div>;
  if (media.kind === "frame") {
    return (
      <div className="gpbox">
        <iframe className="gpframe" title={alt} src={media.url} sandbox="" referrerPolicy="no-referrer" />
      </div>
    );
  }
  return (
    <div className="gpbox">
      <img className="gpimg" src={media.url} alt={alt} />
    </div>
  );
}

export function PorownanieView({
  card,
  draft,
  updateDraft,
  env,
}: {
  card: PorownanieCard;
  draft: CardDraftState;
  updateDraft: UpdateDraft;
  env: ChatCardEnv;
}) {
  const tr = useTr();
  const [before, setBefore] = useState<ResolvedMedia>(null);
  const [after, setAfter] = useState<ResolvedMedia>(null);
  const [loading, setLoading] = useState(Boolean(env.resolveImage));

  useEffect(() => {
    let alive = true;
    const resolver = env.resolveImage;
    if (!resolver) {
      setBefore(null);
      setAfter(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void Promise.all([resolver(card.przed), resolver(card.po)])
      .then(([b, a]) => {
        if (!alive) return;
        setBefore(b);
        setAfter(a);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setBefore(null);
        setAfter(null);
        setLoading(false);
      });
    return () => { alive = false; };
  }, [card.przed, card.po, env.resolveImage]);

  const missingLabel = loading ? tr("Wczytywanie…") : tr("Brak podglądu pliku");
  const mode = draft.compareMode;
  const slider = draft.compareSlider;

  return (
    <>
      <div className="grz gprz">
        <div className="gseg" role="group" aria-label={tr("Sposób porównania")}>
          <button
            type="button"
            aria-pressed={mode === "suwak"}
            onClick={() => updateDraft((p) => ({ ...p, compareMode: "suwak" }))}
          >
            {tr("Suwak")}
          </button>
          <button
            type="button"
            aria-pressed={mode === "obok"}
            onClick={() => updateDraft((p) => ({ ...p, compareMode: "obok" }))}
          >
            {tr("Obok siebie")}
          </button>
        </div>
      </div>
      {mode === "obok" ? (
        <div className="gob">
          <figure>
            <figcaption>{tr("Przed")}</figcaption>
            <MediaSlot media={before} alt={`${card.tytul} — ${tr("Przed")}`} emptyLabel={`${missingLabel}: ${card.przed}`} />
          </figure>
          <figure>
            <figcaption>{tr("Po")}</figcaption>
            <MediaSlot media={after} alt={`${card.tytul} — ${tr("Po")}`} emptyLabel={`${missingLabel}: ${card.po}`} />
          </figure>
        </div>
      ) : (
        <>
          <div className="gsu" style={{ ["--x" as string]: `${slider}%` }}>
            <MediaSlot media={after} alt={`${card.tytul} — ${tr("Po")}`} emptyLabel={`${missingLabel}: ${card.po}`} />
            <div className="gsu-b">
              <MediaSlot media={before} alt={`${card.tytul} — ${tr("Przed")}`} emptyLabel={`${missingLabel}: ${card.przed}`} />
            </div>
            <span className="gsu-l" aria-hidden="true" />
            <input
              type="range"
              min={0}
              max={100}
              value={slider}
              aria-label={tr("Ile widać obrazu sprzed zmiany")}
              aria-valuetext={`${tr("Przed")}: ${slider}%`}
              onChange={(e) => {
                const val = Number(e.target.value);
                updateDraft((p) => ({ ...p, compareSlider: val }));
              }}
            />
          </div>
          <div className="gsu-n" aria-hidden="true">
            <span>← {tr("Przed")}</span>
            <span>{tr("Po")} →</span>
          </div>
        </>
      )}
      {card.zmiany.length > 0 && (
        <ul className="gli-t">
          {card.zmiany.map((z, i) => <li key={i}>{z}</li>)}
        </ul>
      )}
    </>
  );
}

export function SchematView({
  card,
  draft,
  updateDraft,
}: {
  card: SchematCard;
  draft: CardDraftState;
  updateDraft: UpdateDraft;
}) {
  const defaultId = card.wezly[Math.min(1, Math.max(0, card.wezly.length - 1))]?.id ?? null;
  const activeId = draft.activeNode && card.wezly.some((n) => n.id === draft.activeNode) ? draft.activeNode : defaultId;
  const active = card.wezly.find((n) => n.id === activeId) ?? card.wezly[0];
  const linearThree = card.wezly.length === 3 && card.linie.length >= 2;

  const renderNode = (w: SchematCard["wezly"][number]) => (
    <button
      key={w.id}
      type="button"
      className="gwe"
      aria-pressed={w.id === active?.id}
      onClick={() => updateDraft((p) => ({ ...p, activeNode: w.id }))}
    >
      <CardIcon path={schematIconPath(w.ikona)} size={20} />
      <span>{w.nazwa}</span>
    </button>
  );

  return (
    <>
      {linearThree ? (
        <div className="gsc">
          {renderNode(card.wezly[0]!)}
          <span className="glk"><span>{card.linie[0]![2] ?? ""}</span><i aria-hidden="true" /></span>
          {renderNode(card.wezly[1]!)}
          <span className="glk"><span>{card.linie[1]![2] ?? ""}</span><i aria-hidden="true" /></span>
          {renderNode(card.wezly[2]!)}
          {card.powrot && (
            <span className="gpo"><i aria-hidden="true" /><span>{card.powrot[2]}</span></span>
          )}
        </div>
      ) : (
        <div className="gsc gsc-wrap">
          {card.wezly.map((w, i) => (
            <span key={w.id} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {renderNode(w)}
              {i < card.wezly.length - 1 && (
                <span className="glk">
                  <span>{card.linie.find((l) => l[0] === w.id && l[1] === card.wezly[i + 1]?.id)?.[2] ?? ""}</span>
                  <i aria-hidden="true" />
                </span>
              )}
            </span>
          ))}
        </div>
      )}
      {active && (
        <p className="gop" aria-live="polite">
          <strong>{active.nazwa}.</strong> {active.opis}
        </p>
      )}
    </>
  );
}

export function RysunekView({
  card,
  draft,
  updateDraft,
  stale,
  env,
}: {
  card: RysunekCard;
  draft: CardDraftState;
  updateDraft: UpdateDraft;
  stale: boolean;
  env: ChatCardEnv;
}) {
  const tr = useTr();
  const svgRef = useRef<SVGSVGElement>(null);
  const [tool, setTool] = useState<"pioro" | "strzalka" | null>(null);
  const [liveStroke, setLiveStroke] = useState<UserSketchStroke | null>(null);
  const [sending, setSending] = useState(false);
  const [started, setStarted] = useState(false);
  const sendLockRef = useRef(false);

  const shouldAnimate = env.animate && !draft.drawnOnce && !stale;

  useEffect(() => {
    if (!shouldAnimate) {
      setStarted(false);
      return;
    }
    const el = svgRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setStarted(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setStarted(true);
          observer.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [shouldAnimate]);

  const toCanvas = (e: PointerEvent<SVGSVGElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [
      Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * card.w),
      Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * card.h),
    ];
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!tool || stale || draft.sketchSent || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setLiveStroke({ t: tool, p: [toCanvas(e)] });
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!liveStroke) return;
    const pt = toCanvas(e);
    setLiveStroke((prev) => {
      if (!prev) return null;
      return prev.t === "strzalka"
        ? { t: "strzalka", p: [prev.p[0]!, pt] }
        : { t: "pioro", p: [...prev.p, pt] };
    });
  };

  const finishStroke = () => {
    if (!liveStroke) return;
    const pts = liveStroke.p;
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    const dist = Math.hypot(last[0] - first[0], last[1] - first[1]);
    const valid = liveStroke.t === "strzalka" ? dist >= 10 : pts.length >= 3;
    setLiveStroke(null);
    if (valid) {
      updateDraft((p) => ({ ...p, sketch: [...p.sketch, liveStroke] }));
    }
  };

  const sendSketch = async () => {
    if (stale || sendLockRef.current || sending || draft.sketchSent || !env.sendMessage) return;
    if (!draft.sketch.length && !draft.comment.trim()) return;
    sendLockRef.current = true;
    setSending(true);
    try {
      const dark = typeof document !== "undefined" && document.documentElement.dataset.themeMode !== "light";
      const pngBase64 = await renderSketchPngBase64(card, draft.sketch, dark);
      const attachment = pngBase64 && env.prepareSketchAttachment
        ? await env.prepareSketchAttachment(pngBase64)
        : null;
      const text = draft.comment.trim() || `${tr("Szkic z poprawkami")}: ${card.tytul}`;
      env.sendMessage(text, attachment ? [attachment] : undefined);
      updateDraft((p) => ({ ...p, sketchSent: true }));
      setTool(null);
    } catch (err) {
      sendLockRef.current = false;
      throw err;
    } finally {
      setSending(false);
    }
  };

  const allUserStrokes = liveStroke ? [...draft.sketch, liveStroke] : draft.sketch;
  const drawMode = Boolean(tool) && !stale && !draft.sketchSent;
  let delayMs = 0;

  return (
    <>
      <div className="grz gprz">
        <span className="gmut">{card.opis}</span>
        <span className="gr" />
        {shouldAnimate ? (
          <button type="button" className="gp" onClick={() => updateDraft((p) => ({ ...p, drawnOnce: true }))}>
            {tr("Pokaż od razu")}
          </button>
        ) : (
          <button type="button" className="gp" onClick={() => { setTool(null); updateDraft((p) => ({ ...p, drawnOnce: false })); }}>
            {tr("Narysuj jeszcze raz")}
          </button>
        )}
      </div>
      <div className={`gsz${drawMode ? " pisz" : ""}`}>
        <svg
          ref={svgRef}
          className={`gry${shouldAnimate ? ` rusza${started ? " start" : ""}` : ""}`}
          viewBox={`0 0 ${card.w} ${card.h}`}
          width={card.w}
          height={card.h}
          style={{ aspectRatio: `${card.w} / ${card.h}` }}
          role="img"
          aria-label={card.opis}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
        >
          {card.kreski.map((stroke, idx) => {
            const stepDelay = stroke[0] === "t" ? 160 : 90;
            const style = shouldAnimate
              ? { animationDelay: `${delayMs}ms`, animationDuration: `${stepDelay + 60}ms` }
              : undefined;
            const isLast = idx === card.kreski.length - 1;
            delayMs += stepDelay;
            const onAnimationEnd = isLast
              ? () => updateDraft((p) => ({ ...p, drawnOnce: true }))
              : undefined;
            if (stroke[0] === "t") {
              return (
                <text
                  key={idx}
                  x={stroke[1]}
                  y={stroke[2]}
                  textAnchor={stroke[4] ?? "start"}
                  style={style}
                  onAnimationEnd={onAnimationEnd}
                >
                  {stroke[3]}
                </text>
              );
            }
            const isDim = stroke[0] === "s" || stroke[0] === "m";
            return (
              <path
                key={idx}
                pathLength={1}
                className={isDim ? "po" : undefined}
                d={rysunekStrokePath(stroke, idx)}
                style={style}
                onAnimationEnd={onAnimationEnd}
              />
            );
          })}
          {allUserStrokes.map((s, idx) => {
            const d = userSketchPath(s);
            return d ? <path key={`u-${idx}`} className="gwl" d={d} /> : null;
          })}
        </svg>
      </div>
      {stale ? (
        <p className="gn">{tr("To starszy szkic, więc nie można już na nim rysować.")}</p>
      ) : draft.sketchSent ? (
        <p className="gn">{tr("Szkic z Twoimi poprawkami jest wysłany.")}</p>
      ) : !tool ? (
        <div className="grz">
          <button
            type="button"
            className="gp"
            onClick={() => {
              setTool("pioro");
              updateDraft((p) => ({ ...p, drawnOnce: true }));
            }}
          >
            <CardIcon path={CARD_ICON_PATHS.pioro} size={14} />
            {tr("Dorysuj na szkicu")}
          </button>
        </div>
      ) : (
        <>
          <div className="grz">
            <button type="button" className="gp" aria-pressed={tool === "pioro"} onClick={() => setTool("pioro")}>
              <CardIcon path={CARD_ICON_PATHS.pioro} size={14} />
              {tr("Pióro")}
            </button>
            <button type="button" className="gp" aria-pressed={tool === "strzalka"} onClick={() => setTool("strzalka")}>
              <CardIcon path={CARD_ICON_PATHS.strzalka} size={14} />
              {tr("Strzałka")}
            </button>
            <button
              type="button"
              className="gp"
              disabled={!draft.sketch.length}
              onClick={() => updateDraft((p) => ({ ...p, sketch: p.sketch.slice(0, -1) }))}
            >
              <CardIcon path={CARD_ICON_PATHS.cofnij} size={14} />
              {tr("Cofnij")}
            </button>
            <span className="gr" />
            <button
              type="button"
              className="gp"
              onClick={() => {
                setTool(null);
                updateDraft((p) => ({ ...p, sketch: [], comment: "" }));
              }}
            >
              {tr("Anuluj")}
            </button>
          </div>
          <div className="gkm">
            <input
              type="text"
              value={draft.comment}
              placeholder={tr("Co zmienić?")}
              aria-label={tr("Komentarz do szkicu")}
              onChange={(e) => updateDraft((p) => ({ ...p, comment: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (draft.sketch.length > 0 || draft.comment.trim().length > 0)) {
                  void sendSketch();
                }
              }}
            />
            <button
              type="button"
              className="gp gl"
              disabled={sending || !env.sendMessage || (!draft.sketch.length && !draft.comment.trim())}
              onClick={() => void sendSketch()}
            >
              {tr("Odeślij szkic")}
            </button>
          </div>
        </>
      )}
    </>
  );
}
