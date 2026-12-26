export interface WantedBot {
  id: string;
  /** The run whose card the conversation should scroll to, when one was asked for. */
  runId?: string;
}

let wanted: WantedBot | null = null;

/** Brings up a bot on the Boty screen, also when that screen only opens now. */
export function showBot(id: string, runId?: string) {
  wanted = { id, runId };
  window.dispatchEvent(new Event(SHOW_BOT));
}
export const SHOW_BOT = "desk2:show-bot";
export function takeBot(): WantedBot | null {
  const bot = wanted;
  wanted = null;
  return bot;
}
