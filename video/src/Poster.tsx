import React from "react";
import { AbsoluteFill } from "remotion";
import { C, mono, sans, serif } from "./theme";
import { LensComposite, Wordmark } from "./ui/Glint";
import { markOf } from "./ui/Footage";
import { artOf, type Look } from "./style";

/**
 * YouTube thumbnail (1920 x 1080; `npm run poster` also writes a 1280 x 720 JPEG).
 * One image: the open glasses pushed in on the near lens with Glint's real display (the same
 * simulator capture as the film). One line: the film's closing question. Everything else is small,
 * because a thumbnail is read at about 300 px wide.
 * look "C" uses Even's official render (needs their permission in public, like the film);
 * look "S" uses Glint's own line drawing.
 */
export const Poster: React.FC<{ look: Look }> = ({ look }) => {
  const art = artOf(look);
  const even = art === "even";
  return (
    <AbsoluteFill style={{ background: "#050504", color: C.ink, fontFamily: sans }}>
      <AbsoluteFill style={{ background: "radial-gradient(48% 62% at 78% 46%, rgba(241,236,225,0.13), transparent 72%)" }} />
      {/* the glasses: camera on the lens that carries the display */}
      {even ? (
        <div style={{ position: "absolute", inset: 0, filter: "brightness(1.12) contrast(1.04)" }}>
          <LensComposite name="g_eth" cx={1466} cy={528} size={4500} focus={1} view="open" both art="even" startFrom={markOf("g_eth", "g_eth.swipe") + 20} />
        </div>
      ) : (
        <LensComposite name="g_eth" cx={1500} cy={548} size={2850} focus={1} art="glint" startFrom={markOf("g_eth", "g_eth.swipe") + 20} />
      )}
      {/* a soft green spill from the display, so the lens reads as lit at thumbnail size */}
      <AbsoluteFill style={{ background: `radial-gradient(30% 34% at ${even ? 76 : 78}% 46%, rgba(70,255,120,0.10), transparent 70%)`, mixBlendMode: "screen" }} />
      {/* legibility: the left side falls to black under the type */}
      <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(5,5,4,0.96) 0%, rgba(5,5,4,0.9) 30%, rgba(5,5,4,0.6) 48%, rgba(5,5,4,0) 64%)" }} />
      <AbsoluteFill style={{ background: "linear-gradient(0deg, rgba(5,5,4,0.7) 0%, rgba(5,5,4,0) 22%)" }} />

      <div style={{ position: "absolute", left: 104, top: 92 }}><Wordmark size={62} /></div>

      <div style={{ position: "absolute", left: 100, top: 372, fontWeight: 300, letterSpacing: "-0.045em", lineHeight: 0.98 }}>
        <div style={{ fontSize: 168 }}>Is the caller</div>
        <div style={{ fontSize: 204, fontFamily: serif, fontStyle: "italic", fontWeight: 400, letterSpacing: "-0.02em", color: C.accent, marginTop: 6 }}>any good?</div>
      </div>
      <div style={{ position: "absolute", left: 108, top: 806, fontSize: 60, fontWeight: 300, letterSpacing: "-0.02em", color: C.ink }}>
        Know <span style={{ color: C.body }}>before you tap.</span>
      </div>

      <div style={{ position: "absolute", left: 110, top: 958, display: "flex", alignItems: "center", gap: 18, fontFamily: mono, fontSize: 24, letterSpacing: "0.14em", color: C.muted, textTransform: "uppercase" }}>
        <span style={{ width: 10, height: 10, background: C.accent, display: "inline-block" }} />
        Telegram trade calls on {even ? "Even Realities G2" : "G2 smart glasses"} · testnet demo
      </div>
    </AbsoluteFill>
  );
};
