/**
 * Line icons for the console, drawn for this app: 20 px grid, 1.5 px stroke, no fills.
 * Inline SVG only, because the page ships inside the glasses package and loads nothing from outside.
 */

const PATHS = {
  overview: 'M3 4.5h14v11H3z M3 9h14 M9.5 9v6.5',
  signals: 'M2 10.5h3l2-5.5 3 10 2.5-7 1.5 2.5h4',
  'position-alerts': 'M10 3.5 17.5 16h-15z M10 8.5v3.6 M10 14.1v.2',
  'price-alerts': 'M5.5 14V9.2a4.5 4.5 0 0 1 9 0V14l1.5 1.5H4z M8.4 17.3a1.7 1.7 0 0 0 3.2 0',
  safety: 'M10 2.8 16 5v4.6c0 3.6-2.4 6.3-6 7.6-3.6-1.3-6-4-6-7.6V5z M7.4 10l1.9 1.9 3.4-3.7',
  receipts: 'M5 2.8h10v14.4l-2-1.3-1.5 1.3-1.5-1.3-1.5 1.3-1.5-1.3-2 1.3z M7.5 7h5 M7.5 10h5',
  wallet: 'M3 6.5h12.5A1.5 1.5 0 0 1 17 8v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 15z M3 7V5.5A1.5 1.5 0 0 1 4.5 4H14 M13.4 11.5h.2',
  ask: 'M3.5 4.5h13v9h-7l-3.5 3v-3h-2.5z',
  digest: 'M4 5.5h12 M4 10h12 M4 14.5h7',
  pairing: 'M8.6 11.4a3 3 0 0 0 4.2 0l2.4-2.4A3 3 0 0 0 11 4.8l-1 1 M11.4 8.6a3 3 0 0 0-4.2 0L4.8 11A3 3 0 0 0 9 15.2l1-1',
  services: 'M3.5 4h13v5h-13z M3.5 11h13v5h-13z M6.2 6.5h.2 M6.2 13.5h.2',
  more: 'M4.5 10h.2 M9.9 10h.2 M15.3 10h.2',
  'panel-close': 'M3 4h14v12H3z M7.5 4v12 M13.5 8l-2 2 2 2',
  'panel-open': 'M3 4h14v12H3z M7.5 4v12 M11.5 8l2 2-2 2',
  'display-show': 'M2.5 10c1.7-3.2 4.3-5 7.5-5s5.8 1.8 7.5 5c-1.7 3.2-4.3 5-7.5 5s-5.8-1.8-7.5-5z M10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  'display-hide': 'M2.5 10c1.7-3.2 4.3-5 7.5-5s5.8 1.8 7.5 5c-1.7 3.2-4.3 5-7.5 5s-5.8-1.8-7.5-5z M10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z M3.5 3.5l13 13',
  person:'M10 10a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 10 10z M4 16.5c.6-2.6 3-4 6-4s5.4 1.4 6 4',
  unpair: 'M8 4H4.5v12H8 M11.5 6.5 15 10l-3.5 3.5 M15 10H7.5',
  unlink: 'M8.6 11.4a3 3 0 0 0 4.2 0l2.4-2.4A3 3 0 0 0 11 4.8l-1 1 M11.4 8.6a3 3 0 0 0-4.2 0L4.8 11A3 3 0 0 0 9 15.2l1-1 M3.5 3.5l13 13',
  manual: 'M4 3.5h9.5A2.5 2.5 0 0 1 16 6v10.5H6.5A2.5 2.5 0 0 1 4 14z M4 14a2.5 2.5 0 0 1 2.5-2.5H16 M7.5 7h5',
  arrow: 'M4 10h11 M11 6l4 4-4 4',
  chevron: 'M8 5.5 12.5 10 8 14.5',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, cls = ''): string {
  return `<svg class="ico${cls ? ` ${cls}` : ''}" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${PATHS[name]}" /></svg>`;
}
