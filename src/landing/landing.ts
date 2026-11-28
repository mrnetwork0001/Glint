/**
 * Glint landing page: renders G2 display frames (576 x 288, 16-level green)
 * into the black glass plates on the page, cycles the hero display through
 * the real HUD flow, and drives the five-step "How it works" panel.
 * The frame strings are in frames.ts; the Features console is features.ts.
 * No dependencies.
 */

import { initFeatures } from './features';
import {
  ETH_SPARK,
  FLOW,
  FLOW_STEPS,
  STRIPS,
  UNDO_MS,
  lineLevel,
  lineText,
  undoFrame,
  type Frame,
  type FlowStep,
  type FullFrame,
} from './frames';
import { INTRO_MS } from './motion';

/* ------------------------------------------------------------------------ */
/* Rendering                                                                */
/* ------------------------------------------------------------------------ */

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
initFeatures();
initNav();
initMenu();
