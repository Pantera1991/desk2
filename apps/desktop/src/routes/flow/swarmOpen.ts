import { useMemo } from "react";
import type { SwarmWords } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { agentName } from "@/lib/projectView";
import { useDesk } from "@/state/deskContext";

/** The words of the swarm in the owner's language, with agents and accounts named as everywhere in Desk. */
export function useSwarmWords(): SwarmWords {
  const tr = useTr();
  const { accounts } = useDesk();
  return useMemo(
    () => ({
      tr,
      agent: agentName,
      account: (key, agent) =>
        (accounts.find((a) => (a.id === key || a.name === key) && a.agent === agent) ?? (key ? undefined : accounts.find((a) => a.agent === agent && a.isDefault)))?.name ?? key,
    }),
    [tr, accounts],
  );
}
