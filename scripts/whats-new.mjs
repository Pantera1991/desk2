// What people read in "What's new": one file for each version, in plain Polish and English.
// A release without it stops (check-versions.mjs, release-meta.mjs, release-mac.mjs). How to write one: docs/RELEASE.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WHATS_NEW_DIR = "apps/desktop/src/whats-new";

const filled = (text) => typeof text === "string" && text.trim() !== "";

/** What is wrong with the notes of one version; empty when they can be shown. */
export function whatsNewProblems(notes) {
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) return ["it is not an object"];
  const bad = [];
  for (const key of Object.keys(notes)) if (!["top", "faster", "phone", "fixes"].includes(key)) bad.push(`unknown group "${key}"`);
  for (const group of ["top", "faster", "phone"]) {
    const items = notes[group] ?? [];
    if (!Array.isArray(items)) { bad.push(`${group} is not a list`); continue; }
    items.forEach((item, i) => {
      for (const lang of ["pl", "en"]) for (const field of ["title", "text"]) if (!filled(item?.[lang]?.[field])) bad.push(`${group}[${i}].${lang}.${field} is empty`);
      if (filled(item?.pl?.limit) !== filled(item?.en?.limit)) bad.push(`${group}[${i}] has its limit in one language only`);
    });
  }
  const top = Array.isArray(notes.top) ? notes.top.length : 0;
  if (top < 1 || top > 5) bad.push(`top has ${top} entries, it needs 1 to 5`);
  if (!Array.isArray(notes.fixes ?? [])) bad.push("fixes is not a list");
  else (notes.fixes ?? []).forEach((fix, i) => { for (const lang of ["pl", "en"]) if (!filled(fix?.[lang])) bad.push(`fixes[${i}].${lang} is empty`); });
  return bad;
}

/** Throws when a stable version has no notes for people. Prereleases may go without. */
export function requireWhatsNew(version, base = root) {
  if (version.includes("-")) return;
  const file = `${WHATS_NEW_DIR}/${version}.json`;
  if (!fs.existsSync(path.join(base, file))) throw new Error(`${file} is missing: "What's new" would have nothing to say about ${version}. See docs/RELEASE.md.`);
  const bad = whatsNewProblems(JSON.parse(fs.readFileSync(path.join(base, file), "utf8")));
  if (bad.length) throw new Error(`${file}: ${bad.join("; ")}`);
}
