import { SWARM_ALL, SWARM_ENGINE, type SwarmReady } from "@desk2/protocol";
import { isTauriRuntime } from "./runtime";

/** What can be done with a swarm here. The preview in a browser has made-up data and can do everything. */
export const swarmReady = (): SwarmReady => (isTauriRuntime() ? SWARM_ENGINE : SWARM_ALL);
