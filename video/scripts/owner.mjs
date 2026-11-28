// Swaps an owner screen recording into the film: mutes it, trims it, encodes it to 30 fps H.264
// and registers it in src/footage.json as owner_<name>, which the phone frames pick up instead of
// their placeholder card.
//   node scripts/owner.mjs <name> [start seconds] [duration seconds]
//   npm run owner -- tg-call-and-fill 1.5 7
// Input: public/footage/owner/<name>.mov (or .mp4 / .MOV / .MP4). Output: public/footage/owner_<name>.mp4
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const [name, start = "0", dur] = process.argv.slice(2);
const KNOWN = ["tg-call-and-fill", "tg-leaderboard", "tg-alert-dm", "tg-miniapp", "tg-pair", "tg-live"];
if (!name) { console.error(`usage: node scripts/owner.mjs <${KNOWN.join("|")}> [start] [duration]`); process.exit(1); }
const src = ["mov", "MOV", "mp4", "MP4"].map((e) => join(ROOT, "public/footage/owner", `${name}.${e}`)).find(existsSync);
if (!src) { console.error(`no clip at public/footage/owner/${name}.mov`); process.exit(1); }
const file = `footage/owner_${name}.mp4`;
const out = join(ROOT, "public", file);
// Muted (-an), trimmed, portrait kept, 1080 px wide, constant 30 fps.
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", start, ...(dur ? ["-t", dur] : []), "-i", src, "-an",
  "-vf", "fps=30,scale=1080:-2:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-movflags", "+faststart", out]);
const probe = (args) => execFileSync("ffprobe", ["-v", "error", ...args, out]).toString().trim();
const [w, h] = probe(["-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0"]).split(",").map(Number);
const seconds = parseFloat(probe(["-show_entries", "format=duration", "-of", "csv=p=0"]));
const fj = join(ROOT, "src/footage.json");
const lib = JSON.parse(readFileSync(fj, "utf8"));
lib[`owner_${name}`] = { file, width: w, height: h, durationFrames: Math.floor(seconds * 30), marks: {}, owner: true };
writeFileSync(fj, JSON.stringify(lib, null, 1));
console.log(`owner_${name}: ${w}x${h} ${seconds.toFixed(1)} s, muted -> public/${file}`);
if (!KNOWN.includes(name)) console.log(`note: "${name}" is not one of the scenes' clips (${KNOWN.join(", ")})`);
