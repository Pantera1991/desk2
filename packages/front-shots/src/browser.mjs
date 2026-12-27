// A browser without a window and with an empty profile.
import playwright from "playwright-core";
import { serve } from "./server.mjs";

const ARGS = [
  // Nothing leaves this computer, whatever a page asks for.
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  "--force-color-profile=srgb", "--disable-lcd-text", "--mute-audio",
  // The graphics card draws the edges of letters a little differently each time, the processor always the same.
  "--disable-gpu", "--disable-partial-raster",
  // A picture inside the page is drawn together with the page, not a moment later.
  "--disable-checker-imaging",
];

const OFF = "--disable-features=";

/**
 * On a Mac, Chrome copies its whole program at every start (MacAppCodeSignClone), and without a window it leaves the
 * copy behind. Chrome obeys only the last --disable-features, so ours carries Playwright's list as well. Playwright does
 * not publish that list: it is read from its own arguments, so that an update cannot make it stale.
 */
export async function chromeOptions() {
  const { chromium } = playwright;
  const own = (await chromium._connection.toImpl(chromium).defaultArgs({}, false, "")).filter((a) => a.startsWith(OFF));
  const features = [...own.map((a) => a.slice(OFF.length)), "MacAppCodeSignClone"].join(",");
  return { channel: "chrome", headless: true, ignoreDefaultArgs: own, args: [...ARGS, OFF + features] };
}

export async function openBrowser(kind = "chrome") {
  if (kind === "webkit") return playwright.webkit.launch({ headless: true });
  return playwright.chromium.launch(await chromeOptions());
}

/** Up to `pages` empty pages do the work of `jobs` together. They can fetch the files of `dir`. */
export async function inBrowser(dir, jobs, work, pages = 4) {
  if (!jobs.length) return;
  const server = await serve(dir);
  const browser = await openBrowser();
  try {
    const queue = [...jobs];
    await Promise.all(Array.from({ length: Math.min(pages, queue.length) }, async () => {
      const page = await browser.newPage();
      await page.goto(`${server.url}/blank`);
      for (let job = queue.shift(); job; job = queue.shift()) await work(page, job);
    }));
  } finally {
    await browser.close();
    server.close();
  }
}
