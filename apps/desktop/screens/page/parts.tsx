// A part of the window by itself, before a screen uses it: in a wide place and in a narrow one, on the ground it will lie on.
// The parts are found by their folder, so a commit that has none of them can still be built.
import type { ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import "../../src/index.css";
import { applyPrefs } from "@/state/prefs";

type Part = ComponentType<Record<string, unknown>>;
const FILES = import.meta.glob<Record<string, Part>>("../../src/components/kit/work/*.tsx", { eager: true });
const WIDTHS = [680, 300];

export interface Shown {
  name: string;
  props: Record<string, unknown>;
  /** Its props that are functions. A scene is only data, so here they do nothing. */
  acts?: string[];
}

let root: Root | null = null;

export function show(list: Shown[]) {
  if (!root) {
    applyPrefs();
    root = createRoot(document.getElementById("root")!);
  }
  const find = (name: string) => Object.values(FILES).map((file) => file[name]).find(Boolean);
  root.render(
    <main className="app2" style={{ display: "flex", flexDirection: "row", alignItems: "flex-start", gap: 24, padding: 24, overflow: "auto" }}>
      {WIDTHS.map((width) => (
        <div key={width} style={{ display: "flex", flexDirection: "column", gap: 24, flex: `0 1 ${width}px`, minWidth: Math.min(width, 300) }}>
          {list.map(({ name, props, acts = [] }, i) => {
            const Drawn = find(name);
            return Drawn && <Drawn key={i} {...props} {...Object.fromEntries(acts.map((act) => [act, () => {}]))} />;
          })}
        </div>
      ))}
    </main>,
  );
}
