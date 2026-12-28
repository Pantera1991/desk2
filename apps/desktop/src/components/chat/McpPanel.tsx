import { useEffect, useRef, useState } from "react";
import { useTr } from "@/dc/useTr";
import type { McpOperation, McpServer } from "@/lib/chatMcp";
import "./parts.css";

const statusText = {
  connected: "Połączony",
  pending: "Łączy się",
  auth: "Wymaga logowania",
  failed: "Błąd połączenia",
  disabled: "Wyłączony",
  unknown: "Stan połączenia nieznany",
};

const reasonText = {
  refused: "Serwer odrzucił połączenie.",
  host: "Nie znaleziono hosta serwera.",
  timeout: "Serwer nie odpowiedział na czas.",
  missing: "Nie znaleziono programu serwera.",
  closed: "Serwer zakończył połączenie zaraz po starcie.",
  connection: "Sprawdź konfigurację serwera w terminalu agenta.",
};

const priority = { auth: 0, failed: 1, pending: 2, unknown: 3, connected: 4, disabled: 5 };

export function McpPanel({ request, configured, disabled, load, manage, toggle, close }: {
  request?: { operation?: McpOperation; invalid?: boolean };
  configured: string[];
  disabled: string[];
  load?: (operation?: McpOperation) => Promise<McpServer[]>;
  manage: boolean;
  toggle?: (name: string, enabled: boolean) => Promise<void>;
  close: () => void;
}) {
  const tr = useTr();
  const closeButton = useRef<HTMLButtonElement>(null);
  const running = useRef(false);
  const waiting = useRef<(McpOperation | undefined)[]>([]);
  const lastRequest = useRef<typeof request>(undefined);
  const [live, setLive] = useState<McpServer[]>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [signingIn, setSigningIn] = useState<string>();
  const current = useRef({ load, toggle, configured, disabled, manage });
  current.current = { load, toggle, configured, disabled, manage };
  const exec = useRef(async (operation?: McpOperation, quiet = false) => {
    const { load, toggle, configured, disabled, manage } = current.current;
    if (!load && !operation) return;
    if (running.current) {
      // What the person asked for waits its turn; a background refresh can be skipped.
      if (!quiet) waiting.current.push(operation);
      return;
    }
    running.current = true;
    if (!quiet) {
      setBusy(true);
      setNotice("");
    }
    try {
      if (operation?.action === "enable" && toggle && disabled.includes(operation.name)) {
        // Desk's existing tool deny flag can only be removed on the next launch.
        await toggle(operation.name, true);
        setNotice("Ustawienie zostanie zastosowane przy następnym uruchomieniu agenta.");
      } else if (load && (!operation || manage)) {
        const rows = await load(operation);
        setLive(rows);
        setSigningIn((name) => {
          const target = operation?.action === "authenticate" ? operation.name : name;
          return rows.some((row) => row.name === target && (row.status === "auth" || row.status === "pending")) ? target : undefined;
        });
      } else if (operation && toggle && (operation.action === "enable" || operation.action === "disable") && configured.includes(operation.name)) {
        await toggle(operation.name, operation.action === "enable");
        setNotice("Ustawienie zostanie zastosowane przy następnym uruchomieniu agenta.");
      } else {
        setNotice("Sprawdź nazwę serwera i użyj polecenia MCP w terminalu agenta.");
      }
    } catch (error) {
      if (!quiet) {
        // Only the live endpoint returns display-safe error strings.
        setNotice(load && typeof error === "string" ? error : "Nie udało się wykonać operacji MCP. Sprawdź serwer w terminalu agenta.");
      }
      if (load && operation) {
        try { setLive(await load()); } catch { /* Keep the operation error. */ }
      }
    } finally {
      running.current = false;
      setBusy(false);
      if (waiting.current.length) void exec(waiting.current.shift());
    }
  }).current;

  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => {
    if (request && request !== lastRequest.current) {
      lastRequest.current = request;
      void exec(request.operation);
    }
  }, [exec, request]);
  const pending = live?.some((server) => server.status === "pending") ?? false;
  const canLoad = !!load;
  useEffect(() => {
    if (!canLoad) return;
    const refresh = () => void exec(undefined, true);
    window.addEventListener("focus", refresh);
    const timer = pending || signingIn ? window.setInterval(refresh, 3000) : undefined;
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [canLoad, pending, signingIn, exec]);

  const known = (live ?? [...new Set(configured)].map((name): McpServer => ({
    name, status: disabled.includes(name) ? "disabled" : "unknown",
  }))).toSorted((a, b) => priority[a.status] - priority[b.status] || a.name.localeCompare(b.name));
  return (
    <section className="cx-ctx cx-mcp" role="dialog" aria-label={tr("Serwery MCP")} data-popup="true">
      <div className="cx-ctx-head">
        <b>{tr("Serwery MCP")}</b>
        <div className="cx-mcp-actions">
          {load && <button className="sbtn" type="button" disabled={busy} onClick={() => void exec()}>{tr("Odśwież")}</button>}
          <button ref={closeButton} className="sbtn" type="button" onClick={close}>{tr("Zamknij")}</button>
        </div>
      </div>
      {request?.invalid && <small role="status">{tr("Użyj /mcp albo /mcp reconnect|enable|disable <nazwa>.")}</small>}
      {busy && <small role="status">{tr("Czekam na odpowiedź agenta…")}</small>}
      {notice && <small role="status">{tr(notice)}</small>}
      {load && !manage && <small>{tr("Zmień tryb czatu, aby zarządzać połączeniami.")}</small>}
      {signingIn && <small role="status">{tr("Dokończ logowanie w przeglądarce. Desk odświeży stan sesji.")}</small>}
      {!load && <small>{tr("Desk pokazuje znaną konfigurację. Stan połączeń sprawdzisz w terminalu agenta.")}</small>}
      {load && !live && !busy && !notice && <small>{tr("Odczytuję stan połączeń…")}</small>}
      {(live || !load) && !known.length && <small>{tr(live ? "Brak serwerów MCP w tej sesji." : "Desk nie ma listy serwerów dla tego czatu.")}</small>}
      {known.map(({ name, status, reason }) => {
        const denied = live && disabled.includes(name);
        const enable = status === "disabled" || denied;
        const canToggle = live ? manage : !!toggle && !load;
        return (
          <div className="cx-mcp-server" key={name}>
            <div className="cx-ctx-head"><strong>{name}</strong><small>{tr(statusText[status])}</small></div>
            {reason && <small>{tr(reasonText[reason])}</small>}
            {denied && <small>{tr("Narzędzia tego serwera są wyłączone w ustawieniach czatu.")}</small>}
            {canToggle && <div className="cx-mcp-actions" role="group" aria-label={name}>
              {live && !enable && <button className="sbtn" type="button" disabled={busy}
                onClick={() => void exec({ action: "reconnect", name })}>{tr("Połącz ponownie")}</button>}
              {live && !denied && status === "auth" && <button className="sbtn" type="button" disabled={busy}
                onClick={() => void exec({ action: "authenticate", name })}>{tr("Zaloguj")}</button>}
              <button className="sbtn" type="button" disabled={busy}
                onClick={() => void exec({ action: enable ? "enable" : "disable", name })}>
                {tr(enable ? "Włącz" : "Wyłącz")}
              </button>
            </div>}
          </div>
        );
      })}
    </section>
  );
}
