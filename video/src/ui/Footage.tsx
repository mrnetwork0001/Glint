import React from "react";
import { AbsoluteFill, Freeze, OffthreadVideo, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";
import footage from "../footage.json";
import { C, mono, sans } from "../theme";
import { clamp, soft } from "./motion";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Clip { file: string; width: number; height: number; durationFrames: number; marks?: Record<string, number>; rects?: Record<string, Rect | null> }
const LIB = footage as unknown as Record<string, Clip>;
export const clip = (name: string): Clip | undefined => LIB[name];
export const markOf = (name: string, m: string) => clip(name)?.marks?.[m] ?? 0;
/** startFrom so that clip mark `m` lands on local frame `at` of the parent sequence. */
export const syncTo = (name: string, m: string, at: number) => Math.max(0, markOf(name, m) - at);
export const rectOf = (name: string, r: string): Rect | undefined => clip(name)?.rects?.[r] ?? undefined;

/** The page the footage was recorded at, in CSS pixels. */
export const PAGE = { w: 1600, h: 900 };

/** A camera keyframe: at local frame `f`, centre on `rect` (page CSS px) at `z` times the fit. */
export interface Cam { f: number; rect?: Rect | string; z?: number; dx?: number; dy?: number }

function camAt(f: number, cams: Cam[], name: string) {
  const pts = cams.map((c) => {
    const r = typeof c.rect === "string" ? rectOf(name, c.rect) : c.rect;
    return { f: c.f, z: c.z ?? (r ? 1.5 : 1), cx: (r ? r.x + r.w / 2 : PAGE.w / 2) + (c.dx ?? 0), cy: (r ? r.y + r.h / 2 : PAGE.h / 2) + (c.dy ?? 0) };
  });
  if (!pts.length) return { z: 1, cx: PAGE.w / 2, cy: PAGE.h / 2 };
  if (f <= pts[0].f) return pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (f <= pts[i].f) {
      const a = pts[i - 1], b = pts[i];
      const t = interpolate(f, [a.f, b.f], [0, 1], { ...clamp, easing: soft });
      return { z: a.z + (b.z - a.z) * t, cx: a.cx + (b.cx - a.cx) * t, cy: a.cy + (b.cy - a.cy) * t };
    }
  }
  return pts[pts.length - 1];
}

/** Plays clip `name` from `startFrom`, holding frame 0 for `hold` frames and the last frame at the end. */
export const ClipPlayer: React.FC<{ name: string; startFrom?: number; hold?: number; stopAt?: number; style?: React.CSSProperties }> = ({ name, startFrom = 0, hold = 0, stopAt, style }) => {
  const f = useCurrentFrame();
  const c = clip(name);
  if (!c) return null;
  const last = Math.min(c.durationFrames - 2, stopAt ?? Infinity);
  const pos = Math.max(0, f - hold) + startFrom;
  const video = <OffthreadVideo src={staticFile(c.file)} startFrom={startFrom} muted style={style} />;
  return f < hold ? <Freeze frame={0}>{video}</Freeze> : pos >= last ? <Freeze frame={Math.max(0, last - startFrom)}>{video}</Freeze> : <Sequence from={hold} layout="none">{video}</Sequence>;
};

/**
 * A browser window playing a recorded clip of the local build, with a camera that eases between
 * keyframes. Hairline frame, nearly square corners (Glint's dark glass).
 */
export const Browser: React.FC<{
  name: string; url: string; width: number; left: number; top: number;
  startFrom?: number; cams?: Cam[]; enter?: number; exit?: number; style?: React.CSSProperties; hold?: number; light?: boolean; stopAt?: number;
}> = ({ name, url, width, left, top, startFrom = 0, cams = [], enter = 0, exit, style, hold = 0, light, stopAt }) => {
  const f = useCurrentFrame();
  const c = clip(name);
  const bar = 38;
  const PH = c ? Math.round((PAGE.w * c.height) / c.width) : PAGE.h;
  const vh = (width * PH) / PAGE.w;
  const k = width / PAGE.w;
  const cam = camAt(f, cams, name);
  const s = cam.z;
  const tx = Math.min(0, Math.max(width - PAGE.w * k * s, width / 2 - cam.cx * k * s));
  const ty = Math.min(0, Math.max(vh - PH * k * s, vh / 2 - cam.cy * k * s));
  const inP = interpolate(f, [enter, enter + 20], [0, 1], { ...clamp, easing: soft });
  const outP = exit != null ? interpolate(f, [exit, exit + 14], [0, 1], { ...clamp, easing: soft }) : 0;
  return (
    <div style={{
      position: "absolute", left, top, width, height: vh + bar, borderRadius: 6, overflow: "hidden", background: C.bg,
      boxShadow: light ? "0 0 0 1px rgba(12,11,9,0.2), 0 40px 90px rgba(12,11,9,0.25)" : `0 0 0 1px ${C.lineStrong}, 0 40px 100px rgba(0,0,0,0.55)`,
      opacity: inP * (1 - outP), transform: `translateY(${(1 - inP) * 40 - outP * 24}px) scale(${0.98 + 0.02 * inP})`, ...style,
    }}>
      <div style={{ height: bar, display: "flex", alignItems: "center", gap: 8, padding: "0 16px", background: C.raised, borderBottom: `1px solid ${C.line}` }}>
        {[0, 1, 2].map((i) => <span key={i} style={{ width: 10, height: 10, borderRadius: 5, background: C.lineStrong }} />)}
        <div style={{ marginLeft: 14, flex: 1, height: 24, borderRadius: 3, background: C.sunken, display: "flex", alignItems: "center", padding: "0 12px", fontFamily: mono, fontSize: 13, color: C.muted, letterSpacing: "0.02em" }}>
          <span style={{ width: 6, height: 6, borderRadius: 3, background: C.accent, marginRight: 10 }} />{url}
        </div>
      </div>
      <div style={{ position: "relative", width, height: vh, overflow: "hidden", background: C.bg }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: PAGE.w, height: PH, transformOrigin: "0 0", transform: `translate(${tx}px, ${ty}px) scale(${k * s})` }}>
          {c ? <ClipPlayer name={name} startFrom={startFrom} hold={hold} stopAt={stopAt} style={{ width: PAGE.w, height: PH }} /> : (
            <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", fontFamily: sans, color: C.faint, fontSize: 28 }}>footage “{name}” pending</AbsoluteFill>
          )}
        </div>
      </div>
    </div>
  );
};
