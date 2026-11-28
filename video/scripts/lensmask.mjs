// Traces each lens opening of Even's official G2 front render from its alpha channel and writes
// a mask PNG per lens (white = inside the lens), so the display composite sits IN the lens:
//   public/brand/even/g2-front-lens-l.png, g2-front-lens-r.png (1250 x 1250, same framing as the render)
//   data/lens.json: each lens's bounding box in the 2500 px render.
// Method: transparent pixels not connected to the image border are the lens interiors; the
// largest such region in each half is the lens; each row is filled between its leftmost and
// rightmost lens pixel, the convex hull is taken (the rim is convex), then the shape
// is eroded by INSET px so it never covers the rim. The render itself is not modified.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
// VIEW=front (default, g2-front.png -> g2-front-lens-*.png, data/lens.json) or
// VIEW=tq (g2-three-quarter.png -> g2-tq-lens-*.png, data/lens-tq.json). "l" is always image-left.
const VIEW = process.env.VIEW || "front";
const SRCNAME = VIEW === "tq" ? "g2-three-quarter.png" : "g2-front.png";
const SRC = join(ROOT, "public/brand/even", SRCNAME);
const N = 1250; // work at half resolution
const INSET = +(process.env.INSET || 5); // px at half resolution (10 px on the 2500 render)

const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-i", SRC, "-vf", `scale=${N}:${N},format=rgba,alphaextract,format=gray`, "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 26 });
const clear = (i) => raw[i] < 24;
// 1. flood the outside from the border
const outside = new Uint8Array(N * N);
const stack = [];
for (let x = 0; x < N; x++) { stack.push(x, (N - 1) * N + x); }
for (let y = 0; y < N; y++) { stack.push(y * N, y * N + N - 1); }
while (stack.length) {
  const i = stack.pop();
  if (outside[i] || !clear(i)) continue;
  outside[i] = 1;
  const x = i % N, y = (i / N) | 0;
  if (x > 0) stack.push(i - 1); if (x < N - 1) stack.push(i + 1);
  if (y > 0) stack.push(i - N); if (y < N - 1) stack.push(i + N);
}
// 2. enclosed clear regions, labelled; keep the largest per half
const label = new Int32Array(N * N);
const sizes = [0];
for (let i = 0; i < N * N; i++) {
  if (label[i] || outside[i] || !clear(i)) continue;
  const id = sizes.length; let n = 0; stack.push(i);
  while (stack.length) {
    const j = stack.pop();
    if (label[j] || outside[j] || !clear(j)) continue;
    label[j] = id; n++;
    const x = j % N, y = (j / N) | 0;
    if (x > 0) stack.push(j - 1); if (x < N - 1) stack.push(j + 1);
    if (y > 0) stack.push(j - N); if (y < N - 1) stack.push(j + N);
  }
  sizes.push(n);
}
let _groups;
function groups() {
  if (_groups) return _groups;
  const minSize = 2000, cx = new Float64Array(sizes.length);
  for (let i = 0; i < N * N; i++) if (label[i]) cx[label[i]] += i % N;
  const big = [];
  for (let id = 1; id < sizes.length; id++) if (sizes[id] > minSize) big.push({ id, n: sizes[id], x: cx[id] / sizes[id] });
  big.sort((a, b) => b.n - a.n);
  const two = big.slice(0, 2).sort((a, b) => a.x - b.x);
  const assign = new Map();
  for (const b of big) assign.set(b.id, Math.abs(b.x - two[0].x) <= Math.abs(b.x - two[1].x) ? two[0].id : two[1].id);
  _groups = Object.assign(two, { assign });
  return _groups;
}
const lensOf = (side) => {
  // all enclosed regions whose pixels lie in this half and that are big (the arms split a lens in two)
  // Big enclosed regions, grouped into two lenses: the two largest are the seeds (sorted by x),
  // every other big region joins the seed whose centroid is nearest (the arms split a lens).
  const keep = new Set();
  const seeds = groups();
  const mine = seeds[side === "l" ? 0 : 1];
  for (const [id, g] of seeds.assign) if (g === mine.id) keep.add(id);
  const m = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    let lo = -1, hi = -1;
    for (let x = 0; x < N; x++) {
      if (keep.has(label[y * N + x])) { if (lo < 0) lo = x; hi = x; }
    }
    if (lo >= 0) for (let x = lo; x <= hi; x++) m[y * N + x] = 255;
  }
  // The rim is convex: the lens opening is the convex hull of what shows through it (so the
  // folded temple tip seen through the glass lies inside the opening, under the display).
  const pts = [];
  for (let y = 0; y < N; y++) { let lo = -1, hi = -1; for (let x = 0; x < N; x++) if (m[y * N + x]) { if (lo < 0) lo = x; hi = x; } if (lo >= 0) pts.push([lo, y], [hi, y]); }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of pts.slice().reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  for (let y = 0; y < N; y++) {
    const xs = [];
    for (let i = 0; i < hull.length; i++) {
      const [x1, y1] = hull[i], [x2, y2] = hull[(i + 1) % hull.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
    }
    if (xs.length >= 2) { const a = Math.ceil(Math.min(...xs)), b = Math.floor(Math.max(...xs)); for (let x = a; x <= b; x++) m[y * N + x] = 255; }
  }
  // erode
  let cur = m;
  for (let k = 0; k < INSET; k++) {
    const nx = new Uint8Array(N * N);
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      const i = y * N + x;
      nx[i] = cur[i] && cur[i - 1] && cur[i + 1] && cur[i - N] && cur[i + N] ? 255 : 0;
    }
    cur = nx;
  }
  let x0 = N, y0 = N, x1 = 0, y1 = 0;
  for (let i = 0; i < N * N; i++) if (cur[i]) { const x = i % N, y = (i / N) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { mask: cur, box: { x: x0 * 2, y: y0 * 2, w: (x1 - x0 + 1) * 2, h: (y1 - y0 + 1) * 2 } };
};
const out = {};
for (const side of ["l", "r"]) {
  const { mask, box } = lensOf(side);
  const pgm = Buffer.concat([Buffer.from(`P5\n${N} ${N}\n255\n`), Buffer.from(mask)]);
  const file = join(ROOT, `public/brand/even/g2-${VIEW}-lens-${side}.png`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "pgm_pipe", "-i", "-", file], { input: pgm });
  out[side] = box;
  console.log(side, box);
}
writeFileSync(join(ROOT, VIEW === "tq" ? "data/lens-tq.json" : "data/lens.json"), JSON.stringify({ source: `public/brand/even/${SRCNAME} (2500x2500)`, insetPx: INSET * 2, ...out }, null, 1));
