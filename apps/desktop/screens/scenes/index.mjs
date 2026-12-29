import { CHATS } from "./chat.mjs";
import { DIALOGS } from "./dialogs.mjs";
import { PARTS } from "./parts.mjs";
import { PATHS } from "./paths.mjs";
import { PEERS } from "./peers.mjs";
import { SCREENS } from "./screens.mjs";

export const SCENES = [...SCREENS.map((s) => ({ group: "ekrany", ...s })), ...CHATS, ...DIALOGS, ...PARTS, ...PATHS, ...PEERS].map((s) => ({ kind: "screen", ...s }));
