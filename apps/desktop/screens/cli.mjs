// `pnpm screens` takes a picture of every state of Desk, `pnpm screens:diff <before> [after]` says what changed. See docs/SCREENS.md.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { build, cacheDir, find, tidy } from "./lib/build.mjs";
import { agree, compare, doubtful, strips } from "./lib/compare.mjs";
import { write } from "./lib/report.mjs";
import { allVariants, shoot, usualVariants } from "./lib/shoot.mjs";
import { SCENES } from "./scenes/index.mjs";

const HELP = `pnpm screens [commit]                zdjęcia wszystkich stanów; bez commita: pliki robocze
pnpm screens:diff <przed> [po]       co się zmieniło; bez „po”: pliki robocze
  --only <tekst>     tylko sceny, które mają ten tekst w nazwie (wyrażenie regularne)
  --full             wszystkie 12 wariantów zamiast 6
  --again            zrób zdjęcia od nowa, choć są w pamięci podręcznej
  --out <folder>     gdzie zapisać raport
  --pages <liczba>   ile stron naraz (4)
  --browser webkit   przeglądarka jak w Desku na Macu; trzeba ją najpierw pobrać
  --list             nazwy scen
Kod wyjścia: 0 bez zmian, 1 są zmiany, 2 nie udało się sprawdzić.`;

const say = (line) => process.stderr.write(`${line}\n`);

async function photograph(commit, { only, full, again, pages, browser }) {
  const base = cacheDir();
  const images = path.join(base, "images");
  const file = path.join(base, "shots", `${[commit.key, browser, full ? "12" : "6", ...(only ? [Buffer.from(only).toString("base64url").slice(0, 80)] : [])].join("-")}.json`);
  if (!again && fs.existsSync(file)) {
    const kept = JSON.parse(fs.readFileSync(file, "utf8"));
    say(`${commit.name}: zdjęcia z pamięci podręcznej (${Object.keys(kept.states).length} stanów)`);
    return kept;
  }
  const dir = await build(commit, say);
  const scenes = only ? SCENES.filter((s) => new RegExp(only, "i").test(s.id)) : SCENES;
  if (!scenes.length) throw new Error(`żadna scena nie pasuje do „${only}”`);
  say(`Robię zdjęcia: ${commit.name}, ${scenes.length} scen`);
  const seen = await shoot({ dir, scenes, images, pages, browser, variants: full ? allVariants() : usualVariants() });
  say(`${commit.name}: ${Object.keys(seen.states).length} stanów, ${seen.pictures} zdjęć, ${seen.seconds.toFixed(1)} s; najdłużej: ${seen.times.slice(0, 3).map((t) => `${t.scene} ${(t.ms / 1000).toFixed(1)} s`).join(", ")}`);
  // A run that was cut short is told about, but it is not what this commit looks like.
  if (!seen.problems.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(seen));
  }
  return seen;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" }, full: { type: "boolean" }, again: { type: "boolean" }, out: { type: "string" }, pages: { type: "string", default: "4" },
      browser: { type: "string", default: "chrome" }, list: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
  });
  const [what, ...names] = positionals;
  if (values.help || !["shoot", "diff"].includes(what)) { console.log(HELP); return values.help ? 0 : 2; }
  if (values.list) { console.log(SCENES.map((s) => s.id).join("\n")); return 0; }
  const pages = Number(values.pages);
  if (!Number.isInteger(pages) || pages < 1 || pages > 16) throw new Error("--pages: liczba od 1 do 16");
  if (!["chrome", "webkit"].includes(values.browser)) throw new Error("--browser: chrome albo webkit");
  const options = { ...values, pages };

  if (what === "shoot") {
    const commit = find(names[0] ?? ".");
    const seen = await photograph(commit, options);
    const failed = Object.entries(seen.states).filter(([, s]) => s.failed);
    for (const [name, s] of failed) console.log(`nie da się wykonać: ${name}: ${s.failed}`);
    for (const e of seen.errors) console.log(`błąd w konsoli: ${e.state}: ${e.text}`);
    for (const p of seen.problems) console.log(`scena przerwana: ${p.scene}: ${p.text}`);
    tidy();
    return failed.length || seen.problems.length ? 2 : 0;
  }

  if (!names[0]) { console.log(HELP); return 2; }
  const [one, two] = [find(names[0]), find(names[1] ?? ".")];
  let before = await photograph(one, options);
  const after = await photograph(two, options);
  // Another version of the browser draws letters a little differently, so both sides need the same one.
  if (before.browser !== after.browser) before = await photograph(one, { ...options, again: true });
  const images = path.join(cacheDir(), "images");
  let found = await compare(before, after, images);
  const again = doubtful(found);
  if (again.length) {
    say(`Sprawdzam różnice drugi raz: ${again.length} scen`);
    const look = async (commit) => shoot({ dir: await build(commit, say), scenes: SCENES.filter((s) => again.includes(s.id)), images, pages, browser: values.browser, variants: values.full ? allVariants() : usualVariants() });
    agree(before, after, await look(one), await look(two));
    found = await compare(before, after, images);
  }
  const dir = path.resolve(values.out ?? path.join(cacheDir(), "reports", `${one.code}--${two.code}`));
  // Only a report is ever replaced here, never a folder with something else in it.
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    if (!fs.existsSync(path.join(dir, "lista.txt"))) throw new Error(`${dir} nie jest pusty i nie jest wcześniejszym raportem`);
    for (const part of ["img", "zmiany", "index.html", "lista.txt"]) fs.rmSync(path.join(dir, part), { recursive: true, force: true });
  }
  await strips(found, images, path.join(dir, "zmiany"));
  console.log(write(found, one, two, images, dir));
  console.log(`\nStrona: ${path.join(dir, "index.html")}`);
  tidy();
  if (found.problems.length) return 2;
  return found.states.some((s) => s.change !== "never") || found.errors.length ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e.stderr || e.message || e); process.exitCode = 2; });
