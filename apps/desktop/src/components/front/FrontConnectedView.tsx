import { useCallback, useMemo, useRef } from "react";
import { getFrontDataSource, getFrontStore, useFrontProject } from "@/lib/frontSource";
import { FrontScreensView } from "./FrontView";
import type { FrontAiLimitInfo } from "./FrontEdgeState";

export interface FrontConnectedViewProps {
  projectPath: string;
  aiLimit?: FrontAiLimitInfo;
  initialProblemId?: string | null;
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
}: FrontConnectedViewProps) {
  const entry = useFrontProject(projectPath);
  const blobUrlsRef = useRef<Map<string, string>>(new Map());

  const getShotImage = useCallback(
    (shotName: string) => {
      const url = getFrontDataSource().getShotUrl(projectPath, shotName);
      if (url.startsWith("blob:")) {
        blobUrlsRef.current.set(shotName, url);
      }
      return url;
    },
    [projectPath],
  );

  const onReleaseShotImage = useCallback((shotName: string) => {
    const url = blobUrlsRef.current.get(shotName);
    if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
      blobUrlsRef.current.delete(shotName);
    }
  }, []);

  const actions = useMemo(() => {
    const src = () => getFrontDataSource();
    return {
      onAllowAndStart: () => src().allowAndStart(projectPath),
      onStartCheck: () => src().startCheck(projectPath),
      onStopCheck: () => src().stopCheck(projectPath),
      onFixProblem: (problemId: string) => src().fixProblem(projectPath, problemId),
      onFixAll: (problemIds: string[]) => src().fixAll(projectPath, problemIds),
      onKeepProblem: async (problemId: string) => {
        const store = getFrontStore(projectPath);
        store.setKeptOptimistic(problemId, true);
        try {
          await src().keepProblem(projectPath, problemId);
        } catch (err) {
          store.setKeptOptimistic(problemId, false);
          throw err;
        }
      },
      onUndoKeep: async (problemId: string) => {
        const store = getFrontStore(projectPath);
        store.setKeptOptimistic(problemId, false);
        try {
          await src().undoKeep(projectPath, problemId);
        } catch (err) {
          store.setKeptOptimistic(problemId, true);
          throw err;
        }
      },
      onAskAgentStart: () => src().askAgentStart(projectPath),
      onPrepareSampleData: () => src().prepareSampleData(projectPath),
      onSwitchAccount: () => src().switchAccount(projectPath),
    };
  }, [projectPath]);

  if (entry.status !== "ready" || !entry.state) {
    return null;
  }

  return (
    <FrontScreensView
      state={entry.state}
      getShotImage={getShotImage}
      onReleaseShotImage={onReleaseShotImage}
      actions={actions}
      aiLimit={aiLimit}
      initialProblemId={initialProblemId}
    />
  );
}
