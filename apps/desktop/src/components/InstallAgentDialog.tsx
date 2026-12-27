import { Dialog } from "@/components/ui/dialog";
import { AskFirst } from "@/components/AskFirst";
import { useT } from "@/state/prefs";

export interface PendingAgentInstall {
  agent: string;
  agentName: string;
  command: string;
  mode: "login" | "chat";
}

/**
 * Confirmation dialog shown before installing a missing coding-agent CLI
 * (Claude, Codex, Antigravity, …). Installation runs in a visible terminal tile
 * with live progress and continues to login afterwards.
 */
export function InstallAgentDialog({
  pending,
  busy = false,
  onConfirm,
  onCancel,
}: {
  pending: PendingAgentInstall;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const title = t("installAgent.title", { agent: pending.agentName });
  const body = t(
    pending.mode === "login" ? "installAgent.bodyLogin" : "installAgent.bodyChat",
    { agent: pending.agentName },
  );
  const yes = t(pending.mode === "login" ? "installAgent.goLogin" : "installAgent.goChat");
  return (
    <Dialog onClose={busy ? () => {} : onCancel} label={title} style={{ width: 460 }}>
      <div className="subheading">{title}</div>
      <AskFirst
        label={title}
        busy={busy}
        question={
          <div className="stack" style={{ gap: 8 }}>
            <span className="muted">{body}</span>
            <code className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>{pending.command}</code>
          </div>
        }
        yes={yes}
        onYes={onConfirm}
        onNo={onCancel}
      />
    </Dialog>
  );
}
