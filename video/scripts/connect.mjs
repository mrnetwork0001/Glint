// Records "connect your account" on the LIVE site for the film, in one take of headless Chrome:
// the landing page, "Launch app", the Pairing view, the six-digit code typed in, the paired status.
//   node scripts/connect.mjs <code>        (the code the Glint bot just sent to /pair; valid 120 s)
//   DRY=1 node scripts/connect.mjs 000-000  (rehearsal: types the code but never presses Pair)
// Output: .cache/frames/c_connect/ (JPEG screencast + frames.json), marks in .cache/marks.json,
// then scripts/encode.mjs. After a real pairing the session token is written to TOKEN_OUT
// (mode 600) for the simulator take; it is never printed or shown on screen.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const BASE = process.env.BASE || "https://glint.mrnetwork.tech";
const ROOT = resolve(new URL("..", import.meta.url).pathname);
const FRAMES = join(ROOT, ".cache/frames");
const CLIP = "c_connect";
const SCALE = 2;
const VIEW = { w: 1600, h: 900 };
const DRY = process.env.DRY === "1";
const TOKEN_OUT = process.env.TOKEN_OUT;
const code = process.argv[2];
if (!/^\d{3}-?\d{3}$/.test(code ?? "")) { console.error("usage: node scripts/connect.mjs <NNN-NNN>"); process.exit(1); }
const pretty = code.includes("-") ? code : `${code.slice(0, 3)}-${code.slice(3)}`;

const t0 = Date.now();
const log = (...a) => console.log(`+${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
const marksFile = join(ROOT, ".cache/marks.json");
const marks = existsSync(marksFile) ? JSON.parse(readFileSync(marksFile, "utf8")) : {};
const mark = (k) => { marks[k] = Date.now() / 1000; log("mark", k); };

const OVERLAY = `(() => {
  if (document.getElementById('__cur')) return;
  const s = document.createElement('style');
  s.textContent = '#__cur{position:fixed;left:-40px;top:-40px;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(241,236,225,.95);box-shadow:0 0 0 2px rgba(242,106,46,.8),0 4px 14px rgba(0,0,0,.5);z-index:2147483647;pointer-events:none;opacity:0;transition:opacity .3s ease,transform .12s ease-out,left .8s cubic-bezier(.22,1,.36,1),top .8s cubic-bezier(.22,1,.36,1)}#__cur.down{transform:scale(.7)}.__ring{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2px solid rgba(242,106,46,.9);z-index:2147483646;pointer-events:none;animation:__r .6s ease-out forwards}@keyframes __r{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}';
  document.head.appendChild(s);
  const c = document.createElement('div'); c.id = '__cur'; document.body.appendChild(c);
})()`;

const b = await launch({ width: VIEW.w, height: VIEW.h, extraArgs: [`--force-device-scale-factor=${SCALE}`] });
await b.send("Emulation.setDeviceMetricsOverride", { width: VIEW.w, height: VIEW.h, deviceScaleFactor: SCALE, mobile: false });
const js = (e) => b.js(e);
const centerOf = (finder) => js(`(() => { const e = ${finder}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
async function glide(x, y) {
  await js(`(() => { const k = document.getElementById('__cur'); if (k) { k.style.opacity = '1'; k.style.left = '${x}px'; k.style.top = '${y}px'; } })()`);
  await sleep(850);
  await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
}
async function clickAt(x, y) {
  await js(`(() => { const k = document.getElementById('__cur'); k?.classList.add('down'); const r = document.createElement('div'); r.className = '__ring'; r.style.left = '${x}px'; r.style.top = '${y}px'; document.body.appendChild(r); setTimeout(() => { r.remove(); k?.classList.remove('down'); }, 600); })()`);
  await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await sleep(90);
  await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}
async function press(finder, settle = 700) {
  const p = await centerOf(finder);
  if (!p) throw new Error("not found: " + finder.slice(0, 100));
  await glide(p.x, p.y);
  await clickAt(p.x, p.y);
  await sleep(settle);
}
async function waitFor(cond, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${cond})`).catch(() => false)) return; await sleep(250); }
  throw new Error("timed out: " + what);
}
const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`;
const linkByText = (text) => `[...document.querySelectorAll('a,button')].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)}) && e.getBoundingClientRect().width > 0)`;

// A clean browser: no session left from an earlier run.
await b.goto(BASE + "/", 300);
await js(`localStorage.clear(); sessionStorage.clear()`);

const dir = join(FRAMES, CLIP);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const stop = await b.screencast(dir);
mark(`${CLIP}:start`);

// 1. The landing page, as a judge would arrive.
await b.goto(BASE + "/", 3800);
await js(OVERLAY);
mark("connect.landing");
await sleep(1500);
// 2. Launch app (the hero button).
await press(linkByText("Launch app"), 300);
await waitFor(visible("#pair-input") + " || document.title.includes('console')", 15000, "console");
await sleep(400);
await js(OVERLAY);
mark("connect.app");
await sleep(2600);
// 3. The Pairing view.
await b.js(`location.hash = '#/pairing'`);
await waitFor(visible("#pair-input"), 8000, "pairing view");
await js(OVERLAY);
mark("connect.pairing");
await sleep(1400);
// 4. The code, typed digit by digit.
await press("document.querySelector('#pair-input')", 250);
mark("connect.typing");
for (const ch of pretty) {
  await b.send("Input.insertText", { text: ch });
  await sleep(ch === "-" ? 120 : 210);
}
mark("connect.typed");
await sleep(900);
if (DRY) {
  log("DRY run: not pressing Pair");
  await js(`document.querySelector('#pair-input').value = ''`);
} else {
  // 5. Pair, then the paired status.
  await press("document.querySelector('#btn-pair')", 200);
  await waitFor(`(document.querySelector('#pair-status')?.innerText || '').includes('Paired with')`, 15000, "paired status");
  mark("connect.paired");
  await sleep(3200);
  // 6. The overview, now paired.
  await b.js(`location.hash = '#/overview'`);
  await sleep(600);
  mark("connect.overview");
  await sleep(3000);
}
mark(`${CLIP}:end`);
const frames = await stop();
log(`${CLIP}: ${frames.length} frames over ${(frames[frames.length - 1].t - frames[0].t).toFixed(1)}s`);
writeFileSync(marksFile, JSON.stringify(marks, null, 1));

if (!DRY && TOKEN_OUT) {
  const t = await js(`localStorage.getItem('glint.sessionToken') || ''`);
  writeFileSync(TOKEN_OUT, t, { mode: 0o600 });
  log(t ? "session token saved for the simulator take" : "NO session token found");
}
const status = await js(`(document.querySelector('#pair-status')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 80)`);
log("pair status:", DRY ? "(dry run)" : status.replace(/Code \d{3}-\d{3}/, "Code ***"));
b.close();
