import { TriangleAlert } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { copyText } from "@/lib/clipboard";
import { tmuxCommand, tmuxText } from "@/lib/tmuxHelp";
import { useToast } from "./ui/toast";

/** Said before the click: without tmux a workflow or swarm would only refuse to start (M-31, N-14). */
export function TmuxNeeded({ what = "flow" }: { what?: "flow" | "swarm" } = {}) {
  const tr = useTr();
  const toast = useToast();
  const command = tmuxCommand();
  const copy = () => void copyText(command).then(() => toast(tr("Skopiowano polecenie.")), (e) => toast(String(e)));
  return (
    <div className="fl-warn" role="note">
      <TriangleAlert size={14} aria-hidden="true" />
      <div>
        <p>{tmuxText(what, tr)}</p>
        <div className="row wrap">
          <code className="mono">{command}</code>
          <button type="button" className="btn-ghost btn-sm" onClick={copy}>
            {tr("Kopiuj polecenie")}
          </button>
        </div>
      </div>
    </div>
  );
}
