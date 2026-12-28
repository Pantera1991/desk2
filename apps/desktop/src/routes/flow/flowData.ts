import type { FlowDraftEvent, FlowRun, FlowView } from "@desk2/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { belongsToProject } from "@/lib/contextMenu";
import { showLoose } from "@/lib/keptChats";
import { readLastChoice, startChoice } from "@/lib/lastChoice";
import { SCREEN_ROUTE } from "@/lib/nav";
import { showSwarm } from "@/lib/shownSwarm";
import { TILE_CHAT, tileChatId, tileChatOptions } from "@/lib/tileChat";
import { ChatsCoreContext } from "@/state/chatsCoreContext";
import { useDesk } from "@/state/deskContext";
import { fill, flowKey, newer } from "./flowModel";

const FLOWS = ["flows"] as const;
const RUNS = ["flow-runs"] as const;

/** Listens to the app for as long as the component is there. */
export function useAppEvent<T>(on: (handler: (e: T) => void) => Promise<() => void>, handler: (e: T) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    let gone = false;
    let off: (() => void) | null = null;
    void on((e) => latest.current(e)).then((stop) => (gone ? stop() : void (off = stop)));
    return () => {
      gone = true;
      off?.();
    };
  }, [on]);
}

/** Every run, kept up to date by what the app says about it. */
export function useFlowRuns() {
  const qc = useQueryClient();
  useAppEvent(api.onFlowRun, (run) => {
    const isNew = !qc.getQueryData<FlowRun[]>(RUNS)?.some((r) => r.id === run.id);
    qc.setQueryData<FlowRun[]>(RUNS, (all) => newer(all, run));
    if (isNew) void qc.invalidateQueries({ queryKey: FLOWS });
  });
  // A locked Desk answers nothing; what changed meanwhile is read once it is open.
  const locked = useDeskLocked();
  return useQuery({
    queryKey: RUNS,
    enabled: !locked,
    // An event may have come while the list was on its way.
    queryFn: async () => (await api.flowRuns()).reduce((all, run) => newer(all, run), qc.getQueryData<FlowRun[]>(RUNS) ?? []),
    retry: false,
  });
}

/** Every workflow and its runs. */
export function useFlows(): { flows: FlowView[]; runs: FlowRun[]; ready: boolean; error: string } {
  const qc = useQueryClient();
  const locked = useDeskLocked();
  const flows = useQuery({ queryKey: FLOWS, enabled: !locked, queryFn: () => api.flowList(), retry: false });
  const runs = useFlowRuns();
  useAppEvent(api.onFlowDraft, () => void qc.invalidateQueries({ queryKey: FLOWS }));
  useAppEvent<void>(api.onFlowPlan, () => void qc.invalidateQueries({ queryKey: FLOWS }));
  const error = flows.error ?? runs.error;
  return { flows: flows.data ?? [], runs: runs.data ?? [], ready: flows.isSuccess && runs.isSuccess, error: error ? String(error) : "" };
}

/** Shows a session on the Sessions screen, in its terminal when asked to. */
export function useOpenSession(): (slug: string | null | undefined, view?: "term" | "chat") => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const tr = useTr();
  const { hiddenSessions, restoreSessionTiles, setActiveSlug, layout } = useDesk();
  const slept = layout?.slept;
  const hiddenProjects = layout?.hiddenProjects;
  return useCallback(
    async (slug, view) => {
      const all = await qc.fetchQuery({ queryKey: ["sessions"], queryFn: () => api.listSessions(), staleTime: 0 });
      const hidden = hiddenProjects ?? [];
      const visibleSlept = slept?.some((s) => s.slug === slug && !hidden.some((root) => belongsToProject(s.path, root)));
      // A sleeping session has no terminal now and is still on the list (unless its project is hidden).
      if (!slug || !(all.some((s) => s.slug === slug) || visibleSlept)) {
        toast(tr("Ta sesja jest już zamknięta."));
        return;
      }
      showSwarm(null);
      if (view === "term") sessionTileViews.set(slug, "term");
      else if (view === "chat") sessionTileViews.choose(slug, "chat");
      if (hiddenSessions.some((s) => s.slug === slug)) await restoreSessionTiles([slug]);
      else setActiveSlug(slug);
      void navigate({ to: SCREEN_ROUTE.sesje });
    },
    [hiddenProjects, hiddenSessions, navigate, qc, restoreSessionTiles, setActiveSlug, slept, toast, tr],
  );
}

/**
 * Returns to the chat/session that drafted the workflow (keeping its model),
 * or opens a new visible chat with the edit prompt when that chat no longer exists (N-16).
 */
export function useEditFlow(): (project: string, id: string, name: string, isSwarm: boolean, legacyAuthor?: string | null) => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const tr = useTr();
  const openSession = useOpenSession();
  const chats = useContext(ChatsCoreContext);
  const { accounts = [], agents = [], hiddenSessions, restoreSessionTiles, setActiveSlug, layout, openProjectSession } = useDesk();
  const slept = layout?.slept;
  const hiddenProjects = layout?.hiddenProjects;
  return useCallback(
    async (project, id, name, isSwarm, legacyAuthor) => {
      const target = await api.flowEdit(project, id);
      const hasTile = async (slug: string) => {
        const all = await qc.fetchQuery({ queryKey: ["sessions"], queryFn: () => api.listSessions(), staleTime: 0 });
        const hidden = hiddenProjects ?? [];
        const visibleSlept = slept?.some((s) => s.slug === slug && !hidden.some((root) => belongsToProject(s.path, root)));
        return all.some((s) => s.slug === slug) || Boolean(visibleSlept);
      };
      if (target.startsWith(TILE_CHAT)) {
        const slug = target.slice(TILE_CHAT.length);
        if (await hasTile(slug)) {
          showSwarm(null);
          sessionTileViews.choose(slug, "chat");
          if (hiddenSessions.some((s) => s.slug === slug)) await restoreSessionTiles([slug]);
          else setActiveSlug(slug);
          void navigate({ to: SCREEN_ROUTE.sesje });
          return;
        }
      } else if (target.startsWith("chat:")) {
        const chatId = target.slice("chat:".length);
        if (chats && (chats.store.get(chatId) || chats.kept.open(chatId))) {
          showSwarm(null);
          showLoose(chatId);
          void navigate({ to: SCREEN_ROUTE.rozmowa });
          return;
        }
      } else if (target) {
        await openSession(target, legacyAuthor !== undefined && target !== legacyAuthor ? "term" : undefined);
        return;
      }
      // Author chat/session no longer exists: open a new visible chat (never a hidden terminal).
      const kind = isSwarm ? tr("rój") : "workflow";
      const prompt = tr(
        "W pliku .desk/workflows/{id}.json jest {kind} „{name}”, a ja chcę go zmienić. Przeczytaj ten plik i wywołaj narzędzie Desk `workflow_guide`. Niczego jeszcze nie zmieniaj: potwierdź jednym zdaniem, a ja napiszę, co poprawić. Poprawioną wersję wyślij przez `workflow_draft` z tym samym id.",
      )
        .replace("{id}", id)
        .replace("{kind}", kind)
        .replace("{name}", name);
      const agent =
        agents.find((a) => a.id === "claude" && a.installed)?.id
        ?? agents.find((a) => a.id === "codex" && a.installed)?.id
        ?? agents.find((a) => (a.id === "gemini" || a.id === "antigravity") && a.installed)?.id
        ?? "claude";
      const start = startChoice(readLastChoice(), agent, project, layout ?? {}, accounts, agents);
      if (openProjectSession && chats?.store) {
        try {
          const slug = await openProjectSession(project, agent, { view: "chat", account: start.account });
          if (slug) {
            const chatId = tileChatId(slug);
            if (!chats.store.get(chatId)?.chat.turns.length) {
              chats.store.create({ ...tileChatOptions({ slug, path: project, agent, account: start.account }, layout ?? null, agents), ...start.chat });
            }
            showSwarm(null);
            setActiveSlug(slug);
            void navigate({ to: SCREEN_ROUTE.sesje });
            void chats.store.send(chatId, prompt, [], false, undefined, undefined, true);
            return;
          }
        } catch {
          // Fall back to a project chat in Rozmowy (e.g. when tmux is missing).
        }
      }
      if (chats?.store) {
        const chatId = chats.store.create({
          cwd: project,
          projectPath: project,
          projectName: project.split(/[\\/]/).filter(Boolean).pop() ?? project,
          perm: layout?.permDefault === "yolo" ? "yolo" : "ask",
          ...start.chat,
        });
        showSwarm(null);
        showLoose(chatId);
        void navigate({ to: SCREEN_ROUTE.rozmowa });
        void chats.store.send(chatId, prompt, [], false, undefined, undefined, true);
      }
    },
    [accounts, agents, chats, hiddenProjects, hiddenSessions, layout, navigate, openProjectSession, openSession, qc, restoreSessionTiles, setActiveSlug, slept, tr],
  );
}

const cardShown = (key: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-flow]")].some((el) => el.dataset.flow === key && (el.checkVisibility?.() ?? true));

/** Tells the owner about a new workflow, unless it is on the screen already. `wait`: a conversation shows its card with a delay. */
export function useDraftNotice(quiet: boolean, wait = 4_000): void {
  const navigate = useNavigate();
  const toast = useToast();
  const tr = useTr();
  const say = useRef<(e: FlowDraftEvent) => void>(() => {});
  say.current = async (e) => {
    if (quiet || cardShown(flowKey(e))) return;
    // A Manager may have started it meanwhile: then nothing waits for the owner.
    const runs = await api.flowRuns().catch(() => []);
    if (runs.some((r) => r.manager && r.flowId === e.id && r.project === e.project && r.endedMs == null)) return;
    toast(fill(tr("Workflow „{n}” czeka na Twoje sprawdzenie."), e.name), tr("Zobacz"), () => void navigate({ to: SCREEN_ROUTE.workflow, search: { flow: e.id, project: e.project } }));
  };
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    const timers = new Map<string, number>();
    void api
      .onFlowDraft((e) => {
        // Corrections come one after another: one notice is enough.
        window.clearTimeout(timers.get(flowKey(e)));
        timers.set(flowKey(e), window.setTimeout(() => say.current(e), wait));
      })
      .then((stop) => (gone ? stop() : void (off = stop)));
    return () => {
      gone = true;
      off?.();
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [wait]);
}

/** One command at a time; what went wrong is shown, in a toast or by `fail`. Resolves to whether it worked. */
export function useCommand(fail?: (text: string) => void): { busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean> } {
  const toast = useToast();
  const qc = useQueryClient();
  const show = useRef(fail ?? toast);
  show.current = fail ?? toast;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const run = useCallback(
    async (work: () => Promise<unknown>) => {
      if (pending.current) return false;
      pending.current = true;
      setBusy(true);
      try {
        await work();
        return true;
      } catch (e) {
        show.current(e instanceof Error ? e.message : String(e));
        // It may have been refused because the file is not what the owner sees.
        void qc.invalidateQueries({ queryKey: FLOWS });
        return false;
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [qc],
  );
  return { busy, run };
}

/** The time, moving on every half a minute. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
