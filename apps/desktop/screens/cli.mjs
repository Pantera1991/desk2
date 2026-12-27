// `pnpm screens`, `pnpm screens:diff <before> [after]` and `pnpm screens:wall`. See docs/SCREENS.md.
import path from "node:path";
import { cli } from "@desk2/front-shots/cli";
import { DESK } from "./project.mjs";
import { SCENES } from "./scenes/index.mjs";

cli(DESK, SCENES, path.resolve(import.meta.dirname, "../../.."));
