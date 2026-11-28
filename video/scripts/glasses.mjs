// Records the glasses display from the official Even Hub simulator (automation API) as image
// sequences: GET /api/screenshot/glasses (576x288 PNG) sampled about 12 times a second while the
// script sends ring inputs through POST /api/input.
//   SIM=http://127.0.0.1:9899 ONLY=g_eth,g_act node scripts/glasses.mjs
// Output: .cache/frames/<clip>/ (PNG + frames.json) and .cache/marks.json, then scripts/encode.mjs.
//
// Writes: none intended. g_act cancels at the safety gate (double tap: nothing is sent).
// g_undo starts the 3 s undo on a Telegram REPLY draft (never an order) and cancels it after
// about 1.3 s; if the cancel were ever missed, the one write would be that draft's harmless reply.
// Never double tap on the feed: it opens the glasses' exit dialog.
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const SIM = process.env.SIM || "http://127.0.0.1:9899";
const ONLY = process.env.ONLY?.split(",");
if (!ONLY) { console.error("Set ONLY=<clip,...>: g_eth, g_act, g_undo, g_wallet, g_idle"); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const marksFile = join(ROOT, ".cache/marks.json");
const marks = existsSync(marksFile) ? JSON.parse(readFileSync(marksFile, "utf8")) : {};
const mark = (k) => { marks[k] = Date.now() / 1000; console.log("mark", k); };
const input = async (action) => {
  const r = await fetch(SIM + "/api/input", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
  if (!r.ok) throw new Error(`input ${action}: ${r.status}`);
};
const shot = async () => Buffer.from(await (await fetch(SIM + "/api/screenshot/glasses")).arrayBuffer());

async function record(name, body) {
  const dir = join(ROOT, ".cache/frames", name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const frames = [];
  let on = true;
  const loop = (async () => {
    while (on) {
      const t = Date.now() / 1000;
      const buf = await shot();
      const file = join(dir, `f${String(frames.length).padStart(5, "0")}.png`);
      writeFileSync(file, buf);
      frames.push({ file, t });
      await sleep(80);
    }
  })();
  mark(`${name}:start`);
  await body();
  mark(`${name}:end`);
  on = false;
  await loop;
  frames.push({ file: frames.at(-1).file, t: Date.now() / 1000 });
  writeFileSync(join(dir, "frames.json"), JSON.stringify(frames));
  writeFileSync(marksFile, JSON.stringify(marks, null, 1));
  console.log(`${name}: ${frames.length} frames`);
}

const CLIPS = {
  // The real call that became the testnet order: card 12/12, one swipe up from the newest.
  g_eth: () => record("g_eth", async () => {
    await sleep(1200);
    mark("g_eth.swipe"); await input("up");
    await sleep(7000);
  }),
  // Drafts and the safety gate on an untraded call (SOL, flat), then cancel at the gate.
  g_act: () => record("g_act", async () => {
    await sleep(1000);
    mark("g_act.tap"); await input("click");
    await sleep(2800);
    mark("g_act.gate"); await input("click");
    await sleep(4200);
    mark("g_act.cancel"); await input("double_click");
    await sleep(1500);
  }),
  // The 3 s undo on a reply draft: start it, then undo it. Nothing is sent.
  g_undo: () => record("g_undo", async () => {
    await sleep(800);
    await input("click"); await sleep(1400);
    await input("down"); await sleep(700);
    await input("down"); await sleep(1000);
    mark("g_undo.gate"); await input("click");
    await sleep(2200);
    mark("g_undo.send"); await input("click");
    await sleep(1300);
    mark("g_undo.undo"); await input("double_click");
    await sleep(3000);
  }),
  // Menu -> Wallet: the testnet position, its liquidation meter and Trust Wallet.
  g_wallet: () => record("g_wallet", async () => {
    await sleep(800);
    mark("g_wallet.menu"); await input("context_menu");
    await sleep(1400);
    await input("down"); await sleep(900);
    mark("g_wallet.open"); await input("click");
    await sleep(6000);
    await input("click"); await sleep(1200);
  }),
  g_idle: () => record("g_idle", async () => { await sleep(5000); }),
};

// Start from the newest card (1/12) so the swipes land where the script expects.
for (const c of ONLY) {
  if (!CLIPS[c]) throw new Error("unknown clip " + c);
  await CLIPS[c]();
  await sleep(800);
}
