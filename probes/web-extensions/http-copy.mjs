// Bitwarden speaks only HTTPS to its server, and fake-vault.mjs has no certificate. This makes a copy of the unpacked
// extension for the probe with that one condition relaxed; everything else, filling included, stays as released.
//
//   node http-copy.mjs <unpacked extension> <new folder>
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [from, to] = process.argv.slice(2);
if (!from || !to || existsSync(to)) throw new Error('give the extension and a folder that does not exist yet');
cpSync(from, to, { recursive: true });
for (const name of ['background.js', 'assets/popup/app.js']) {
  let changed = 0;
  const code = readFileSync(join(to, name), 'utf8').replace(/startsWith\("https:\/\/"\)(?=&&!this\.platformUtilsService\.isDev\(\))/g, () => {
    changed += 1;
    return 'startsWith("http")';
  });
  if (!changed) throw new Error(`nothing to change in ${name}: this version is different`);
  writeFileSync(join(to, name), code);
  console.log(name, changed);
}
