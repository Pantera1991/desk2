// Opens an installed Desk on a virtual screen and drives its window through WebKitWebDriver.
//   node scripts/linux-trial/trial.mjs <path of Desk> <folder for results>
// It needs webkit2gtk-driver, a display and a D-Bus session. Exit code 1: something in the trial failed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [app, out] = process.argv.slice(2);
if (!app || !out) throw new Error('usage: trial.mjs <path of Desk> <folder for results>');
fs.mkdirSync(out, { recursive: true });
const PORT = 4455;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];

const driverLog = fs.openSync(path.join(out, 'driver.log'), 'w');
// wry lets a driver in only when one of these is set.
const driver = spawn('WebKitWebDriver', [`--port=${PORT}`], {
  env: { ...process.env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true' },
  stdio: ['ignore', driverLog, driverLog],
});
driver.on('error', (error) => console.error(`WebKitWebDriver: ${error.message}`));

async function call(method, route, body) {
  const response = await fetch(`http://127.0.0.1:${PORT}${route}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${route}: ${value?.error}: ${value?.message}`);
  return value;
}

let session;
const run = (script, ...args) => call('POST', `/session/${session}/execute/sync`, { script, args });
async function shot(name) {
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await call('GET', `/session/${session}/screenshot`), 'base64'));
}
async function until(what, check, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`not in ${ms / 1000} s: ${what}`);
    await sleep(300);
  }
}
async function step(name, work) {
  const from = Date.now();
  try {
    const note = await work();
    results.push({ name, ok: true, seconds: (Date.now() - from) / 1000, note });
  } catch (error) {
    results.push({ name, ok: false, seconds: (Date.now() - from) / 1000, note: String(error.message ?? error) });
  }
  const last = results.at(-1);
  console.log(`${last.ok ? 'OK  ' : 'FAIL'} ${name} (${last.seconds.toFixed(1)} s)${last.note ? `: ${last.note}` : ''}`);
  return last.ok;
}

try {
  await until('the driver answers', () => call('GET', '/status').then(() => true, () => false));
  const opened = await step('Desk opens its window', async () => {
    const made = await call('POST', '/session', {
      capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: path.resolve(app), args: [] } } },
    });
    session = made.sessionId;
    await until('the page has text', () => run('return document.body && document.body.innerText.trim().length > 40'), 60_000);
  });
  if (opened) {
    await sleep(3000);
    await step('the first screen can be read', async () => {
      await shot('01-start');
      const page = await run(`return {
        url: location.href,
        text: document.body.innerText,
        controls: [...document.querySelectorAll('button, a, input, textarea, [role=button], [contenteditable=true]')]
          .filter((e) => e.getClientRects().length)
          .map((e) => [e.tagName, e.id, e.getAttribute('aria-label') || e.title || e.placeholder || e.innerText.trim().slice(0, 80)].join(' | ')),
      }`);
      fs.writeFileSync(path.join(out, '01-start.json'), JSON.stringify(page, null, 2));
      return `${page.controls.length} controls`;
    });
  }
} finally {
  if (session) await call('DELETE', `/session/${session}`).catch(() => {});
  driver.kill();
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
}
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
