/**
 * Console views and hash routing.
 *
 * One view per sidebar item, addressed as `#/signals`. Every view stays in the DOM (the render
 * functions in main.ts write to them whether or not they are visible); the router only decides
 * which one is shown. The last view is remembered in localStorage and restored when the page is
 * opened without a hash. `more` exists on phones only: a wide window falls back to the overview.
 */

export const VIEW_IDS = [
  'overview',
  'signals',
  'position-alerts',
  'price-alerts',
  'safety',
  'receipts',
  'wallet',
  'ask',
  'digest',
  'pairing',
  'services',
  'more',
] as const;

export type ViewId = (typeof VIEW_IDS)[number];

const STORE_KEY = 'glint.view';
export const PHONE_QUERY = '(max-width: 899.98px)';

export function isViewId(v: string | null | undefined): v is ViewId {
  return Boolean(v) && (VIEW_IDS as readonly string[]).includes(v as string);
}

export function viewHref(view: ViewId): string {
  return `#/${view}`;
}

/** The view a hash names, or null for anything else (in-page anchors such as `#main` are left alone). */
export function viewFromHash(hash: string): ViewId | null {
  const m = /^#\/([a-z-]+)$/.exec(hash);
  return m && isViewId(m[1]) ? m[1] : null;
}

function remembered(): ViewId | null {
  try {
    const v = localStorage.getItem(STORE_KEY);
    return isViewId(v) ? v : null;
  } catch {
    return null;
  }
}

function remember(view: ViewId): void {
  try {
    localStorage.setItem(STORE_KEY, view);
  } catch {
    // Storage can be unavailable (private mode, the glasses WebView): the view is just not remembered.
  }
}

export interface Router {
  current(): ViewId;
  go(view: ViewId): void;
}

/**
 * Starts routing. `onChange` runs once for the first view and then on every change;
 * `userNavigation` is false for the first call and for the phone/desktop fallback.
 */
export function startRouter(onChange: (view: ViewId, userNavigation: boolean) => void): Router {
  const phone = window.matchMedia(PHONE_QUERY);
  /** Phone-only views fall back to the overview on a wide window. */
  const fit = (v: ViewId): ViewId => (v === 'more' && !phone.matches ? 'overview' : v);

  // A deep link wins. Without one, a wide window reopens the last view and a phone opens on the overview.
  let view: ViewId = fit(viewFromHash(location.hash) ?? (phone.matches ? 'overview' : (remembered() ?? 'overview')));

  const apply = (next: ViewId, user: boolean) => {
    view = fit(next);
    if (view !== 'more') remember(view);
    onChange(view, user);
  };

  window.addEventListener('hashchange', () => {
    const next = viewFromHash(location.hash);
    if (next && fit(next) !== view) apply(next, true);
  });
  phone.addEventListener('change', () => {
    if (fit(view) !== view) apply(view, false);
  });

  apply(view, false);
  return {
    current: () => view,
    go: (next) => {
      if (location.hash === viewHref(next)) apply(next, true);
      else location.hash = viewHref(next);
    },
  };
}
