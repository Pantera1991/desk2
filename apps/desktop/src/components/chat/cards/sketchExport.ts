import {
  rysunekStrokePath,
  userSketchPath,
  type RysunekCard,
  type UserSketchStroke,
} from "@desk2/protocol";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Builds a standalone SVG string combining the agent's line drawing and user annotation strokes. */
export function buildAnnotatedSketchSvg(card: RysunekCard, userStrokes: UserSketchStroke[], dark = false): string {
  const fg = dark ? "#ededf0" : "#1a1b1e";
  const muted = dark ? "#a0a4ad" : "#646973";
  const bg = dark ? "#18191c" : "#ffffff";
  const accent = "#d97706";
  const basePaths = card.kreski
    .map((stroke, idx) => {
      if (stroke[0] === "t") {
        const align = stroke[4] ?? "start";
        return `<text x="${stroke[1]}" y="${stroke[2]}" text-anchor="${align}" fill="${fg}" font-family="system-ui,-apple-system,sans-serif" font-size="14" font-weight="500">${escapeXml(stroke[3])}</text>`;
      }
      const isDim = stroke[0] === "s" || stroke[0] === "m";
      const d = rysunekStrokePath(stroke, idx);
      return `<path d="${d}" fill="none" stroke="${isDim ? muted : fg}" stroke-width="${isDim ? 1.5 : 1.75}" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  const userPaths = userStrokes
    .filter((s) => s.p.length > 1)
    .map((s) => `<path d="${userSketchPath(s)}" fill="none" stroke="${accent}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${card.w} ${card.h}" width="${card.w}" height="${card.h}"><rect width="${card.w}" height="${card.h}" fill="${bg}"/>${basePaths}${userPaths}</svg>`;
}

/**
 * Renders the annotated sketch to a base64 PNG string for attachment sending.
 * Returns null if the environment has no canvas/Image support (e.g. headless jsdom tests).
 */
export async function renderSketchPngBase64(card: RysunekCard, userStrokes: UserSketchStroke[], dark = false): Promise<string | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  const svg = buildAnnotatedSketchSvg(card, userStrokes, dark);
  const scale = Math.min(2, 1600 / Math.max(card.w, card.h));
  const width = Math.max(1, Math.round(card.w * scale));
  const height = Math.max(1, Math.round(card.h * scale));
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  try {
    const img = new Image();
    img.decoding = "sync";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("svg load failed"));
      img.src = dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    const pngUrl = canvas.toDataURL("image/png");
    const comma = pngUrl.indexOf(",");
    return comma >= 0 ? pngUrl.slice(comma + 1) : null;
  } catch {
    return null;
  }
}
