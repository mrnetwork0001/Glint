import { continueRender, delayRender, staticFile } from "remotion";

/** Glint's own faces (src/design/fonts.css), self-hosted from landing/fonts/ (OFL). */
const FACES: [string, string, string, string][] = [
  ["Geist", "fonts/geist-sans-latin-300-normal.woff2", "300", "normal"],
  ["Geist", "fonts/geist-sans-latin-400-normal.woff2", "400", "normal"],
  ["Geist", "fonts/geist-sans-latin-500-normal.woff2", "500", "normal"],
  ["Instrument Serif", "fonts/instrument-serif-latin-400-italic.woff2", "400", "italic"],
  ["IBM Plex Mono", "fonts/ibm-plex-mono-latin-400-normal.woff2", "400", "normal"],
  ["IBM Plex Mono", "fonts/ibm-plex-mono-latin-500-normal.woff2", "500", "normal"],
];
if (typeof document !== "undefined") {
  const h = delayRender("fonts");
  Promise.all(FACES.map(([fam, file, weight, style]) => {
    const f = new FontFace(fam, `url(${staticFile(file)}) format("woff2")`, { weight, style });
    (document.fonts as unknown as { add: (x: FontFace) => void }).add(f);
    return f.load();
  })).then(() => continueRender(h)).catch(() => continueRender(h));
}

export const sans = `"Geist", "Helvetica Neue", Arial, sans-serif`;
export const display = sans;
export const serif = `"Instrument Serif", Georgia, serif`;
export const mono = `"IBM Plex Mono", Menlo, monospace`;

/** Glint's "dark glass" tokens (src/design/tokens.css). */
export const C = {
  bg: "#0c0b09",
  raised: "#14120f",
  raised2: "#1b1916",
  sunken: "#080706",
  ink: "#f1ece1",
  body: "#c9c3b6",
  muted: "#9a9488",
  faint: "#878175",
  line: "#2a2723",
  lineFaint: "#1b1916",
  lineStrong: "#4a453d",
  lineBright: "#8b857a",
  accent: "#f26a2e",
  accentHover: "#ff7f45",
  accentDim: "#8a3d1c",
  onAccent: "#140a04",
  positive: "#6fcf97",
  negative: "#f0705f",
  warning: "#e3b341",
  info: "#9db4cc",
  bone: "#ece6d9",
  /** G2 phosphor: inside the glasses display only. */
  g2: "#4df08f",
  g2dim: "#2a8d54",
};

export type Tone = "dark" | "light" | "brand";
export const TONE: Record<Tone, { bg: string; ink: string; muted: string; line: string; pill: string }> = {
  dark: { bg: C.bg, ink: C.ink, muted: C.muted, line: "rgba(241,236,225,0.14)", pill: "rgba(12,11,9,0.72)" },
  light: { bg: C.bone, ink: "#0c0b09", muted: "rgba(12,11,9,0.55)", line: "rgba(12,11,9,0.14)", pill: "rgba(236,230,217,0.86)" },
  brand: { bg: C.accent, ink: "#140a04", muted: "rgba(20,10,4,0.66)", line: "rgba(20,10,4,0.22)", pill: "rgba(20,10,4,0.18)" },
};
