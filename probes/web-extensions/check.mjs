// The repeatable part of the probe, with the small extension from test-extension/ and no download:
//
//   node check.mjs <path to the built desk-web-extension-probe>
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const binary = process.argv[2];
const port = 8890;
const extension = join(dirname(fileURLToPath(import.meta.url)), 'test-extension');
const probe = spawn(binary, [`--port=${port}`], { stdio: ['ignore', 'pipe', 'inherit'] });
const key = await new Promise((ready) => probe.stdout.on('data', (text) => ready(/ key (\w+)/.exec(text)?.[1])));

const ask = async (path, body = '') => {
  const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'X-Probe': key }, body });
  return answer.text();
};
const until = async (path, body, good) => {
  let last;
  for (let i = 0; i < 40; i += 1) {
    last = await ask(path, body);
    if (good(last)) return last;
    await new Promise((next) => setTimeout(next, 150));
  }
  return last;
};
let failed = 0;
const check = (name, good, seen) => {
  if (!good) failed += 1;
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${good ? '' : `: ${seen}`}`);
};

const MARK = 'return document.documentElement.dataset.probe ?? "none"';
const FIELDS = 'return JSON.stringify([...document.querySelectorAll("input")].map((i) => i.value).concat(window.seen.length))';
const PRESS = 'document.getElementById("fill").click(); return "ok"';
const RESULT = 'return document.getElementById("result").textContent';

try {
  await until('/js', 'return document.readyState', (s) => s === 'complete');

  const stranger = await fetch(`http://127.0.0.1:${port}/state`, { headers: { 'X-Probe': '1' } });
  check('a command without the key is refused', (await stranger.text()).startsWith('add the header'), 'it was answered');
  const rebound = await new Promise((done) => {
    request({ port, host: '127.0.0.1', path: '/state', headers: { Host: `other.example:${port}`, 'X-Probe': key } }, (r) => r.on('data', (d) => done(String(d)))).end();
  });
  check('a request under another host name is refused', rebound === 'unknown host', rebound);

  let seen = await ask(`/load?dir=${extension}&id=denied&grant=no`);
  check('an extension without permissions loads', seen.startsWith('loaded: Ok'), seen);
  await ask('/js', 'location.reload(); return "ok"');
  await new Promise((next) => setTimeout(next, 1000));
  seen = await ask('/js', MARK);
  check('and does not touch the page', seen === 'none', seen);
  await ask('/unload');

  seen = await ask(`/load?dir=${extension}&id=allowed`);
  check('an allowed extension loads with its service worker', seen === 'loaded: Ok(()), background error: None', seen);
  for (const tab of [0, 1]) {
    await ask(`/tab?n=${tab}`);
    await ask('/js', 'location.reload(); return "ok"');
    seen = await until('/js', MARK, (s) => s !== 'none');
    check(`tab ${tab + 1}, with its own cookies: the content script runs`, seen === 'content script is here', seen);
    await ask('/action');
    seen = await until('/state', '', (s) => s.includes('popup is ready'));
    check(`tab ${tab + 1}: the button opens the popup`, seen.includes('popup is ready'), seen);
    await until('/js?in=popup', PRESS, (s) => s === 'ok');
    seen = await until('/js?in=popup', RESULT, (s) => s.includes('filled') || s.includes('error'));
    check(`tab ${tab + 1}: popup, background and page talk to each other`, seen.includes('"filled":2'), seen);
    seen = await ask('/js', FIELDS);
    check(`tab ${tab + 1}: the fields are filled and the page heard of it`, seen === '["test@example.com","not-a-real-password",4]', seen);
    await ask('/close-popup');
  }

  await ask('/unload');
  await ask('/js', 'location.reload(); return "ok"');
  await new Promise((next) => setTimeout(next, 1000));
  seen = await ask('/js', MARK);
  check('a disabled extension leaves the page alone', seen === 'none', seen);
} finally {
  await ask('/quit').catch(() => {});
}
process.exit(failed ? 1 : 0);
