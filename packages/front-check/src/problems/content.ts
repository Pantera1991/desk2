import { round, type Finding } from "../finding";
import { area, cross, height, isWithin, letters, width, type Box, type PageModel, type PageNode } from "../page";

const fileName = (address: string) => {
  if (address.startsWith("data:")) return "data:";
  const path = address.split(/[?#]/)[0];
  return path.slice(path.lastIndexOf("/") + 1).slice(0, 60) || address.slice(0, 60);
};

export function pictures(page: PageModel): Finding[] {
  const found: Finding[] = [];
  const add = (node: PageNode, box: Box, file: string, variant: string) => found.push({ kind: "broken-image", severity: variant === "icon" ? "medium" : "high", sure: true, node, box, numbers: { file }, variant, cause: file });

  const failed = new Set<string>();
  for (const entry of performance.getEntriesByType("resource") as (PerformanceResourceTiming & { responseStatus?: number })[]) {
    if ((entry.responseStatus ?? 0) >= 400) failed.add(entry.name);
  }

  for (const node of page.media) {
    if (node.opacity < 0.05) continue;
    if (node.tag === "img") {
      const img = node.el as HTMLImageElement;
      const address = img.currentSrc || img.src;
      if (!address || !img.complete || img.naturalWidth > 0) continue;
      // A counting pixel that somebody blocks is not a picture.
      const asked = Math.max(width(node.box), Number(img.getAttribute("width")) || 0);
      if (asked < 8 && !img.alt) continue;
      // A drawing without a size of its own.
      if (/\.svg$|^data:image\/svg/.test(address.split(/[?#]/)[0]) && img.naturalHeight > 0) continue;
      add(node, node.box, fileName(address), "image");
    } else if (node.tag === "svg") {
      if (width(node.box) < 4 || height(node.box) < 4) continue;
      const uses = [...node.el.querySelectorAll("use")];
      if (!uses.length || node.el.querySelector("path,rect,circle,image,polygon,line,polyline,ellipse,text")) continue;
      const root = node.el.getRootNode() as Document | ShadowRoot;
      const gone = uses.find((use) => {
        const href = use.getAttribute("href") ?? use.getAttribute("xlink:href") ?? "";
        if (href.startsWith("#")) return href.length > 1 && !root.getElementById(href.slice(1)) && !node.el.ownerDocument.getElementById(href.slice(1));
        return href !== "" && failed.has(new URL(href, node.el.baseURI).href.split("#")[0]);
      });
      if (gone) add(node, node.box, gone.getAttribute("href") ?? gone.getAttribute("xlink:href") ?? "", "icon");
    }
  }

  if (failed.size) {
    for (const node of page.nodes) {
      const image = node.style.backgroundImage;
      if (image === "none" || !image.includes("url(") || !node.shown || width(node.box) < 8 || height(node.box) < 8) continue;
      for (const [, address] of image.matchAll(/url\("([^"]+)"\)/g)) {
        if (failed.has(address)) {
          add(node, node.box, fileName(address), "background");
          break;
        }
      }
    }
  }

  // An icon font that did not come leaves empty squares, or the English names of the icons.
  const state = new Map<string, boolean>();
  const clean = (family: string) => family.replace(/["']/g, "").trim();
  document.fonts.forEach((face) => {
    const name = clean(face.family);
    if (face.status === "loaded") state.set(name, false);
    else if (face.status === "error" && !state.has(name)) state.set(name, true);
  });
  const broken = new Set([...state].filter(([, bad]) => bad).map(([name]) => name));
  if (broken.size) {
    const PRIVATE = /[\uE000-\uF8FF]/;
    for (const node of page.nodes) {
      const family = clean(node.style.fontFamily.split(",")[0]);
      if (!broken.has(family) || !node.shown || width(node.box) < 2) continue;
      let text = node.text;
      if (!text) {
        const view = node.el.ownerDocument.defaultView!;
        text = view.getComputedStyle(node.el, "::before").content + view.getComputedStyle(node.el, "::after").content;
      }
      if (PRIVATE.test(text) || (/icon|symbol/i.test(family) && /^[a-z0-9_]+$/.test(node.text))) add(node, node.box, family, "icon");
    }
  }
  return found;
}

const LOADING_WORDS = /^(ładowanie|ładuję|wczytywanie|wczytuję|proszę czekać|loading|please wait|fetching)\b.{0,24}$/iu;
const LOADING_CLASS = /skeleton|shimmer|spinner|\bloader\b|placeholder-(glow|wave)/i;

const waits = (node: PageNode) =>
  node.el.getAttribute("aria-busy") === "true" ||
  (node.el.getAttribute("role") === "progressbar" && !node.el.hasAttribute("aria-valuenow")) ||
  (node.tag === "progress" && !node.el.hasAttribute("value")) ||
  (node.text !== "" && LOADING_WORDS.test(node.text)) ||
  LOADING_CLASS.test(node.el.getAttribute("class") ?? "");

export function emptyScreen(page: PageModel): Finding[] {
  if (page.waitedMs < 2500) return [];
  const screen = area(page.window);
  const content = (region: PageNode | null): boolean => {
    let count = 0;
    for (const text of page.texts) {
      if (LOADING_WORDS.test(text.text) || (region && !isWithin(text, region))) continue;
      count += letters(text.text);
      if (count >= 12 || (count > 0 && !region)) return true;
    }
    const thing = (n: PageNode) => n.shown && area(n.box) > 60 && !waits(n) && (!region || isWithin(n, region)) && !n.moving;
    return page.media.some(thing) || page.controls.some(thing);
  };

  // Waiting: a sign of loading in a large part of the screen that has nothing else in it.
  if (page.waitedMs >= 10_000) {
    for (const node of page.nodes) {
      if (!node.shown || area(node.box) < 16) continue;
      const animated = node.moving && !node.parent?.moving && !node.text;
      if (!animated && !waits(node)) continue;
      let region: PageNode | null = node;
      while (region && area(cross(region.box, page.window)) < screen * 0.3) region = region.parent;
      if (!region || content(region)) continue;
      return [{ kind: "loading", severity: "high", sure: true, node, box: region.box, numbers: { seconds: round(page.waitedMs / 1000) } }];
    }
  }
  const busy = page.nodes.some((n) => n.shown && area(n.box) > 16 && (waits(n) || n.moving));
  if (busy) return [];
  if (!content(null)) return [{ kind: "blank", severity: "high", sure: true, node: null, box: page.window, numbers: { seconds: round(page.waitedMs / 1000) }, variant: "page" }];
  for (const node of page.nodes) {
    if (node.tag !== "main" && node.el.getAttribute("role") !== "main") continue;
    if (!node.shown || area(cross(node.box, page.window)) < screen * 0.35) continue;
    const some = page.texts.some((n) => isWithin(n, node)) || page.media.some((n) => isWithin(n, node)) || page.controls.some((n) => n.shown && isWithin(n, node));
    if (!some) return [{ kind: "blank", severity: "high", sure: true, node, box: node.box, numbers: { seconds: round(page.waitedMs / 1000) }, variant: "main" }];
  }
  return [];
}

/** The word is what the sentence is about, not a value that got lost. */
const ABOUT = /\b(is|are|was|be|an?|the|or|and|of|returns?|if|as|not|to|with|jest|lub|albo|i|zwraca|wartość)\s+(undefined|NaN|null|Invalid Date)\b|\b(undefined|NaN|null)\s+(is|are|or|and|variables?|behaviou?rs?|values?|when|if|for|in|until|methods?|functions?|references?|constants?|index|propert\w+|symbols?|terms?|errors?|jest|lub|oznacza)\b/i;
const ENDINGS = /\.(com|org|net|io|dev|app|pl|eu|de|uk|ai|co|me|gov|edu|info|js|jsx|mjs|cjs|ts|tsx|css|scss|html?|json|ya?ml|toml|lock|md|mdx|txt|pdf|docx?|xlsx?|csv|png|jpe?g|webp|svg|gif|ico|mp[34]|mov|zip|gz|tgz|dmg|exe|msi|apk|aab|ipa|py|rs|go|java|kt|swift|rb|php|sh|sql|xml|log|local|test|env|plist|conf|ini)$/i;

/** A name like orders.list.empty instead of the words it stands for. */
function rawKey(text: string): boolean {
  if (text.length > 80 || !/^[a-zA-Z][\w-]*([.:][a-zA-Z][\w-]*)+$/.test(text) || ENDINGS.test(text)) return false;
  const parts = text.split(/[.:]/);
  // A short last part is a country: www.shop.ie.
  if (!/^[a-z]/.test(text) || parts[0] === "www" || parts.some((p) => p.length < 2) || parts[parts.length - 1].length < 3) return false;
  return parts.length >= 3 || (parts.length === 2 && parts.some((p) => /[a-z][A-Z]|_/.test(p)));
}

function leak(text: string, mono: boolean): { word: string; sure: boolean; variant: string } | null {
  const object = /\[object [A-Z]\w+\]/.exec(text);
  if (object) return { word: object[0], sure: true, variant: "value" };
  if (text.length <= 90 && !ABOUT.test(text)) {
    const date = /\bInvalid Date\b/.exec(text);
    if (date) return { word: date[0], sure: true, variant: "value" };
    const nan = /(^|[^\w.])NaN(?![\w.]*\w)/.exec(text);
    if (nan) return { word: "NaN", sure: true, variant: "value" };
    if (!mono) {
      if (/(^|[^\w.'"`])undefined(?![\w'"`(])/.test(text)) return { word: "undefined", sure: true, variant: "value" };
      if (/^null$/.test(text)) return { word: "null", sure: false, variant: "value" };
    }
  }
  if (mono) return null;
  const field = /\{\{\s*[\w.$|\s-]{1,60}\}\}|\$\{[\w.]{1,60}\}|%\{\w{1,40}\}|<%=?\s*[\w.]{1,60}\s*%>/.exec(text);
  if (field) return { word: field[0], sure: true, variant: "field" };
  const single = /(^|[\s(„"])(\{[a-zA-Z_]\w{0,30}\})(?=$|[\s.,:;!?)”"])/.exec(text);
  if (single) return { word: single[2], sure: false, variant: "field" };
  if (rawKey(text)) return { word: text, sure: true, variant: "key" };
  return null;
}

export function leaks(page: PageModel): Finding[] {
  const found: Finding[] = [];
  const add = (node: PageNode, text: string, box: Box) => {
    const mono = /mono|courier|consolas|menlo/i.test(node.style.fontFamily.split(",")[0]);
    const one = leak(text.trim(), mono);
    // Hidden from a screen reader it may be a copy of a field, and a login can look like a technical name.
    if (one && (!node.silent || one.variant === "value")) found.push({ kind: "leak", severity: "high", sure: one.sure, node, box, numbers: { word: one.word }, variant: one.variant, cause: one.variant === "key" ? one.word : undefined });
  };
  for (const node of page.texts) if (!node.code && !node.typed) add(node, node.text, node.lines[0]);
  for (const node of page.controls) {
    if (!node.shown || (node.code && node.tag !== "textarea")) continue;
    const el = node.el as HTMLInputElement;
    if (el.placeholder) add(node, el.placeholder, node.box);
    if (node.tag === "input" && /^(button|submit|reset)$/.test(el.type) && el.value) add(node, el.value, node.box);
  }
  return found;
}
