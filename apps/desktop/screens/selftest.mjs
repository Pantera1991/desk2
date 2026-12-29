// `pnpm --filter @desk2/desktop screens:test`: breaks the page on purpose and checks that this is found, and that nothing else is.
// It needs Chrome and a built page, so it is not one of the unit tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { compare, shoot, store } from "@desk2/front-shots";
import { DESK } from "./project.mjs";
import { SCENES } from "./scenes/index.mjs";

const { base, find, build } = store(DESK, SCENES, path.resolve(import.meta.dirname, "../../.."));
const work = fs.mkdtempSync(path.join(base, "selftest-"));
const images = path.join(work, "images");
const scenes = SCENES.filter((s) => ["docker", "skille", "ścieżka: zatrzymanie agenta"].includes(s.id));
const pass = (dir, more) => shoot({ project: DESK, dir, scenes, images, ...more });
let page;
let good;

/** The same page with one more rule at the end of its styles. */
function spoiled(name, rule) {
  const dir = path.join(work, name);
  fs.cpSync(page, dir, { recursive: true });
  const styles = fs.readdirSync(path.join(dir, "assets")).filter((f) => f.endsWith(".css"));
  assert.ok(styles.length, "the built page has a style sheet");
  for (const f of styles) fs.appendFileSync(path.join(dir, "assets", f), `\n${rule}\n`);
  return dir;
}

before(async () => {
  page = await build(find("."));
  good = await pass(page);
});
after(() => fs.rmSync(work, { recursive: true, force: true }));

test("every step can be done and nothing breaks", () => {
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.errors, []);
  assert.deepEqual(Object.entries(good.states).filter(([, s]) => s.failed).map(([name, s]) => `${name}: ${s.failed}`), []);
});

test("another module can look at the page after every picture, and changes none", async () => {
  const inspect = { script: "window.__count = () => ({ buttons: document.querySelectorAll('button').length, wide: innerWidth })", call: "window.__count()" };
  const seen = await pass(page, { scenes: scenes.filter((s) => s.id === "docker"), inspect });
  const { found, pictures } = seen.states["docker / główny"];
  assert.deepEqual(Object.keys(found), Object.keys(pictures));
  assert.equal(found["narrow-pl-light"].wide, 900);
  assert.ok(found["normal-pl-dark"].buttons > 5);
  assert.deepEqual(pictures, good.states["docker / główny"].pictures);
});

test("a scene finds only its own storage, nothing of the scene before it on the same page", async () => {
  const [one] = scenes.filter((s) => s.id === "docker").map((s) => ({ ...s, states: s.states.slice(0, 1) }));
  const inspect = { script: "", call: "[localStorage.getItem('left'), localStorage.getItem('desk2.prefs') !== null, localStorage.setItem('left', 'by the scene before')]" };
  const seen = await pass(page, { scenes: ["a", "b", "c"].map((id) => ({ ...one, id, ...(id === "b" && { storage: { left: "its own" } }) })), pages: 1, variants: [DESK.home], inspect });
  assert.deepEqual(["a", "b", "c"].map((id) => Object.values(seen.states[`${id} / główny`].found)[0].slice(0, 2)), [[null, true], ["its own", true], [null, true]]);
});

test("the same page twice gives the same pictures", async () => {
  const found = await compare(good, await pass(page), images);
  assert.deepEqual(found.states.map((s) => s.name), []);
});

test("a gap that is 3 px too big is found, and only where it is", async () => {
  const found = await compare(good, await pass(spoiled("gap", ".sk-name{margin-left:3px!important}")), images);
  const names = found.states.map((s) => s.name);
  assert.ok(names.includes("skille / główny"), `changed: ${names}`);
  assert.deepEqual(names.filter((n) => !n.startsWith("skille")), []);
});

test("a hidden button is found, and so is the step that needs it", async () => {
  const found = await compare(good, await pass(spoiled("button", "[aria-label='Menu silnika Docker'],[aria-label='Zatrzymaj odpowiedź']{visibility:hidden!important}")), images);
  const docker = found.states.find((s) => s.name === "docker / główny");
  assert.equal(docker?.change, "changed");
  const usual = docker.seen.find((v) => v.variant === "normal-pl-dark");
  assert.equal(usual.pair.boxes.length, 1, "one place, the button");
  assert.ok(usual.pair.boxes[0].w < 80 && usual.pair.boxes[0].h < 80, "no more than the button");
  const step = found.states.find((s) => s.name === "ścieżka: zatrzymanie agenta / 2. zatrzymany");
  assert.equal(step?.change, "gone");
  assert.match(step.why, /there is no "Zatrzymaj odpowiedź"/);
});

test("English screens show translated controls, including labels supplied by view logic", async () => {
  // Use states without Polish project descriptions, chat messages or other user content.
  const views = new Map([
    ["przegląd", ["actions"]], ["sesje", ["siatka"]], ["sesje: bez sesji", ["pusty"]],
    ["zdalnie", ["główny", "tunel cloudflare", "tailscale", "podgląd: bus"]], ["konta", ["główny"]], ["konta: bez kont", ["pusty"]],
    ["opcje", ["główny", "Skróty"]], ["skille", ["główny", "połączenia", "podgląd"]],
    ["skille: pusto", ["pusty"]], ["boty: bez botów", ["pusty"]], ["głos", ["na żywo"]],
  ]);
  const variants = ["narrow-en-dark", "normal-en-light"];
  const chosen = SCENES.filter(s => views.has(s.id)).map(s => ({
    ...s, states: s.states.filter(state => views.get(s.id).includes(state.name)),
  }));
  const seen = await pass(page, {
    scenes: chosen, variants, inspect: {
      script: "",
      // Session names and helper tasks are free text. Inspect the sidebar controls separately.
      call: `({
        text: document.body.innerText,
        sidebar: Array.from(document.querySelectorAll(".se-host, .se-helper .se-meta"), el => el.innerText),
        matrixFits: Array.from(document.querySelectorAll(".sk-table"), el => el.scrollWidth <= el.clientWidth),
      })`,
    },
  });
  assert.deepEqual(seen.problems, []);
  for (const [scene, names] of views) for (const name of names) {
    const key = `${scene} / ${name}`;
    const state = seen.states[key];
    for (const variant of variants) {
      const result = state?.found?.[variant];
      assert.ok(result?.text, state?.failed ?? key);
      const text = scene === "sesje" && variant === "normal-en-light" ? result.sidebar.join("\n") : result.text;
      assert.ok(text, key);
      if (key === "skille / główny") assert.deepEqual(result.matrixFits, [true], variant);
      if (scene === "skille: pusto") {
        assert.match(text, /Claude has no skills or connections yet/);
        assert.doesNotMatch(text, /Clear the search/);
      }
      if (scene === "sesje: bez sesji") assert.match(text, /Open a project/);
      assert.doesNotMatch(text, /[ąćęłńóśźż]|\b(?:Paleta|Opcje|Skille|Wtyczki|Karty|Stos|Obsydian|Szef Sztabu|Okno 5 h|Kod ważny|Pracuje|Wklej|Ten Mac|Tunel Cloudflare|nie ustawiono)\b/i, key);
    }
  }
});
