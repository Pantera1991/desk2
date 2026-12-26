import { useEffect, useState } from "react";
import type { RejectedIdea } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import {
  addRejectedIdea,
  ensureRejectedSync,
  getRejectedIdeas,
  removeRejectedIdea,
  subscribeRejectedIdeas,
} from "@/lib/rejectedIdeas";
import { agoText } from "@/routes/startText";

/** Section inside the right-hand "Pamięć" tab showing rejected mockup and task ideas with delete & undo. */
export function RejectedIdeasSection({
  root,
  sessionKey,
}: {
  root: string;
  sessionKey?: string;
}) {
  const tr = useTr();
  const [items, setItems] = useState<RejectedIdea[]>(() => getRejectedIdeas(root, sessionKey));
  const [lastRemoved, setLastRemoved] = useState<RejectedIdea | null>(null);

  useEffect(() => {
    ensureRejectedSync();
    setItems(getRejectedIdeas(root, sessionKey));
    setLastRemoved(null);
    return subscribeRejectedIdeas(() => setItems(getRejectedIdeas(root, sessionKey)));
  }, [root, sessionKey]);

  const remove = (item: RejectedIdea) => {
    removeRejectedIdea(item.id);
    setLastRemoved(item);
  };

  const undo = () => {
    if (!lastRemoved) return;
    addRejectedIdea(
      lastRemoved.project || root,
      lastRemoved.source,
      lastRemoved.subject,
      lastRemoved.text,
      lastRemoved.chat ?? sessionKey ?? null,
    );
    setLastRemoved(null);
  };

  const now = Date.now();

  return (
    <section className="fp-rej-sec" aria-label={tr("Odrzucone pomysły")}>
      <div className="fp-rej-head">
        <strong className="fp-rej-title">{tr("Odrzucone pomysły")}</strong>
        {items.length > 0 && <span className="fp-rej-count mono">{items.length}</span>}
      </div>
      <p className="fp-rej-desc">
        {tr("To, na co się nie zgodziłeś w zadaniach i makietach tego projektu. Przetrwa skrócenie rozmowy i ponowne uruchomienie Deska — agent dostaje tę listę z powrotem.")}
      </p>

      {lastRemoved && (
        <div className="fp-rej-undo" role="status">
          <span>{tr("Usunięto wpis z listy odrzuconych.")}</span>
          <button type="button" className="fp-rej-undo-btn" onClick={undo}>
            {tr("Cofnij")}
          </button>
        </div>
      )}

      {items.length === 0 ? (
        <div className="fp-rej-empty">
          {tr("Brak odrzuconych pomysłów w tym projekcie. Wpisy pojawiają się tu automatycznie po kliknięciu „Do poprawy” na makiecie albo odrzuceniu propozycji w rozmowie.")}
        </div>
      ) : (
        <ul className="fp-rej-list">
          {items.map((item) => (
            <li key={item.id} className="fp-rej-card">
              <div className="fp-rej-top">
                <span className={`fp-rej-tag${item.source === "task" ? " is-task" : ""}`}>
                  {item.source === "mockup" ? tr("Makieta") : tr("Zadanie")}
                </span>
                {item.subject && <span className="fp-rej-subj" title={item.subject}>{item.subject}</span>}
                <time className="fp-rej-time">{agoText(Math.max(0, now - item.createdAtMs), tr)}</time>
              </div>
              <p className="fp-mem-text">{item.text}</p>
              <div className="fp-rej-foot">
                <span className="fp-rej-meta">
                  {item.source === "mockup"
                    ? tr("Z oceny makiety (Do poprawy)")
                    : tr("Z odrzuconego kroku w rozmowie")}
                </span>
                <button
                  type="button"
                  className="fp-rej-del"
                  aria-label={tr("Usuń odrzucony pomysł")}
                  onClick={() => remove(item)}
                >
                  {tr("Usuń")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
