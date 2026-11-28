import React from "react";
import { C } from "../theme";

/**
 * Glint's own glasses art (the landing page's front-view line drawing, landing/index.html,
 * group "lens-l" mirrored), drawn in a 2500 x 2500 box so it can stand in for Even's official
 * front render in the "C-safe" look. Not Even product imagery.
 *
 * Drawing units: the landing's 600-wide glasses, shifted down 190 units to centre them, then
 * scaled by 2500 / 600.
 */
export const ART_SCALE = 2500 / 600;
const LENS = "M100 36 H246 Q268 36 268 58 V106 C268 140 246 162 212 162 H128 C94 162 72 140 72 106 V64 Q72 36 100 36 Z";
const LENS_IN = "M102 42.5 H244 Q261.5 42.5 261.5 60 V106 C261.5 136 242.5 155.5 212 155.5 H128 C97.5 155.5 78.5 136 78.5 106 V66 Q78.5 42.5 102 42.5 Z";
const HINGE = "M72 46 H51 C45.5 46 42 49.5 42 55 V57 C42 62.5 45.5 66 51 66 H72";

/** Lens interiors in the 2500 box (x, y, w, h), as the official-render rects are given. */
export const ART_LENS_L = { x: 78.5 * ART_SCALE, y: (42.5 + 190) * ART_SCALE, w: 183 * ART_SCALE, h: 113 * ART_SCALE };
export const ART_LENS_R = { x: (600 - 261.5) * ART_SCALE, y: (42.5 + 190) * ART_SCALE, w: 183 * ART_SCALE, h: 113 * ART_SCALE };

export const GlassesArt: React.FC<{ sweep?: number; stroke?: string }> = ({ sweep = -1, stroke = C.ink }) => {
  const id = "ga";
  const side = (
    <>
      <path d={LENS} fill="url(#ga-glass)" stroke={stroke} strokeWidth={1.7} />
      <path d={LENS_IN} fill="none" stroke={stroke} strokeOpacity={0.45} strokeWidth={0.9} />
      <path d={HINGE} fill="none" stroke={stroke} strokeWidth={1.7} />
      <line x1={56} y1={46.5} x2={56} y2={65.5} stroke={stroke} strokeOpacity={0.5} strokeWidth={0.9} />
      <path d="M282 66 C280 76 279 84 281 92" fill="none" stroke={stroke} strokeOpacity={0.5} strokeWidth={0.9} />
      <ellipse cx={284.5} cy={104} rx={5} ry={11.5} transform="rotate(-16 284.5 104)" fill="none" stroke={stroke} strokeOpacity={0.5} strokeWidth={0.9} />
    </>
  );
  return (
    <svg viewBox="0 0 600 600" width="100%" height="100%" style={{ position: "absolute", inset: 0, overflow: "visible" }}>
      <defs>
        <linearGradient id="ga-glass" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f1ece1" stopOpacity={0.07} />
          <stop offset="1" stopColor="#f1ece1" stopOpacity={0.015} />
        </linearGradient>
        <linearGradient id="ga-sweep" x1="0" y1="0" x2="1" y2="0.25">
          <stop offset={Math.max(0, sweep * 1.4 - 0.3)} stopColor="#fff0e1" stopOpacity={0} />
          <stop offset={Math.max(0, sweep * 1.4 - 0.2)} stopColor="#fff0e1" stopOpacity={0.5} />
          <stop offset={Math.max(0, sweep * 1.4 - 0.1)} stopColor="#fff0e1" stopOpacity={0} />
        </linearGradient>
        <clipPath id={`${id}-lenses`}>
          <path d={LENS} />
          <path d={LENS} transform="matrix(-1 0 0 1 600 0)" />
        </clipPath>
      </defs>
      <g transform="translate(0 190)">
        <g>{side}</g>
        <g transform="matrix(-1 0 0 1 600 0)">{side}</g>
        <path d="M268 50 C284 42 316 42 332 50" fill="none" stroke={stroke} strokeWidth={1.7} />
        <path d="M268 60 C285 53 315 53 332 60" fill="none" stroke={stroke} strokeOpacity={0.45} strokeWidth={0.9} />
        <circle cx={551} cy={63.6} r={1.4} fill={stroke} /><circle cx={555.5} cy={63.6} r={1.4} fill={stroke} />
        {sweep >= 0 && sweep <= 1 ? <rect x={0} y={0} width={600} height={200} fill="url(#ga-sweep)" clipPath={`url(#${id}-lenses)`} style={{ mixBlendMode: "screen" }} /> : null}
      </g>
    </svg>
  );
};
