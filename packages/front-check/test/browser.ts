import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { bundle } from "../build.mjs";
import type { Options, Report } from "../src/types";
import type { Case } from "./cases";

const CHROME = [
  process.env.FRONT_CHECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((path) => path && fs.existsSync(path));

/** Null when this computer has no Chrome; the tests then say that they were skipped. */
export const chromePath = CHROME ?? null;

const OFF = "--disable-features=";

type Internal = { _connection: { toImpl(type: typeof chromium): { defaultArgs(options: object, persistent: boolean, profile: string): Promise<string[]> } } };

/**
 * Always without a window and with an empty profile that Playwright removes afterwards.
 *
 * On a Mac, Chrome copies its whole program at every start (MacAppCodeSignClone), and without a window it leaves
 * the copy behind. Chrome obeys only the last --disable-features, so ours has to carry Playwright's list as well.
 * Playwright does not publish that list; it is read from its own arguments, so that an update cannot make it stale.
 */
export async function openBrowser(): Promise<Browser> {
  const own = (await (chromium as unknown as Internal)._connection.toImpl(chromium).defaultArgs({}, false, "")).filter((a) => a.startsWith(OFF));
  const features = [...own.map((a) => a.slice(OFF.length)), "MacAppCodeSignClone"].join(",");
  return chromium.launch({ executablePath: CHROME, headless: true, ignoreDefaultArgs: own, args: [OFF + features] });
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGNkYGD4z8DAwMDEAAUADigBA//q8XQAAAAASUVORK5CYII=", "base64");
const SVG = (size: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"${size}><rect width="20" height="10" fill="#357"/></svg>`;

const document = (c: Case) => c.whole ? c.html : `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${c.id}</title><style>body{margin:16px;font:16px/1.4 Arial,sans-serif;color:#222;background:#fff}</style></head><body>${c.html}</body></html>`;

export async function openCase(page: Page, c: Case): Promise<void> {
  await page.unrouteAll();
  await page.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(c) });
    if (pathname === "/ok.png") return route.fulfill({ contentType: "image/png", body: PNG });
    if (pathname === "/ok.svg") return route.fulfill({ contentType: "image/svg+xml", body: SVG(' width="20" height="10"') });
    if (pathname === "/nosize.svg") return route.fulfill({ contentType: "image/svg+xml", body: SVG("") });
    if (pathname === "/text.png") return route.fulfill({ contentType: "text/html", body: "<p>Not found</p>" });
    if (pathname === "/slow.png") return undefined;
    return route.fulfill({ status: 404, body: "" });
  });
  await page.setViewportSize({ width: c.width ?? 1000, height: c.height ?? 700 });
  await page.goto("http://front.test/", { waitUntil: c.html.includes("/slow.png") ? "domcontentloaded" : "load" });
}

/** A real page to look at. */
export interface Target {
  name: string;
  url: string;
  /** The site is read from this folder instead of the network. */
  dir?: string;
  widths?: number[];
  height?: number;
  /** localStorage before the page starts. */
  storage?: Record<string, string>;
  wait?: number;
  /** Runs in the page before the check, for example to break it on purpose. */
  before?: string;
  options?: Options;
  touch?: boolean;
}

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", mjs: "text/javascript", css: "text/css", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", webp: "image/webp", woff2: "font/woff2", woff: "font/woff", json: "application/json", wasm: "application/wasm" };

export async function withTarget(browser: Browser, target: Target, use: (page: Page) => Promise<void>): Promise<void> {
  const { dir, storage } = target;
  const context = await browser.newContext({ viewport: { width: target.widths?.[0] ?? 1280, height: target.height ?? 800 }, locale: "pl-PL", hasTouch: target.touch, isMobile: target.touch });
  try {
    const page = await context.newPage();
    if (dir) {
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(target.url).origin) return route.abort();
        let file = path.join(dir, decodeURIComponent(url.pathname));
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
        if (!fs.existsSync(file)) {
          if (path.extname(file)) return route.fulfill({ status: 404, body: "" });
          file = path.join(dir, "index.html");
        }
        return route.fulfill({ contentType: TYPES[path.extname(file).slice(1)] ?? "application/octet-stream", body: fs.readFileSync(file) });
      });
    }
    if (storage) await page.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
    // A public page may never finish loading its counters.
    await page.goto(target.url, { waitUntil: "load", timeout: 30_000 }).catch((e: Error) => { if (!/Timeout/.test(e.message)) throw e; });
    await page.waitForTimeout(target.wait ?? 1500);
    if (target.before) await page.evaluate(target.before);
    await use(page);
  } finally {
    await context.close();
  }
}

let code: Promise<string> | undefined;

type Injected = { __frontCheck: { check(o: Options): Report; steady(a: Report, b: Report): Report } };

export async function runCheck(page: Page, options: Options = {}): Promise<Report> {
  await page.evaluate(await (code ??= bundle()));
  return page.evaluate((o) => (globalThis as unknown as Injected).__frontCheck.check(o), options);
}

/** The way to use it on a live page: two checks, and only what stayed in its place. */
export async function runSteady(page: Page, options: Options = {}): Promise<Report> {
  let before = await runCheck(page, options);
  for (let i = 0; before.settling && i < 10; i++) {
    await page.waitForTimeout(300);
    before = await runCheck(page, options);
  }
  await page.waitForTimeout(400);
  const after = await runCheck(page, options);
  return page.evaluate(([a, b]) => (globalThis as unknown as Injected).__frontCheck.steady(a, b), [before, after] as const);
}
