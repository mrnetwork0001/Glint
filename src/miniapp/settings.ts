/**
 * Pure validation/clamping for Mini App settings. Used by the client (to keep
 * inputs in range) AND by the server (the authority: never trust the client).
 *
 * Rule: users can only make limits stricter than the hard ceilings.
 */
import type {
  GuardianSettings,
  MiniAppSettings,
  NoiseFilterSettings,
  RiskCeilings,
  RiskLimits,
} from './api_types.ts';

/** Absolute ceilings for a wearable one-tap flow. Nothing can exceed these. */
export const HARD_CEILINGS: Readonly<RiskCeilings> = Object.freeze({
  maxNotionalUsd: 500,
  maxLeverage: 3,
  maxSlippageBps: 35,
});

/** Floors so a limit can't be set to a nonsensical value. */
export const RISK_FLOORS: Readonly<RiskCeilings> = Object.freeze({
  maxNotionalUsd: 1,
  maxLeverage: 1,
  maxSlippageBps: 1,
});

export const GUARDIAN_BOUNDS = Object.freeze({
  liqDistancePct: { min: 1, max: 50 },
  takeProfitUsd: { min: 0, max: 10_000 },
  stopLossUsd: { min: 0, max: 10_000 },
});

export const DEFAULT_MINIAPP_SETTINGS: Readonly<MiniAppSettings> = Object.freeze({
  risk: Object.freeze({ maxNotionalUsd: 250, maxLeverage: 2, maxSlippageBps: 25 }),
  guardian: Object.freeze({ enabled: true, liqDistancePct: 10, takeProfitUsd: 50, stopLossUsd: 25 }),
  noiseFilter: Object.freeze({ enabled: true }),
}) as Readonly<MiniAppSettings>;

/**
 * Combines the hard ceilings with optional operator ceilings (e.g. from
 * GLINT_MAX_NOTIONAL_USD). Operator values can only LOWER a ceiling.
 */
export function resolveCeilings(operator: Partial<Record<keyof RiskCeilings, unknown>> = {}): RiskCeilings {
  const lower = (key: keyof RiskCeilings): number => {
    const n = Number(operator[key]);
    const hard = HARD_CEILINGS[key];
    if (operator[key] === undefined || operator[key] === '' || !Number.isFinite(n)) return hard;
    return Math.max(RISK_FLOORS[key], Math.min(hard, n));
  };
  return {
    maxNotionalUsd: lower('maxNotionalUsd'),
    maxLeverage: Math.floor(lower('maxLeverage')),
    maxSlippageBps: Math.floor(lower('maxSlippageBps')),
  };
}

export interface ClampResult {
  settings: MiniAppSettings;
  /** Dotted paths of fields that were missing, invalid, or out of range. */
  adjusted: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Clamps one numeric field, recording the path if it changed or was invalid. */
function clampNumber(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  integer: boolean,
  path: string,
  adjusted: string[],
): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) {
    adjusted.push(path);
    return Math.min(max, Math.max(min, fallback));
  }
  let v = Math.min(max, Math.max(min, n));
  v = integer ? Math.floor(v) : Math.round(v * 100) / 100;
  if (v !== n) adjusted.push(path);
  return v;
}

function clampBool(raw: unknown, fallback: boolean, path: string, adjusted: string[]): boolean {
  if (typeof raw === 'boolean') return raw;
  adjusted.push(path);
  return fallback;
}

/**
 * Validates untrusted settings input. Missing/invalid fields fall back to
 * `base` (default: DEFAULT_MINIAPP_SETTINGS); numbers are clamped into range.
 * Risk limits are clamped to `ceilings` (default: HARD_CEILINGS) and can never
 * exceed HARD_CEILINGS even if a looser `ceilings` object is passed.
 */
export function clampMiniAppSettings(
  input: unknown,
  base: MiniAppSettings = DEFAULT_MINIAPP_SETTINGS,
  ceilings: RiskCeilings = HARD_CEILINGS,
): ClampResult {
  const adjusted: string[] = [];
  const cap = resolveCeilings(ceilings);
  const root = isRecord(input) ? input : {};
  const risk = isRecord(root.risk) ? root.risk : {};
  const guardian = isRecord(root.guardian) ? root.guardian : {};
  const noise = isRecord(root.noiseFilter) ? root.noiseFilter : {};

  const riskOut: RiskLimits = {
    maxNotionalUsd: clampNumber(risk.maxNotionalUsd, base.risk.maxNotionalUsd, RISK_FLOORS.maxNotionalUsd, cap.maxNotionalUsd, false, 'risk.maxNotionalUsd', adjusted),
    maxLeverage: clampNumber(risk.maxLeverage, base.risk.maxLeverage, RISK_FLOORS.maxLeverage, cap.maxLeverage, true, 'risk.maxLeverage', adjusted),
    maxSlippageBps: clampNumber(risk.maxSlippageBps, base.risk.maxSlippageBps, RISK_FLOORS.maxSlippageBps, cap.maxSlippageBps, true, 'risk.maxSlippageBps', adjusted),
  };

  const g = GUARDIAN_BOUNDS;
  const guardianOut: GuardianSettings = {
    enabled: clampBool(guardian.enabled, base.guardian.enabled, 'guardian.enabled', adjusted),
    liqDistancePct: clampNumber(guardian.liqDistancePct, base.guardian.liqDistancePct, g.liqDistancePct.min, g.liqDistancePct.max, false, 'guardian.liqDistancePct', adjusted),
    takeProfitUsd: clampNumber(guardian.takeProfitUsd, base.guardian.takeProfitUsd, g.takeProfitUsd.min, g.takeProfitUsd.max, false, 'guardian.takeProfitUsd', adjusted),
    stopLossUsd: clampNumber(guardian.stopLossUsd, base.guardian.stopLossUsd, g.stopLossUsd.min, g.stopLossUsd.max, false, 'guardian.stopLossUsd', adjusted),
  };

  const noiseOut: NoiseFilterSettings = {
    enabled: clampBool(noise.enabled, base.noiseFilter.enabled, 'noiseFilter.enabled', adjusted),
  };

  return { settings: { risk: riskOut, guardian: guardianOut, noiseFilter: noiseOut }, adjusted };
}

/** True if `code` is a well-formed Glint pairing code (`NNN-NNN`). */
export function isPairingCode(code: string): boolean {
  return /^\d{3}-\d{3}$/.test(code);
}
