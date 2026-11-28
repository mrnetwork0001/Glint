import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { scene, wordAt } from "../timing";
import { C, TONE, sans, display } from "../theme";
import { SCENE_TONE, useLook } from "../style";
import { clamp, expo, pop } from "../ui/motion";
import proofJson from "../../data/proof.json";

/** Scene-local frame and word cues: rel("word", n) is when the nth "word" is spoken, scene-local. */
export function useCue(id: string) {
  const s = scene(id);
  const f = useCurrentFrame();
  const rel = (w: string, n = 0) => wordAt(id, w, n) - s.from;
  const look = useLook();
  const tone = TONE[SCENE_TONE[look][id] ?? "dark"];
  return { s, f, rel, dur: s.durationInFrames, look, tone };
}

export const Fill: React.FC<{ bg: string; children: React.ReactNode; color?: string }> = ({ bg, children, color = C.ink }) => (
  <AbsoluteFill style={{ background: bg, fontFamily: sans, color, overflow: "hidden" }}>{children}</AbsoluteFill>
);

/** Fade, rise and un-blur for any block. */
export const In: React.FC<{ at: number; dur?: number; y?: number; x?: number; children: React.ReactNode; style?: React.CSSProperties; out?: number }> = ({ at, dur = 16, y = 22, x = 0, children, style, out }) => {
  const f = useCurrentFrame();
  const p = interpolate(f, [at, at + dur], [0, 1], { ...clamp, easing: expo });
  const o = out != null ? interpolate(f, [out, out + 10], [1, 0], clamp) : 1;
  return <div style={{ opacity: p * o, transform: `translate(${(1 - p) * x}px, ${(1 - p) * y}px)`, filter: p < 1 ? `blur(${(1 - p) * 6}px)` : undefined, ...style }}>{children}</div>;
};

/** A hairline cell that pops in at `at` (the landing's cells share 1px borders, no shadows). */
export const Cell: React.FC<{ at: number; left: number; top: number; width: number; light?: boolean; accent?: string; children: React.ReactNode; style?: React.CSSProperties; out?: number; bouncy?: boolean }> = ({ at, left, top, width, light, accent, children, style, out, bouncy }) => {
  const f = useCurrentFrame();
  const p = bouncy ? pop(f, at) : interpolate(f, [at, at + 18], [0, 1], { ...clamp, easing: expo });
  const o = interpolate(f, [at, at + 8], [0, 1], clamp) * (out != null ? interpolate(f, [out, out + 10], [1, 0], clamp) : 1);
  return (
    <div style={{
      position: "absolute", left, top, width, opacity: o, transform: `translateY(${(1 - p) * 22}px) scale(${0.97 + 0.03 * p})`, transformOrigin: "50% 100%",
      background: light ? "rgba(255,252,245,0.7)" : C.raised, color: light ? "#0c0b09" : C.ink, padding: "22px 26px", borderRadius: 3,
      boxShadow: light ? "0 0 0 1px rgba(12,11,9,0.14)" : `0 0 0 1px ${C.line}`, borderTop: accent ? `2px solid ${accent}` : undefined, fontFamily: sans, ...style,
    }}>{children}</div>
  );
};

/** A big light headline in Geist 300, tightly tracked. */
export const Head: React.FC<{ children: React.ReactNode; size?: number; style?: React.CSSProperties; weight?: number }> = ({ children, size = 96, style, weight = 300 }) => (
  <div style={{ fontFamily: display, fontWeight: weight, fontSize: size, letterSpacing: "-0.045em", lineHeight: 1.02, ...style }}>{children}</div>
);

export interface Proof {
  readAtISO: string;
  order: { tx: string; oid: number; account: string; agent: string; coin: string; side: string; filledSz: number; avgPx: number; fillTimeISO: string; block: number; leverage: { type: string; value: number }; takeProfit: { triggerPx: number; oid: number }; stopLoss: { triggerPx: number; oid: number } };
  position: { szi: number; entryPx: number; liquidationPx: number };
  glint: { serverMarkPx: number; notionalUsd: number; safetySummary: string; checks: { id: string; passed: boolean; detail: string }[]; telegram: { chat: string; messageId: number; replyTo: number; text: string }; call: { text: string; sender: string; chat: string; timeISO: string } };
  card: { factors: { id: string; stance: string; short: string; detail: string }[]; sizing: { multiplier: number; notionalUsd: number; hudLine: string }; polymarket: { question: string; yesPriceCents: number } };
  trackRecord: { sender: string; green: number; red: number; total: number; avgMovePct: number | null }[];
  wallet: { trust: { chains: { chain: string; status: string; blockNumber: number; usd: number }[] } };
  health: { assistant: { provider: string; model: string }; bot: string };
  /** The live take (2026-11-28 13:26 UTC): the SOL call's evidence and the testnet order it placed. */
  live: {
    signalId: string; text: string; sender: string;
    factors: { id: string; stance: string; short: string }[];
    sizing: { multiplier: number; notionalUsd: number; hudLine: string };
    record: { sender: string; green: number; red: number; total: number; winRatePct: number | null; avgMovePct: number | null; windowDays: number };
    order: { timeISO: string; coin: string; side: string; sz: number; fillPx: number; oid: number; tp: number; sl: number; tx: string; telegramReplyMessageId: number; safety: string };
    readAtISO: string;
  };
}
export const P = proofJson as unknown as Proof;
export const short = (h: string, a = 10, b = 8) => `${h.slice(0, a)}…${h.slice(-b)}`;
export const utc = (iso: string) => `${iso.slice(11, 19)} UTC`;
export const hm = (iso: string) => `${iso.slice(11, 16)} UTC`;
export const usd = (n: number, d = 1) => `$${n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const ACC = C.accent;
