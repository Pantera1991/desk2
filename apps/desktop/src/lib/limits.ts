/**
 * The windows that decide whether an account can work: the general ones, or, for an account that is limited per group
 * of models only, those of the group with the most room. A full limit of one model does not stop the account.
 */
export function deciding<W extends { group?: string }>(windows: readonly W[], used: (w: W) => number): W[] {
  const general = windows.filter((w) => !w.group);
  if (general.length) return general;
  const groups = [...new Set(windows.map((w) => w.group))].map((group) => windows.filter((w) => w.group === group));
  const peak = (group: W[]) => Math.max(...group.map(used));
  return groups.sort((a, b) => peak(a) - peak(b))[0] ?? [];
}

/** `deciding` of the readings as they come from the backend. */
export const decidingWindows = <W extends { group?: string; usedPercent: number }>(windows: readonly W[]): W[] => deciding(windows, (w) => w.usedPercent);

/** The Antigravity group is determined by the CLI model ID, including Gemini Orchestrator variants. */
export function antigravityWindows<W extends { group?: string; usedPercent: number }>(windows: readonly W[], model?: string): W[] {
  if (!model) return decidingWindows(windows);
  const isGemini = model.toLowerCase().includes("gemini");
  return windows.filter((w) => !w.group || w.group.toLowerCase().includes("gemini") === isGemini);
}
