import React from "react";
import { AbsoluteFill, Img, interpolate, random, staticFile, useCurrentFrame } from "remotion";
import { evolvePath } from "@remotion/paths";
import { C, mono, sans } from "../theme";
import { ClipPlayer, clip } from "./Footage";
import { clamp, expo, soft } from "./motion";
import { ART_LENS_L, ART_LENS_R, GlassesArt } from "./GlassesArt";
import lensJson from "../../data/lens.json";
import lensTqJson from "../../data/lens-tq.json";

const LENS = lensJson as unknown as { l: { x: number; y: number; w: number; h: number }; r: { x: number; y: number; w: number; h: number } };

/* ------------------------------------------------------------------ the mark */

/**
 * Glint's mark (landing/index.html): a lens outline with one lit pixel. `p` draws the outline,
 * `lit` lights the pixel in signal orange.
 */
export const Mark: React.FC<{ size: number; p?: number; lit?: number; color?: string; pixel?: string; style?: React.CSSProperties }> = ({ size, p = 1, lit = 1, color = C.ink, pixel = C.accent, style }) => {
  const d = "M 0.5 0.5 H 21.5 V 13.5 H 0.5 Z";
  const ev = evolvePath(Math.max(0.0001, p), d);
  return (
    <svg width={size} height={(size * 14) / 22} viewBox="0 0 22 14" style={{ overflow: "visible", ...style }}>
      <path d={d} fill="none" stroke={color} strokeWidth={1} strokeDasharray={ev.strokeDasharray} strokeDashoffset={ev.strokeDashoffset} />
      <rect x={12.5} y={4} width={5.5} height={6} fill={pixel} opacity={lit} transform={`translate(${15.25 * (1 - lit)} ${7 * (1 - lit)}) scale(${0.0001 + lit})`} style={{ transformOrigin: "15.25px 7px", transformBox: "view-box" }} />
    </svg>
  );
};

export const Wordmark: React.FC<{ size: number; p?: number; lit?: number; color?: string; name?: number; pixel?: string }> = ({ size, p = 1, lit = 1, color = C.ink, name = 1, pixel = C.accent }) => (
  <div style={{ display: "flex", alignItems: "center", gap: size * 0.32 }}>
    <Mark size={size * 1.5} p={p} lit={lit} color={color} pixel={pixel} />
    <span style={{ fontFamily: sans, fontWeight: 500, fontSize: size * 1.06, letterSpacing: "-0.03em", color, lineHeight: 1, opacity: name, clipPath: `inset(-20% ${(1 - name) * 100}% -20% 0)` }}>Glint</span>
  </div>
);

/* ------------------------------------------------------------------ the motif */

/**
 * The film's motif (from the landing hero): light leaves the lit lens pixel, travels to the display,
 * and the noisy message resolves into one evidence line. `Beam` draws the light along a curve.
 */
export const Beam: React.FC<{ a: [number, number]; b: [number, number]; p: number; bend?: number; color?: string; width?: number; fade?: number }> = ({ a, b, p, bend = 0.18, color = C.accent, width = 2, fade = 1 }) => {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const nx = -(b[1] - a[1]) * bend, ny = (b[0] - a[0]) * bend;
  const d = `M ${a[0]} ${a[1]} Q ${mx + nx} ${my + ny} ${b[0]} ${b[1]}`;
  const ev = evolvePath(Math.max(0.0001, Math.min(1, p)), d);
  const t = Math.min(1, p);
  const u = 1 - t;
  const hx = u * u * a[0] + 2 * u * t * (mx + nx) + t * t * b[0];
  const hy = u * u * a[1] + 2 * u * t * (my + ny) + t * t * b[1];
  return (
    <svg width={1920} height={1080} style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none", opacity: fade }}>
      <path d={d} stroke={color} strokeOpacity={0.9} strokeWidth={width} fill="none" strokeLinecap="round" strokeDasharray={ev.strokeDasharray} strokeDashoffset={ev.strokeDashoffset} />
      {p > 0 && p < 1 ? <circle cx={hx} cy={hy} r={width * 2.6} fill={C.ink} /> : null}
      <circle cx={a[0]} cy={a[1]} r={width * 1.8 * Math.min(1, p * 5)} fill={color} />
    </svg>
  );
};

const NOISE = "▒░#%&$@*+=/\\|<>~^:;";
/** Text that starts as noise and resolves, left to right, into `text` between `at` and `at + dur`. */
export const Resolve: React.FC<{ text: string; at: number; dur?: number; style?: React.CSSProperties; noiseColor?: string }> = ({ text, at, dur = 24, style, noiseColor }) => {
  const f = useCurrentFrame();
  const p = interpolate(f, [at, at + dur], [0, 1], clamp);
  const n = text.length;
  const done = Math.floor(p * (n + 6)) - 6;
  return (
    <span style={style}>
      {[...text].map((ch, i) => {
        if (i <= done || ch === " ") return <span key={i}>{ch}</span>;
        if (f < at - 2) return <span key={i} style={{ opacity: 0 }}>{ch}</span>;
        const r = random(`${i}-${Math.floor(f / 2)}`);
        return <span key={i} style={{ color: noiseColor, opacity: 0.55 }}>{NOISE[Math.floor(r * NOISE.length)]}</span>;
      })}
    </span>
  );
};

/* ------------------------------------------------------------------ the display */

/**
 * The 576 x 288 G2 display playing a real capture from the official Even Hub simulator.
 * Phosphor green on black: the only place the film uses green.
 */
export const G2: React.FC<{
  name: string; x: number; y: number; w: number; startFrom?: number; hold?: number; stopAt?: number; p?: number;
  label?: string; frame?: boolean; glow?: number; style?: React.CSSProperties;
}> = ({ name, x, y, w, startFrom = 0, hold = 0, stopAt, p = 1, label, frame = true, glow = 0, style }) => {
  const h = w / 2;
  const has = !!clip(name);
  return (
    <div style={{ position: "absolute", left: x, top: y, width: w, opacity: p, transform: `translateY(${(1 - p) * 24}px)`, ...style }}>
      {label ? <div style={{ fontFamily: mono, fontSize: 15, letterSpacing: "0.14em", textTransform: "uppercase", color: C.muted, marginBottom: 12, display: "flex", justifyContent: "space-between" }}><span>{label}</span><span>576 × 288</span></div> : null}
      <div style={{ position: "relative", width: w, height: h, background: "#000", boxShadow: frame ? `0 0 0 1px ${C.lineStrong}` : undefined, borderRadius: 4, overflow: "hidden" }}>
        {has ? (
          <div style={{ position: "absolute", inset: 0, filter: glow ? `drop-shadow(0 0 ${6 * glow}px rgba(77,240,143,${0.55 * glow}))` : undefined }}>
            <ClipPlayer name={name} startFrom={startFrom} hold={hold} stopAt={stopAt} style={{ width: w, height: h, mixBlendMode: "screen" }} />
          </div>
        ) : <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", color: C.g2dim, fontFamily: mono, fontSize: 18 }}>display “{name}” pending</AbsoluteFill>}
      </div>
    </div>
  );
};

/**
 * Hardware look: the glasses with Glint's real display IN the lenses.
 *  - art "even": Even's official G2 front render (unaltered), lens openings traced from its alpha
 *    channel (scripts/lensmask.mjs -> public/brand/even/g2-front-lens-*.png, data/lens.json).
 *  - art "glint": Glint's own line drawing (the "C-safe" look), lens masks from the same paths.
 * The 576 x 288 frame sits in the lens's upper-middle display zone, masked to the lens opening
 * (inset so it never covers the rim), with a slight per-lens perspective, an edge falloff, the
 * phosphor glow kept inside the clip and a faint reflection over the glass.
 * `focus` (0..1) moves the camera from the glasses' centre to the right lens; `push` zooms.
 */
type Box = { x: number; y: number; w: number; h: number };
const EVEN_LENS: Record<"l" | "r", Box> = { l: LENS.l, r: LENS.r };
const LENS_TQ = lensTqJson as unknown as { l: Box; r: Box };
/** Even render views: folded front (lenses face the camera) and three-quarter with the arms open. */
type View = "front" | "open";
const VIEWS: Record<View, { img: string; lens: Record<"l" | "r", Box>; mask: (s: "l" | "r") => string; focus: "l" | "r"; rotY: Record<"l" | "r", number>; rotZ: number; fill: number }> = {
  front: { img: "brand/even/g2-front.png", lens: EVEN_LENS, mask: (s) => `brand/even/g2-front-lens-${s}.png`, focus: "r", rotY: { l: 7, r: -7 }, rotZ: 0, fill: 0.86 },
  open: { img: "brand/even/g2-three-quarter.png", lens: LENS_TQ, mask: (s) => `brand/even/g2-tq-lens-${s}.png`, focus: "l", rotY: { l: 26, r: 34 }, rotZ: 7, fill: 0.84 },
};
const ART_MASK = (side: "l" | "r") => {
  const path = "M100 36 H246 Q268 36 268 58 V106 C268 140 246 162 212 162 H128 C94 162 72 140 72 106 V64 Q72 36 100 36 Z";
  const t = side === "l" ? "translate(0 190)" : "translate(0 190) matrix(-1 0 0 1 600 0)";
  const svgs = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 600 600'><g transform='${t}'><path d='${path}' fill='white' stroke='black' stroke-width='9'/></g></svg>`;
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svgs)}")`;
};
export const LensComposite: React.FC<{
  name: string; cx: number; cy: number; size: number; startFrom?: number; hold?: number; stopAt?: number; on?: number; push?: number; both?: boolean; sweep?: number; focus?: number; art?: "even" | "glint"; artOpacity?: number; view?: View;
}> = ({ name, cx, cy, size, startFrom = 0, hold = 0, stopAt, on = 1, push = 1, both = false, sweep = -1, focus = 0, art = "even", artOpacity = 1, view = "front" }) => {
  const k = (size / 2500) * push;
  const V = VIEWS[art === "even" ? view : "front"];
  const lenses: Record<"l" | "r", Box> = art === "even" ? V.lens : { l: ART_LENS_L, r: ART_LENS_R };
  const near = art === "even" ? V.focus : "r";
  const R = lenses[near];
  const fx = 1250 + (R.x + R.w * 0.43 - 1250) * focus, fy = 1250 + (R.y + R.h * 0.5 - 1250) * focus;
  const left = cx - fx * k, top = cy - fy * k;
  const has = !!clip(name);
  const cw = clip(name)?.width ?? 576, ch = clip(name)?.height ?? 288, px = cw / 576; // display pixels per G2 pixel
  const lens = (side: "l" | "r", amt: number) => {
    const L = lenses[side];
    const front = art !== "even" || view === "front";
    const dw = L.w * (art === "even" ? V.fill : 0.86), dh = dw / 2;
    const dx = L.x + (L.w - dw) / 2 + (front ? (side === "r" ? -1 : 1) * L.w * 0.07 : 0), dy = L.y + L.h * (front ? 0.47 : 0.5) - dh * (front ? 87 / 288 : 0.5);
    const lensMask = art === "even" ? `url(${staticFile(V.mask(side))})` : ART_MASK(side);
    const rot = art === "even" ? `rotateY(${V.rotY[side]}deg) rotateZ(${V.rotZ}deg)` : `rotateY(${side === "l" ? 7 : -7}deg)`;
    const falloff = `radial-gradient(ellipse 62% 60% at ${(dx + dw / 2) / 25}% ${(dy + dh * 0.3) / 25}%, #000 60%, rgba(0,0,0,0.8) 100%)`;
    return (
      <div key={side} style={{ position: "absolute", inset: 0, opacity: on * amt, WebkitMaskImage: `${lensMask}, ${falloff}`, WebkitMaskSize: "100% 100%, 100% 100%", WebkitMaskRepeat: "no-repeat", WebkitMaskComposite: "source-in", maskComposite: "intersect" }}>
        <div style={{ position: "absolute", left: dx * k, top: dy * k, width: dw * k, height: dh * k, transform: `perspective(${1400 * k}px) ${rot} rotateX(3deg)`, transformOrigin: "50% 45%" }}>
          {/* A soft dark backing behind the display, so text that crosses the temple arm or a bright
              part of the frame stays readable (the waveguide is additive; this stands in for contrast). */}
          <div style={{ position: "absolute", inset: "-14% -10%", background: "radial-gradient(closest-side at 50% 46%, rgba(0,0,0,0.72) 50%, rgba(0,0,0,0.42) 78%, transparent 100%)" }} />
          <div style={{
            position: "relative", width: cw, height: ch, transform: `scale(${(dw * k) / cw})`, transformOrigin: "0 0",
            filter: "url(#phosphor)",
            WebkitMaskImage: "linear-gradient(to bottom, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.8) 13%, #000 17%, #000 44%, rgba(0,0,0,0.8) 49%, rgba(0,0,0,0.8) 100%)",
          }}>
            <ClipPlayer name={name} startFrom={startFrom} hold={hold} stopAt={stopAt} style={{ width: cw, height: ch }} />
          </div>
        </div>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(118deg, transparent 38%, rgba(255,248,236,0.07) 46%, transparent 54%)", mixBlendMode: "screen" }} />
      </div>
    );
  };
  return (
    <div style={{ position: "absolute", left, top, width: 2500 * k, height: 2500 * k }}>
      <svg width={0} height={0} style={{ position: "absolute" }}>
        {/* Phosphor: black pixels become transparent (alpha from luminance), lit pixels keep their
            green and gain a soft glow; applied inside the lens mask, so the glow never leaves the lens. */}
        <filter id="phosphor" x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="0.55 0 0 0 0.04  0 1.3 0 0 0.06  0 0 0.7 0 0.03  1.2 2.6 1.2 0 0" result="lit" />
          <feGaussianBlur in="lit" stdDeviation={1.4 * px} result="g1" />
          <feGaussianBlur in="lit" stdDeviation={5 * px} result="g2" />
          <feComponentTransfer in="g2" result="g2s"><feFuncA type="linear" slope="0.55" /></feComponentTransfer>
          <feComponentTransfer in="g1" result="g1s"><feFuncA type="linear" slope="0.8" /></feComponentTransfer>
          <feMerge><feMergeNode in="g2s" /><feMergeNode in="g1s" /><feMergeNode in="lit" /><feMergeNode in="lit" /></feMerge>
        </filter>
      </svg>
      <div style={{ position: "absolute", inset: 0, opacity: artOpacity }}>
        {art === "even" ? <Img src={staticFile(V.img)} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} /> : <GlassesArt sweep={sweep} />}
      </div>
      {has ? lens(near, 1) : null}
      {has && both ? lens(near === "r" ? "l" : "r", 0.95) : null}
      {art === "even" && sweep >= 0 && sweep <= 1 ? (
        <div style={{ position: "absolute", inset: 0, pointerEvents: "none", mixBlendMode: "screen", WebkitMaskImage: `url(${staticFile(V.img)})`, WebkitMaskSize: "100% 100%", background: `linear-gradient(105deg, transparent ${sweep * 140 - 30}%, rgba(255,240,225,0.55) ${sweep * 140 - 20}%, transparent ${sweep * 140 - 10}%)` }} />
      ) : null}
    </div>
  );
};

/**
 * The glasses unfold: Even's folded front render turns through the side view (arms out) into the
 * three-quarter view with the arms open, like a turntable with the hinges opening. `u` 0..1 is the
 * progress (about 0.7 s on screen). Before 0 it is the folded front, after 1 the open view with
 * the display. Even renders only; the line-drawing look keeps its front view.
 */
export const Unfold: React.FC<React.ComponentProps<typeof LensComposite> & { u: number }> = ({ u, ...p }) => {
  if (p.art === "glint") return <LensComposite {...p} />;
  const k = p.size / 2500;
  const seg = (a: number, b: number) => Math.min(1, Math.max(0, (u - a) / (b - a)));
  const fOut = seg(0, 0.4), sIn = seg(0.25, 0.42), sOut = seg(0.55, 0.72), oIn = seg(0.6, 1);
  const spin = (deg: number, blur: number, o: number, scale = 1): React.CSSProperties => ({
    position: "absolute", inset: 0, opacity: o, filter: blur > 0.2 ? `blur(${blur}px)` : undefined,
    transform: `perspective(2600px) rotateY(${deg}deg) scale(${scale})`, transformOrigin: `${p.cx}px ${p.cy}px`,
  });
  const ease3 = (t: number) => 1 - Math.pow(1 - t, 3);
  return (
    <AbsoluteFill>
      {u < 0.45 ? <div style={spin(-55 * fOut * fOut, 10 * fOut, 1 - sIn)}><LensComposite {...p} view="front" on={0} sweep={-1} /></div> : null}
      {u > 0.2 && u < 0.75 ? (
        <div style={spin(25 - 50 * seg(0.25, 0.72), 6 * (1 - Math.abs(seg(0.25, 0.72) - 0.5) * 2) + 1, sIn * (1 - sOut), 1)}>
          <Img src={staticFile("brand/even/g2-side.png")} style={{ position: "absolute", left: p.cx - 1250 * k, top: p.cy - 1250 * k, width: 2500 * k, height: 2500 * k }} />
        </div>
      ) : null}
      {u > 0.55 ? <div style={spin(30 * (1 - ease3(oIn)), 9 * (1 - oIn), Math.min(1, oIn * 1.6), 0.97 + 0.03 * ease3(oIn))}><LensComposite {...p} view="open" cx={p.cx - p.size * 0.03} cy={p.cy + p.size * 0.02} size={p.size * 0.86} on={(p.on ?? 1) * seg(0.85, 1)} /></div> : null}
      {u > 0.15 && u < 0.95 ? <AbsoluteFill style={{ background: `radial-gradient(40% 30% at ${p.cx}px ${p.cy}px, rgba(255,246,230,${0.16 * Math.sin(Math.PI * seg(0.15, 0.95))}), transparent 70%)`, mixBlendMode: "screen" }} /> : null}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ the phone */

const OWNER: Record<string, { secs: number; what: string }> = {
  "tg-call-and-fill": { secs: 7, what: "Glint Testing: the call, then the bot's threaded reply with the testnet fill and explorer link" },
  "tg-leaderboard": { secs: 7, what: "Glint Testing: /leaderboard and /record typed, and the bot's answers" },
  "tg-alert-dm": { secs: 4, what: "The bot's DM: a price alert or a result" },
  "tg-miniapp": { secs: 7, what: "The bot chat: tap the Glint menu button, the Mini App opens; scroll the settings" },
};

/** A clean modern phone outline (no brand device) with the owner's Telegram clip, or a marked placeholder. */
export const Phone: React.FC<{ clipName: string; x: number; y: number; h: number; p?: number; startFrom?: number; hold?: number; stopAt?: number; rot?: number; light?: boolean }> = ({ clipName, x, y, h, p = 1, startFrom = 0, hold = 0, stopAt, rot = 0, light }) => {
  const w = h * 0.462;
  const bezel = h * 0.014;
  const key = `owner_${clipName}`;
  const c = clip(key);
  const o = OWNER[clipName];
  return (
    <div style={{ position: "absolute", left: x, top: y, width: w, height: h, opacity: p, transform: `translateY(${(1 - p) * 40}px) rotate(${rot}deg)` }}>
      <div style={{ position: "absolute", inset: 0, borderRadius: h * 0.075, background: "#060605", boxShadow: `0 0 0 1.5px ${light ? "rgba(12,11,9,0.35)" : C.lineStrong}, 0 50px 120px rgba(0,0,0,${light ? 0.25 : 0.6})` }} />
      <div style={{ position: "absolute", left: bezel, top: bezel, right: bezel, bottom: bezel, borderRadius: h * 0.066, overflow: "hidden", background: "#101010" }}>
        {c ? (
          <ClipPlayer name={key} startFrom={startFrom} hold={hold} stopAt={stopAt} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <div style={{
            position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: h * 0.05,
            background: "repeating-linear-gradient(135deg, rgba(227,179,65,0.09) 0 18px, rgba(227,179,65,0.02) 18px 36px), #12110e",
            outline: `2px dashed rgba(227,179,65,0.7)`, outlineOffset: -14,
          }}>
            <div style={{ fontFamily: mono, fontSize: h * 0.02, letterSpacing: "0.16em", color: C.warning }}>OWNER CLIP · PLACEHOLDER</div>
            <div style={{ marginTop: h * 0.02, fontFamily: sans, fontSize: h * 0.036, color: C.ink, fontWeight: 500 }}>Owner clip: {clipName}, {o?.secs ?? "?"} s</div>
            <div style={{ marginTop: h * 0.015, fontFamily: sans, fontSize: h * 0.022, color: C.muted, lineHeight: 1.4 }}>{o?.what}</div>
          </div>
        )}
      </div>
      <div style={{ position: "absolute", left: "50%", top: bezel + h * 0.012, width: w * 0.3, height: h * 0.034, marginLeft: -w * 0.15, borderRadius: 999, background: "#000" }} />
    </div>
  );
};

/* ------------------------------------------------------------------ logos */

/** Official logos (landing/logos/SOURCES.md). One-colour marks are drawn white through a mask; Trust Wallet keeps its colours. */
export const LOGO: Record<string, { file: string; ar: number; name: string; colour?: boolean }> = {
  even: { file: "even-realities.svg", ar: 163 / 17, name: "Even Realities" },
  evenMark: { file: "even-realities-mark.svg", ar: 77 / 64, name: "Even Realities" },
  telegram: { file: "telegram.svg", ar: 1, name: "Telegram" },
  hyperliquid: { file: "hyperliquid.svg", ar: 150.3 / 111, name: "Hyperliquid™" },
  polymarket: { file: "polymarket.svg", ar: 266 / 320, name: "Polymarket" },
  ton: { file: "ton.svg", ar: 1, name: "TON" },
  trust: { file: "trust-wallet.svg", ar: 39 / 43, name: "Trust Wallet", colour: true },
  zerog: { file: "0g.svg", ar: 246 / 121, name: "0G" },
  ethereum: { file: "ethereum.svg", ar: 1, name: "Ethereum" },
  arbitrum: { file: "arbitrum.svg", ar: 13.3 / 15, name: "Arbitrum" },
  base: { file: "base.svg", ar: 1, name: "Base" },
  bnb: { file: "bnb-chain.svg", ar: 1, name: "BNB Chain" },
  tvm: { file: "tvm-ventures.svg", ar: 198.1 / 28.1, name: "TVM Ventures" },
  daos: { file: "daos-hub.svg", ar: 103.1 / 20, name: "Daos Hub" },
};
export const Logo: React.FC<{ id: keyof typeof LOGO | string; h: number; color?: string; style?: React.CSSProperties }> = ({ id, h, color = C.ink, style }) => {
  const l = LOGO[id];
  const w = h * l.ar;
  const src = staticFile(`logos/${l.file}`);
  if (l.colour) return <Img src={src} style={{ width: w, height: h, ...style }} />;
  // The mask image is not something the renderer waits for, so a hidden <Img> of the same file
  // holds the frame until it has loaded (no logo popping in or flickering).
  return (
    <div style={{ position: "relative", width: w, height: h, background: color, WebkitMaskImage: `url(${src})`, WebkitMaskSize: "100% 100%", WebkitMaskRepeat: "no-repeat", ...style }}>
      <Img src={src} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} />
    </div>
  );
};

/* ------------------------------------------------------------------ furniture */

/** The faint hairline grid of the landing page. */
export const Grid: React.FC<{ color?: string; pitch?: number; opacity?: number; drift?: number }> = ({ color = C.lineFaint, pitch = 96, opacity = 1, drift = 0 }) => {
  const f = useCurrentFrame();
  const off = (f * drift) % pitch;
  return <AbsoluteFill style={{ opacity, backgroundImage: `linear-gradient(${color} 1px, transparent 1px), linear-gradient(90deg, ${color} 1px, transparent 1px)`, backgroundSize: `${pitch}px ${pitch}px`, backgroundPosition: `${-off}px ${-off}px` }} />;
};

/** Mono eyebrow with a small square, as the landing page prints them. */
export const Eyebrow: React.FC<{ children: React.ReactNode; color?: string; dot?: string; size?: number; style?: React.CSSProperties }> = ({ children, color = C.muted, dot = C.accent, size = 16, style }) => (
  <div style={{ fontFamily: mono, fontSize: size, letterSpacing: "0.14em", textTransform: "uppercase", color, display: "flex", alignItems: "center", gap: 12, ...style }}>
    <span style={{ width: 7, height: 7, background: dot }} />{children}
  </div>
);

/** A stamp-like outlined tag (the landing's status tags). */
export const Tag: React.FC<{ children: React.ReactNode; color?: string; size?: number; style?: React.CSSProperties }> = ({ children, color = C.warning, size = 14, style }) => (
  <span style={{ display: "inline-block", fontFamily: mono, fontSize: size, letterSpacing: "0.12em", textTransform: "uppercase", color, border: `1px solid ${color}`, padding: `${size * 0.2}px ${size * 0.5}px`, borderRadius: 2, ...style }}>{children}</span>
);

export const ease = (f: number, a: number, d = 18) => interpolate(f, [a, a + d], [0, 1], { ...clamp, easing: expo });
export const easeSoft = (f: number, a: number, d = 18) => interpolate(f, [a, a + d], [0, 1], { ...clamp, easing: soft });

/** A clipped window onto one lens, pushed in so the display inside it can be read. */
export const LensWindow: React.FC<{ name: string; x: number; y: number; w: number; h: number; startFrom?: number; hold?: number; stopAt?: number; art?: "even" | "glint"; p?: number; zoom?: number; drift?: number }> = ({ name, x, y, w, h, startFrom = 0, hold = 0, stopAt, art = "even", p = 1, zoom = 4200, drift = 0 }) => (
  <div style={{ position: "absolute", left: x, top: y, width: w, height: h, overflow: "hidden", borderRadius: 4, background: "#050504", boxShadow: `0 0 0 1px ${C.line}`, opacity: p, transform: `translateY(${(1 - p) * 24}px)` }}>
    <div style={{ position: "absolute", inset: 0, background: "radial-gradient(60% 70% at 50% 45%, rgba(241,236,225,0.08), transparent 70%)" }} />
    <LensComposite name={name} cx={w / 2} cy={h / 2 + 10} size={zoom + drift} focus={1} startFrom={startFrom} hold={hold} stopAt={stopAt} art={art} artOpacity={art === "even" ? 0.42 : 0.8} view="open" />
  </div>
);
