// A switch is drawn small on purpose and has a larger place to click around it, so its size is not counted.
// Is every button of the window still there? Lists what can be pressed on each screen of `pnpm screens` in two versions of Desk.
//   node docs/mockups/wyglad-2/all-buttons.mjs script > list.js
//   pnpm screens <commit> --inspect list.js --call "window.__buttons()"    (once for each version; prints where the result is)
//   node docs/mockups/wyglad-2/all-buttons.mjs compare <before.json> <after.json>
import fs from "node:fs";
const [what, before, after] = process.argv.slice(2);
const script = () => {
  window.__buttons = () => [...document.querySelectorAll("button, a[href], [role=button], [role=switch], [role=tab], [role^=menuitem], input, textarea, select, summary")].flatMap((el) => {
    const r = el.getBoundingClientRect(), css = getComputedStyle(el);
    if (!r.width || !r.height || css.visibility === "hidden") return [];
    const name = (el.getAttribute("aria-label") || el.innerText || el.title || el.getAttribute("placeholder") || el.type || "").replace(/\s+/g, " ").trim();
    return [{ name: `${el.tagName.toLowerCase()} ${name}`, cut: el.scrollWidth > el.clientWidth + 1 && css.overflow !== "visible", small: el.getAttribute("role") !== "switch" && (r.width < 19.5 || r.height < 19.5) }];
  });
};
if (what === "script") console.log(`(${script})()`);
else {
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8")).states;
  const [was, is] = [read(before), read(after)];
  const count = (list, of) => list.filter(of ?? (() => true)).reduce((m, b) => m.set(b.name, (m.get(b.name) ?? 0) + 1), new Map());
  let seen = 0, views = 0;
  const bad = [];
  for (const [state, { found }] of Object.entries(was)) for (const [variant, list] of Object.entries(found ?? {})) {
    const now = is[state]?.found?.[variant];
    views++; seen += list.length;
    if (!now) { bad.push(`${state} (${variant}): no such view`); continue; }
    for (const [title, of] of [["GONE"], ["NEWLY CUT", (b) => b.cut], ["NEWLY SMALL", (b) => b.small]]) {
      const [a, b] = title === "GONE" ? [count(now), count(list)] : [count(list, of), count(now, of)];
      for (const [name, n] of b) if (n > (a.get(name) ?? 0)) bad.push(`${title} ${name} · ${state} (${variant})`);
    }
  }
  console.log(`${views} views, ${seen} things to press`);
  console.log(bad.length ? bad.join("\n") : "nothing is gone, cut or too small");
  process.exitCode = bad.some((b) => !/^NEWLY/.test(b)) ? 1 : 0;
}
