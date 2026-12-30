import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useKeyTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import type { MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { DockerAgentAccess, DockerHost } from "@desk2/protocol";
import { usePageStage } from "@/lib/pageStage";
import { dockerExecCommand, parseDockerError } from "./dockerModel";
import { Component } from "./dc/docker.logic";
import template from "./dc/docker.tpl.html?raw";

const NO_HOSTS: DockerHost[] = [];
const DOCKER_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("dkr.") || k.startsWith("common.")) DOCKER_KEY_OF.set(v, k);
}

const HOST_KEY = "desk2.docker-host";
function savedHost(): string | null {
  try {
    return localStorage.getItem(HOST_KEY);
  } catch {
    return null;
  }
}

/** Docker i kontenery (Docker.dc.html) backed by docker.rs Tauri commands. */
export function DockerView() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const desk = useDesk();
  const [previewUrl, setPreviewUrl] = useState("");

  const tr = useKeyTr(DOCKER_KEY_OF);

  const [hostId, setHostId] = useState(savedHost);
  const hostsQuery = useQuery({ queryKey: ["docker-hosts"], queryFn: () => api.dockerHostsList(), retry: false });
  const hosts = hostsQuery.data ?? NO_HOSTS;
  const host = hosts.find((h) => h.id === hostId) ?? null;
  const pickHost = useCallback((id: string | null) => {
    setHostId(id);
    try {
      if (id) localStorage.setItem(HOST_KEY, id);
      else localStorage.removeItem(HOST_KEY);
    } catch {
      // The choice then lasts only until Desk is closed.
    }
  }, []);

  const queryKey = useMemo(() => ["docker-snapshot", host?.id ?? null, host?.url ?? null], [host?.id, host?.url]);
  const query = useQuery({
    queryKey,
    queryFn: () => api.dockerSnapshot(host?.id ?? null),
    // The kept server is known only after the list is read; until then nothing asks the local Docker instead.
    enabled: !hostId || !hostsQuery.isPending,
    // Every question to a server is a new connection, and one that is down answers only after the time limit.
    refetchInterval: (q) => (!host ? 5_000 : q.state.status === "error" ? 30_000 : 10_000),
    retry: false,
  });

  const dockerError = useMemo(() => (query.isError ? parseDockerError(query.error) : null), [query.isError, query.error]);

  usePageStage("preview", () => document.querySelector(".dkr .dkr-preview-slot"), !!previewUrl);
  useEffect(() => {
    return () => {
      if (isTauriRuntime()) void api.previewClose().catch(() => {});
    };
  }, []);

  const refresh = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: ["docker-snapshot"] });
    return qc.getQueryState(queryKey)?.status !== "error";
  }, [qc, queryKey]);

  const hostRef = host?.id ?? null;
  const hostUrl = host?.url ?? null;

  const actions = useMemo(
    () => ({
      refresh,
      pickHost,
      checkHost: (url: string | null) => api.dockerHostCheck(url),
      saveHost: async (id: string | null, name: string, url: string) => {
        const saved = await api.dockerHostSave(id, name, url);
        await qc.invalidateQueries({ queryKey: ["docker-hosts"] });
        pickHost(saved.id);
      },
      removeHost: async (id: string) => {
        await api.dockerHostRemove(id);
        pickHost(null);
        await qc.invalidateQueries({ queryKey: ["docker-hosts"] });
      },
      startContainer: async (id: string) => {
        await api.dockerStartContainer(id, hostRef);
        await refresh();
      },
      stopContainer: async (id: string) => {
        await api.dockerStopContainer(id, hostRef);
        await refresh();
      },
      restartContainer: async (id: string) => {
        await api.dockerRestartContainer(id, hostRef);
        await refresh();
      },
      removeContainer: async (id: string) => {
        await api.dockerRemoveContainer(id, hostRef);
        await refresh();
      },
      composeUp: async (projectDir: string) => {
        await api.dockerComposeUp(projectDir);
        await refresh();
      },
      composeDown: async (projectDir: string) => {
        await api.dockerComposeDown(projectDir);
        await refresh();
      },
      setAgentAccess: async (project: string, access: DockerAgentAccess) => {
        await api.dockerSetAgentAccess(project, access);
        await refresh();
      },
      fetchLogs: (id: string, tail: number) => api.dockerContainerLogs(id, tail, hostRef),
      followLogs: (id: string, tail: number, onLine: (line: string) => void) => api.dockerLogsFollow(id, tail, onLine, hostRef),
      stopLogStream: (streamId: number) => void api.dockerLogsStop(streamId).catch(() => {}),
      openPreview: async (url: string) => {
        toast(tr("Otwieram podgląd {url}").replace("{url}", url));
        if (!isTauriRuntime()) {
          setPreviewUrl(url);
          return;
        }
        const shown = await api.openPreview(url);
        setPreviewUrl(shown || url);
      },
      previewNav: (action: "back" | "forward" | "reload") =>
        isTauriRuntime() ? api.previewNav(action).catch(() => {}) : Promise.resolve(),
      previewExternal: (url: string) => api.openExternal(url).catch(() => {}),
      previewClose: async () => {
        setPreviewUrl("");
        if (isTauriRuntime()) await api.previewClose().catch(() => {});
      },
      setPreviewVisible: (visible: boolean) => {
        if (isTauriRuntime()) void api.previewVisible(visible).catch(() => {});
      },
      openTerminal: async (id: string) => {
        const input = dockerExecCommand(id, hostUrl);
        if (!input) return;
        const home = (await api.bootstrap()).home;
        await desk.openProjectSession(home, "shell", { input });
        void navigate({ to: SCREEN_ROUTE.sesje });
      },
    }),
    [desk, hostRef, hostUrl, navigate, pickHost, qc, refresh, toast, tr],
  );

  const go = useCallback((s: Screen) => void navigate({ to: SCREEN_ROUTE[s] }), [navigate]);

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        snapshot: query.data ?? null,
        isLoading: query.isPending,
        hosts,
        host,
        dockerError,
        previewUrl,
        actions,
        go,
        toast,
        tr,
      }}
      tr={tr}
    />
  );
}
