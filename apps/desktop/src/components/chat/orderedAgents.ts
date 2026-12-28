import type { AgentInfo } from "@desk2/protocol";
import { launchableAgents } from "@/lib/agentCatalog";

export function orderedAgents(agents: AgentInfo[], last: string) {
  return launchableAgents(agents).sort((a, b) => Number(b.id === last) - Number(a.id === last));
}
