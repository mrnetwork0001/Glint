/**
 * Glint landing page: renders G2 display frames (576 x 288, 16-level green)
 * into the black glass plates on the page, cycles the hero display through
 * the real HUD flow, and drives the five-step "How it works" panel.
 * No dependencies.
 *
 * Frame text mirrors what src/hud/glint_hud.ts composes for the hdr / main /
 * ftr text containers and the 120 x 36 `spk` sparkline image container.
 */

import { INTRO_MS } from './motion';

type Level = 1 | 2 | 3 | 4;
type Line = string | { t: string; l: Level };

interface FullFrame {
  kind: 'full';
  hdr: string;
  main: Line[];
  ftr: string;
  caption: string;
  duration: number;
}

interface StripFrame {
  kind: 'strip';
  lines: Line[];
}

type Frame = FullFrame | StripFrame;

const UNDO_MS = 3000;

/** ETH mark price history from the default ETH signal (src/domain/default_signals.ts). */
const ETH_SPARK = [1632, 1648, 1645, 1666, 1679, 1676, 1691, 1702.4];

/** The undo countdown as the HUD draws it: the seconds are in the header, the order stays in the body. */
function undoFrame(remainingMs: number): FullFrame {
  const secs = Math.max(0, Math.ceil(remainingMs / 1000));
  return {
    kind: 'full',
    hdr: `SENDING IN ${secs}..`,
    main: [
      'HL TESTNET BUY $250 ETH ~$1706.7 2x ISO',
      { t: 'AUTO TP +3% (~$1753.5) / SL -1.5% (~$1676.9)', l: 3 },
      { t: 'TG: reply to @MacroDesk in the chat', l: 3 },
    ],
    ftr: '2x TAP UNDO (nothing sent yet)',
    caption: 'Three seconds to change your mind. A double tap cancels everything.',
    duration: UNDO_MS + 600,
  };
}

const FLOW_STEPS = ['glance', 'drafts', 'gate', 'undo', 'receipt'] as const;
type FlowStep = (typeof FLOW_STEPS)[number];

/** The five frames of one message, in order. The hero plays them; "How it works" steps through them. */
const FLOW: Record<FlowStep, FullFrame> = {
  glance: {
    kind: 'full',
    hdr: '@MacroDesk | Daos Hub Macro Desk 1/4',
    // Three lines (glanceFrame): the evidence, the message, the price and your position.
    main: [
      'EVIDENCE FOR: caller 7/10, odds agree',
      { t: '"ETH breaking 1,700 on ETF inflow - adding 2x long"', l: 3 },
      { t: 'ETH $1702.4 +4.8% | You: LONG 0.18 +$312', l: 3 },
    ],
    ftr: 'TAP drafts  SWIPE next  HOLD voice',
    caption: 'Three lines: what the evidence says, the message, then the live price and your position.',
    duration: 4600,
  },
  drafts: {
    kind: 'full',
    hdr: 'DRAFTS | @MacroDesk',
    main: [
      '> 1. HL TESTNET: LONG $250 ETH @ $1702 TP/SL + Reply',
      { t: '  2. HL TESTNET: Close 50% ETH (+$156) + Reply', l: 2 },
      { t: '  3. TG REPLY: "Watching ETH @ $1702 key level"', l: 2 },
      { t: 'SIZE $250 = 1x | proven caller 70% (7/10)', l: 3 },
      { t: 'Reply: "Glint: going LONG $250 ETH-PERP on..."', l: 3 },
    ],
    ftr: 'SWIPE pick  TAP safety gate  2x TAP back',
    caption: "Three ready-made actions, the entry within the size limit you set for the sender's record. Swipe to pick one, or hold and say it.",
    duration: 3800,
  },
  gate: {
    kind: 'full',
    hdr: 'CONFIRM | SERVER CHECKED',
    main: [
      'HL TESTNET BUY $250 ETH ~$1706.7 2x ISO',
      { t: 'AUTO TP +3% (~$1753.5) / SL -1.5% (~$1676.9)', l: 3 },
      // The verdict names the caller, so the evidence line under it is the odds (gateFrame).
      { t: 'EVIDENCE FOR: caller 7/10, odds agree', l: 3 },
      'Odds 68c (+9c 1h): ETH > $4k Dec 2026',
      { t: 'SERVER: RISK PASS: 9/9 CHECKS', l: 3 },
    ],
    ftr: 'TAP send (3s undo)  2x TAP cancel',
    caption: 'Exactly what will be sent, with stop-loss, take-profit, the evidence for this trade, the odds and the result of every check.',
    duration: 4200,
  },
  undo: undoFrame(UNDO_MS),
  receipt: {
    kind: 'full',
    hdr: 'FILLED LONG ETH | oid 123456789',
    main: [
      'LONG 0.1468 ETH @ $1702.1 (mark $1702.4)',
      { t: 'Explorer: tx 0x7e57...c3d4', l: 3 },
      { t: 'TP $1753.5 / SL $1676.9 attached', l: 3 },
      'TG: reply sent to Daos Hub Macro Desk (msg 77)',
    ],
    ftr: 'TAP back to feed',
    caption: 'Order placed on testnet and a threaded reply posted, with the order id as proof.',
    duration: 4600,
  },
};

/** Strips: a crop of two or three lines of a frame, for the cells further down the page. */
const STRIPS: Record<string, StripFrame> = {
  // What it is for
  'strip-thread': {
    kind: 'strip',
    // The two first rule-based replies for a LONG call (server/assistant/thread_assist.ts).
    lines: [
      { t: 'THREAD Alpha Desk, 14 msgs | RULES', l: 2 },
      '> Thanks, watching ETH for the long.',
      { t: '  What is your stop on this one?', l: 3 },
    ],
  },
  // Wallet glance: 8.2% from liquidation is 3 of 10 cells and inside the 10% danger zone ("!!").
  'strip-wallet': {
    kind: 'strip',
    lines: [
      { t: 'WALLET | HL testnet $1,234.56 | uPnL +$34', l: 2 },
      '!! ETH LONG 0.5 +$26 LIQ [###-------] 8.2%',
      { t: 'SOL SHORT 4 +$8 LIQ [##########] 28.4%', l: 3 },
    ],
  },
  'strip-caught-up': {
    kind: 'strip',
    lines: [
      { t: 'WHILE YOU WERE BUSY', l: 2 },
      '2 signals, 1 price alert',
      { t: 'SOL SHORT @SolanaFlow: SOL losing support', l: 3 },
    ],
  },

  // Features
  // The safety gate's evidence line when the verdict above it does not name the caller (gateFrame).
  'strip-track': {
    kind: 'strip',
    lines: [{ t: 'CONFIRM | SERVER CHECKED', l: 2 }, 'caller 7/10 green 30d | Odds 68c (+9c 1h): ETH > $4k Dec 2026'],
  },
  // Verdict: 3 of 8 green is under the 45% line and this side pays funding, so more evidence is
  // against the call than for it (buildCallVerdict in src/domain/call_verdict.ts).
  'strip-opinion': {
    kind: 'strip',
    lines: [{ t: '@FastCalls | Alpha Desk 1/4', l: 2 }, 'EVIDENCE AGAINST: caller 3/8, funding against you'],
  },
  // Size limit by record: $250 default at 1x, and at 0.25x rounded down to a multiple of $5.
  'strip-size': {
    kind: 'strip',
    lines: [{ t: 'SIZE $250 = 1x | proven caller 70% (7/10)', l: 2 }, 'SIZE $60 = 0.25x | weak caller 38% (3/8)'],
  },
  // The foot of the same wallet frame: the TON line, the Trust Wallet line (buildWalletTrust: the
  // USD total over what the chains returned, top holdings with their chain) and the footer legend
  // (src/domain/wallet_view.ts, walletFrame in src/hud/glint_hud.ts).
  'strip-meter': {
    kind: 'strip',
    lines: [
      'TON 12.50 ($41.25)',
      { t: 'Trust $412: 310 USDC arb, 0.04 ETH base', l: 3 },
      { t: 'TAP back  !! = near liquidation', l: 2 },
    ],
  },
  'strip-guardian': {
    kind: 'strip',
    lines: [{ t: 'GUARDIAN CRITICAL | ETH NEAR LIQUIDATION', l: 2 }, 'ETH LONG 4.2% from liq $3,120 - TAP CLOSE'],
  },
  'strip-alert': {
    kind: 'strip',
    lines: [
      { t: 'PRICE ALERT | ETH', l: 2 },
      'ETH crossed above $3,500 | now $3,502',
      { t: 'You asked: "Tell me when ETH hits 3500"', l: 3 },
    ],
  },
  // Ask Glint, in the form the rule-based fallback prints it (server/assistant/ask_glint.ts).
  'strip-ask': {
    kind: 'strip',
    lines: [
      { t: 'VOICE Q: "How is my ETH?"', l: 2 },
      'ETH $1,702 | 24h +4.80%',
      { t: 'ETH LONG 0.18 | uPnL +$312 | liq 48.0% away', l: 3 },
    ],
  },
  // Thread summary, rule-based form: counts of the messages it was given (rulesThreadSummary).
  'strip-summary': {
    kind: 'strip',
    lines: [{ t: 'THREAD Alpha Desk, 14 msgs | RULES', l: 2 }, '14 msgs, 5 senders | ETH x6 | 3 bull 1 bear'],
  },
  // Busy mode while it is on (busyFrame in src/hud/glint_hud.ts).
  'strip-busy': {
    kind: 'strip',
    lines: [
      { t: 'BUSY MODE | urgent alerts only', l: 2 },
      'Held: 2 signals, 1 price alert',
      { t: 'On until you turn it off.', l: 3 },
    ],
  },
};

/* ------------------------------------------------------------------------ */
/* Rendering                                                                */
/* ------------------------------------------------------------------------ */

function lineText(line: Line): string {
  return typeof line === 'string' ? line : line.t;
}

function lineLevel(line: Line, fallback: Level): Level {
  return typeof line === 'string' ? fallback : line.l;
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Paints a 120 x 36 sparkline into a canvas, pixel for pixel, the same way the
 * HUD fills the `spk` image container: 16-level luminance, dotted reference
 * ticks top and bottom, a soft dithered fill under the curve, and a dot at the
 * latest tick.
 */
function paintSparkline(canvas: HTMLCanvasElement, points: number[]): void {
  const w = 120;
  const h = 36;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const buf = new Uint8ClampedArray(w * h);

  for (let x = 0; x < w; x += 4) {
    buf[x] = 64;
    buf[(h - 1) * w + x] = 64;
  }

  const min = Math.min(...points);
  const span = Math.max(...points) - min || 1;
  const yFor = (v: number) =>
    Math.max(2, Math.min(h - 3, h - 4 - Math.round(((v - min) / span) * (h - 8))));

  let prevY = yFor(points[0]);
  for (let i = 0; i < w; i++) {
    const t = (i / (w - 1)) * (points.length - 1);
    const idx = Math.floor(t);
    const v0 = points[idx];
    const v1 = points[Math.min(points.length - 1, idx + 1)];
    const y = yFor(v0 + (v1 - v0) * (t - idx));
    for (let py = Math.min(prevY, y); py <= Math.max(prevY, y); py++) {
      buf[py * w + i] = 255;
      if (py + 1 < h) buf[(py + 1) * w + i] = Math.max(buf[(py + 1) * w + i], 140);
    }
    for (let fy = y + 2; fy < h - 1; fy += 2) {
      if ((fy + i) % 2 === 0) buf[fy * w + i] = Math.max(buf[fy * w + i], 40);
    }
    prevY = y;
  }
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -2; dx <= 0; dx++) {
      const py = prevY + dy;
      if (py >= 0 && py < h) buf[py * w + (w - 1 + dx)] = 255;
    }
  }

  // Map luminance to phosphor green (#4df08f at full level).
  const img = ctx.createImageData(w, h);
  for (let p = 0; p < buf.length; p++) {
    const lum = Math.round(buf[p] / 17) / 15; // quantise to 16 levels
    img.data[p * 4] = 77 * lum;
    img.data[p * 4 + 1] = 240 * lum;
    img.data[p * 4 + 2] = 143 * lum;
    img.data[p * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function describe(frame: Frame): string {
  const parts =
    frame.kind === 'full'
      ? [frame.hdr, ...frame.main.map(lineText), frame.ftr]
      : frame.lines.map(lineText);
  return `Glasses display: ${parts.filter((p) => p.trim()).join('. ')}`;
}

function renderFrame(host: HTMLElement, frame: Frame): void {
  host.setAttribute('aria-label', describe(frame));

  if (frame.kind === 'strip') {
    const screen = el('div', 'g2__screen');
    for (const line of frame.lines) {
      screen.append(el('div', `g2__line l${lineLevel(line, 4)}`, lineText(line)));
    }
    host.replaceChildren(screen);
    return;
  }

  let screen = host.querySelector<HTMLElement>(':scope > .g2__screen');
  if (!screen) {
    screen = el('div', 'g2__screen');
    const spk = document.createElement('canvas');
    spk.className = 'g2__spk';
    spk.setAttribute('aria-hidden', 'true');
    paintSparkline(spk, ETH_SPARK);
    screen.append(el('div', 'g2__hdr l3'), spk, el('div', 'g2__main'), el('div', 'g2__ftr l2'));
    host.replaceChildren(screen);
  }

  screen.querySelector('.g2__hdr')!.textContent = frame.hdr;
  screen.querySelector('.g2__ftr')!.textContent = frame.ftr;
  const main = screen.querySelector<HTMLElement>('.g2__main')!;
  main.replaceChildren(
    ...frame.main.map((line) => el('div', `g2__line l${lineLevel(line, 4)}`, lineText(line) || ' '))
  );
}

/* ------------------------------------------------------------------------ */
/* Hero cycling                                                             */
/* ------------------------------------------------------------------------ */

function initHero(): void {
  const host = document.querySelector<HTMLElement>('.g2--hero');
  const scrubber = document.querySelector<HTMLElement>('[data-scrubber]');
  const toggle = document.querySelector<HTMLButtonElement>('[data-toggle]');
  const caption = document.querySelector<HTMLElement>('[data-caption]');
  if (!host || !scrubber || !toggle || !caption) return;

  const buttons = Array.from(scrubber.querySelectorAll<HTMLButtonElement>('button[data-step]'));
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let index = 0;
  let elapsed = 0;
  let last = 0;
  let raf = 0;
  let playing = !reduceMotion.matches;
  let inView = true;

  const step = (): FlowStep => FLOW_STEPS[index];
  const frameFor = (s: FlowStep, ms: number): FullFrame => (s === 'undo' ? undoFrame(UNDO_MS - ms) : FLOW[s]);

  function setProgress(ratio: number): void {
    buttons.forEach((b, i) => {
      const bar = b.querySelector<HTMLElement>('.scrubber__bar');
      if (!bar) return;
      const value = i < index ? 1 : i === index ? ratio : 0;
      bar.style.transform = `scaleX(${value})`;
    });
  }

  function show(i: number, animate = true): void {
    index = (i + FLOW_STEPS.length) % FLOW_STEPS.length;
    elapsed = 0;
    const s = step();
    const frame = frameFor(s, 0);
    host!.dataset.frame = s;
    renderFrame(host!, frame);
    // Replay the line-by-line write-in on a frame change (CSS, skipped under
    // reduced motion). The first frame is painted complete.
    host!.classList.remove('is-in');
    if (animate) {
      void host!.offsetWidth;
      host!.classList.add('is-in');
    }
    caption!.textContent = frame.caption;
    buttons.forEach((b, bi) => b.setAttribute('aria-pressed', String(bi === index)));
    setProgress(playing ? 0 : 1);
  }

  function tick(now: number): void {
    const dt = last ? now - last : 0;
    last = now;
    elapsed += dt;
    const frame = frameFor(step(), Math.min(elapsed, UNDO_MS));
    if (step() === 'undo') renderFrame(host!, frame);
    setProgress(Math.min(1, Math.max(0, elapsed / frame.duration)));
    if (elapsed >= frame.duration) show(index + 1);
    raf = requestAnimationFrame(tick);
  }

  function sync(): void {
    cancelAnimationFrame(raf);
    last = 0;
    const running = playing && inView && !document.hidden;
    if (running) raf = requestAnimationFrame(tick);
    toggle!.setAttribute('aria-label', playing ? 'Pause frame cycling' : 'Play frame cycling');
    toggle!.dataset.state = playing ? 'playing' : 'paused';
  }

  buttons.forEach((b, i) =>
    b.addEventListener('click', () => {
      show(i);
      if (!playing) setProgress(1);
    })
  );

  toggle.addEventListener('click', () => {
    playing = !playing;
    if (playing) setProgress(Math.min(1, elapsed / frameFor(step(), 0).duration));
    sync();
  });

  document.addEventListener('visibilitychange', sync);
  reduceMotion.addEventListener('change', () => {
    playing = !reduceMotion.matches;
    sync();
  });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    }).observe(host);
  }

  show(0, false);
  elapsed = -INTRO_MS; // hold the first frame while the power-on plays (motion.ts)
  sync();
}

/* ------------------------------------------------------------------------ */
/* How it works: five steps, one display                                    */
/* ------------------------------------------------------------------------ */

function initHow(): void {
  const root = document.querySelector<HTMLElement>('[data-how]');
  const host = root?.querySelector<HTMLElement>('[data-how-display]');
  if (!root || !host) return;

  const steps = Array.from(root.querySelectorAll<HTMLElement>('[data-how-step]'));
  const tabs = steps.map((s) => s.querySelector<HTMLButtonElement>('button')!);
  // The undo step is shown mid-countdown; the hero plays the countdown itself.
  const frameFor = (s: FlowStep): FullFrame => (s === 'undo' ? undoFrame(1800) : FLOW[s]);

  function select(i: number, animate: boolean): void {
    steps.forEach((step, si) => {
      const on = si === i;
      step.toggleAttribute('data-active', on);
      tabs[si].setAttribute('aria-expanded', String(on));
      const body = step.querySelector<HTMLElement>('.how__body');
      if (body) body.hidden = !on;
    });
    const key = steps[i].dataset.howStep as FlowStep;
    host!.dataset.frame = key;
    renderFrame(host!, frameFor(key));
    host!.classList.remove('is-in');
    if (animate) {
      void host!.offsetWidth;
      host!.classList.add('is-in');
    }
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(i, true));
    tab.addEventListener('keydown', (e) => {
      const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : -1;
      if (to < 0 || to >= tabs.length) return;
      e.preventDefault();
      select(to, true);
      tabs[to].focus();
    });
  });

  select(0, false);
}

/* ------------------------------------------------------------------------ */
/* Strips + nav                                                             */
/* ------------------------------------------------------------------------ */

function initStrips(): void {
  document.querySelectorAll<HTMLElement>('.g2--strip[data-frame]').forEach((host) => {
    const frame = STRIPS[host.dataset.frame ?? ''];
    if (frame) renderFrame(host, frame);
  });
}

function initNav(): void {
  const nav = document.querySelector<HTMLElement>('[data-nav]');
  if (!nav) return;
  const update = () => nav.toggleAttribute('data-scrolled', window.scrollY > 8);
  update();
  window.addEventListener('scroll', update, { passive: true });
}

/**
 * Phone and tablet menu (up to 1000 px, where the section links are hidden): the burger opens a drawer
 * from the left. It closes on the backdrop, Esc, the Close button, after a link is followed and when
 * the window grows past 1000 px. Focus moves into the drawer and stays there while it is open, and
 * returns to the burger when it closes (after a link it stays with the section the link went to).
 * The burger is hidden while the drawer is open, so the drawer's Close button is the one close control.
 */
function initMenu(): void {
  const burger = document.getElementById('burger');
  const drawer = document.getElementById('mnav');
  const backdrop = document.getElementById('mnav-backdrop');
  const closeBtn = document.getElementById('mnav-close');
  if (!burger || !drawer || !backdrop || !closeBtn) return;
  const wide = window.matchMedia('(min-width: 1000.02px)');
  let open = false;

  const set = (next: boolean, returnFocus = true) => {
    if (next === open) return;
    open = next;
    document.documentElement.classList.toggle('menu-open', open);
    burger.classList.toggle('is-open', open);
    drawer.classList.toggle('is-open', open);
    backdrop.classList.toggle('is-open', open);
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close the menu' : 'Open the menu');
    drawer.setAttribute('aria-hidden', String(!open));
    drawer.toggleAttribute('inert', !open);
    if (open) closeBtn.focus();
    else if (returnFocus) burger.focus();
  };

  burger.addEventListener('click', () => set(!open));
  backdrop.addEventListener('click', () => set(false));
  closeBtn.addEventListener('click', () => set(false));
  drawer.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => set(false, false)));
  document.addEventListener('keydown', (e) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      set(false);
      return;
    }
    if (e.key !== 'Tab') return;
    // Keep Tab inside the drawer while it is open.
    const items = [...drawer.querySelectorAll<HTMLElement>('a[href], button')];
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  wide.addEventListener('change', () => {
    if (wide.matches) set(false, false);
  });
}

initStrips();
initHero();
initHow();
initNav();
initMenu();
