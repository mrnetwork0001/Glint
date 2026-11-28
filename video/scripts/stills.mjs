// Half-scale check stills, bundled once:
//   COMP=Glint node scripts/stills.mjs 140 420 960     -> out/stills/<COMP>/f<frame>.png
//   COMP=Glint node scripts/stills.mjs scenes          -> one still per scene (2/3 through it, after its type lands)
//   SHEET=1 ...                                         -> also tiles them into out/stills/<COMP>-contact.png
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const COMP = process.env.COMP || "Glint";
const T = JSON.parse(readFileSync(join(ROOT, "src/timing.json"), "utf8"));
let frames = process.argv.slice(2);
if (frames[0] === "scenes") frames = T.scenes.map((s) => s.from + Math.round(s.durationInFrames * 0.7));
frames = frames.map(Number);
const dir = join(ROOT, "out/stills", COMP);
mkdirSync(dir, { recursive: true });
const serveUrl = await bundle({ entryPoint: join(ROOT, "src/index.ts"), publicDir: join(ROOT, "public") });
const composition = await selectComposition({ serveUrl, id: COMP });
const outs = [];
for (const frame of frames) {
  if (frame >= composition.durationInFrames) continue;
  const output = join(dir, `f${frame}.png`);
  try {
    await renderStill({ composition, serveUrl, frame, output, scale: 0.5 });
    outs.push(output);
    console.log(output);
  } catch (e) { console.log(`f${frame}: FAILED ${String(e.message).split("\n")[0]}`); }
}
if (process.env.SHEET && outs.length) {
  const cols = outs.length <= 4 ? 2 : 3;
  const n = Math.ceil(outs.length / cols) * cols;
  const inputs = [];
  for (let i = 0; i < n; i++) inputs.push("-i", outs[Math.min(i, outs.length - 1)]);
  const layout = Array.from({ length: n }, (_, i) => `${(i % cols) * 960}_${Math.floor(i / cols) * 540}`).join("|");
  const sheet = join(ROOT, "out/stills", `${COMP}-contact.png`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...inputs, "-filter_complex", `xstack=inputs=${n}:layout=${layout}`, sheet]);
  console.log(sheet);
}
