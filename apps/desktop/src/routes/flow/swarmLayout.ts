import type { Swarm, SwarmLane } from "@desk2/protocol";

/** Sizes of the scene of a swarm: work runs from left to right, what goes on at the same time stands one under another. */
export const SCENE = { lead: 124, change: 140, h: 80, changeH: 104, row: 16, legend: 28, frame: 6 };

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface SceneLine {
  key: string;
  d: string;
  live: boolean;
  start: [number, number];
  end: [number, number];
  /** The tip of an arrow; without it the line ends with a dot. */
  head?: string;
}
export interface Scene {
  boxes: Record<string, Box>;
  frames: (Box & { key: string })[];
  w: number;
  h: number;
  /** Where the note about shared files stands; null when there are none. */
  legend: number | null;
  /** Vertical place of every lane, and whether it is moved to the second column. */
  rows: { lane: SwarmLane; y: number; col: number }[];
  /** The right edge of the last column. */
  right: number;
}

const { lead: LEAD, change: CHANGE, h: H, changeH: CH, row: ROW, frame: PAD } = SCENE;
/** From so many lanes single parts stand like bricks in two columns, so that all of them stay on the screen. */
const MANY = 7;

/** Where everything stands in a scene `room` px wide. */
export function sceneOf(lanes: SwarmLane[], room: number): Scene {
  const long = Math.max(1, ...lanes.map((l) => l.ids.length));
  const singles = lanes.filter((l) => l.ids.length === 1);
  const bricks = lanes.length >= MANY && singles.length >= 4;
  const cols = bricks ? Math.max(2, long) : long;
  const fixed = LEAD + CHANGE;
  const w = Math.max(180, Math.min(208, Math.floor((room - fixed - (cols + 1) * 36) / cols)));
  const gap = Math.max(12, Math.min(88, Math.floor((room - fixed - w * cols) / (cols + 1))));
  const x1 = LEAD + gap;
  const right = x1 + cols * w + (cols - 1) * gap;
  const shared = lanes.some((l) => l.shared);
  const top = shared ? SCENE.legend : PAD;
  const pitch = H + ROW;

  // Lanes with several parts first when the single ones go in bricks; otherwise the order they were given.
  const rows: Scene["rows"] = [];
  let y = 0;
  if (bricks) {
    for (const lane of lanes) if (lane.ids.length > 1) (rows.push({ lane, y, col: 0 }), (y += pitch));
    singles.forEach((lane, i) => rows.push({ lane, y: y + Math.floor(i / 2) * pitch + (i % 2 ? pitch / 2 : 0), col: i % 2 }));
    y = Math.max(...rows.map((r) => r.y)) + H;
  } else {
    lanes.forEach((lane, i) => rows.push({ lane, y: i * pitch, col: 0 }));
    y = Math.max(0, lanes.length * pitch - ROW);
  }
  const high = Math.max(y, H + 36 + CH);
  const down = top + (high - y) / 2;
  for (const r of rows) r.y += down;

  const boxes: Scene["boxes"] = { lead: { x: 0, y: top + (high - H) / 2, w: LEAD, h: H } };
  for (const { lane, y, col } of rows) lane.ids.forEach((id, i) => (boxes[id] = { x: x1 + (col + i) * (w + gap), y, w, h: H }));
  const last = right + gap;
  const checkY = top + (high - (H + 36 + CH)) / 2;
  boxes.check = { x: last, y: checkY, w: CHANGE, h: H };
  boxes.change = { x: last, y: checkY + H + 36, w: CHANGE, h: CH };
  const frames = lanes.filter((l) => l.shared).map((l) => {
    const [a, b] = [boxes[l.ids[0]], boxes[l.ids[l.ids.length - 1]]];
    return { key: l.ids[0], x: a.x - PAD, y: a.y - PAD, w: b.x + b.w - a.x + 2 * PAD, h: H + 2 * PAD };
  });
  return { boxes, frames, w: last + CHANGE, h: top + high + PAD, legend: shared ? x1 - PAD : null, rows, right };
}

/** The lines of the work; those with something going on come last, so that quiet ones do not cross them. */
export function linesOf(scene: Scene, swarm: Swarm): SceneLine[] {
  const { boxes, rows, right } = scene;
  const works = new Set(swarm.stopped ? [] : swarm.agents.filter((a) => a.tone === "work").map((a) => a.id));
  const checked = new Set(swarm.stopped ? [] : swarm.checking);
  const lead = boxes.lead;
  const check = boxes.check;
  const lines: SceneLine[] = [];
  for (const { lane } of rows) {
    const pad = lane.shared ? PAD : 0;
    const first = boxes[lane.ids[0]];
    const y = first.y + H / 2;
    const ly = lead.y + H / 2;
    const [from, to] = [lead.x + lead.w, first.x - pad];
    // A part in the second column is reached between two rows of the first one.
    const turn = Math.min(to, Math.min(...rows.map((r) => boxes[r.lane.ids[0]].x)) - 4);
    const mid = (from + turn) / 2;
    lines.push({ key: `lead>${lane.ids[0]}`, d: `M ${from} ${ly} C ${mid} ${ly} ${mid} ${y} ${turn} ${y}${turn < to ? ` L ${to} ${y}` : ""}`, live: works.has(lane.ids[0]), start: [from, ly], end: [to, y] });
    lane.ids.slice(1).forEach((id, i) => {
      const [a, b] = [boxes[lane.ids[i]], boxes[id]];
      const [xa, xb] = [a.x + a.w, b.x];
      lines.push({ key: `${lane.ids[i]}>${id}`, d: `M ${xa} ${y} L ${xb - 2} ${y}`, live: works.has(id), start: [xa, y], end: [xb, y], head: `M ${xb - 7} ${y - 4} L ${xb - 2} ${y} L ${xb - 7} ${y + 4}` });
    });
    const end = boxes[lane.ids[lane.ids.length - 1]];
    const out = end.x + end.w + pad;
    const cy = check.y + H / 2;
    const m = (right + pad + check.x) / 2;
    lines.push({ key: `${lane.ids[0]}>check`, d: `M ${out} ${y} L ${Math.max(out, right)} ${y} C ${m} ${y} ${m} ${cy} ${check.x} ${cy}`, live: lane.ids.some((id) => checked.has(id)), start: [out, y], end: [check.x, cy] });
  }
  const x = check.x + check.w / 2;
  const ty = boxes.change.y;
  lines.push({ key: "check>change", d: `M ${x} ${check.y + H} L ${x} ${ty - 2}`, live: swarm.change.testing && !swarm.stopped, start: [x, check.y + H], end: [x, ty], head: `M ${x - 4} ${ty - 7} L ${x} ${ty - 2} L ${x + 4} ${ty - 7}` });
  return lines.sort((a, b) => Number(a.live) - Number(b.live));
}
