// Puts the parts of peer.tsx into the screens while the mockup is built. Every place is checked: when the code of Desk
// has changed there, the build stops instead of showing a mockup without its new part.
import fs from "node:fs";
import path from "node:path";
const here = import.meta.dirname;
const PARTS = JSON.stringify(path.join(here, "peer.tsx"));
const use = (names, code) => `import { ${names} } from ${PARTS};\n${code}`;
const swap = (id, code, from, to) => {
  if (!code.includes(from)) throw new Error(`${path.basename(id)}: nie ma już miejsca „${from.slice(0, 60)}”`);
  return code.replace(from, () => to);
};
const EDITS = {
  "components/Shell.tsx": (c, s) => use("PeerStrip, PeerScreen, PeerDialogs", s(s(s(c, `<div className="main">`, `<PeerStrip />\n<div className="main">`), `<Outlet />`, `<PeerScreen><Outlet /></PeerScreen>`), `{desk.accountSwitchSlug && !locked && (() => {`, `<PeerDialogs />\n{desk.accountSwitchSlug && !locked && (() => {`)),
  "routes/remote.tsx": (c, s) => s(c, "if (isTauriRuntime()) return <NativeRemoteView />;", "return <NativeRemoteView />;"),
  "routes/remoteNative.tsx": (c, s) => use("PeerSection", s(c, "        </fieldset>\n      </div>\n    </div>\n  );\n}", "        <PeerSection />\n        </fieldset>\n      </div>\n    </div>\n  );\n}")),
  "routes/remoteNativeApi.ts": (c, s) => s(c, `import { invoke } from "@tauri-apps/api/core";`, "const invoke = <T,>(name: string, args?: unknown): Promise<T> => (window as any).__peerInvoke(name, args);"),
  "routes/serveApi.ts": (c, s) => s(c, `import { invoke } from "@tauri-apps/api/core";`, "const invoke = <T,>(name: string, args?: unknown): Promise<T> => (window as any).__peerInvoke(name, args);"),
  "routes/dc/sessions.logic.ts": (c, s) => s(s(c, "name: this.tr(h.name),", "name: window.__peerName(), alone: window.__peerAlone, head: window.__peerHead({ count: hCount, open: !s.folds.has('host:' + h.id), toggle: (e) => this.fold(['host:' + h.id], !s.folds.has('host:' + h.id), e) }),"), "label: 'Ten komputer (lokalnie)'", "label: window.__peerName()"),
  "components/chat/chat.logic.ts": (c, s) => s(s(c, `host: this.tr("Ten Mac"),`, "host: window.__peerName(),"), `{ name: this.tr("Ten Mac"), note: this.tr("lokalnie")`, `{ name: window.__peerName(), note: this.tr("lokalnie")`),
  "components/kit/work/ConsentCard.tsx": (c, s) => s(c, `{place && <span className="kw-soft kw-code">{place}</span>}`, `{place && <span className="kw-soft kw-code">{(window as any).__peerPlace(place)}</span>}`),
  "lib/noticeFixture.ts": (c, s) => s(c, `const rows = which === "none" ? [] :`, `const rows = which === "none" ? [] : which === "peer" ? (window as any).__peerNotices(row) :`),
  "lib/api.ts": (c, s) => s(c, "  bootstrap: async (): Promise<Bootstrap> => {", "  bootstrap: async (): Promise<Bootstrap> => (window as any).__peerBoot(await (api as any).bootstrapHere()),\n  bootstrapHere: async (): Promise<Bootstrap> => {"),
};
export const peer = {
  name: "peer", enforce: "pre",
  load(id) {
    if (!id.endsWith("/routes/dc/sessions.tpl.html?raw")) return null;
    const file = id.replace("?raw", "");
    let t = fs.readFileSync(file, "utf8");
    t = swap(file, t, `<button class="se-host"`, `<sc-if value="{{host.alone}}" hint-placeholder-val="{{true}}"><button class="se-host"`);
    t = swap(file, t, `</button>\n<sc-if value="{{host.open}}"`, `</button></sc-if><sc-slot value="{{host.head}}"></sc-slot>\n<sc-if value="{{host.open}}"`);
    return `export default ${JSON.stringify(t)}`;
  },
  transform(code, id) {
    const hit = Object.keys(EDITS).find((f) => id.endsWith(`/apps/desktop/src/${f}`));
    return hit ? { code: EDITS[hit](code, (c, a, b) => swap(id, c, a, b)), map: null } : null;
  },
};
