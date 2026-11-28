// The film's live take: the official Even Hub simulator running Glint against the LIVE server,
// recorded window by window (the simulator's "Browser" phone page and its "Glasses Display"),
// while a new Telegram call arrives and is acted on with real ring/temple input.
//   TOKEN_FILE=<file> ACTION=order|paper|reply node scripts/simtake.mjs
// 1. Launches the simulator on https://glint.mrnetwork.tech/sim-session.html#<token> (the paired
//    session from scripts/connect.mjs; the helper page stores it and opens /app).
// 2. Records both windows with `screencapture -l <window id>` (only those windows, never the screen).
// 3. Waits for a NEW live Telegram card, then: tap (drafts), pick the draft for ACTION, tap (safety
//    check), tap (send, 3 s undo runs out), hold on the result.
//   ACTION=order  draft 1: a Hyperliquid TESTNET order ($ size by the caller's record) + threaded reply
//   ACTION=paper  draft 2: a Polymarket PAPER trade + threaded reply
//   ACTION=reply  draft 3: a Telegram reply only
// Output: .cache/frames/s_browser/, .cache/frames/s_glasses/ (JPEG + frames.json), marks in
// .cache/marks.json, then scripts/encode.mjs.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const BASE = "https://glint.mrnetwork.tech";
const PORT = +(process.env.PORT || 9873);
const SIM = `http://127.0.0.1:${PORT}`;
const ACTION = process.env.ACTION || "paper";
const DRAFT = { order: 0, paper: 1, reply: 2 }[ACTION];
if (DRAFT === undefined) { console.error("ACTION must be order, paper or reply"); process.exit(1); }
const WINID = process.env.WINID_BIN;
const REHEARSE = process.env.REHEARSE === "1"; // unpaired dry run: the gate blocks, nothing is sent
const token = REHEARSE ? "" : readFileSync(process.env.TOKEN_FILE, "utf8").trim();
if (!REHEARSE && !/^[0-9a-f]{64}$/.test(token)) { console.error("no session token in TOKEN_FILE"); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
const marksFile = join(ROOT, ".cache/marks.json");
const marks = existsSync(marksFile) ? JSON.parse(readFileSync(marksFile, "utf8")) : {};
const mark = (k) => { marks[k] = Date.now() / 1000; writeFileSync(marksFile, JSON.stringify(marks, null, 1)); log("mark", k); };
const api = async (path, init = {}) => (await fetch(BASE + path, { ...init, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) } })).json();
const input = async (action) => { const r = await fetch(SIM + "/api/input", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) }); log("input", action, r.status); };

// The session must be valid before anything is recorded.
const h = await api("/api/health");
if (!REHEARSE && !h.sessionValid) { console.error("session not valid on the server"); process.exit(1); }
const before = await api("/api/signals");
const seen = new Set(before.signals.map((s) => s.signalId));
const execBefore = (await api("/api/executions")).executions.length;
log(`paired session valid; ${seen.size} cards on the server, ${execBefore} executions`);

// 1. The simulator, on the live app with the paired session.
const sim = spawn("npx", ["evenhub-simulator", "--automation-port", String(PORT), REHEARSE ? `${BASE}/app` : `${BASE}/sim-session.html#${token}`], { cwd: join(ROOT, ".."), stdio: "ignore", detached: true });
sim.unref();
for (let i = 0; i < 60; i++) { await sleep(1000); try { if ((await (await fetch(SIM + "/api/ping")).text()) === "pong") break; } catch {} }
await sleep(9000); // the app loads, pairs from storage and draws its first frame
const wins = execFileSync(WINID, ["evenhub"]).toString().trim().split("\n").map((l) => l.split(" "));
const idOf = (title) => wins.find((w) => w.slice(4).join(" ") === title)?.[0];
const ids = { s_browser: idOf("Browser"), s_glasses: idOf("Glasses Display") };
if (!ids.s_browser || !ids.s_glasses) { console.error("simulator windows not found", wins); process.exit(1); }
log("windows", JSON.stringify(ids));

// 2. Window recorder: both windows, about 7 frames a second each, with wall-clock timestamps.
const frames = { s_browser: [], s_glasses: [] };
for (const k of Object.keys(frames)) { rmSync(join(ROOT, ".cache/frames", k), { recursive: true, force: true }); mkdirSync(join(ROOT, ".cache/frames", k), { recursive: true }); }
let recording = true;
const recorder = (async () => {
  while (recording) {
    for (const k of Object.keys(frames)) {
      const file = join(ROOT, ".cache/frames", k, `f${String(frames[k].length).padStart(5, "0")}.jpg`);
      try { execFileSync("screencapture", ["-x", "-o", "-l", ids[k], "-t", "jpg", file]); frames[k].push({ file, t: Date.now() / 1000 }); } catch {}
    }
    await sleep(20);
  }
})();
mark("live:start");
log("READY: post the call in the Telegram group now");

// 3. Wait for a new live Telegram card (up to 10 minutes).
let card = null;
const end = Date.now() + 10 * 60_000;
if (REHEARSE) card = before.signals[0];
while (!card && Date.now() < end) {
  await sleep(700);
  try { card = (await api("/api/signals")).signals.find((s) => !seen.has(s.signalId) && s.source === "LIVE_TELEGRAM"); } catch {}
}
if (!card) { log("no new call arrived; stopping"); }
else {
  mark("live.card");
  log(`new card ${card.signalId}: "${card.signal.rawText.slice(0, 60)}" | drafts: ${card.smartDrafts.map((d) => d.actionType).join(", ")}`);
  await sleep(4500); // the wearer reads the card
  await input("click"); mark("live.drafts"); await sleep(2600);
  for (let i = 0; i < DRAFT; i++) { await input("down"); await sleep(900); }
  await sleep(600);
  await input("click"); mark("live.gate"); await sleep(4200); // the server's safety check
  if (REHEARSE) { await input("double_click"); await sleep(2500); recording = false; }
  else { await input("click"); mark("live.send"); } // the 3 s undo starts
  if (!REHEARSE) await sleep(9000); // undo runs out, the server executes, the result frame shows
  mark("live.result");
  const ex = await api("/api/executions");
  const e = ex.executions[0];
  log(`executions now ${ex.executions.length}; newest: ${e ? `${e.status} ${e.venue ?? ""} ${e.actionType ?? ""}` : "none"}`);
  await sleep(5000);
}
recording = false;
await recorder;
mark("live:end");
for (const k of Object.keys(frames)) {
  frames[k].push({ file: frames[k][frames[k].length - 1].file, t: Date.now() / 1000 });
  writeFileSync(join(ROOT, ".cache/frames", k, "frames.json"), JSON.stringify(frames[k]));
  log(`${k}: ${frames[k].length} frames`);
}
try { process.kill(-sim.pid); } catch {}
try { execFileSync("pkill", ["-f", `automation-port ${PORT}`], { stdio: "ignore" }); } catch {}
log("done");
