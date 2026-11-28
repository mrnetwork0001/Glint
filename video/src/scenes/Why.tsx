import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile } from "remotion";
import { C, mono, sans } from "../theme";
import { clamp, soft } from "../ui/motion";
import { Eyebrow, Unfold, ease, easeSoft } from "../ui/Glint";
import { markOf } from "../ui/Footage";
import { Fill, In, useCue } from "./common";
import { artOf, hw } from "../style";
import { Serif } from "./Opening";

type Pt = [number, number];

/**
 * A callout: a pulsing dot on the part, a leader line drawn from the dot through `elbow` to the
 * label, then the label. `p` 0..1 drives it in; `pointer` false shows the label alone (used where
 * the exact position of a part is not public, e.g. the four microphones).
 */
const Callout: React.FC<{ at: Pt; elbow: Pt; label: Pt; align?: "left" | "right"; k: string; title: string; sub: string; p: number; f: number; pointer?: boolean }> = ({ at, elbow, label, align = "left", k, title, sub, p, f, pointer = true }) => {
  const dot = interpolate(p, [0, 0.25], [0, 1], clamp);
  const line = interpolate(p, [0.15, 0.7], [0, 1], clamp);
  const text = interpolate(p, [0.55, 1], [0, 1], clamp);
  const seg1 = Math.hypot(elbow[0] - at[0], elbow[1] - at[1]);
  const seg2 = Math.hypot(label[0] - elbow[0], label[1] - elbow[1]);
  const len = seg1 + seg2;
  const pulse = (f % 45) / 45;
  return (
    <>
      {pointer ? (
        <svg width={1920} height={1080} style={{ position: "absolute", inset: 0, overflow: "visible" }}>
          <polyline points={`${at[0]},${at[1]} ${elbow[0]},${elbow[1]} ${label[0]},${label[1]}`} fill="none" stroke={C.ink} strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray={len} strokeDashoffset={len * (1 - line)} />
          <circle cx={at[0]} cy={at[1]} r={7 * dot} fill={C.accent} />
          <circle cx={at[0]} cy={at[1]} r={7 + 22 * pulse} fill="none" stroke={C.accent} strokeOpacity={0.6 * (1 - pulse) * dot} strokeWidth={1.5} />
        </svg>
      ) : null}
      <div style={{ position: "absolute", top: label[1] - 34, ...(align === "left" ? { left: label[0] + (pointer ? 14 : 0) } : { right: 1920 - label[0] + 14 }), textAlign: align, opacity: text, transform: `translateY(${(1 - text) * 10}px)` }}>
        <div style={{ fontFamily: mono, fontSize: 16, letterSpacing: "0.14em", color: C.accent }}>{k}</div>
        <div style={{ marginTop: 6, fontFamily: sans, fontSize: 32, fontWeight: 400, letterSpacing: "-0.02em", color: C.ink, whiteSpace: "nowrap" }}>{title}</div>
        <div style={{ marginTop: 2, fontFamily: sans, fontSize: 22, fontWeight: 300, color: C.muted, whiteSpace: "nowrap" }}>{sub}</div>
      </div>
    </>
  );
};

/** Why glasses: the glasses unfold, then callouts point at the display, the temple touch area, the R1 ring and the mics. */
export const Why: React.FC = () => {
  const { f, rel, look, dur } = useCue("why");
  const tWhy = rel("Why");
  const tCall = rel("trade");
  const tDisp = rel("display");
  const tEven = rel("Even");
  const tRing = rel("ring");
  const tTaps = rel("taps");
  const tMic = rel("mic");
  const tPhone = rel("phone");
  const u = interpolate(f, [tEven - 4, tEven + 22], [0, 1], clamp);
  const art = hw(look) ? artOf(look) : "glint";
  const size = interpolate(f, [0, dur], [1380, 1480], { ...clamp, easing: soft });
  // Screen position of a point on the open render (2500 px box), matching Unfold's open framing.
  const s = size * 0.86, k = s / 2500, ocx = 960 - size * 0.03, ocy = 500 + size * 0.02;
  const P = (X: number, Y: number): Pt => [ocx + (X - 1250) * k, ocy + (Y - 1250) * k];
  const lens = P(1240, 1060);
  const temple = P(600, 975);
  const cin = (t: number) => easeSoft(f, t - 4, 22);
  const even = art === "even";
  return (
    <Fill bg="#050504">
      <AbsoluteFill style={{ background: "radial-gradient(50% 45% at 50% 48%, rgba(241,236,225,0.08), transparent 70%)" }} />
      <div style={{ opacity: easeSoft(f, 0, 24) }}>
        <Unfold u={u} name="g_eth" cx={960} cy={500} size={size} startFrom={markOf("g_eth", "g_eth.swipe") + 20} on={easeSoft(f, tDisp - 6, 16)} both art={art} />
      </div>
      <div style={{ position: "absolute", left: 140, top: 110 }}><In at={tWhy - 4}><Eyebrow>Why glasses</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 136, top: 150, fontFamily: sans, fontSize: 64, fontWeight: 300, letterSpacing: "-0.03em", lineHeight: 1.1, color: C.ink }}>
        <In at={tCall - 6}>A trade call is a <Serif>two-second</Serif> decision.</In>
      </div>
      {even ? (
        <>
          <Callout f={f} p={cin(tDisp)} at={lens} elbow={[lens[0] + 170, 236]} label={[1240, 236]} k="01 · DISPLAY" title="A display in each lens" sub="576 × 288 per eye, green" />
          <Callout f={f} p={cin(tTaps)} at={temple} elbow={[temple[0] - 110, 300]} label={[440, 300]} align="right" k="03 · TOUCH" title="Tap the temple" sub="Tap, swipe, hold" />
        </>
      ) : (
        <div style={{ position: "absolute", left: 140, top: 300, opacity: cin(tDisp) }}>
          <Callout f={f} p={cin(tDisp)} at={[0, 0]} elbow={[0, 0]} label={[0, 34]} pointer={false} k="01 · DISPLAY" title="A display in each lens" sub="576 × 288 per eye, green" />
        </div>
      )}
      {/* R1 ring: Even's render in a round loupe (its studio background is grey). */}
      <div style={{ position: "absolute", left: 1440, top: 690, opacity: cin(tRing), transform: `scale(${0.9 + 0.1 * cin(tRing)})`, transformOrigin: "50% 50%" }}>
        <div style={{ width: 200, height: 200, borderRadius: "50%", overflow: "hidden", boxShadow: `0 0 0 1px ${C.lineStrong}, 0 30px 80px rgba(0,0,0,0.6)` }}>
          {even ? <Img src={staticFile("brand/even/r1-ring-dark.png")} style={{ width: 300, marginLeft: -50, marginTop: -135 }} /> : <div style={{ width: "100%", height: "100%", background: "#111" }} />}
        </div>
        <div style={{ position: "absolute", left: 224, top: 66 }}>
          <Callout f={f} p={cin(tRing)} at={[0, 0]} elbow={[0, 0]} label={[0, 34]} pointer={false} k="02 · R1 RING" title="Or the ring" sub="Same taps, hands free" />
        </div>
      </div>
      <div style={{ position: "absolute", left: 140, top: 790 }}>
        <Callout f={f} p={cin(tMic)} at={[0, 0]} elbow={[0, 0]} label={[0, 34]} pointer={false} k="04 · VOICE" title="Four microphones" sub="Built into the frame. Say one sentence." />
      </div>
      <div style={{ position: "absolute", left: 0, right: 0, top: 960, textAlign: "center", fontFamily: mono, fontSize: 20, letterSpacing: "0.12em", color: C.muted, opacity: ease(f, tPhone - 4, 16) }}>
        YOUR PHONE STAYS IN YOUR POCKET
      </div>
    </Fill>
  );
};
