import { useEffect, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { placeOf, type Remarks } from "@/lib/remarks";
import "./remarks.css";

/** What the person said is wrong, above the message field of the session it goes to. */
export function RemarksBar({ remarks, chat, session, live }: { remarks: Remarks; chat: string; session: string | null; live: boolean }) {
  const tr = useTr();
  const items = useSyncExternalStore(remarks.subscribe, () => remarks.list(chat));
  const problem = useSyncExternalStore(remarks.subscribe, () => remarks.problem(chat));
  const [sending, setSending] = useState(false);
  useEffect(() => void remarks.refresh(chat, session), [remarks, chat, session]);
  if (!items.length && !problem) return null;
  const send = () => {
    setSending(true);
    void remarks.send(chat).finally(() => setSending(false));
  };
  return (
    <section className="remarks" aria-label={tr("Uwagi z rozmowy")}>
      {items.length > 0 && (
        <>
          <header className="remarks-head">
            <b>{tr("Uwagi z rozmowy")}</b>
            <span className="remarks-count">{items.length}</span>
            <span className="grow muted remarks-hint">{live ? tr("Powiedz „skreśl to”, „wyślij” albo „koniec”.") : tr("Jeszcze niewysłane.")}</span>
            <button type="button" className="btn-primary btn-sm" disabled={sending} onClick={send}>{tr("Wyślij")}</button>
          </header>
          <ol className="remarks-list" aria-live="polite">
            {items.map((r, i) => (
              <li key={r.id}>
                <span className="remarks-n">{i + 1}</span>
                {r.thumb ? <img src={`data:image/jpeg;base64,${r.thumb}`} alt="" /> : <span className="remarks-none">{tr("Bez zdjęcia")}</span>}
                <span className="grow">
                  <span className="remarks-text" title={r.text}>{r.text}</span>
                  <span className="muted remarks-place">{[placeOf(r), new Date(r.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })].filter(Boolean).join(" · ")}</span>
                </span>
                <button type="button" className="icon-btn" title={tr("Usuń uwagę")} aria-label={`${tr("Usuń uwagę")} ${i + 1}`} onClick={() => void remarks.remove(chat, r.id)}><X size={14} /></button>
              </li>
            ))}
          </ol>
        </>
      )}
      {problem && <p className="remarks-problem" role="alert">{problem}</p>}
    </section>
  );
}
