/**
 * The glasses panel folds away: on a wide window to a slim rail at the right edge of the content,
 * in the band above the view (narrower windows and phones) to one slim row under the top bar.
 *
 * - Folding only hides markup. The HUD, its timers and the stream keep running and keep writing
 *   into the hidden display, so expanding shows the frame that is current at that moment.
 * - The choice is kept in localStorage (`glint.display` = open | collapsed); `]` toggles it,
 *   mirroring the sidebar's `[` (never while typing, never with a modifier key).
 * - Without a stored choice a wide window starts open. A phone starts open on Home, Signals and
 *   Safety checks, where the display is the point of the view, and folded on every other view.
 * - The panel never opens by itself: attention states are drawn on the rail or strip instead.
 *
 * Plain DOM, no framework.
 */
import { PHONE_QUERY, type ViewId } from './router.ts';

const STORE_KEY = 'glint.display';
type Choice = 'open' | 'collapsed';

/** Views where a phone shows the whole display until the wearer decides otherwise. */
const PHONE_OPEN_VIEWS: ReadonlySet<ViewId> = new Set<ViewId>(['overview', 'signals', 'safety']);

export interface DisplayPanel {
  /** Tells the panel which view is on screen (the phone default depends on it). */
  setView(view: ViewId): void;
  isCollapsed(): boolean;
}

function readChoice(): Choice | null {
  try {
    const v = localStorage.getItem(STORE_KEY);
    return v === 'open' || v === 'collapsed' ? v : null;
  } catch {
    return null;
  }
}

function writeChoice(v: Choice): void {
  try {
    localStorage.setItem(STORE_KEY, v);
  } catch {
    // No storage (private mode, the glasses WebView): toggled for this visit only.
  }
}

export function mountDisplayPanel(initialView: ViewId): DisplayPanel {
  const aside = document.getElementById('glasses');
  const toggle = document.getElementById('display-toggle') as HTMLButtonElement | null;
  const mini = document.getElementById('display-mini-open') as HTMLButtonElement | null;
  const tip = document.getElementById('nav-tip');
  const phone = window.matchMedia(PHONE_QUERY);
  let view = initialView;
  let choice = readChoice();

  const isCollapsed = (): boolean => (choice ? choice === 'collapsed' : phone.matches && !PHONE_OPEN_VIEWS.has(view));

  const apply = () => {
    if (!aside || !toggle) return;
    const collapsed = isCollapsed();
    const state = collapsed ? 'collapsed' : 'open';
    if (aside.dataset.display !== state) aside.dataset.display = state;
    const label = collapsed ? 'Show display' : 'Hide display';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', label);
    toggle.dataset.tip = `${label}  ]`;
    // Folded, the rail's own tooltip names it; open, the plain title does (phones have no hover).
    if (collapsed || phone.matches) toggle.removeAttribute('title');
    else toggle.title = `${label}  ]`;
    const t = toggle.querySelector('.dsp-toggle__t');
    if (t && t.textContent !== label) t.textContent = label;
    mini?.setAttribute('aria-expanded', String(!collapsed));
    if (!collapsed) hideTip();
  };

  const set = (next: Choice) => {
    choice = next;
    writeChoice(next);
    apply();
  };
  const flip = () => set(isCollapsed() ? 'open' : 'collapsed');

  toggle?.addEventListener('click', flip);
  // The mini display is the other way back in. It disappears on opening, so focus moves to the toggle.
  mini?.addEventListener('click', () => {
    set('open');
    toggle?.focus({ preventScroll: true });
  });
  phone.addEventListener('change', apply);
  window.addEventListener('keydown', (e) => {
    if (e.key !== ']' || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    flip();
  });

  // Tooltips of the folded rail and strip: the shared fixed tooltip, placed beside the control.
  function hideTip(): void {
    tip?.classList.remove('is-on');
  }
  const showTip = (el: HTMLElement) => {
    if (!tip || !aside || !isCollapsed() || phone.matches || !el.dataset.tip) return;
    tip.textContent = el.dataset.tip;
    const box = el.getBoundingClientRect();
    const rail = aside.getBoundingClientRect();
    // On the rail (a tall, narrow column) the tip sits to its left; on the slim row, under the control.
    if (rail.height > rail.width) {
      tip.style.transform = 'translate(-100%, -50%)';
      tip.style.top = `${Math.round(box.top + box.height / 2)}px`;
      tip.style.left = `${Math.round(rail.left - 10)}px`;
    } else {
      tip.style.transform = 'translate(-50%, 0)';
      tip.style.top = `${Math.round(box.bottom + 8)}px`;
      tip.style.left = `${Math.round(box.left + box.width / 2)}px`;
    }
    tip.classList.add('is-on');
  };
  const tipTarget = (e: Event) => (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]') ?? null;
  const onOver = (e: Event) => {
    const el = tipTarget(e);
    if (el && aside?.contains(el)) showTip(el);
    else hideTip();
  };
  aside?.addEventListener('mouseover', onOver);
  aside?.addEventListener('focusin', onOver);
  aside?.addEventListener('mouseleave', hideTip);
  aside?.addEventListener('focusout', hideTip);
  aside?.addEventListener('scroll', hideTip, { passive: true });
  window.addEventListener('scroll', hideTip, { passive: true });
  // The sidebar's own tooltip code sets a transform-free position: give it back its default.
  document.getElementById('side')?.addEventListener('mouseover', () => tip?.style.removeProperty('transform'));
  document.getElementById('side')?.addEventListener('focusin', () => tip?.style.removeProperty('transform'));

  apply();
  return {
    setView(next) {
      view = next;
      apply();
    },
    isCollapsed,
  };
}
