// The commands of a project: `shoot` takes a picture of every state, `diff` says what changed between two commits, `wall` puts all
// views on one page. A project calls `cli(project, scenes, root)` from a small file of its own.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { agree, compare, doubtful, strips } from "./compare.mjs";
import { allVariants, mistakes } from "./project.mjs";
import { write } from "./report.mjs";
import { shoot } from "./shoot.mjs";
import { store } from "./store.mjs";
import { wall } from "./wall.mjs";

const help = ({ usual, commands, ...project }) => `${commands.shoot} [commit]                zdjęcia wszystkich stanów; bez commita: pliki robocze
${commands.diff} <przed> [po]       co się zmieniło; bez „po”: pliki robocze
${commands.wall} [commit]           wszystkie widoki na jednej stronie
  --only <tekst>     tylko sceny, które mają ten tekst w nazwie (wyrażenie regularne)
  --full             wszystkie warianty (${allVariants(project).length}) zamiast ${usual.length}
  --again            zrób zdjęcia od nowa, choć są w pamięci podręcznej
  --out <gdzie>      folder raportu albo plik ściany
  --pages <liczba>   ile stron naraz (4)
  --browser webkit   silnik Safari zamiast Chrome; trzeba go najpierw pobrać
  --inspect <plik>   skrypt, który po każdym zdjęciu ogląda stronę; wynik zostaje przy widoku
  --call <kod>       wyrażenie, które woła ten skrypt i daje wynik
  --list             nazwy scen
Kod wyjścia: 0 bez zmian, 1 są zmiany, 2 nie udało się sprawdzić.`;

const say = (line) => process.stderr.write(`${line}\n`);

async function main(project, all, root) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" }, full: { type: "boolean" }, again: { type: "boolean" }, out: { type: "string" }, pages: { type: "string", default: "4" },
      browser: { type: "string", default: "chrome" }, inspect: { type: "string" }, call: { type: "string" }, list: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
  });
  const [what, ...names] = positionals;
  if (values.help || !["shoot", "diff", "wall"].includes(what)) { console.log(help(project)); return values.help ? 0 : 2; }
  if (values.list) { console.log(all.map((s) => s.id).join("\n")); return 0; }
  const pages = Number(values.pages);
  if (!Number.isInteger(pages) || pages < 1 || pages > 16) throw new Error("--pages: liczba od 1 do 16");
  if (!["chrome", "webkit"].includes(values.browser)) throw new Error("--browser: chrome albo webkit");
  if (Boolean(values.inspect) !== Boolean(values.call)) throw new Error("--inspect i --call idą razem");
  const wrong = mistakes(project, all);
  if (wrong.length) throw new Error(`Opis projektu ma błędy:\n${wrong.join("\n")}`);

  const { base, images, find, build, tidy } = store(project, all, root);
  const { only, full, browser } = values;
  const scenes = only ? all.filter((s) => new RegExp(only, "i").test(s.id)) : all;
  if (!scenes.length) throw new Error(`żadna scena nie pasuje do „${only}”`);
  const inspect = values.inspect && { script: fs.readFileSync(values.inspect, "utf8"), call: values.call };
  const how = { project, images, pages, browser, inspect, variants: full ? allVariants(project) : project.usual };

  async function photograph(commit, again = values.again) {
    const file = path.join(base, "shots", `${[commit.key, browser, how.variants.length, ...(only ? [Buffer.from(only).toString("base64url").slice(0, 80)] : [])].join("-")}.json`);
    // What another module finds depends on that module, so it is never taken from the cache.
    if (!again && !inspect && fs.existsSync(file)) {
      const kept = JSON.parse(fs.readFileSync(file, "utf8"));
      say(`${commit.name}: zdjęcia z pamięci podręcznej (${Object.keys(kept.states).length} stanów)`);
      return kept;
    }
    const dir = await build(commit, say);
    say(`Robię zdjęcia: ${commit.name}, ${scenes.length} scen`);
    const seen = await shoot({ ...how, dir, scenes });
    say(`${commit.name}: ${Object.keys(seen.states).length} stanów, ${seen.pictures} zdjęć, ${seen.seconds.toFixed(1)} s; najdłużej: ${seen.times.slice(0, 3).map((t) => `${t.scene} ${(t.ms / 1000).toFixed(1)} s`).join(", ")}`);
    // A run that was cut short is told about, but it is not what this commit looks like.
    if (!seen.problems.length) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(seen));
      if (inspect) say(`Wyniki modułu (${(seen.inspected / 1000).toFixed(1)} s pracy na wszystkich stronach razem): ${file}, pole „found” przy stanie`);
    }
    return seen;
  }

  if (what === "shoot") {
    const seen = await photograph(find(names[0] ?? "."));
    const failed = Object.entries(seen.states).filter(([, s]) => s.failed);
    for (const [name, s] of failed) console.log(`nie da się wykonać: ${name}: ${s.failed}`);
    for (const e of seen.errors) console.log(`błąd w konsoli: ${e.state}: ${e.text}`);
    for (const p of seen.problems) console.log(`scena przerwana: ${p.scene}: ${p.text}`);
    tidy();
    return failed.length || seen.problems.length ? 2 : 0;
  }

  if (what === "wall") {
    const commit = find(names[0] ?? ".");
    const seen = await photograph(commit);
    const made = `Wersja ${commit.name} (${commit.code}), ${seen.browser}, ${pages} strony naraz. Każdy stan jest w ${how.variants.length} z ${allVariants(project).length} wariantów. Czas od otwarcia przeglądarki do zapisania ostatniego zdjęcia.`;
    const { page, views, width } = await wall(seen, images, project, { made, root, pages });
    const file = path.resolve(values.out ?? path.join(base, "reports", `${commit.code}.html`));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, page);
    console.log(`${views} widoków, małe obrazy po ${width} px, ${(Buffer.byteLength(page) / 1e6).toFixed(1)} MB\nStrona: ${file}`);
    return seen.problems.length ? 2 : 0;
  }

  if (!names[0]) { console.log(help(project)); return 2; }
  const [one, two] = [find(names[0]), find(names[1] ?? ".")];
  let before = await photograph(one);
  const after = await photograph(two);
  // Another version of the browser draws letters a little differently, so both sides need the same one.
  if (before.browser !== after.browser) before = await photograph(one, true);
  let found = await compare(before, after, images);
  const again = doubtful(found);
  if (again.length) {
    say(`Sprawdzam różnice drugi raz: ${again.length} scen`);
    const look = async (commit) => shoot({ ...how, inspect: undefined, dir: await build(commit, say), scenes: scenes.filter((s) => again.includes(s.id)) });
    agree(before, after, await look(one), await look(two));
    found = await compare(before, after, images);
  }
  const dir = path.resolve(values.out ?? path.join(base, "reports", `${one.code}--${two.code}`));
  // Only a report is ever replaced here, never a folder with something else in it.
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    if (!fs.existsSync(path.join(dir, "lista.txt"))) throw new Error(`${dir} nie jest pusty i nie jest wcześniejszym raportem`);
    for (const part of ["img", "zmiany", "index.html", "lista.txt"]) fs.rmSync(path.join(dir, part), { recursive: true, force: true });
  }
  await strips(found, images, path.join(dir, "zmiany"));
  console.log(write(found, one, two, images, dir, project));
  console.log(`\nStrona: ${path.join(dir, "index.html")}`);
  tidy();
  if (found.problems.length) return 2;
  return found.states.some((s) => s.change !== "never") || found.errors.length ? 1 : 0;
}

export const cli = (project, scenes, root) => main(project, scenes, root)
  .then((code) => { process.exitCode = code; }, (e) => { console.error(e.stderr || e.message || e); process.exitCode = 2; });
