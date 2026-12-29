// latest.json of a release, made once from the signatures that lie in its draft.
//
//   node scripts/release-latest.mjs v<version> <folder with the .sig files> <latest.json>   (NOTES: what is new)
//
// The machines that build used to add their own entry each: read the file, delete it, send it again.
// Two that ended together lost one of the entries, so now one job writes it when all of them are done.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO = "knehrybecki/desk2";

/** What the updater of Desk looks for: first with the kind of the installed package, then without it. */
const FILES = [
  [/_amd64\.AppImage$/, ["linux-x86_64", "linux-x86_64-appimage"]],
  [/_amd64\.deb$/, ["linux-x86_64-deb"]],
  [/_aarch64\.AppImage$/, ["linux-aarch64", "linux-aarch64-appimage"]],
  [/_arm64\.deb$/, ["linux-aarch64-deb"]],
  [/_x64-setup\.exe$/, ["windows-x86_64", "windows-x86_64-nsis"]],
  [/_x64_[\w-]+\.msi$/, ["windows-x86_64-msi"]],
  [/_aarch64\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-aarch64-app"]],
];

/** signatures: the text of each .sig file under the name of the file that it signs. */
export function latestJson({ tag, notes, date, signatures }) {
  const platforms = {};
  for (const [name, signature] of Object.entries(signatures).sort(([a], [b]) => a.localeCompare(b))) {
    const keys = FILES.find(([pattern]) => pattern.test(name))?.[1];
    if (!keys) throw new Error(`No system in latest.json for ${name}.`);
    for (const key of keys) {
      if (platforms[key]) throw new Error(`Two files for ${key} in the release.`);
      platforms[key] = { signature, url: `https://github.com/${REPO}/releases/download/${tag}/${name}` };
    }
  }
  if (!Object.keys(platforms).length) throw new Error("The release has no signatures.");
  return { version: tag.replace(/^v/, ""), notes, pub_date: date, platforms };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [tag, folder, out] = process.argv.slice(2);
  const signatures = Object.fromEntries(
    fs.readdirSync(folder).filter((f) => f.endsWith(".sig")).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(folder, f), "utf8")]),
  );
  const latest = latestJson({ tag, notes: process.env.NOTES ?? "", date: new Date().toISOString(), signatures });
  fs.writeFileSync(out, JSON.stringify(latest, null, 2));
  console.log(`latest.json: ${Object.keys(latest.platforms).join(", ")}`);
}
