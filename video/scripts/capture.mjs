// Records the running local Glint build in headless Chrome for the film.
//   ONLY=landing,c_signals node scripts/capture.mjs
// The console (http://127.0.0.1:5173) is recorded with the paired session: the token is read at
// runtime from GLINT_TOKEN_FILE and put into localStorage (glint.sessionToken). It is never
// printed, written to disk or shown on screen.
// Output: .cache/frames/<clip>/ (JPEG screencast + frames.json), .cache/marks.json, .cache/meta.json,
// and stills in public/stills/. Then scripts/encode.mjs.
//
// Writes, kept to the allowed minimum and listed in README.md:
//   c_ask    one read-only question ("How is my ETH?") to Ask Glint (0G Compute).
//   c_alert  one price alert (ETH 1700) set from the typed command box, then cancelled.
// No order, close, paper trade, payment link or Telegram message is ever sent from this script.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const BASE = process.env.BASE || "http://127.0.0.1:5173";
const ROOT = resolve(new URL("..", import.meta.url).pathname);
const FRAMES = join(ROOT, ".cache/frames");
const STILLS = join(ROOT, "public/stills");
const SCALE = 2;
const VIEW = { w: 1600, h: 900 };
const TX = "0x1b5736c5bb1610c81cd0042f2be0c90104004eab56192f9abf1fe2187a19eab2";
const ONLY = process.env.ONLY?.split(",");
if (!ONLY) { console.error("Set ONLY=<clip,...>: landing, c_signals, c_receipts, c_ask, c_alert, c_wallet, explorer"); process.exit(1); }
mkdirSync(FRAMES, { recursive: true });
mkdirSync(STILLS, { recursive: true });

const t0 = Date.now();
const log = (...a) => console.log(`+${((Date.now() - t0) / 1000).toFixed(0)}s`, ...a);
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});
const marks = readJson(join(ROOT, ".cache/marks.json"));
const meta = readJson(join(ROOT, ".cache/meta.json"));
const mark = (k) => { marks[k] = Date.now() / 1000; log("mark", k); };
const save = () => {
  writeFileSync(join(ROOT, ".cache/marks.json"), JSON.stringify(marks, null, 1));
  writeFileSync(join(ROOT, ".cache/meta.json"), JSON.stringify(meta, null, 1));
};

// A visible pointer (headless Chrome draws none), a click ring and an eased scroll helper.
const OVERLAY = `(() => {
  window.__ease = (el, prop, to, ms) => new Promise((done) => {
    const from = el[prop]; const start = performance.now();
    const f = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = (now) => { const p = Math.min(1, (now - start) / ms); el[prop] = from + (to - from) * f(p); if (p < 1) requestAnimationFrame(step); else done(el[prop]); };
    requestAnimationFrame(step);
  });
  if (document.getElementById('__cur')) return;
  const s = document.createElement('style');
  s.textContent = 'html{scroll-behavior:auto!important}#__cur{position:fixed;left:-40px;top:-40px;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(241,236,225,.95);box-shadow:0 0 0 2px rgba(242,106,46,.8),0 4px 14px rgba(0,0,0,.5);z-index:2147483647;pointer-events:none;opacity:0;transition:opacity .3s ease,transform .12s ease-out,left .8s cubic-bezier(.22,1,.36,1),top .8s cubic-bezier(.22,1,.36,1)}#__cur.down{transform:scale(.7)}.__ring{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2px solid rgba(242,106,46,.9);z-index:2147483646;pointer-events:none;animation:__r .6s ease-out forwards}@keyframes __r{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}';
  document.head.appendChild(s);
  const c = document.createElement('div'); c.id = '__cur'; document.body.appendChild(c);
})()`;

let b;
const js = (e) => b.js(e);
async function glide(x, y, settle = 900) {
  await js(`(() => { const k = document.getElementById('__cur'); if (k) { k.style.opacity = '1'; k.style.left = '${x}px'; k.style.top = '${y}px'; } })()`);
  await sleep(820);
  await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await sleep(Math.max(0, settle - 820));
}
async function cursorHide() { await js(`(() => { const k = document.getElementById('__cur'); if (k) k.style.opacity = '0'; })()`); }
async function clickAt(x, y) {
  await js(`(() => { const k = document.getElementById('__cur'); k?.classList.add('down'); const r = document.createElement('div'); r.className = '__ring'; r.style.left = '${x}px'; r.style.top = '${y}px'; document.body.appendChild(r); setTimeout(() => { k?.classList.remove('down'); r.remove(); }, 650); })()`);
  await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await sleep(90);
  await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}
const centerOf = (finder) => js(`(() => { const e = ${finder}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
const rectOf = async (finder) => { const r = await b.rectOf(finder); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; };
const docY = (finder) => js(`(() => { const e = ${finder}; return e ? Math.round(e.getBoundingClientRect().top + scrollY) : null; })()`);
const scroller = `(document.querySelector('main') && getComputedStyle(document.querySelector('main')).overflowY.match(/auto|scroll/) ? document.querySelector('main') : document.scrollingElement)`;
const scrollTo = (y, ms) => js(`window.__ease(${scroller}, 'scrollTop', ${y}, ${ms})`);
const scrollIntoCenter = (finder, ms = 1800, off = 0) => js(`(() => { const e = ${finder}; if (!e) return null; const sc = ${scroller}; const r = e.getBoundingClientRect(); const to = sc.scrollTop + r.top - (innerHeight - r.height) / 2 + ${off}; return window.__ease(sc, 'scrollTop', Math.max(0, to), ${ms}); })()`);
const parkMouse = () => b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: VIEW.w - 4, y: VIEW.h - 4 });
async function press(finder, settle = 700) {
  const p = await centerOf(finder);
  if (!p) throw new Error("press: not found " + finder.slice(0, 90));
  await glide(p.x, p.y, 1000);
  await clickAt(p.x, p.y);
  await sleep(settle);
  return p;
}
const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().replace(/\\s+/g, ' ').startsWith(${JSON.stringify(text)}))`;
const byIncl = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(text)}))`;
async function waitFor(cond, ms = 30000, what = cond) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${cond})`).catch(() => false)) return true; await sleep(400); }
  throw new Error("timed out waiting for " + String(what).slice(0, 120));
}
const display = `(document.querySelector('[data-g2], .g2, .display, .dsp')?.innerText || '')`;

let stopRec = null;
async function rec(name) {
  const dir = join(FRAMES, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  stopRec = await b.screencast(dir);
  if (meta[name]) meta[name].rects = {};
  mark(`${name}:start`);
}
async function endRec(name) {
  if (!stopRec) return;
  mark(`${name}:end`);
  const frames = await stopRec();
  stopRec = null;
  const span = frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
  log(`${name}: ${frames.length} frames over ${span.toFixed(1)}s`);
}
function setMeta(clip, data) {
  const prev = meta[clip] || {};
  meta[clip] = { deviceScale: SCALE, viewport: VIEW, ...prev, ...data, rects: { ...(prev.rects || {}), ...(data.rects || {}) } };
}
async function still(name, finder) { await b.shot(join(STILLS, `${name}.png`), finder); log("still", name); }

async function open(url, settle = 6000) {
  await b.goto(url.startsWith("http") ? url : BASE + url, settle);
  await js(OVERLAY);
  await parkMouse();
}

const CLIPS = {};

/** Landing page hero: the lens lights, light travels to the display, frames write themselves. */
CLIPS.landing = async () => {
  await open("/landing/", 1200);
  await rec("landing");
  await sleep(9000);
  mark("landing.scroll");
  const y = await docY(`document.querySelector('#integrations')`);
  if (y != null) await scrollTo(y - 40, 2600);
  await sleep(3500);
  setMeta("landing", { url: "127.0.0.1:5173/landing/", rects: { hero: await rectOf(`document.querySelector('.hero__fig')`), integrations: await rectOf(`document.querySelector('#integrations')`) } });
  await endRec("landing");
};

/** Signals: the real ETH call's row, then its second-opinion factor table. */
CLIPS.c_signals = async () => {
  await open("/#/signals", 6000);
  // The newest card (the SOL call on the display, the same card the glasses clips act on).
  const row = `[...document.querySelectorAll('details.disclosure')].map((d) => d.parentElement)[0]`;
  await waitFor(row);
  await rec("c_signals");
  await sleep(1500);
  mark("c_signals.scroll");
  await scrollIntoCenter(`(${row})`, 2400, 60);
  await sleep(900);
  const summary = `(${row}).querySelector('summary')`;
  setMeta("c_signals", { url: "127.0.0.1:5173/#/signals", rects: { row: await rectOf(`(${row})`) } });
  mark("c_signals.open");
  await press(summary, 600);
  await sleep(700);
  await scrollIntoCenter(`(${row})`, 1200, 40);
  await cursorHide();
  setMeta("c_signals", { rects: { factors: await rectOf(`(${row}).querySelector('details')`), rowOpen: await rectOf(`(${row})`) } });
  await sleep(4500);
  await endRec("c_signals");
  await still("signals_eth", `(${row})`);
};

/** Receipts: the FILLED Hyperliquid testnet order and the threaded reply. */
CLIPS.c_receipts = async () => {
  await open("/#/receipts", 6000);
  const filled = `[...document.querySelectorAll('span.tag')].find((e) => /^filled$/i.test(e.textContent.trim()))?.closest('tr, li, article, section')`;
  await waitFor(filled);
  await rec("c_receipts");
  setMeta("c_receipts", { url: "127.0.0.1:5173/#/receipts", rects: { filled: await rectOf(`(${filled})`), table: await rectOf(`(${filled}).closest('table')`) } });
  await sleep(1200);
  mark("c_receipts.hover");
  const p = await centerOf(`(${filled}).querySelector('a') || (${filled})`);
  await glide(p.x, p.y, 1200);
  await sleep(4000);
  await cursorHide();
  await endRec("c_receipts");
  await still("receipts", `(${filled}).closest('table')`);
};

/** Ask Glint: one read-only question, answered by the model on 0G Compute. */
CLIPS.c_ask = async () => {
  await open("/#/ask", 6000);
  const btn = `[...document.querySelectorAll('.view button, section button')].find((e) => e.offsetParent && e.textContent.trim() === 'How is my ETH?')`;
  await waitFor(btn);
  const before = await js(display);
  await rec("c_ask");
  await sleep(1200);
  mark("c_ask.click");
  await press(btn, 300);
  await cursorHide();
  await waitFor(`${display} !== ${JSON.stringify(before)} && /ASK \\|/.test(${display})`, 30000, "answer");
  mark("c_ask.answer");
  setMeta("c_ask", { url: "127.0.0.1:5173/#/ask", rects: { page: await rectOf(`document.querySelector('main')`) } });
  await sleep(5000);
  await endRec("c_ask");
  console.log("answer on display:\n" + (await js(display)));
  await still("ask_page");
};

/** A price alert from the typed command box, then cancelled in Price alerts (off camera). */
CLIPS.c_alert = async () => {
  await open("/#/price-alerts", 6000);
  const box = `[...document.querySelectorAll('input.input')].find((e) => e.offsetParent && /long eth/i.test(e.placeholder))`;
  const send = `(${box}).closest('form')?.querySelector('button') || [...document.querySelectorAll('button.btn')].find((e) => e.offsetParent && e.textContent.trim() === 'Send')`;
  await waitFor(box);
  await rec("c_alert");
  setMeta("c_alert", { url: "127.0.0.1:5173/#/price-alerts", rects: { box: await rectOf(`(${box})`), display: await rectOf(`document.querySelector('.g2')`) } });
  await sleep(1000);
  mark("c_alert.type");
  await press(box, 300);
  for (const ch of "tell me when ETH hits 1700") { await b.send("Input.insertText", { text: ch }); await sleep(55 + Math.random() * 30); }
  await sleep(500);
  mark("c_alert.send");
  await press(send, 300);
  await cursorHide();
  await waitFor(`/PRICE ALERT/.test(${display})`, 20000, "alert frame");
  mark("c_alert.set");
  await sleep(4500);
  await endRec("c_alert");
  console.log("display:\n" + (await js(display)));
  await still("alerts_page");
  // Clean up: cancel the alert we just set.
  await b.goto(BASE + "/#/price-alerts", 4000);
  const n = await js(`(() => { const bs = [...document.querySelectorAll('[data-cancel-alert]')]; bs.forEach((x) => x.click()); return bs.length; })()`);
  await sleep(2000);
  const left = await (await fetch("http://127.0.0.1:8787/api/health")).json();
  log(`cancelled ${n} alert(s); active now: ${left.priceAlerts?.active}`);
};

/** Wallet: testnet account, the open ETH position and its meter, Trust Wallet on four chains. */
CLIPS.c_wallet = async () => {
  await open("/#/wallet", 7000);
  await rec("c_wallet");
  setMeta("c_wallet", { url: "127.0.0.1:5173/#/wallet", rects: { top: await rectOf(`document.querySelector('main')`) } });
  await sleep(2500);
  mark("c_wallet.scroll");
  const trust = byIncl("h2, h3, p, div", "TRUST WALLET, READ FROM EACH CHAIN") ;
  await scrollIntoCenter(`(${byIncl("table", "Arbitrum")})`, 2600);
  await sleep(3500);
  setMeta("c_wallet", { rects: { trust: await rectOf(`(${byIncl("table", "Arbitrum")})`) } });
  await endRec("c_wallet");
  void trust;
};

/** The explorer page of the testnet account, which lists the real order's tx. (The tx page itself
 * answered "invalid block height" from the explorer backend on 2026-11-28; ONLY=explorer_tx retries it.) */
CLIPS.explorer = async () => {
  await open(`https://app.hyperliquid-testnet.xyz/explorer/address/0xcd0a2370f2dc12c1802707b7d9ab3fec891e3c02`, 20000);
  await waitFor(`document.body.innerText.includes('0x1b5736')`, 30000, "tx in list");
  await rec("explorer");
  setMeta("explorer", { url: `app.hyperliquid-testnet.xyz/explorer/tx/${TX.slice(0, 10)}…`, rects: { main: await rectOf(`document.querySelector('main') || document.body`) } });
  await sleep(6000);
  await endRec("explorer");
  console.log((await js("document.body.innerText")).slice(0, 1500));
  await still("explorer");
};
CLIPS.explorer_tx = async () => {
  await open(`https://app.hyperliquid-testnet.xyz/explorer/tx/${TX}`, 15000);
  await waitFor(`document.body.innerText.includes('791404745')`, 40000, "tx details");
  await rec("explorer_tx");
  setMeta("explorer_tx", { url: `app.hyperliquid-testnet.xyz/explorer/tx/${TX.slice(0, 10)}…` });
  await sleep(6000);
  await endRec("explorer_tx");
  await still("explorer_tx");
};

b = await launch({ width: VIEW.w, height: VIEW.h, extraArgs: [`--force-device-scale-factor=${SCALE}`] });
await b.send("Emulation.setDeviceMetricsOverride", { width: VIEW.w, height: VIEW.h, deviceScaleFactor: SCALE, mobile: false });
if (process.env.GLINT_TOKEN_FILE) {
  await b.goto(BASE + "/video/scripts/blank.html", 1200);
  await js(`localStorage.setItem('glint.sessionToken', ${JSON.stringify(readFileSync(process.env.GLINT_TOKEN_FILE, "utf8").trim())}); 1`);
}
try {
  for (const c of ONLY) {
    if (!CLIPS[c]) throw new Error("unknown clip " + c);
    log("clip", c);
    try { await CLIPS[c](); } catch (e) { log(`${c} FAILED: ${e.message}`); if (stopRec) await endRec(c); }
    save();
  }
} finally {
  save();
  console.log(b.consoleLines.slice(0, 12).join("\n"));
  b.close();
}
