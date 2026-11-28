import { describe, expect, it } from 'vitest';
import { gradeRecord, SIZING_RULES, sizeForRecord } from '../src/domain/record_sizing.ts';
import type { SenderTrackRecord } from '../src/types/glint.ts';
import type { SizingTier } from '../src/types/glint_plus.ts';

/** A record shaped like summarizeSender's output. */
function rec(green: number, red: number, overrides: Partial<SenderTrackRecord> = {}): SenderTrackRecord {
  const total = green + red;
  return {
    sender: '@MacroDesk',
    green,
    red,
    total,
    pending: 0,
    winRatePct: total === 0 ? null : Math.round((green / total) * 100),
    avgMovePct: total === 0 ? null : 1.2,
    windowDays: 30,
    hudLabel: `@MacroDesk ${green}/${total} green 30d`,
    ...overrides,
  };
}

/** One record per tier. */
const BY_TIER: Record<SizingTier, SenderTrackRecord | null> = {
  PROVEN: rec(7, 3),
  MIXED: rec(5, 5),
  WEAK: rec(3, 5),
  UNPROVEN: rec(2, 0),
};

const ASCII = /^[\x20-\x7E]*$/;

describe('SIZING_RULES', () => {
  it('matches the build contract', () => {
    expect(SIZING_RULES).toEqual({
      minGraded: 5,
      provenWinPct: 60,
      mixedWinPct: 45,
      multipliers: { PROVEN: 1, MIXED: 0.5, WEAK: 0.25, UNPROVEN: 0.25 },
      roundToUsd: 5,
      minNotionalUsd: 10,
    });
  });
});

describe('gradeRecord', () => {
  it('grades each tier', () => {
    expect(gradeRecord(rec(7, 3))).toMatchObject({ tier: 'PROVEN', green: 7, graded: 10, winPct: 70, sender: '@MacroDesk', windowDays: 30 });
    expect(gradeRecord(rec(5, 5)).tier).toBe('MIXED');
    expect(gradeRecord(rec(3, 5))).toMatchObject({ tier: 'WEAK', winPct: 38 });
    expect(gradeRecord(rec(2, 0)).tier).toBe('UNPROVEN');
  });

  it('is UNPROVEN without a record or without graded calls', () => {
    expect(gradeRecord(null)).toEqual({ tier: 'UNPROVEN', sender: null, green: 0, graded: 0, winPct: null, windowDays: null });
    expect(gradeRecord(undefined).tier).toBe('UNPROVEN');
    expect(gradeRecord(rec(0, 0))).toMatchObject({ tier: 'UNPROVEN', graded: 0, winPct: null });
  });

  it('needs exactly 5 graded calls: 4 perfect calls are still unproven', () => {
    expect(gradeRecord(rec(4, 0)).tier).toBe('UNPROVEN');
    expect(gradeRecord(rec(5, 0)).tier).toBe('PROVEN');
    expect(gradeRecord(rec(3, 2))).toMatchObject({ tier: 'PROVEN', graded: 5, winPct: 60 });
    expect(gradeRecord(rec(2, 3))).toMatchObject({ tier: 'WEAK', graded: 5, winPct: 40 });
  });

  it('puts exactly 60% in PROVEN and just under it in MIXED', () => {
    expect(gradeRecord(rec(6, 4)).tier).toBe('PROVEN');
    expect(gradeRecord(rec(60, 40)).tier).toBe('PROVEN');
    expect(gradeRecord(rec(59, 41)).tier).toBe('MIXED');
  });

  it('puts exactly 45% in MIXED and just under it in WEAK', () => {
    expect(gradeRecord(rec(9, 11))).toMatchObject({ tier: 'MIXED', winPct: 45 });
    expect(gradeRecord(rec(45, 55)).tier).toBe('MIXED');
    expect(gradeRecord(rec(44, 56)).tier).toBe('WEAK');
  });

  it('counts green + red only: pending calls and a stale winRatePct are ignored', () => {
    expect(gradeRecord(rec(4, 0, { pending: 20, total: 24 })).tier).toBe('UNPROVEN');
    expect(gradeRecord(rec(2, 8, { winRatePct: 90 }))).toMatchObject({ tier: 'WEAK', winPct: 20 });
  });

  it('survives junk counts', () => {
    const g = gradeRecord(rec(Number.NaN, -3, { windowDays: Number.NaN, sender: '' }));
    expect(g).toMatchObject({ tier: 'UNPROVEN', green: 0, graded: 0, winPct: null, windowDays: null, sender: 'unknown' });
  });
});

describe('sizeForRecord tiers', () => {
  it('PROVEN: full size', () => {
    const s = sizeForRecord({ baseNotionalUsd: 250, record: rec(7, 3) });
    expect(s).toEqual({
      enabled: true,
      tier: 'PROVEN',
      multiplier: 1,
      baseNotionalUsd: 250,
      notionalUsd: 250,
      hudLine: 'SIZE $250 = 1x | proven caller 70% (7/10)',
      reason: '@MacroDesk is 7 of 10 green over 30 days: full size.',
    });
  });

  it('MIXED: half size', () => {
    const s = sizeForRecord({ baseNotionalUsd: 250, record: rec(5, 5) });
    expect(s).toMatchObject({ tier: 'MIXED', multiplier: 0.5, notionalUsd: 125 });
    expect(s.hudLine).toBe('SIZE $125 = 0.5x | mixed caller 50% (5/10)');
    expect(s.reason).toBe('@MacroDesk is 5 of 10 green over 30 days: half size.');
  });

  it('WEAK: quarter size', () => {
    const s = sizeForRecord({ baseNotionalUsd: 250, record: rec(3, 5) });
    expect(s).toMatchObject({ tier: 'WEAK', multiplier: 0.25, notionalUsd: 60 });
    expect(s.hudLine).toBe('SIZE $60 = 0.25x | weak caller 38% (3/8)');
    expect(s.reason).toBe('@MacroDesk is 3 of 8 green over 30 days: quarter size.');
  });

  it('UNPROVEN: quarter size until proven', () => {
    const s = sizeForRecord({ baseNotionalUsd: 250, record: rec(2, 0) });
    expect(s).toMatchObject({ tier: 'UNPROVEN', multiplier: 0.25, notionalUsd: 60 });
    expect(s.hudLine).toBe('SIZE $60 = 0.25x | unproven caller (2 graded)');
    expect(s.reason).toBe('@MacroDesk has 2 graded calls in 30 days (needs 5): quarter size until proven.');
    expect(sizeForRecord({ baseNotionalUsd: 250, record: rec(1, 0) }).reason).toContain('has 1 graded call in 30 days');
  });

  it('null or missing record: unproven', () => {
    for (const record of [null, undefined]) {
      const s = sizeForRecord({ baseNotionalUsd: 250, record });
      expect(s).toMatchObject({ enabled: true, tier: 'UNPROVEN', multiplier: 0.25, notionalUsd: 60 });
      expect(s.hudLine).toBe('SIZE $60 = 0.25x | unproven caller (no record)');
      expect(s.reason).toBe('No track record for this caller yet: quarter size until 5 calls are graded.');
    }
  });
});

describe('sizeForRecord rounding and limits', () => {
  it('rounds a reduced size down to a multiple of $5', () => {
    expect(sizeForRecord({ baseNotionalUsd: 250, record: rec(3, 5) }).notionalUsd).toBe(60); // 62.5
    expect(sizeForRecord({ baseNotionalUsd: 110, record: rec(5, 5) }).notionalUsd).toBe(55); // 55 exactly
    expect(sizeForRecord({ baseNotionalUsd: 115, record: rec(5, 5) }).notionalUsd).toBe(55); // 57.5
    expect(sizeForRecord({ baseNotionalUsd: 99, record: rec(3, 5) }).notionalUsd).toBe(20); // 24.75
    expect(sizeForRecord({ baseNotionalUsd: 250.75, record: rec(5, 5) }).notionalUsd).toBe(125); // 125.375
  });

  it('leaves full size exactly at the base, whatever the base is', () => {
    expect(sizeForRecord({ baseNotionalUsd: 253, record: rec(7, 3) }).notionalUsd).toBe(253);
    expect(sizeForRecord({ baseNotionalUsd: 33, record: rec(7, 3) }).hudLine).toBe('SIZE $33 = 1x | proven caller 70% (7/10)');
  });

  it('never goes below the $10 Hyperliquid minimum', () => {
    const s = sizeForRecord({ baseNotionalUsd: 30, record: rec(3, 5) }); // 7.5 -> $5 -> raised
    expect(s).toMatchObject({ tier: 'WEAK', multiplier: 0.25, notionalUsd: 10 });
    expect(s.hudLine).toBe('SIZE $10 = HL min | weak caller 38% (3/8)');
    expect(s.reason).toBe('@MacroDesk is 3 of 8 green over 30 days: quarter size. Raised to the $10 Hyperliquid minimum order.');
    expect(sizeForRecord({ baseNotionalUsd: 12, record: rec(5, 5) }).notionalUsd).toBe(10); // 6 -> $5 -> raised
    expect(sizeForRecord({ baseNotionalUsd: 10, record: null }).notionalUsd).toBe(10); // base is exactly the minimum
    expect(sizeForRecord({ baseNotionalUsd: 40, record: null }).notionalUsd).toBe(10); // 10 exactly: not "raised"
    expect(sizeForRecord({ baseNotionalUsd: 40, record: null }).hudLine).toBe('SIZE $10 = 0.25x | unproven caller (no record)');
  });

  it('returns the base unchanged when the base itself is below $10', () => {
    const s = sizeForRecord({ baseNotionalUsd: 8, record: rec(3, 5) });
    expect(s).toMatchObject({ enabled: true, tier: 'WEAK', baseNotionalUsd: 8, notionalUsd: 8 });
    expect(s.hudLine).toBe('SIZE $8 | base under $10 HL min, not scaled');
    expect(s.reason).toBe(
      '@MacroDesk is 3 of 8 green over 30 days. The default $8 is already below the $10 Hyperliquid minimum, so it is not scaled.',
    );
    expect(sizeForRecord({ baseNotionalUsd: 9.5, record: null }).notionalUsd).toBe(9.5);
    expect(sizeForRecord({ baseNotionalUsd: 9.99, record: rec(7, 3) }).notionalUsd).toBe(9.99);
  });

  it('is never above the base, on a $5 step when reduced, and at least $10 when the base allows', () => {
    for (const [tier, record] of Object.entries(BY_TIER) as Array<[SizingTier, SenderTrackRecord | null]>) {
      for (let base = 1; base <= 600; base += 1) {
        const s = sizeForRecord({ baseNotionalUsd: base, record });
        expect(s.tier).toBe(tier);
        expect(s.notionalUsd).toBeLessThanOrEqual(base);
        expect(s.notionalUsd).toBeGreaterThan(0);
        if (base < 10) expect(s.notionalUsd).toBe(base);
        else expect(s.notionalUsd).toBeGreaterThanOrEqual(10);
        if (tier === 'PROVEN') expect(s.notionalUsd).toBe(base);
        else if (base >= 10) expect(s.notionalUsd % 5).toBe(0);
        // A reduced size never exceeds the tier's share, except where the $10 minimum lifts it.
        if (s.notionalUsd > 10) expect(s.notionalUsd).toBeLessThanOrEqual(base * s.multiplier);
        expect(s.hudLine.length).toBeLessThanOrEqual(50);
      }
    }
  });

  it('treats a base that is not a positive finite number as 0', () => {
    for (const base of [Number.NaN, -50, 0, Number.POSITIVE_INFINITY]) {
      const s = sizeForRecord({ baseNotionalUsd: base, record: rec(7, 3) });
      expect(s).toMatchObject({ baseNotionalUsd: 0, notionalUsd: 0, tier: 'PROVEN' });
      expect(s.hudLine.startsWith('SIZE $0')).toBe(true);
      expect(sizeForRecord({ baseNotionalUsd: base, record: null, enabled: false }).notionalUsd).toBe(0);
    }
  });
});

describe('sizeForRecord disabled', () => {
  it('returns the base with multiplier 1 and still reports the tier', () => {
    const s = sizeForRecord({ baseNotionalUsd: 250, record: rec(3, 5), enabled: false });
    expect(s).toEqual({
      enabled: false,
      tier: 'WEAK',
      multiplier: 1,
      baseNotionalUsd: 250,
      notionalUsd: 250,
      hudLine: 'SIZE $250 | sizing by record is off',
      reason: 'Sizing by record is off: the default $250 is used for every caller.',
    });
  });

  it('does not scale an unproven caller or a missing record either', () => {
    expect(sizeForRecord({ baseNotionalUsd: 250, record: null, enabled: false })).toMatchObject({
      enabled: false,
      tier: 'UNPROVEN',
      multiplier: 1,
      notionalUsd: 250,
    });
    expect(sizeForRecord({ baseNotionalUsd: 8, record: rec(2, 0), enabled: false }).notionalUsd).toBe(8);
  });

  it('is on by default and when enabled is true', () => {
    expect(sizeForRecord({ baseNotionalUsd: 250, record: null }).enabled).toBe(true);
    expect(sizeForRecord({ baseNotionalUsd: 250, record: null, enabled: true }).notionalUsd).toBe(60);
  });
});

describe('sizeForRecord strings', () => {
  const longCases = [
    sizeForRecord({ baseNotionalUsd: 1_000_000, record: null }),
    sizeForRecord({ baseNotionalUsd: 987_654_321, record: rec(123_456, 654_321) }),
    sizeForRecord({ baseNotionalUsd: 987_654_321, record: rec(2, 1) }),
    sizeForRecord({ baseNotionalUsd: 123_456_789_012, record: rec(3, 5), enabled: false }),
    sizeForRecord({ baseNotionalUsd: 9.123456, record: rec(999_999, 999_999) }),
    sizeForRecord({ baseNotionalUsd: 250, record: rec(7, 3, { sender: '@A_Very_Long_Telegram_Handle_Name_123456' }) }),
    sizeForRecord({ baseNotionalUsd: 250, record: rec(7, 3, { sender: 'M\u00e1cro\u2014Desk \u{1F680}' }) }),
  ];

  it('keeps every HUD line within 50 ASCII chars and starting with SIZE', () => {
    for (const s of longCases) {
      expect(s.hudLine.length).toBeLessThanOrEqual(50);
      expect(s.hudLine).toMatch(ASCII);
      expect(s.hudLine.startsWith('SIZE $')).toBe(true);
    }
  });

  it('drops detail before it clips: the size always survives', () => {
    expect(sizeForRecord({ baseNotionalUsd: 1_000_000, record: null }).hudLine).toBe('SIZE $250,000 = 0.25x | unproven caller');
    expect(sizeForRecord({ baseNotionalUsd: 1250, record: null }).hudLine).toBe('SIZE $310 = 0.25x | unproven caller (no record)');
  });

  it('uses an ASCII handle and no em dashes in any string', () => {
    for (const s of longCases) {
      expect(s.reason).not.toMatch(/[\u2013\u2014]/);
      expect(s.hudLine).not.toMatch(/[\u2013\u2014]/);
      expect(s.reason.endsWith('.')).toBe(true);
    }
    // A display name stays a name (ASCII), never an @handle.
    expect(longCases[6].reason).toBe('MacroDesk is 7 of 10 green over 30 days: full size.');
  });
});
