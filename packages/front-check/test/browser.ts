import fs from "node:fs";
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

/** Always without a window and with an empty profile that Playwright removes afterwards. */
export const openBrowser = (): Promise<Browser> => chromium.launch({ executablePath: CHROME, headless: true });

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

let code: Promise<string> | undefined;

export async function runCheck(page: Page, options: Options = {}): Promise<Report> {
  await page.evaluate(await (code ??= bundle()));
  return page.evaluate((o) => (globalThis as unknown as { __frontCheck: { check(o: Options): Report } }).__frontCheck.check(o), options);
}
