export const QUICK_BOOKMARKS: { label: string; url: string }[] = [
  { label: "Google", url: "https://www.google.com/" },
  { label: "GitHub", url: "https://github.com/" },
  { label: "X", url: "https://x.com/" },
  { label: "YouTube", url: "https://www.youtube.com/" },
  { label: "ChatGPT", url: "https://chatgpt.com/" },
  { label: "localhost:3000", url: "http://localhost:3000" },
  { label: "localhost:5173", url: "http://localhost:5173" },
  { label: "localhost:1420", url: "http://localhost:1420" },
];

/** Kept exported for compatibility with existing browser coordinate unit tests. */
export function mapCanvasCoords(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  frameWidth: number,
  frameHeight: number,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }
  const imgRatio = frameWidth / frameHeight;
  const boxRatio = rect.width / rect.height;
  let renderW = rect.width;
  let renderH = rect.height;
  let offsetX = 0;
  let offsetY = 0;
  if (boxRatio > imgRatio) {
    renderW = rect.height * imgRatio;
    offsetX = (rect.width - renderW) / 2;
  } else {
    renderH = rect.width / imgRatio;
    offsetY = (rect.height - renderH) / 2;
  }
  const relX = (clientX - rect.left - offsetX) / renderW;
  const relY = (clientY - rect.top - offsetY) / renderH;
  if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return null;
  return {
    x: Math.round(relX * frameWidth),
    y: Math.round(relY * frameHeight),
  };
}
