import { getAdvW, getTextWidth, measureTextWrap, pxTruncate } from '@evenrealities/pretext';
import { utf8ByteLength } from '@evenrealities/even_hub_sdk';

/**
 * Even G2 optical waveguide hardware dimensions & container budgets.
 */
export const G2_DISPLAY = {
  WIDTH: 576,
  HEIGHT: 288,
  CONTENT_WIDTH: 552,
  HEADER_WIDTH: 420,
  SPARKLINE_WIDTH: 120,
  SPARKLINE_HEIGHT: 36,
  MAX_CREATE_BYTES: 999,
  MAX_CREATE_CHARS: 1000,
  MAX_UPGRADE_CHARS: 2000,
  MAX_CONTAINER_NAME_BYTES: 16,
} as const;

/**
 * Replacement map for characters that have `getAdvW(cp) === 0` in the G2 firmware font chain
 * (`evenroster -> evenroster_crylgrek -> cn -> evenemoji`), preventing silent glyph drops on physical G2 glasses.
 */
const FIRMWARE_GLYPH_SUBSTITUTES: Record<string, string> = {
  '✓': '●',
  '✔': '●',
  '✗': '○',
  '✘': '○',
  '▸': '>',
  '◂': '<',
  '─': '-',
  '━': '-',
  '│': '|',
  '┌': '+',
  '┐': '+',
  '└': '+',
  '┘': '+',
  '¢': 'c',
  '·': '|',
  '•': '*',
  '—': '-',
  '–': '-',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
};

/**
 * Returns true if the G2 firmware font chain contains a renderable glyph with non-zero advance width.
 */
export function hasFirmwareGlyph(ch: string): boolean {
  if (ch === '\n') return true;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return getAdvW(cp) > 0;
}

/**
 * Sanitizes text so every single character has a verified non-zero advance width in `@evenrealities/pretext`.
 */
export function sanitizeForG2Font(input: string): {
  text: string;
  replacedGlyphs: string[];
} {
  const replaced: string[] = [];
  const chars: string[] = [];

  for (const ch of input) {
    if (ch === '\n') {
      chars.push(ch);
      continue;
    }
    const mapped = FIRMWARE_GLYPH_SUBSTITUTES[ch] ?? ch;
    if (hasFirmwareGlyph(mapped)) {
      if (mapped !== ch && !replaced.includes(ch)) {
        replaced.push(ch);
      }
      chars.push(mapped);
    } else {
      // Fallback to ASCII '?' or drop if missing from firmware font
      if (!replaced.includes(ch)) {
        replaced.push(ch);
      }
      if (hasFirmwareGlyph('?')) {
        chars.push('?');
      }
    }
  }

  return {
    text: chars.join(''),
    replacedGlyphs: replaced,
  };
}

/**
 * Formats and pixel-clamps a single HUD line to fit within `maxPx` on the 576x288 G2 display
 * using Even Realities' official `@evenrealities/pretext` kerning and LVGL measurement.
 */
export function fitG2Line(rawText: string, maxPx: number = G2_DISPLAY.CONTENT_WIDTH): string {
  const clean = sanitizeForG2Font(rawText.replace(/\r?\n/g, ' ').trim()).text;
  return pxTruncate(clean, maxPx);
}

/**
 * Formats a multi-line HUD container block, ensuring each line fits `maxPx`, total lines <= `maxLines`,
 * and total UTF-8 byte length <= 999 bytes (the simulator and firmware create limit).
 */
export function fitG2Block(
  lines: string[],
  maxPx: number = G2_DISPLAY.CONTENT_WIDTH,
  maxLines: number = 4
): {
  content: string;
  lineWidthsPx: number[];
  totalHeightPx: number;
  byteLength: number;
} {
  const fittedLines = lines
    .slice(0, maxLines)
    .map((line) => fitG2Line(line, maxPx));

  let content = fittedLines.join('\n');
  while (utf8ByteLength(content) > G2_DISPLAY.MAX_CREATE_BYTES && content.length > 0) {
    content = content.slice(0, -4);
  }

  const wrapMetrics = measureTextWrap(content, maxPx);
  return {
    content,
    lineWidthsPx: fittedLines.map((l) => getTextWidth(l)),
    totalHeightPx: wrapMetrics.height,
    byteLength: utf8ByteLength(content),
  };
}

/**
 * Word-wraps free text (e.g. a server error message) into at most `maxLines` HUD lines that each fit
 * `maxPx`. The last line is pixel-truncated when the text does not fit. Every line is sanitized.
 */
export function wrapG2Lines(
  rawText: string,
  maxPx: number = G2_DISPLAY.CONTENT_WIDTH,
  maxLines = 2
): string[] {
  const clean = sanitizeForG2Font(rawText.replace(/\s+/g, ' ').trim()).text;
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  let i = 0;
  for (; i < words.length; i++) {
    const candidate = current ? `${current} ${words[i]}` : words[i];
    if (getTextWidth(candidate) <= maxPx) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = words[i];
    if (lines.length === maxLines - 1) break;
  }
  if (lines.length < maxLines) {
    const rest = i < words.length ? [current, ...words.slice(i + 1)].join(' ') : current;
    if (rest) lines.push(rest);
  }
  return lines.slice(0, maxLines).map((l) => pxTruncate(l, maxPx));
}

/**
 * Generates a compact monochrome grayscale byte buffer (`number[]`) for G2's `ImageContainerProperty`
 * (`120 x 36` pixels, within the 20..288 x 20..144 firmware bounds) plotting a live price sparkline.
 */
export function generateSparklineRawData(
  points: number[],
  width: number = G2_DISPLAY.SPARKLINE_WIDTH,
  height: number = G2_DISPLAY.SPARKLINE_HEIGHT
): number[] {
  const safeWidth = Math.max(20, Math.min(288, width));
  const safeHeight = Math.max(20, Math.min(144, height));
  const buf = new Array<number>(safeWidth * safeHeight).fill(0);

  // Draw subtle top/bottom horizontal reference ticks
  for (let x = 0; x < safeWidth; x += 4) {
    buf[x] = 64;
    buf[(safeHeight - 1) * safeWidth + x] = 64;
  }

  // No real price history (e.g. market data unavailable): show only the empty frame, never a made-up curve.
  const series = points.filter((p) => Number.isFinite(p));
  if (series.length < 2) return buf;
  const minVal = Math.min(...series);
  const maxVal = Math.max(...series);
  const span = maxVal - minVal || 1;

  // Plot connected sparkline curve with 16-level green luminance
  let prevX = 0;
  let prevY = safeHeight - 4 - Math.round(((series[0] - minVal) / span) * (safeHeight - 8));

  for (let i = 0; i < safeWidth; i++) {
    const t = (i / Math.max(1, safeWidth - 1)) * (series.length - 1);
    const idx = Math.floor(t);
    const frac = t - idx;
    const v0 = series[idx] ?? series[0];
    const v1 = series[Math.min(series.length - 1, idx + 1)] ?? v0;
    const val = v0 + (v1 - v0) * frac;

    const y = Math.max(
      2,
      Math.min(
        safeHeight - 3,
        safeHeight - 4 - Math.round(((val - minVal) / span) * (safeHeight - 8))
      )
    );

    // Connect vertical gap between prevY and y
    const yStart = Math.min(prevY, y);
    const yEnd = Math.max(prevY, y);
    for (let py = yStart; py <= yEnd; py++) {
      buf[py * safeWidth + i] = 255;
      if (py + 1 < safeHeight) {
        buf[(py + 1) * safeWidth + i] = Math.max(buf[(py + 1) * safeWidth + i], 140);
      }
    }

    // Soft area fill below curve
    for (let fillY = y + 2; fillY < safeHeight - 1; fillY += 2) {
      buf[fillY * safeWidth + i] = Math.max(buf[fillY * safeWidth + i], 36);
    }

    prevX = i;
    prevY = y;
  }

  // Highlight latest tick dot at right edge
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -2; dx <= 0; dx++) {
      const px = safeWidth - 1 + dx;
      const py = prevY + dy;
      if (px >= 0 && px < safeWidth && py >= 0 && py < safeHeight) {
        buf[py * safeWidth + px] = 255;
      }
    }
  }
  void prevX;

  return buf;
}
