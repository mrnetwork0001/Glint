/**
 * Console navigation: the desktop sidebar that folds into an icon rail, and the phone tab bar.
 *
 * - Groups follow the wearer's workflow (live, act, know, set up), each under a hairline label.
 * - Badges are live counts pushed in by main.ts; an urgent count is drawn in the danger colour.
 * - Collapsed: icons only, group labels become short dividers, badges become dots and a tooltip
 *   carries the name and the exact count.
 * - The open/collapsed choice is kept in localStorage; `[` toggles it (never while typing).
 * - Below 1100 px the rail is forced (a 1024 px window gets it); below 900 px the sidebar is hidden and the tab bar takes over.
 * - The tab bar shows live counts as small badges; More carries the urgent count of the views it lists.
 *
 * Plain DOM, no framework: the markup is written once and patched in place, so focus is never lost.
 */
import { icon, type IconName } from './icons.ts';
import { viewHref, type ViewId } from './router.ts';

export interface NavItem {
  id: ViewId;
  label: string;
  /** Short label for the phone tab bar. */
  short?: string;
  /** What the count counts, for the tooltip and the accessible name ("3 signals"). */
  unit?: string;
  /** What the view is for, in one line (the phone "More" list). */
  about: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  { label: '', items: [{ id: 'overview', label: 'Overview', short: 'Home', about: 'What is on the glasses and what needs you' }] },
  {
    label: 'Live',
    items: [
      { id: 'signals', label: 'Signals', unit: 'on the glasses', about: 'Messages you can act on' },
      { id: 'position-alerts', label: 'Position alerts', unit: 'open', about: 'Positions near liquidation or a stop' },
      { id: 'price-alerts', label: 'Price alerts', unit: 'active', about: 'Levels the server is watching' },
    ],
  },
  {
    label: 'Act',
    items: [
      { id: 'safety', label: 'Safety checks', short: 'Checks', about: 'The nine checks before anything is sent, plus a balance check on wallet payments' },
      { id: 'receipts', label: 'Receipts', unit: 'from the server', about: 'What was sent, and what came back' },
    ],
  },
  {
    label: 'Know',
    items: [
      { id: 'wallet', label: 'Wallet', about: 'Balances, positions and the liquidation meter' },
      { id: 'ask', label: 'Ask Glint', about: 'Read-only questions and thread summaries' },
      { id: 'digest', label: 'Digest', unit: 'held back', about: 'Chatter kept off the glasses' },
    ],
  },
  {
    label: 'Setup',
    items: [
      { id: 'pairing', label: 'Pairing', about: 'Link this device to your Telegram account' },
      { id: 'services', label: 'Services', about: 'What the server is connected to, and the limits' },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Group label and position of a view, for its eyebrow ("03 · Live"). */
export function navMeta(view: ViewId): { index: number; group: string; item: NavItem | null } {
  const index = NAV_ITEMS.findIndex((i) => i.id === view);
  const group = NAV_GROUPS.find((g) => g.items.some((i) => i.id === view))?.label ?? '';
  return { index, group, item: NAV_ITEMS[index] ?? null };
}

/** The phone tab bar: home, the three sections used most while wearing the glasses, and More. */
export const TAB_IDS: ViewId[] = ['overview', 'signals', 'safety', 'wallet', 'more'];

/** Views the phone More page lists. Pairing is reached through the account row at its top. */
export const MORE_IDS: ViewId[] = NAV_ITEMS.filter((i) => !TAB_IDS.includes(i.id)).map((i) => i.id);

export interface NavCount {
  /** Neutral count. */
  count?: number;
  /** Count of things that need the wearer now (drawn in the danger colour). */
  urgent?: number;
  /** A quiet word next to the label, e.g. "open" while the safety check is on the display. */
  flag?: string;
  flagTone?: 'signal' | 'danger';
}

export type NavCounts = Partial<Record<ViewId, NavCount>>;

const STORE_KEY = 'glint.sidebar';
const WIDE_QUERY = '(min-width: 1100px)';

export const MARK = `<svg class="brand__mark" viewBox="0 0 22 14" width="26" height="17" aria-hidden="true" focusable="false">
  <rect x="0.75" y="0.75" width="20.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.5" />
  <rect x="12.5" y="4" width="5.5" height="6" class="brand__pixel" />
</svg>`;

export function brandHtml(cls = ''): string {
  return `<a class="brand${cls ? ` ${cls}` : ''}" href="/landing/" aria-label="Glint, back to the operating manual">${MARK}<span class="brand__name">Glint</span><span class="brand__doc">Console</span></a>`;
}

function itemHtml(it: NavItem): string {
  return `<li>
    <a class="nav__item" href="${viewHref(it.id)}" data-nav="${it.id}">
      <span class="nav__icon">${icon(it.id as IconName)}<span class="nav__dot" hidden></span></span>
      <span class="nav__label">${it.label}</span>
      <span class="nav__flag" hidden></span>
      <span class="nav__badge" hidden></span>
    </a>
  </li>`;
}

export function sidebarHtml(): string {
  return `<aside class="side" id="side" aria-label="Console navigation">
    <div class="side__top">
      ${brandHtml()}
      <button type="button" class="side__toggle" id="side-toggle">${icon('panel-close', 'ico--close')}${icon('panel-open', 'ico--open')}</button>
    </div>
    <nav class="nav" aria-label="Views">
      ${NAV_GROUPS.map(
        (g) => `<div class="nav__group">
          ${g.label ? `<p class="nav__heading"><span class="nav__heading-t">${g.label}</span><span class="nav__rule" aria-hidden="true"></span></p>` : ''}
          <ul>${g.items.map(itemHtml).join('')}</ul>
        </div>`
      ).join('')}
    </nav>
    <div class="side__foot">
      <div class="side__status" id="side-status" role="status" aria-label="Connection and data"></div>
      <div class="side__person" id="side-person"></div>
      <a class="side__manual" href="/landing/" data-tip="Operating manual">${icon('manual')}<span class="side__manual-t">Operating manual</span></a>
    </div>
  </aside>`;
}

export function tabbarHtml(): string {
  return `<nav class="tabbar" aria-label="Views">
    ${TAB_IDS.map((id) => {
      const it = NAV_ITEMS.find((i) => i.id === id);
      const label = id === 'more' ? 'More' : (it?.short ?? it?.label ?? id);
      return `<a class="tabbar__item" href="${viewHref(id)}" data-nav="${id}">
        <span class="tabbar__icon">${icon(id as IconName)}<span class="nav__dot" hidden></span><span class="nav__badge tabbar__badge" hidden></span></span>
        <span class="tabbar__label">${label}</span>
      </a>`;
    }).join('')}
  </nav>`;
}

/** One row of a phone list: icon in a circle, title, one plain line. The whole row is the link. */
export function rowHtml(href: string, name: IconName, title: string, about: string, attrs = ''): string {
  return `<a class="row" href="${href}"${attrs}>
    <span class="row__icon">${icon(name)}</span>
    <span class="row__body"><span class="row__title">${title}</span><span class="row__sub">${about}</span></span>
  </a>`;
}

/** Rows of the phone "More" view: every view the tab bar has no room for, grouped as in the sidebar. */
export function moreRowsHtml(): string {
  return NAV_GROUPS.filter((g) => g.label)
    .map((g) => {
      const items = g.items.filter((i) => MORE_IDS.includes(i.id) && i.id !== 'pairing');
      if (!items.length) return '';
      return `<section class="list-group" aria-label="${g.label}">
        <p class="nav__heading nav__heading--more"><span class="nav__heading-t">${g.label}</span><span class="nav__rule" aria-hidden="true"></span></p>
        <ul class="rows">${items
          .map((it) => `<li>${rowHtml(viewHref(it.id), it.id as IconName, `${it.label}<span class="nav__badge" hidden></span>`, it.about, ` data-nav="${it.id}"`)}</li>`)
          .join('')}</ul>
      </section>`;
    })
    .join('');
}

function countText(it: NavItem, c: NavCount | undefined): string {
  if (!c) return '';
  const parts: string[] = [];
  if (c.urgent) parts.push(`${c.urgent} ${it.id === 'position-alerts' ? 'open' : 'urgent'}`);
  else if (c.count) parts.push(`${c.count}${it.unit ? ` ${it.unit}` : ''}`);
  if (c.flag) parts.push(c.flag);
  return parts.join(' · ');
}

/** Pushes the active view and the live counts into the sidebar, the tab bar and the More list. */
export function setNavState(active: ViewId, counts: NavCounts): void {
  // The More tab stands for the views it lists: their urgent count, and a dot when one of them has news.
  const moreUrgent = MORE_IDS.reduce((n, v) => n + (counts[v]?.urgent ?? 0), 0);
  const moreFlag = MORE_IDS.some((v) => counts[v]?.flag);
  const moreCount: NavCount = { urgent: moreUrgent, flag: moreFlag ? 'new' : undefined, flagTone: 'signal' };
  document.querySelectorAll<HTMLAnchorElement>('[data-nav]').forEach((a) => {
    const id = a.dataset.nav as ViewId;
    const it = NAV_ITEMS.find((i) => i.id === id);
    const tab = a.classList.contains('tabbar__item');
    const c = tab && id === 'more' ? moreCount : counts[id];
    // On a phone the views outside the tab bar are reached through More, so More is "current" for them.
    const isActive = id === active || (tab && id === 'more' && !TAB_IDS.includes(active));
    if (isActive) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');

    if (it) {
      const extra = countText(it, c);
      const name = extra ? `${it.label} · ${extra}` : it.label;
      if (a.classList.contains('nav__item')) {
        if (a.getAttribute('aria-label') !== name) a.setAttribute('aria-label', name);
        a.dataset.tip = name;
      }
      if (tab) {
        const label = extra ? `${it.short ?? it.label} · ${extra}` : (it.short ?? it.label);
        if (a.getAttribute('aria-label') !== label) a.setAttribute('aria-label', label);
      }
    } else if (tab && id === 'more') {
      const label = moreUrgent ? `More · ${moreUrgent} urgent` : 'More';
      if (a.getAttribute('aria-label') !== label) a.setAttribute('aria-label', label);
    }

    const badge = a.querySelector<HTMLElement>('.nav__badge');
    if (badge) {
      const n = c?.urgent || c?.count || 0;
      const text = n ? String(n) : '';
      if (badge.textContent !== text) badge.textContent = text;
      badge.hidden = !n;
      badge.classList.toggle('nav__badge--urgent', Boolean(c?.urgent));
    }
    const flag = a.querySelector<HTMLElement>('.nav__flag');
    if (flag) {
      const text = c?.flag ?? '';
      if (flag.textContent !== text) flag.textContent = text;
      flag.hidden = !text;
      flag.classList.toggle('nav__flag--danger', c?.flagTone === 'danger');
    }
    const dot = a.querySelector<HTMLElement>('.nav__dot');
    if (dot) {
      const kind = c?.urgent || c?.flagTone === 'danger' ? 'urgent' : c?.flag ? 'signal' : c?.count ? 'count' : '';
      dot.hidden = !kind;
      dot.className = `nav__dot${kind ? ` nav__dot--${kind}` : ''}`;
    }
  });
}

/** Wires the collapse toggle, the `[` key, the forced rail below 1100 px and the rail tooltips. */
export function mountSidebar(): void {
  const side = document.getElementById('side');
  const toggle = document.getElementById('side-toggle') as HTMLButtonElement | null;
  const tip = document.getElementById('nav-tip');
  if (!side || !toggle) return;

  let userCollapsed = false;
  try {
    userCollapsed = localStorage.getItem(STORE_KEY) === 'collapsed';
  } catch {
    // No storage: the sidebar simply starts open.
  }
  const wide = window.matchMedia(WIDE_QUERY);
  const isCollapsed = () => userCollapsed || !wide.matches;

  const apply = () => {
    const collapsed = isCollapsed();
    side.dataset.state = collapsed ? 'collapsed' : 'open';
    // Below 1100 px the rail is the only state, so the toggle would do nothing.
    toggle.hidden = !wide.matches;
    toggle.setAttribute('aria-label', collapsed ? 'Expand the sidebar' : 'Collapse the sidebar');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = `${collapsed ? 'Expand' : 'Collapse'}  [`;
    if (!collapsed) hideTip();
  };
  const flip = () => {
    if (!wide.matches) return;
    userCollapsed = !userCollapsed;
    try {
      localStorage.setItem(STORE_KEY, userCollapsed ? 'collapsed' : 'open');
    } catch {
      // Not remembered, still toggled.
    }
    apply();
  };

  toggle.addEventListener('click', flip);
  wide.addEventListener('change', apply);
  window.addEventListener('keydown', (e) => {
    if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    flip();
  });

  // Rail tooltips. One fixed element, because the scrolling nav would clip a tooltip of its own.
  function hideTip(): void {
    tip?.classList.remove('is-on');
  }
  const showTip = (el: HTMLElement) => {
    if (!tip || !isCollapsed() || !el.dataset.tip) return;
    const box = el.getBoundingClientRect();
    tip.textContent = el.dataset.tip;
    tip.style.top = `${Math.round(box.top + box.height / 2)}px`;
    tip.style.left = `${Math.round(side.getBoundingClientRect().right + 10)}px`;
    tip.classList.add('is-on');
  };
  const tipTarget = (e: Event) => (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]') ?? null;
  side.addEventListener('mouseover', (e) => {
    const el = tipTarget(e);
    if (el) showTip(el);
    else hideTip();
  });
  side.addEventListener('mouseleave', hideTip);
  side.addEventListener('focusin', (e) => {
    const el = tipTarget(e);
    if (el) showTip(el);
    else hideTip();
  });
  side.addEventListener('focusout', hideTip);
  side.querySelector('.nav')?.addEventListener('scroll', hideTip, { passive: true });

  apply();
}
