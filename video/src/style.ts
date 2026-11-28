import { createContext, useContext } from "react";
import type { Tone } from "./theme";

/**
 * Three looks for the same timeline, chosen by the composition:
 *   A  "Dark glass": Glint's landing identity, hairline grids, calm camera.
 *   B  "Kinetic editorial": big kinetic type, full-bleed signal orange, cards that pop, faster rhythm.
 *   C  "Hardware launch": Even's official G2 product renders with Glint's real display in the lens.
 *   S  "C-safe": C with every Even render replaced by Glint's own glasses drawing.
 */
export type Look = "A" | "B" | "C" | "S";
/** Hardware looks: C uses Even's official renders, S ("C-safe") the same shots with Glint's own glasses drawing. */
export const hw = (l: Look) => l === "C" || l === "S";
export const artOf = (l: Look): "even" | "glint" => (l === "S" ? "glint" : "even");
export const LookCtx = createContext<Look>("A");
export const useLook = () => useContext(LookCtx);

export const SCENE_TONE: Record<Look, Record<string, Tone>> = {
  A: { open: "dark", problem: "dark", turn: "dark", glance: "dark", record: "light", act: "dark", fill: "dark", voice: "dark", wallet: "dark", group: "light", stack: "dark", unique: "brand", close: "dark" },
  B: { open: "dark", problem: "brand", turn: "brand", glance: "dark", record: "light", act: "dark", fill: "brand", voice: "dark", wallet: "dark", group: "light", stack: "dark", unique: "brand", close: "dark" },
  S: { open: "dark", problem: "dark", turn: "dark", glance: "dark", record: "light", act: "dark", fill: "dark", voice: "dark", wallet: "dark", group: "light", stack: "dark", unique: "brand", close: "dark" },
  C: { open: "dark", problem: "dark", turn: "dark", glance: "dark", record: "light", act: "dark", fill: "dark", voice: "dark", wallet: "dark", group: "light", stack: "dark", unique: "brand", close: "dark" },
};
