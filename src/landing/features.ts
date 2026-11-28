/**
 * 03 Features (#features): a console. On wide screens a list of the nine features drives one
 * large glasses display by hover, focus, arrow keys or a slow auto-advance; under 760 px the
 * same items are a stacked list with a strip under each. Styles in src/landing/features.css.
 *
 * The copy (number, tag, title, text) is in landing/index.html, in the stacked list; the list
 * of tabs and the readout are built from it, so each string exists once. Display strings come
 * from frames.ts: each strip is STRIPS[data-frame], and the whole frame on the large display
 * is composed below from that strip and the HUD frames it belongs to.
 *
 * Every display line is fitted to its width: the font shrinks to a floor, then a line that
 * still does not fit is cut at a word and ends with "...".
 *
 * Auto-advance pauses while the pointer or focus is in the console, while it is off-screen
 * and while the tab is hidden; it stops for good after a click or a key. Under reduced
 * motion nothing advances or types: the first feature is shown complete.
 */

import { FLOW, STRIPS, lineLevel, lineText, type Level, type Line } from './frames';

interface Panel {
  hdr: string;
  main: Line[];
  ftr: string;
}

const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const DWELL = 5200;

const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll<T>(s));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function onEnter(els: Element[], cb: (e: HTMLElement) => void, threshold = 0): void {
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

/* ------------------------------------------------------------------------ */
/* Whole frames for the large display                                       */
/* ------------------------------------------------------------------------ */

const strip = (key: string): Line[] => STRIPS[key]?.lines ?? [];
const at = (l: Line | undefined, level: Level): Line => ({ t: l ? lineText(l) : '', l: level });
/** A line of a HUD frame, found by how it starts. */
const pick = (lines: Line[], start: string): Line[] => lines.filter((l) => lineText(l).startsWith(start)).slice(0, 1);

/**
 * The frame each strip is cropped from, laid out as the HUD writes it: header, body, footer hints.
 * Lines not in a strip are the HUD's own (src/hud/glint_hud.ts).
 */
function panelFor(key: string): Panel {
  const [head, ...rest] = strip(key);
  const hdr = head ? lineText(head) : '';
  switch (key) {
    case 'strip-track': {
      const [, caller, odds] = strip(key);
      return {
        hdr: FLOW.gate.hdr,
        main: [...pick(FLOW.gate.main, 'HL TESTNET'), at(caller, 3), at(odds, 4), ...pick(FLOW.gate.main, 'SERVER')],
        ftr: FLOW.gate.ftr,
      };
    }
    case 'strip-opinion':
      return { hdr, main: rest, ftr: FLOW.glance.ftr };
    case 'strip-size':
      return { hdr: 'DRAFTS | size by record', main: [at(head, 3), ...rest], ftr: FLOW.drafts.ftr };
    case 'strip-meter': {
      const [wallet, ...positions] = strip('strip-wallet');
      const [ton, trust, legend] = strip(key);
      return { hdr: wallet ? lineText(wallet) : '', main: [...positions, at(ton, 4), at(trust, 3)], ftr: legend ? lineText(legend) : '' };
    }
    case 'strip-guardian':
      return { hdr, main: [...rest, { t: 'Tap sends it to Hyperliquid testnet now (no undo).', l: 3 }], ftr: 'TAP CLOSE POSITION  2x TAP dismiss' };
    case 'strip-alert':
      return { hdr, main: rest, ftr: 'TAP dismiss' };
    case 'strip-ask':
      return { hdr: 'ASK | RULES (no AI model)', main: [at(head, 3), at(rest[0], 4), at(rest[1], 4)], ftr: 'TAP back to feed  HOLD ask again' };
    case 'strip-summary':
      // The summary line, then the replies to pick from (the same thread as the "Reply" strip).
      return { hdr, main: [...rest, ...strip('strip-thread').slice(1)], ftr: FLOW.drafts.ftr };
    case 'strip-busy':
      return { hdr, main: [...rest, { t: 'Liquidation and stop alerts still interrupt.', l: 3 }], ftr: '2x TAP end busy mode  HOLD voice' };
    default:
      return { hdr, main: rest, ftr: '' };
  }
}

/* ------------------------------------------------------------------------ */
/* Displays: render, fit, type                                              */
/* ------------------------------------------------------------------------ */

/** IBM Plex Mono advances every glyph by 600/1000 em. */
const ADVANCE = 0.6;

/** Cut a line that does not fit at a word and end it with "...". */
function clip(text: string, cap: number): string {
  if (text.length <= cap) return text;
  let cut = text.slice(0, Math.max(1, cap - 3));
  const sp = cut.lastIndexOf(' ');
  if (sp >= Math.floor(cap * 0.4)) cut = cut.slice(0, sp);
  cut = cut.replace(/[\s|:;,(\-=>~]+$/, '');
  return `${cut}...`;
}

/** Wrap at words into at most `rows` rows (a whole frame has room); the last row is clipped. */
function wrap(text: string, cap: number, rows: number): string {
  if (text.length <= cap) return text;
  const indent = text.match(/^\s*/)?.[0] ?? '';
  const out: string[] = [];
  let rest = text;
  while (rest.length > cap && out.length < rows - 1) {
    let cut = rest.lastIndexOf(' ', cap);
    if (cut <= indent.length) cut = cap;
    out.push(rest.slice(0, cut).trimEnd());
    rest = indent + rest.slice(cut).trimStart();
  }
  out.push(clip(rest, cap));
  return out.join('\n');
}

/** Font size between the CSS floor and ceiling that fits the longest line. */
function measure(host: HTMLElement): { screen: HTMLElement; avail: number; fs: number } | null {
  const screen = host.firstElementChild as HTMLElement | null;
  if (!screen || !host.isConnected || host.offsetParent === null) return null;
  const cs = getComputedStyle(screen);
  const avail = screen.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 1;
  if (avail <= 0) return null;
  const max = parseFloat(cs.getPropertyValue('--fs-max')) || 13;
  const min = parseFloat(cs.getPropertyValue('--fs-min')) || 11;
  const longest = Math.max(1, ...$$('.g2__line', screen).map((l) => (l.dataset.full ?? '').length));
  return { screen, avail, fs: Math.max(min, Math.min(max, avail / (longest * ADVANCE))) };
}

/** Displays that share a group (the phone strips) use one type size: the smallest any of them needs. */
function fit(host: HTMLElement): void {
  const group = host.dataset.group;
  const members = group ? $$(`.g2--fit[data-group="${group}"]`) : [host];
  const m = members.map(measure);
  const shared = Math.min(...m.map((x) => x?.fs ?? Infinity));
  m.forEach((x, i) => x && apply(members[i], x.screen, x.avail, shared));
}

function apply(host: HTMLElement, screen: HTMLElement, avail: number, fs: number): void {
  screen.style.fontSize = `${fs.toFixed(2)}px`;
  const cap = Math.floor(avail / (fs * ADVANCE) + 1e-6);
  const rows = Number(host.dataset.wrap ?? 0);
  for (const l of $$('.g2__line', screen)) {
    const full = l.dataset.full ?? '';
    // Header and footer hints stay on one row, as on the glasses; body lines may wrap in a whole frame.
    const edge = l.classList.contains('g2__head') || l.classList.contains('g2__foot');
    const next = rows > 1 && !edge ? wrap(full, cap, rows) : clip(full, cap);
    if (l.textContent !== next) l.textContent = next;
  }
}

const fitter =
  'ResizeObserver' in window
    ? new ResizeObserver((entries) => {
        const done = new Set<string>();
        for (const e of entries) {
          const h = e.target as HTMLElement;
          const key = h.dataset.group;
          if (key && done.has(key)) continue;
          if (key) done.add(key);
          fit(h);
        }
      })
    : null;

/** Write the lines into a display host (header and footer only for a whole frame). */
function setLines(host: HTMLElement, lines: Line[], frame?: { hdr: string; ftr: string }): void {
  const screen = el('div', 'g2__screen');
  const line = (text: string, level: Level, cls = '') => {
    const n = el('div', `g2__line l${level} ${cls}`.trim(), text);
    n.dataset.full = text;
    return n;
  };
  if (frame) {
    const body = el('div', 'g2__body');
    body.append(...lines.map((l) => line(lineText(l), lineLevel(l, 4))));
    screen.append(line(frame.hdr, 3, 'g2__head'), body, line(frame.ftr, 2, 'g2__foot'));
  } else {
    screen.append(...lines.map((l) => line(lineText(l), lineLevel(l, 4))));
  }
  const parts = [frame?.hdr, ...lines.map(lineText), frame?.ftr].filter((p): p is string => !!p && !!p.trim());
  host.setAttribute('aria-label', `Glasses display: ${parts.join('. ')}`);
  host.replaceChildren(screen);
  fit(host);
}

function display(host: HTMLElement, opts: { wrap?: number; group?: string } = {}): HTMLElement {
  host.classList.add('g2', 'g2--fit');
  host.setAttribute('role', 'img');
  host.setAttribute('aria-roledescription', 'glasses display');
  if (opts.wrap) host.dataset.wrap = String(opts.wrap);
  if (opts.group) host.dataset.group = opts.group;
  fitter?.observe(host);
  return host;
}

/** Type the lines in, one after another, as the glasses receive them. Returns when the last one starts. */
function typeIn(host: HTMLElement, delay = 0, pace = 0.55): number {
  if (!motion) {
    host.classList.add('is-in');
    return 0;
  }
  let t = delay;
  for (const line of $$('.g2__line', host)) {
    const n = Math.max(1, (line.textContent ?? '').length);
    const dur = Math.min(640, Math.max(200, n * 13));
    line.style.setProperty('--ld', `${Math.round(t)}ms`);
    line.style.setProperty('--lt', `${dur}ms`);
    line.style.setProperty('--ls', String(n));
    t += dur * pace;
  }
  host.classList.remove('is-in');
  void host.offsetWidth;
  host.classList.add('is-in');
  return t;
}

/** The phone strips type in as they enter, chained so they do not all start at once. */
function chainStrips(hosts: HTMLElement[]): void {
  if (!motion) return hosts.forEach((h) => h.classList.add('is-in'));
  let end = 0;
  onEnter(hosts, (h) => {
    const t0 = performance.now();
    const t = typeIn(h, Math.max(0, end - t0) + 200);
    end = t0 + t * 0.6;
  }, 0.6);
}

/* ------------------------------------------------------------------------ */
/* The console                                                              */
/* ------------------------------------------------------------------------ */

interface Feature {
  n: string;
  title: string;
  key: string;
  meta: HTMLElement;
  body: HTMLElement;
  panel: Panel;
}

export function initFeatures(): void {
  const root = document.querySelector<HTMLElement>('[data-features]');
  const stack = root?.querySelector<HTMLElement>('.feat__stack');
  if (!root || !stack) return;

  /* Narrow: the stacked list in the page, one strip per item. */
  const items = $$('.feat__item', stack);
  const features: Feature[] = items.map((li) => {
    const host = li.querySelector<HTMLElement>('[data-frame]')!;
    const key = host.dataset.frame ?? '';
    display(host, { group: 'strips' });
    setLines(host, strip(key));
    return {
      n: li.querySelector('.feat__n')?.textContent ?? '',
      title: li.querySelector('.feat__item-t')?.textContent ?? '',
      key,
      meta: li.querySelector<HTMLElement>('.feat__item-meta')!,
      body: li.querySelector<HTMLElement>('.feat__item-b')!,
      panel: panelFor(key),
    };
  });
  if (!features.length) return;
  chainStrips($$('.g2--fit', stack));

  /* Wide: the index and one display. */
  const deck = el('div', 'feat__deck');
  const list = el('div', 'feat__list');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-orientation', 'vertical');
  list.setAttribute('aria-label', 'Features');

  const stage = el('div', 'feat__stage');
  const bar = el('div', 'feat__bar');
  bar.setAttribute('aria-hidden', 'true');
  const count = el('span', 'feat__count');
  const segs = el('div', 'feat__segs');
  const segEls = features.map(() => {
    const s = el('span', 'feat__seg');
    s.append(el('span', 'feat__seg-fill'));
    segs.append(s);
    return s;
  });
  bar.append(count, segs);

  const panel = el('div', 'feat__panel');
  panel.id = 'features-panel';
  panel.setAttribute('role', 'tabpanel');
  panel.tabIndex = 0;
  const housing = el('div', 'feat__housing');
  const host = display(el('div', 'feat__display'), { wrap: 2 });
  housing.append(host);
  const readout = el('div', 'feat__readout');
  panel.append(housing, readout);
  // Announces a selection the reader made (click or key), never the auto-advance or a hover.
  const status = el('p', 'feat__sr');
  status.setAttribute('aria-live', 'polite');
  stage.append(bar, panel, status);

  const tabs = features.map((f, i) => {
    const b = el('button', 'feat__tab');
    b.type = 'button';
    b.id = `features-tab-${i}`;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', panel.id);
    const tag = f.meta.querySelector('.tag')?.textContent ?? '';
    b.append(el('span', 'feat__n', f.n), el('span', 'feat__tab-t', f.title), el('span', 'feat__tab-tag', tag), el('span', 'feat__prog'));
    b.style.setProperty('--i', String(i));
    list.append(b);
    return b;
  });
  deck.append(list, stage);
  stack.before(deck);
  root.dataset.ready = '';

  let index = -1;
  let elapsed = 0;
  let last = 0;
  let raf = 0;
  let auto = motion;
  let hovering = false;
  let focused = false;
  let inView = false;
  let seen = !motion;

  function select(i: number, announce = false): void {
    const to = (i + features.length) % features.length;
    if (to === index) return;
    index = to;
    elapsed = 0;
    const f = features[index];
    tabs.forEach((b, bi) => {
      const on = bi === index;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      b.style.setProperty('--p', '0');
    });
    segEls.forEach((s, si) => {
      s.dataset.state = si < index ? 'done' : si === index ? 'on' : '';
      s.style.setProperty('--p', si < index ? '1' : '0');
    });
    panel.setAttribute('aria-labelledby', tabs[index].id);
    count.textContent = `${f.n} / ${String(features.length).padStart(2, '0')}`;
    setLines(host, f.panel.main, f.panel);

    const next = el('div', 'feat__readout-in');
    const meta = f.meta.cloneNode(true) as HTMLElement;
    meta.className = 'feat__readout-meta';
    const body = f.body.cloneNode(true) as HTMLElement;
    body.className = 'feat__readout-b';
    next.append(meta, el('h3', 'feat__readout-t', f.title), body);
    readout.replaceChildren(next);
    if (announce) status.textContent = `${f.title}. ${f.body.textContent ?? ''}`;
    if (motion && seen) {
      typeIn(host, 60, 0.4);
      next.classList.add('is-new');
    } else if (!motion) host.classList.add('is-in');
  }

  function tick(now: number): void {
    const dt = last ? now - last : 0;
    last = now;
    elapsed += dt;
    const p = String(Math.min(1, elapsed / DWELL));
    tabs[index].style.setProperty('--p', p);
    segEls[index].style.setProperty('--p', p);
    if (elapsed >= DWELL) select(index + 1);
    raf = requestAnimationFrame(tick);
  }

  function sync(): void {
    cancelAnimationFrame(raf);
    last = 0;
    const running = auto && inView && seen && !hovering && !focused && !document.hidden;
    root!.dataset.auto = auto ? (running ? 'running' : 'paused') : 'off';
    if (running) raf = requestAnimationFrame(tick);
  }

  /** A click or a key: the reader is choosing now, so the auto-advance stops for good. */
  function take(i: number): void {
    auto = false;
    tabs.forEach((x) => x.style.setProperty('--p', '0'));
    select(i, true);
    sync();
  }

  tabs.forEach((b, i) => {
    b.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') select(i);
    });
    b.addEventListener('click', () => take(i));
    b.addEventListener('focus', () => select(i));
    b.addEventListener('keydown', (e) => {
      const map: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 };
      if (!(e.key in map)) return;
      e.preventDefault();
      const to = (map[e.key] + tabs.length) % tabs.length;
      take(to);
      tabs[to].focus();
    });
  });
  deck.addEventListener('pointerenter', () => {
    hovering = true;
    sync();
  });
  deck.addEventListener('pointerleave', () => {
    hovering = false;
    sync();
  });
  deck.addEventListener('focusin', () => {
    focused = true;
    sync();
  });
  deck.addEventListener('focusout', (e) => {
    if (deck.contains(e.relatedTarget as Node)) return;
    focused = false;
    sync();
  });
  document.addEventListener('visibilitychange', sync);

  select(0);

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => {
      inView = e.isIntersecting;
      sync();
    }, { threshold: 0.35 }).observe(deck);
  } else inView = true;

  if (motion) {
    // The first frame waits, unwritten, until the console enters; then it powers on and types in.
    onEnter([deck], () => {
      seen = true;
      root.classList.add('is-seen');
      host.classList.add('is-scan');
      typeIn(host, 520, 0.5);
      sync();
    }, 0.3);
  } else {
    root.classList.add('is-seen');
    sync();
  }

  // Plex Mono may arrive after the first fit; the maths does not depend on it, but the widths can.
  document.fonts?.ready.then(() => $$('.g2--fit', root).forEach(fit));
}
