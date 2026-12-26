/** Red, green, blue 0-255 and alpha 0-1. */
export type Color = [number, number, number, number];

const known = new Map<string, Color | null>();
let brush: CanvasRenderingContext2D | null | undefined;

/** The browser itself turns oklch(), lab(), color() and the rest into red, green and blue. */
function byCanvas(value: string): Color | null {
  // Alpha goes separately: a canvas rounds the colours of a nearly clear pixel.
  const alpha = /\/\s*([\d.]+)(%?)\s*\)$/.exec(value);
  const solid = alpha ? `${value.slice(0, alpha.index).trimEnd()})` : value;
  if (brush === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    brush = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!brush) return null;
  brush.fillStyle = "#010203";
  brush.fillStyle = solid;
  if (brush.fillStyle === "#010203") return null;
  brush.fillRect(0, 0, 1, 1);
  const [r, g, b] = brush.getImageData(0, 0, 1, 1).data;
  return [r, g, b, alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : 1];
}

export function parseColor(value: string): Color | null {
  let color = known.get(value);
  if (color !== undefined) return color;
  const plain = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(value);
  if (plain) color = [Number(plain[1]), Number(plain[2]), Number(plain[3]), plain[4] === undefined ? 1 : Number(plain[4])];
  else color = value === "transparent" ? [0, 0, 0, 0] : byCanvas(value);
  known.set(value, color);
  return color;
}

/** `top` painted over `under`. */
export function over(top: Color, under: Color): Color {
  const alpha = top[3] + under[3] * (1 - top[3]);
  if (alpha === 0) return [0, 0, 0, 0];
  const mix = (i: 0 | 1 | 2) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / alpha;
  return [mix(0), mix(1), mix(2), alpha];
}

export const fade = (color: Color, opacity: number): Color => [color[0], color[1], color[2], color[3] * opacity];

/** How bright a colour is, 0-1, as WCAG counts it. */
export function light([r, g, b]: Color): number {
  const part = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
}

export function ratio(a: Color, b: Color): number {
  const x = light(a);
  const y = light(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export const hex = (color: Color) => `#${color.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** The colours a gradient goes through; null when there is a picture in it. */
export function gradientColors(image: string): Color[] | null {
  if (/url\(|image-set|element\(|paint\(/.test(image)) return null;
  const found = image.match(/(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\([^()]*\)|transparent/g) ?? [];
  const colors = found.map(parseColor);
  return colors.length && colors.every((c) => c !== null) ? (colors as Color[]) : null;
}
