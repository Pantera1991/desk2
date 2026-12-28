import { CHATS } from "./chat.mjs";
import { DIALOGS } from "./dialogs.mjs";
import { PARTS } from "./parts.mjs";
import { PATHS } from "./paths.mjs";
import { SCREENS } from "./screens.mjs";

export const SCENES = [...SCREENS.map((s) => ({ group: "ekrany", ...s })), ...CHATS, ...DIALOGS, ...PARTS, ...PATHS].map((s) => ({ kind: "screen", ...s }));
