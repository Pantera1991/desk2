import { useTr } from "@/dc/useTr";
import type { CorruptHistoryNotice } from "@/lib/chatHistory";

export const corruptHistoryText = (tr: (text: string) => string, recovered: boolean): string =>
  recovered
    ? tr("Części tej rozmowy nie udało się odczytać. Desk odzyskał ją z plików agenta.")
    : tr("Części tej rozmowy nie udało się odczytać i nie udało się jej odzyskać. Uszkodzony plik został zachowany.");

/** Tells the person when part of a conversation history file could not be read and lets them open its location. */
export function CorruptHistoryBar({
  notice,
  onReveal,
}: {
  notice: CorruptHistoryNotice;
  onReveal: (path: string) => void;
}) {
  const tr = useTr();
  return (
    <div
      role="status"
      className="t-amber"
      style={{
        flex: "none",
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "8px 12px",
        fontSize: 12,
        borderBottom: "1px solid var(--hairline)",
      }}
    >
      <span style={{ flex: 1 }}>{corruptHistoryText(tr, notice.recovered)}</span>
      {notice.path && (
        <button type="button" className="btn-ghost btn-sm" onClick={() => onReveal(notice.path)}>
          {tr("Pokaż plik")}
        </button>
      )}
    </div>
  );
}
