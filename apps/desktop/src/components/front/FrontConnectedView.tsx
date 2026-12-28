import { useCallback, useMemo, useRef } from "react";
import { getFrontDataSource, getFrontStore, useFrontProject } from "@/lib/frontSource";
import { FrontScreensView } from "./FrontView";
import type { FrontAiLimitInfo } from "./FrontEdgeState";

export interface FrontConnectedViewProps {
  projectPath: string;
  aiLimit?: FrontAiLimitInfo;
  initialProblemId?: string | null;
  /** Opens Desk's real account-switcher dialog for a session in this project; omit to hide the button. */
  onSwitchAccount?: () => void | Promise<void>;
}

/**
 * Self-contained FrontScreensView subscribed to one project's external store (`useSyncExternalStore`).
 * Mounted inside a portal in Sessions so streaming FrontEvents only re-render this subtree, never
 * the rest of Sessions.
 */
export function FrontConnectedView({
  projectPath,
  aiLimit,
  initialProblemId = null,
  onSwitchAccount,
}: FrontConnectedViewProps) {
  const entry = useFrontProject(projectPath);
  const dir = entry.dir || null;
  const blobUrlsRef = useRef<Map<string, string>>(new Map());

  const src = getFrontDataSource();
  const hasSyncShot = typeof src.getShotUrl === "function";
  const hasAsyncShot = typeof src.loadShotUrl === "function";

  const getShotImage = useMemo(() => {
    if (!hasSyncShot) return undefined;
    return (shotName: string) => {
      const url = getFrontDataSource().getShotUrl?.(projectPath, shotName, { dir }) ?? "";
      if (url.startsWith("blob:")) {
        blobUrlsRef.current.set(shotName, url);
      }
      return url;
    };
  }, [hasSyncShot, projectPath, dir]);

  const loadShotImage = useMemo(() => {
    if (!hasAsyncShot) return undefined;
    return (shotName: string, opts: { thumb: boolean }) =>
      getFrontDataSource().loadShotUrl!(projectPath, shotName, { thumb: opts.thumb, dir });
  }, [hasAsyncShot, projectPath, dir]);

  const onReleaseShotImage = useCallback((shotName: string) => {
    const url = blobUrlsRef.current.get(shotName);
    if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
      blobUrlsRef.current.delete(shotName);
    }
  }, []);

  const actions = useMemo(() => {
    const getSrc = () => getFrontDataSource();
    const switchFn = onSwitchAccount ?? (getSrc().switchAccount ? () => getSrc().switchAccount!(projectPath) : undefined);
    return {
      onAllowAndStart: () => getSrc().allowAndStart(projectPath, dir),
      onStartCheck: async () => {
        try {
          await getSrc().startCheck(projectPath, "all", dir);
        } catch (err) {
          // The refusal may mean that the consent expired after this screen was read: read it again.
          getFrontStore(projectPath).refresh();
          throw err;
        }
      },
      onStopCheck: () => getSrc().stopCheck(projectPath, dir),
      onFixProblem: (problemId: string) => getSrc().fixProblem(projectPath, problemId, dir),
      onFixAll: (problemIds: string[]) => getSrc().fixAll(projectPath, problemIds, dir),
      onKeepProblem: async (problemId: string) => {
        const store = getFrontStore(projectPath);
        store.setKeptOptimistic(problemId, true);
        try {
          await getSrc().keepProblem(projectPath, problemId, dir);
        } catch (err) {
          store.setKeptOptimistic(problemId, false);
          throw err;
        }
      },
      onUndoKeep: async (problemId: string) => {
        const store = getFrontStore(projectPath);
        store.setKeptOptimistic(problemId, false);
        try {
          await getSrc().undoKeep(projectPath, problemId, dir);
        } catch (err) {
          store.setKeptOptimistic(problemId, true);
          throw err;
        }
      },
      onAskAgentStart: () => getSrc().askAgentStart(projectPath, dir),
      onPrepareSampleData: () => getSrc().prepareSampleData(projectPath, dir),
      ...(switchFn ? { onSwitchAccount: switchFn } : {}),
    };
  }, [projectPath, dir, onSwitchAccount]);

  if (entry.status !== "ready" || !entry.state) {
    return null;
  }

  const shotCacheScope = `${projectPath}\0${entry.dir}\0${entry.state.run?.id ?? ""}\0${entry.state.run?.startedAt ?? 0}`;

  return (
    <FrontScreensView
      state={entry.state}
      consentChanged={entry.consentChanged}
      getShotImage={getShotImage}
      loadShotImage={loadShotImage}
      shotCacheScope={shotCacheScope}
      onReleaseShotImage={onReleaseShotImage}
      actions={actions}
      aiLimit={aiLimit}
      initialProblemId={initialProblemId}
    />
  );
}
