// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { treeStatusMeta } from "@/routes/dc/sessions.logic";

// A clean-up of the look once took the motion of the states away (2.0.19), and nobody saw who works. The styles are real here.
const css = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const FILES = ["motion.css", "sessions.css", "workflow.css", "desk-proto.css", "../routes/bots.css", "../components/chat/parts.css", "../components/front/front.css", "../components/bots/report.css"];
const sheets: HTMLStyleElement[] = [];
beforeAll(() => {
  for (const file of FILES) {
    const sheet = document.createElement("style");
    sheet.textContent = css(file);
    document.head.append(sheet);
    sheets.push(sheet);
  }
});
afterAll(() => sheets.forEach((s) => s.remove()));

/** The animation of the element marked `data-it`. */
function moves(html: string): string {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  const value = getComputedStyle(host.querySelector("[data-it]")!).getPropertyValue("animation");
  host.remove();
  return value;
}
const state = (screen: string, status: string) => moves(`<div class="${screen}"><span class="se-state" data-status="${status}"><svg data-it></svg></span></div>`);

it.each(["se", "dc-talk"])("turns the ring of work and beats the dot that waits for the owner (.%s)", (screen) => {
  expect(state(screen, "working")).toMatch(/stTurn 1\.1s.*infinite/);
  expect(state(screen, "background")).toMatch(/stTurn 2\.6s.*infinite/);
  expect(state(screen, "waiting")).toMatch(/stAsk.*infinite/);
  for (const still of ["idle", "finished", "queued", "wakes", "error"]) expect(state(screen, still)).not.toContain("infinite");
});

it.each([
  ["a tile, a swarm, the status bar", `<span class="dot is-work" data-it></span>`],
  ["a sub-agent", `<div class="wf"><span class="sa-dot-inline is-work" data-it></span></div>`],
  ["a step of a chat", `<span class="cx-step-ico" data-state="running"><svg class="cx-ico-spin" data-it></svg></span>`],
  ["a run of a bot", `<span class="br-live" data-it></span>`],
  ["the log of a bot", `<span class="bots-insp-tab-dot is-live" data-it></span>`],
  ["a check of the front", `<span class="fr-dot is-accent is-live" data-it></span>`],
])("shows work with motion: %s", (_, html) => {
  expect(moves(html)).toMatch(/stTurn.*infinite/);
});

it("has the keyframes and tells the states apart by their shapes", () => {
  expect(css("motion.css")).toMatch(/@keyframes stTurn \{ to \{ transform: rotate\(360deg\)/);
  expect(css("motion.css")).toContain("@keyframes stAsk");
  const shapes = ["working", "background", "waiting", "error", "queued", "finished"].map((s) => treeStatusMeta(s).icon);
  expect(new Set(shapes).size).toBe(shapes.length);
});
