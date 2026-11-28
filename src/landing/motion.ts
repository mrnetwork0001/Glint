/**
 * Glint landing page: motion and live data. One system, built from the
 * product's own physics:
 *
 * - write:  display text arrives line by line, the way the glasses receive it
 * - light:  the lit lens sends light down the projection to the display; the
 *           same light sweeps the accent words and the Launch app button
 * - rule:   hairlines draw themselves from a corner (CSS, scroll-driven)
 * - check:  the nine server checks run one by one
 *
 * Everything here only changes visibility styles; the content is in the DOM
 * from the start. Under prefers-reduced-motion nothing moves: the page shows
 * its final state and the live price still updates.
 *
 * The ETH mark price is fetched in the browser from Hyperliquid's public info
 * API (testnet first, mainnet as a labelled fallback). It is shown as live
 * only after a successful fetch.
 */

const doc = document.documentElement;
const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const fine = matchMedia('(hover: hover) and (pointer: fine)');
const wide = matchMedia('(min-width: 1001px)');

/** How long the hero power-on holds the first frame before the cycler starts counting. */
export const INTRO_MS = motion ? 2200 : 0;

const SVGNS = 'http://www.w3.org/2000/svg';
const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s);
const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll<T>(s));
const now = () => performance.now();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const n = document.createElementNS(SVGNS, tag);
  for (const k in attrs) n.setAttribute(k, String(attrs[k]));
  return n;
}

function onEnter(els: Element[], cb: (el: HTMLElement) => void, threshold = 0): void {
  if (!('IntersectionObserver' in window)) return els.forEach((e) => cb(e as HTMLElement));
  const io = new IntersectionObserver(
    (entries) =>
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        cb(e.target as HTMLElement);
      }),
    { threshold, rootMargin: '0px 0px -10% 0px' }
  );
  els.forEach((e) => io.observe(e));
}

/** Restart a CSS animation class. */
function replay(n: Element, cls: string): void {
  n.classList.remove(cls);
  void (n as HTMLElement).offsetWidth;
  n.classList.add(cls);
}

/* ------------------------------------------------------------------------ */
/* Live ETH price                                                           */
/* ------------------------------------------------------------------------ */

interface Quote {
  px: number;
  chg: number;
  net: string;
  at: number;
}

const SOURCES: [string, string][] = [
  ['testnet', 'https://api.hyperliquid-testnet.xyz/info'],
  ['mainnet', 'https://api.hyperliquid.xyz/info'],
];
const POLL_MS = 20000;
const PRICE_RE = /\bETH \$[\d,]+(?:\.\d+)? [+\-−]?\d+(?:\.\d+)?%/;

let quote: Quote | null = null;
let fetched = false;

async function fetchQuote(): Promise<Quote | null> {
  for (const [net, url] of SOURCES) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"type":"metaAndAssetCtxs"}',
        signal: ctl.signal,
      });
      if (!res.ok) continue;
      const [meta, ctxs] = await res.json();
      const i = meta.universe.findIndex((u: { name: string }) => u.name === 'ETH');
      const px = +ctxs[i]?.markPx;
      const prev = +ctxs[i]?.prevDayPx;
      if (px > 0 && prev > 0) return { px, chg: (px / prev - 1) * 100, net, at: Date.now() };
    } catch {
      /* try the next source */
    } finally {
      clearTimeout(t);
    }
  }
  return null;
}

const fmtPrice = (q: Quote) =>
  `ETH $${q.px.toFixed(q.px >= 100 ? 1 : 3)} ${q.chg < 0 ? '-' : '+'}${Math.abs(q.chg).toFixed(1)}%`;

/** Put the live price into the price line of the hero display (or restore the sample). */
function patchHero(host: HTMLElement, tick: boolean): void {
  for (const line of $$('.g2__line', host)) {
    const text = line.textContent ?? '';
    if (!PRICE_RE.test(text)) continue;
    const sample = line.dataset.sample ?? text;
    const next = quote ? sample.replace(PRICE_RE, fmtPrice(quote)) : sample;
    line.dataset.sample = sample;
    if (next !== text) {
      line.textContent = next;
      if (tick && motion) replay(line, 'm-tick');
    }
  }
  const label = host.getAttribute('aria-label');
  if (label && quote) host.setAttribute('aria-label', label.replace(PRICE_RE, fmtPrice(quote)));
}

function initLive(host: HTMLElement): void {
  const fig = host.closest('.hero__fig');
  const cap = fig?.querySelector('figcaption');
  const tag = $<SVGTextElement>('[data-live-label]');
  const tagSample = tag?.textContent ?? 'Sample values';

  const strip = el('p', 'live');
  const dot = el('span', 'live__dot');
  dot.setAttribute('aria-hidden', 'true');
  const val = el('span', 'live__val');
  const src = el('span', 'live__src');
  strip.append(dot, val, src);
  if (cap) cap.before(strip);

  function render(tick: boolean): void {
    strip.dataset.state = quote ? 'live' : fetched ? 'sample' : 'wait';
    if (quote) {
      const time = new Date(quote.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      const text = `${fmtPrice(quote)} 24h`;
      if (val.textContent !== text) {
        val.textContent = text;
        if (tick && motion) replay(val, 'm-tick');
      }
      src.textContent = `Live from Hyperliquid ${quote.net}, updated ${time}. Other values are samples.`;
      if (tag) tag.textContent = `Price: live from Hyperliquid ${quote.net}`;
    } else {
      val.textContent = '';
      src.textContent = fetched
        ? 'Sample values. The live price could not be fetched.'
        : 'Sample values. Fetching the ETH price from Hyperliquid testnet.';
      if (tag) tag.textContent = tagSample;
    }
    patchHero(host, tick);
  }

  // Exactly one poll loop: a request in flight is never doubled, and a new timer always replaces
  // the pending one (tab switches while a fetch is running used to start a second loop).
  let timer = 0;
  let fails = 0;
  let inFlight = false;
  function schedule(ms: number): void {
    clearTimeout(timer);
    timer = 0;
    if (!document.hidden) timer = window.setTimeout(poll, ms);
  }
  async function poll(): Promise<void> {
    clearTimeout(timer);
    timer = 0;
    if (document.hidden || inFlight) return;
    inFlight = true;
    let q: Quote | null = null;
    try {
      q = await fetchQuote();
    } finally {
      inFlight = false;
    }
    fetched = true;
    if (q) {
      fails = 0;
      quote = q;
    } else if (++fails >= 2 || (quote && Date.now() - quote.at > 60000)) {
      quote = null;
    }
    render(true);
    schedule(POLL_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(timer);
      timer = 0;
      return;
    }
    if (inFlight) return; // the request on its way schedules the next one
    const age = quote ? Date.now() - quote.at : Infinity;
    schedule(Math.max(0, POLL_MS - age));
  });

  // Re-apply after every frame render (the cycler rewrites the lines).
  new MutationObserver(() => patchHero(host, false)).observe(host, { childList: true, subtree: true });

  render(false);
  poll();
}

/* ------------------------------------------------------------------------ */
/* Hero: power-on, distillation, ambient glasses loop, tilt                 */
/* ------------------------------------------------------------------------ */

/** The gesture each frame waits for, shown on the temple touch area. */
const GESTURE: Record<string, [string, string]> = {
  glance: ['tap', 'Tap'],
  drafts: ['swipe', 'Swipe'],
  gate: ['tap', 'Tap'],
  undo: ['double', 'Double tap'],
  receipt: ['tap', 'Tap'],
};

const NOISE_PRE = 'gm desk, quick one.';
const NOISE_POST = ', flows strong all week, stop under the range low, nfa';

function initHero(): void {
  const plate = $('.hero-plate');
  const host = $('.g2--hero');
  const sv = plate?.querySelector<SVGSVGElement>('svg');
  if (!plate || !host || !sv) return;

  initLive(host);

  const glasses = sv.querySelector<SVGGElement>(':scope > g[transform]');
  const projs = $$<SVGPathElement>('.proj', sv);
  const hot = $<SVGRectElement>('.disp-hot', sv);
  const tags = $('.hero-plate__tags', sv);

  // Gesture name under "Temple touch"; kept in sync with the frame in all modes.
  const gestureName = svg('text', { x: 120, y: 72, class: 't-label t-label--hot m-gesture', 'text-anchor': 'end' });
  tags?.append(gestureName);
  const setGesture = (frame: string) => {
    const [kind, name] = GESTURE[frame] ?? GESTURE.glance;
    gestureName.textContent = name;
    plate.dataset.gesture = kind;
  };
  setGesture(host.dataset.frame ?? 'glance');

  if (!motion) {
    new MutationObserver(() => setGesture(host.dataset.frame ?? '')).observe(host, { attributes: true, attributeFilter: ['data-frame'] });
    return;
  }

  /* --- drawing parts ---------------------------------------------------- */
  const layer = svg('g', { class: 'm-layer', 'aria-hidden': 'true' });
  // Photons: one short light segment per projection edge, from the lens to the display.
  const photons = projs.map((p) => {
    const ph = svg('path', { d: p.getAttribute('d') ?? '', class: 'm-photon', pathLength: 1 }) as SVGPathElement;
    layer.append(ph);
    return ph;
  });
  // Write pulse: from the right temple (Bluetooth side) into the display area.
  const link = svg('path', { d: 'M532 53 C512 53 496 58 481 66', class: 'm-link', pathLength: 1 }) as SVGPathElement;
  // Temple touch: ripples and a swipe trace at the touch point.
  const touch = svg('g', { class: 'm-touch' });
  touch.append(
    svg('circle', { cx: 184, cy: 53, r: 7, class: 'm-ripple m-ripple--a' }),
    svg('circle', { cx: 184, cy: 53, r: 7, class: 'm-ripple m-ripple--b' }),
    svg('path', { d: 'M212 41 H160', class: 'm-swipe', pathLength: 1 })
  );
  layer.append(link, touch);
  sv.append(layer);

  // A slow reflection across both lenses, clipped to the lens outline.
  if (glasses) {
    const lensPath = glasses.querySelector('#lens-l path')?.getAttribute('d') ?? '';
    const defs = svg('defs', {});
    const clip = svg('clipPath', { id: 'm-lens-clip' });
    clip.append(svg('path', { d: lensPath }), svg('path', { d: lensPath, transform: 'matrix(-1 0 0 1 600 0)' }));
    defs.append(clip);
    const refl = svg('g', { 'clip-path': 'url(#m-lens-clip)', 'aria-hidden': 'true' });
    refl.append(svg('path', { d: 'M40 200 L120 0 H134 L54 200 Z', class: 'm-refl' }));
    glasses.append(defs, refl);
  }

  // Display overlay: the power-on scan and the glass glare.
  const fx = el('div', 'g2-fx');
  fx.setAttribute('aria-hidden', 'true');
  const glare = el('span', 'g2-fx__glare');
  fx.append(el('span', 'g2-fx__scan'), glare);
  plate.append(fx);

  // The raw Telegram message, outside the display.
  const chip = el('div', 'tg');
  chip.setAttribute('aria-hidden', 'true');
  plate.append(chip);

  /* --- light ------------------------------------------------------------ */
  const ease = 'cubic-bezier(0.65, 0, 0.35, 1)';
  /** Send a photon down both projection edges, arriving `at` ms from now. */
  function photon(at: number): void {
    const dur = 300;
    for (const ph of photons) {
      ph.animate({ strokeDashoffset: ['0.14', '-1'], opacity: [1, 1, 0] }, { duration: dur, delay: Math.max(0, at - dur), easing: ease });
    }
    hot?.animate({ opacity: [1, 0.55, 1] }, { duration: 260, delay: Math.max(0, at - dur), easing: 'ease-out' });
  }
  function writePulse(): void {
    link.animate({ strokeDashoffset: ['0.3', '-1'], opacity: [1, 1, 0] }, { duration: 340, easing: ease });
  }

  /* --- distillation ------------------------------------------------------ */
  let distillTimer = 0;
  function cancelDistill(): void {
    clearTimeout(distillTimer);
    chip.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    chip.classList.remove('is-on');
  }

  /** Show the raw message, then compress it into `target`. Returns the landing time in ms. */
  function distill(target: HTMLElement, start: number, hold: number): number {
    cancelDistill();
    const hdr = $('.g2__hdr', host!)?.textContent ?? '';
    const from = hdr.match(/@\w+/)?.[0] ?? '@caller';
    const core = (target.textContent ?? '').trim().replace(/^["“]|["”]$/g, '');
    const words = (s: string, lead: boolean) =>
      s.split(' ').filter(Boolean).map((w, i) => el('span', 'tg__w', (lead || i ? ' ' : '') + w));
    const coreEl = el('span', 'tg__core', core);
    const pre = el('span', 'tg__pre');
    pre.append(...words(NOISE_PRE, true));
    const post = words(NOISE_POST, false);
    const text = el('p', 'tg__text');
    text.append(el('span', 'tg__from', from), pre, ' ', coreEl, ...post);
    chip.replaceChildren(el('span', 'tg__box'), text);
    chip.classList.add('is-on');
    chip.animate({ opacity: [0, 1], transform: ['translateY(4px)', 'none'] }, { duration: 260, delay: start, easing: 'ease-out', fill: 'backwards' });

    const fade = 240;
    const fly = 440;
    distillTimer = window.setTimeout(() => {
      // Noise words go first, in a scattered order; then the box and sender.
      const noise = [...$$('.tg__w', chip)];
      noise.forEach((w, i) =>
        w.animate({ opacity: [1, 0] }, { duration: fade, delay: ((i * 37) % 11) * 18, easing: 'ease-in', fill: 'forwards' })
      );
      for (const n of $$('.tg__box, .tg__from', chip)) n.animate({ opacity: [1, 0] }, { duration: fade + 120, fill: 'forwards' });
      // The one line that matters flies into its slot on the display.
      const c = coreEl.getBoundingClientRect();
      const t = target.getBoundingClientRect();
      const s = parseFloat(getComputedStyle(target).fontSize) / parseFloat(getComputedStyle(coreEl).fontSize);
      const ch = t.width / Math.max(1, (target.textContent ?? '').length);
      const dx = t.left + ch - c.left;
      const dy = t.top + t.height / 2 - c.top - (c.height * s) / 2;
      coreEl.animate(
        [
          { transform: 'none', opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 1, offset: 0.8 },
          { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0 },
        ],
        { duration: fly, delay: fade * 0.6, easing: ease, fill: 'forwards' }
      );
    }, start + hold);
    return start + hold + fade * 0.6 + fly * 0.8;
  }

  /* --- frame timeline ---------------------------------------------------- */
  let frame = host.dataset.frame ?? '';
  let frameStart = now();
  let delays: number[] = [];

  function lineVars(line: HTMLElement, delay: number): number {
    const n = Math.max(1, (line.textContent ?? '').length);
    const dur = Math.min(420, Math.max(180, n * 8));
    line.style.setProperty('--ld', `${delay}ms`);
    line.style.setProperty('--lt', `${dur}ms`);
    line.style.setProperty('--ls', String(Math.min(n, 48)));
    return dur;
  }

  function onFrame(boot: boolean): void {
    frame = host!.dataset.frame ?? '';
    frameStart = now();
    setGesture(frame);
    replay(plate!, 'is-frame');
    const base = boot ? 1000 : 380;
    if (!boot) writePulse();
    const hdr = $('.g2__hdr', host!);
    const ftr = $('.g2__ftr', host!);
    const lines = $$('.g2__main .g2__line', host!);
    hdr?.style.setProperty('--ld', `${base - 60}ms`);
    const qi = lines.findIndex((l) => /^\s*["“]/.test(l.textContent ?? ''));
    const land = frame === 'glance' && qi >= 0 ? distill(lines[qi], boot ? 200 : 0, boot ? 800 : 1100) : -1;
    if (land < 0) cancelDistill();
    let t = base;
    delays = lines.map((line, i) => {
      const d = i === qi && land > 0 ? Math.max(t, land) : t;
      const dur = lineVars(line, d);
      if (i === qi && land > 0) {
        // The distilled line has landed: it appears whole as the flying copy fades.
        line.style.setProperty('--lt', '120ms');
        line.style.setProperty('--ls', '2');
      }
      photon(d);
      t = d + (i === qi ? dur * 0.7 : 120);
      return d;
    });
    ftr?.style.setProperty('--ld', `${t + 80}ms`);
  }

  /** The undo frame re-renders its lines every tick: continue their write where it was. */
  function onRerender(): void {
    const lines = $$('.g2__main .g2__line', host!);
    const dt = now() - frameStart;
    lines.forEach((line, i) => lineVars(line, (delays[i] ?? 0) - dt));
  }

  new MutationObserver((records) => {
    if ((host.dataset.frame ?? '') !== frame) onFrame(false);
    else if (records.some((r) => r.type === 'childList' && (r.target as Element).classList?.contains('g2__main'))) onRerender();
  }).observe(host, { attributes: true, attributeFilter: ['data-frame'], childList: true, subtree: true });

  /* --- pause the ambient loop when it cannot be seen ---------------------- */
  let onScreen = true;
  const idle = () => plate.classList.toggle('is-idle', !onScreen || document.hidden);
  document.addEventListener('visibilitychange', idle);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      idle();
    }).observe(plate);
  }

  /* --- power-on ---------------------------------------------------------- */
  doc.classList.add('m-boot');
  doc.classList.remove('m-pre');
  host.classList.remove('is-in');
  void host.offsetWidth;
  host.classList.add('is-in');
  onFrame(true);
  setTimeout(() => doc.classList.remove('m-boot'), 2400);

  /* --- pointer depth (mouse only) ---------------------------------------- */
  if (!fine.matches) return;
  const hero = plate.closest('section') ?? plate;
  let tx = 0, ty = 0, x = 0, y = 0, raf = 0;
  let box = plate.getBoundingClientRect();
  const loop = () => {
    x += (tx - x) * 0.08;
    y += (ty - y) * 0.08;
    plate.style.transform = `perspective(1600px) rotateX(${(-y * 2).toFixed(3)}deg) rotateY(${(x * 2.5).toFixed(3)}deg)`;
    chip.style.translate = `${(x * 6).toFixed(2)}px ${(y * 4).toFixed(2)}px`;
    // Same travel as a 180% glare moved by 40% / 30% of its size, drawn inside the display box (see .g2-fx__glare).
    glare.style.backgroundPosition = `${(50 - x * 90).toFixed(2)}% ${(50 - y * 67.5).toFixed(2)}%`;
    raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.002 ? requestAnimationFrame(loop) : 0;
  };
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(loop);
  };
  hero.addEventListener('pointerenter', () => (box = plate.getBoundingClientRect()));
  window.addEventListener('scroll', () => (box = plate.getBoundingClientRect()), { passive: true });
  hero.addEventListener('pointermove', (e) => {
    if ((e as PointerEvent).pointerType !== 'mouse') return;
    const pe = e as PointerEvent;
    tx = Math.max(-1, Math.min(1, (pe.clientX - box.left - box.width / 2) / (box.width / 2)));
    ty = Math.max(-1, Math.min(1, (pe.clientY - box.top - box.height / 2) / (box.height / 2)));
    kick();
  });
  hero.addEventListener('pointerleave', () => {
    tx = ty = 0;
    kick();
  });
}

/* ------------------------------------------------------------------------ */
/* Sections                                                                 */
/* ------------------------------------------------------------------------ */

/** Headlines: split the accent word into a base and a lit copy for the light sweep. */
function initHeadlines(): void {
  for (const em of $$('.hero__title em, .sec__title em')) {
    const word = em.textContent ?? '';
    const lit = el('span', 'glint__lit', word);
    lit.setAttribute('aria-hidden', 'true');
    em.classList.add('glint');
    em.replaceChildren(el('span', 'glint__base', word), lit);
  }
  onEnter($$('.sec__head'), (h) => h.classList.add('is-seen'));
}

/** Hairline grids: each cell knows its column and row, so lines can extend from the corner. */
function initGrids(): void {
  const grids = $$('.cells');
  const place = () =>
    grids.forEach((g) => {
      const cells = Array.from(g.children) as HTMLElement[];
      const x0 = cells[0]?.offsetLeft ?? 0;
      const y0 = cells[0]?.offsetTop ?? 0;
      for (const c of cells) {
        c.style.setProperty('--col', String(Math.round((c.offsetLeft - x0) / Math.max(1, c.offsetWidth))));
        c.style.setProperty('--row', String(c.offsetTop - y0 > 2 ? Math.round((c.offsetTop - y0) / Math.max(1, c.offsetHeight)) : 0));
      }
    });
  place();
  let t = 0;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = window.setTimeout(place, 150);
  });
  onEnter(grids, (g) => g.classList.add('is-seen'));
  onEnter($$('.sec'), (s) => s.classList.add('is-seen'));
}

/** Strips type their lines in when they enter, one strip after another. */
function initStrips(): void {
  for (const sel of ['#uses', '#features']) {
    let end = 0;
    onEnter($$(`${sel} .g2--strip`), (strip) => {
      const t0 = now();
      let t = Math.max(0, end - t0);
      for (const line of $$('.g2__line', strip)) {
        const n = Math.max(1, (line.textContent ?? '').length);
        const dur = Math.min(640, Math.max(200, n * 13));
        line.style.setProperty('--ld', `${t}ms`);
        line.style.setProperty('--lt', `${dur}ms`);
        line.style.setProperty('--ls', String(n));
        t += dur * 0.8;
      }
      end = t0 + t * (sel === '#uses' ? 1 : 0.55);
      strip.classList.add('is-in');
    }, 0.6);
  }
}

/** How it works: auto-advance while in view, with a progress line under the active step. */
function initHow(): void {
  const how = $('[data-how]');
  if (!how) return;
  const display = $('[data-how-display]', how);
  onEnter([how], () => {
    how.classList.add('is-seen');
    display?.classList.add('is-in');
  }, 0.3);

  const steps = $$('[data-how-step]', how);
  const prog = el('span', 'how__prog');
  prog.setAttribute('aria-hidden', 'true');
  const active = () => Math.max(0, steps.findIndex((s) => s.hasAttribute('data-active')));
  const place = () => {
    steps[active()]?.append(prog);
    replay(prog, 'is-run');
  };
  prog.addEventListener('animationend', () => {
    steps[(active() + 1) % steps.length]?.querySelector('button')?.click();
  });
  new MutationObserver(place).observe(how, { attributes: true, subtree: true, attributeFilter: ['data-active'] });

  let inView = false;
  const sync = () => how.classList.toggle('is-paused', !inView || document.hidden || !wide.matches);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => {
      inView = e.isIntersecting;
      sync();
    }, { threshold: 0.4 }).observe(how);
  }
  document.addEventListener('visibilitychange', sync);
  wide.addEventListener('change', sync);
  sync();
  place();
}

/** Safety: the nine checks run one by one, then the tally reads 9/9. */
function initChecks(): void {
  const list = $('.checks');
  if (!list) return;
  const items = $$('li', list);
  const n = items.length;
  const states = items.map((li) => {
    const s = el('span', 'checks__state', 'PASS');
    s.setAttribute('aria-hidden', 'true');
    li.append(s);
    return s;
  });
  const foot = el('p', 'checks__foot');
  foot.setAttribute('aria-hidden', 'true');
  const tally = el('span', 'checks__tally', `${n}/${n} pass`);
  foot.append(el('span', '', 'Server result'), tally);
  list.after(foot);
  if (!motion) return;

  const set = (i: number, state: string) => {
    items[i].dataset.check = state;
    states[i].textContent = state === 'pass' ? 'PASS' : state === 'run' ? 'RUN' : '--';
  };
  items.forEach((_, i) => set(i, 'wait'));
  tally.textContent = `0/${n}`;
  onEnter([list], () => {
    let i = 0;
    const run = () => {
      if (i > 0) {
        set(i - 1, 'pass');
        tally.textContent = i === n ? `${n}/${n} pass` : `${i}/${n}`;
      }
      if (i < n) {
        set(i, 'run');
        i++;
        setTimeout(run, 280);
      }
    };
    run();
  }, 0.35);
}

/* ------------------------------------------------------------------------ */

function init(): void {
  if (motion) doc.classList.add('m-on');
  initHero();
  if (motion) {
    initHeadlines();
    initGrids();
    initStrips();
    initHow();
  }
  initChecks();
  doc.classList.remove('m-pre');
}

// Run after landing.ts has rendered the frames.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else queueMicrotask(init);
