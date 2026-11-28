// Sound effects via ElevenLabs /v1/sound-generation. Skips files that already exist.
//   node scripts/sfx.mjs                 all missing
//   ONLY=stamp,impact node scripts/sfx.mjs   force regenerate some
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, post, retry } from "./env.mjs";

const SFX = {
  notify: ["A single soft modern phone message notification ping, short, clean, close, two quick soft notes", 0.8],
  tick: ["Single crisp quiet clock tick, close, dry, short", 0.5],
  whoosh: ["Soft fast airy whoosh, smooth cinematic transition, no music", 1.0],
  glint: ["A tiny bright crystalline glint shimmer, like light catching a glass lens, delicate, clean, short", 1.2],
  scan: ["Soft electronic scan line sweep, gentle rising digital shimmer, subtle, clean", 1.0],
  click: ["Soft precise UI click, like a ring button press, single, clean, short", 0.5],
  pop: ["Soft subtle UI pop, single, clean, short, understated", 0.5],
  riser: ["Short airy tension riser, rising soft synth swell building to a peak, cinematic, no drums", 3],
  impact: ["Deep clean soft cinematic impact with a warm sub tail, modern, single hit, restrained", 2],
  chime: ["Clean confirmation chime, two soft ascending glassy notes, modern, short tail", 1.5],
  cancel: ["Soft descending two-note UI cancel blip, gentle, clean, short", 0.6],
  stamp: ["Firm soft rubber stamp hit on paper, single, close, dry", 0.6],
  typing: ["Soft quick phone keyboard typing taps, close, dry, a few taps, no music", 1.5],
  countdown: ["Three soft evenly spaced digital countdown beeps one second apart, quiet, clean", 3],
};

const dir = join(ROOT, "public/audio/sfx");
mkdirSync(dir, { recursive: true });
const only = process.env.ONLY ? process.env.ONLY.split(",") : null;

for (const [name, [text, dur]] of Object.entries(SFX)) {
  const f = join(dir, `${name}.mp3`);
  if (only ? !only.includes(name) : existsSync(f)) { console.log(`${name}: skip`); continue; }
  try {
    const buf = await retry(async () => {
      const res = await post("/sound-generation?output_format=mp3_44100_128", { text, duration_seconds: dur, prompt_influence: 0.5 });
      return Buffer.from(await res.arrayBuffer());
    });
    writeFileSync(f, buf);
    console.log(`${name}: ${(buf.length / 1024).toFixed(0)}kb`);
  } catch (e) { console.error(`${name}: FAILED ${e.message}`); }
}
