import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildDataCheckString,
  extractTmaAuthorization,
  parseAllowedUserIds,
  requireTelegramInitData,
  validateInitData,
} from '../server/telegram/init_data.ts';
import {
  DEFAULT_MINIAPP_SETTINGS,
  HARD_CEILINGS,
  clampMiniAppSettings,
  isPairingCode,
  resolveCeilings,
} from '../src/miniapp/settings.ts';
import { hlTestnetTxUrl, isHlTestnetExplorerUrl } from '../src/miniapp/api_types.ts';

const BOT_TOKEN = '1234567890:AAFakeTokenForTestsOnly_xyzXYZ0123456';
const NOW = 1_764_000_000; // fixed "now" in unix seconds
const USER = { id: 424242, first_name: 'Ada', username: 'ada_trades', language_code: 'en' };

/**
 * Independent signer written straight from Telegram's docs (deliberately not
 * reusing the module under test): produces initData exactly as a client would.
 */
function signInitData(fields: Record<string, string>, botToken = BOT_TOKEN): string {
  const dataCheckString = Object.entries(fields)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

function sampleFields(authDate = NOW - 60): Record<string, string> {
  return {
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    user: JSON.stringify(USER),
    auth_date: String(authDate),
    signature: 'ZmFrZS1lZDI1NTE5LXNpZ25hdHVyZQ',
    chat_instance: '-8123456789012345678',
    chat_type: 'sender',
  };
}

describe('validateInitData', () => {
  it('accepts correctly signed initData and returns the parsed user', () => {
    const initData = signInitData(sampleFields());
    const result = validateInitData(initData, BOT_TOKEN, 3600, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.user).toEqual(USER);
    expect(result.data.authDate).toBe(NOW - 60);
    expect(result.data.queryId).toBe('AAHdF6IQAAAAAN0XohDhrOrc');
    expect(result.data.chatType).toBe('sender');
  });

  it('builds the data-check-string sorted, without hash, joined by \\n', () => {
    const dcs = buildDataCheckString({ b: '2', hash: 'x', a: '1', user: '{"id":1}' });
    expect(dcs).toBe('a=1\nb=2\nuser={"id":1}');
  });

  it('rejects a tampered hash', () => {
    const initData = signInitData(sampleFields());
    const params = new URLSearchParams(initData);
    const hash = params.get('hash')!;
    params.set('hash', (hash[0] === 'a' ? 'b' : 'a') + hash.slice(1));
    const result = validateInitData(params.toString(), BOT_TOKEN, 3600, NOW);
    expect(result).toMatchObject({ ok: false, reason: 'HASH_MISMATCH' });
  });

  it('rejects tampered data with the original hash (e.g. swapped user id)', () => {
    const params = new URLSearchParams(signInitData(sampleFields()));
    params.set('user', JSON.stringify({ ...USER, id: 1 }));
    expect(validateInitData(params.toString(), BOT_TOKEN, 3600, NOW)).toMatchObject({
      ok: false,
      reason: 'HASH_MISMATCH',
    });
  });

  it('rejects data signed for a different bot token', () => {
    const initData = signInitData(sampleFields(), '999:OtherBotToken');
    expect(validateInitData(initData, BOT_TOKEN, 3600, NOW)).toMatchObject({ ok: false, reason: 'HASH_MISMATCH' });
  });

  it('rejects an expired auth_date', () => {
    const initData = signInitData(sampleFields(NOW - 3601));
    expect(validateInitData(initData, BOT_TOKEN, 3600, NOW)).toMatchObject({ ok: false, reason: 'EXPIRED' });
    // Same data is fine under a longer max age.
    expect(validateInitData(initData, BOT_TOKEN, 7200, NOW).ok).toBe(true);
  });

  it('rejects an auth_date far in the future', () => {
    const initData = signInitData(sampleFields(NOW + 600));
    expect(validateInitData(initData, BOT_TOKEN, 3600, NOW)).toMatchObject({ ok: false, reason: 'AUTH_DATE_IN_FUTURE' });
  });

  it('rejects missing hash, missing data, missing token, duplicate keys', () => {
    const noHash = new URLSearchParams(sampleFields()).toString();
    expect(validateInitData(noHash, BOT_TOKEN, 3600, NOW)).toMatchObject({ ok: false, reason: 'HASH_MISSING' });
    expect(validateInitData('', BOT_TOKEN, 3600, NOW)).toMatchObject({ ok: false, reason: 'INIT_DATA_MISSING' });
    expect(validateInitData(signInitData(sampleFields()), '', 3600, NOW)).toMatchObject({
      ok: false,
      reason: 'BOT_TOKEN_MISSING',
    });
    const dup = `${signInitData(sampleFields())}&auth_date=1`;
    expect(validateInitData(dup, BOT_TOKEN, 3600, NOW)).toMatchObject({ ok: false, reason: 'MALFORMED' });
  });

  it('rejects signed data that has no user', () => {
    const { user: _user, ...rest } = sampleFields();
    expect(validateInitData(signInitData(rest), BOT_TOKEN, 3600, NOW)).toMatchObject({
      ok: false,
      reason: 'USER_MISSING',
    });
  });
});

describe('Authorization header + allowlist helpers', () => {
  it('extracts initData from "tma <initData>"', () => {
    expect(extractTmaAuthorization('tma query_id=1&hash=ab')).toBe('query_id=1&hash=ab');
    expect(extractTmaAuthorization('Bearer abc')).toBeNull();
    expect(extractTmaAuthorization(undefined)).toBeNull();
  });

  it('parses comma-separated user ids', () => {
    expect(parseAllowedUserIds(' 1, 22 ,x,333')).toEqual([1, 22, 333]);
    expect(parseAllowedUserIds(undefined)).toEqual([]);
  });
});

describe('requireTelegramInitData middleware', () => {
  type Captured = { status: number; body: unknown; nextCalled: boolean; locals: Record<string, unknown> };

  function run(handler: ReturnType<typeof requireTelegramInitData>, authorization?: string): Captured {
    const captured: Captured = { status: 200, body: undefined, nextCalled: false, locals: {} };
    const req = { get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : undefined) };
    const res = {
      locals: captured.locals,
      status(code: number) {
        captured.status = code;
        return this;
      },
      json(body: unknown) {
        captured.body = body;
        return this;
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handler(req as any, res as any, () => {
      captured.nextCalled = true;
    });
    return captured;
  }

  // Middleware uses the real clock, so sign with a fresh auth_date.
  const fresh = () => signInitData(sampleFields(Math.floor(Date.now() / 1000) - 5));

  it('passes valid initData and exposes it on res.locals.telegram', () => {
    const out = run(requireTelegramInitData(BOT_TOKEN), `tma ${fresh()}`);
    expect(out.nextCalled).toBe(true);
    expect((out.locals.telegram as { user: { id: number } }).user.id).toBe(USER.id);
  });

  it('responds 401 for a missing or bad header', () => {
    const missing = run(requireTelegramInitData(BOT_TOKEN));
    expect(missing.status).toBe(401);
    expect(missing.body).toMatchObject({ ok: false, code: 'INIT_DATA_MISSING' });
    const bad = run(requireTelegramInitData(BOT_TOKEN), `tma ${fresh().replace(/hash=[0-9a-f]/, 'hash=z')}`);
    expect(bad.status).toBe(401);
    expect(bad.nextCalled).toBe(false);
  });

  it('responds 503 when the bot token is not configured (lazy getter)', () => {
    const out = run(requireTelegramInitData(() => undefined), `tma ${fresh()}`);
    expect(out.status).toBe(503);
    expect(out.body).toMatchObject({ ok: false, code: 'BOT_TOKEN_MISSING' });
  });

  it('responds 403 for users outside the allowlist', () => {
    const out = run(requireTelegramInitData(BOT_TOKEN, { allowedUserIds: [1] }), `tma ${fresh()}`);
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ ok: false, code: 'USER_NOT_ALLOWED' });
    const ok = run(requireTelegramInitData(BOT_TOKEN, { allowedUserIds: [USER.id] }), `tma ${fresh()}`);
    expect(ok.nextCalled).toBe(true);
  });
});

describe('Mini App settings clamping (server authority)', () => {
  it('clamps risk limits to the hard ceilings — users can only go stricter', () => {
    const { settings, adjusted } = clampMiniAppSettings({
      risk: { maxNotionalUsd: 5000, maxLeverage: 20, maxSlippageBps: 100 },
      guardian: { enabled: true, liqDistancePct: 10, takeProfitUsd: 50, stopLossUsd: 25 },
      noiseFilter: { enabled: false },
    });
    expect(settings.risk).toEqual({ maxNotionalUsd: 500, maxLeverage: 3, maxSlippageBps: 35 });
    expect(adjusted).toEqual(['risk.maxNotionalUsd', 'risk.maxLeverage', 'risk.maxSlippageBps']);
    expect(settings.noiseFilter.enabled).toBe(false);
  });

  it('keeps stricter values, floors nonsense, rounds leverage down', () => {
    const { settings } = clampMiniAppSettings({
      risk: { maxNotionalUsd: 120, maxLeverage: 2.9, maxSlippageBps: -5 },
      guardian: { enabled: false, liqDistancePct: 0, takeProfitUsd: -1, stopLossUsd: 1e9 },
      noiseFilter: { enabled: true },
    });
    expect(settings.risk).toEqual({ maxNotionalUsd: 120, maxLeverage: 2, maxSlippageBps: 1 });
    expect(settings.guardian).toEqual({ enabled: false, liqDistancePct: 1, takeProfitUsd: 0, stopLossUsd: 10_000 });
  });

  it('falls back to defaults for garbage input', () => {
    const { settings, adjusted } = clampMiniAppSettings('not an object');
    expect(settings.risk.maxNotionalUsd).toBeLessThanOrEqual(HARD_CEILINGS.maxNotionalUsd);
    expect(adjusted).toContain('noiseFilter.enabled');
  });

  it('sizing by record: defaults on, keeps a stored choice, and a missing field is not an adjustment', () => {
    const legacy = {
      risk: { maxNotionalUsd: 120, maxLeverage: 2, maxSlippageBps: 20 },
      guardian: { enabled: true, liqDistancePct: 10, takeProfitUsd: 50, stopLossUsd: 25 },
      noiseFilter: { enabled: true },
    };
    expect(DEFAULT_MINIAPP_SETTINGS.sizing).toEqual({ byRecord: true });

    // Settings from before the field existed: the default applies, silently.
    const fromLegacy = clampMiniAppSettings(legacy);
    expect(fromLegacy.settings.sizing).toEqual({ byRecord: true });
    expect(fromLegacy.adjusted).toEqual([]);
    expect(fromLegacy.settings.risk).toEqual(legacy.risk);

    // With the field: the value is taken as sent.
    const off = clampMiniAppSettings({ ...legacy, sizing: { byRecord: false } });
    expect(off.settings.sizing).toEqual({ byRecord: false });
    expect(off.adjusted).toEqual([]);

    // A missing field falls back to the base (the stored choice), not to the default.
    const keepOff = clampMiniAppSettings(legacy, off.settings);
    expect(keepOff.settings.sizing).toEqual({ byRecord: false });
    expect(clampMiniAppSettings({ ...legacy, sizing: {} }, off.settings).settings.sizing).toEqual({ byRecord: false });

    // Present but not a boolean: the base is kept and the path is reported.
    for (const bad of [{ byRecord: 'no' }, { byRecord: 0 }, { byRecord: null }, 'off', false, null, ['x']]) {
      const r = clampMiniAppSettings({ ...legacy, sizing: bad }, off.settings);
      expect(r.settings.sizing).toEqual({ byRecord: false });
      expect(r.adjusted).toEqual(['sizing.byRecord']);
    }
  });

  it('alert messages: default on, keep a stored choice, and a missing field is not an adjustment', () => {
    const legacy = {
      risk: { maxNotionalUsd: 120, maxLeverage: 2, maxSlippageBps: 20 },
      guardian: { enabled: true, liqDistancePct: 10, takeProfitUsd: 50, stopLossUsd: 25 },
      noiseFilter: { enabled: true },
      sizing: { byRecord: true },
    };
    expect(DEFAULT_MINIAPP_SETTINGS.alerts).toEqual({ telegramDm: true });

    // Settings from before the field existed (with or without sizing): the default applies, silently.
    const fromLegacy = clampMiniAppSettings(legacy);
    expect(fromLegacy.settings.alerts).toEqual({ telegramDm: true });
    expect(fromLegacy.adjusted).toEqual([]);
    const { sizing: _sizing, ...older } = legacy;
    expect(clampMiniAppSettings(older)).toEqual({ settings: { ...legacy, alerts: { telegramDm: true } }, adjusted: [] });

    // With the field: the value is taken as sent, and the other settings are untouched.
    const off = clampMiniAppSettings({ ...legacy, alerts: { telegramDm: false } });
    expect(off.settings).toEqual({ ...legacy, alerts: { telegramDm: false } });
    expect(off.adjusted).toEqual([]);

    // A missing field falls back to the base (the stored choice), not to the default.
    expect(clampMiniAppSettings(legacy, off.settings).settings.alerts).toEqual({ telegramDm: false });
    expect(clampMiniAppSettings({ ...legacy, alerts: {} }, off.settings).settings.alerts).toEqual({ telegramDm: false });
    // A base object from before the field existed: the default applies.
    expect(clampMiniAppSettings(legacy, legacy as never).settings.alerts).toEqual({ telegramDm: true });

    // Present but not a boolean: the base is kept and the path is reported.
    for (const bad of [{ telegramDm: 'no' }, { telegramDm: 0 }, { telegramDm: null }, 'off', false, null, ['x']]) {
      const r = clampMiniAppSettings({ ...legacy, alerts: bad }, off.settings);
      expect(r.settings.alerts).toEqual({ telegramDm: false });
      expect(r.adjusted).toEqual(['alerts.telegramDm']);
    }
  });

  it('operator ceilings can only lower the hard ceilings', () => {
    expect(resolveCeilings({ maxNotionalUsd: '200', maxLeverage: 10 })).toEqual({
      maxNotionalUsd: 200,
      maxLeverage: 3,
      maxSlippageBps: 35,
    });
    const looser = { maxNotionalUsd: 9999, maxLeverage: 50, maxSlippageBps: 500 };
    expect(clampMiniAppSettings({ risk: looser }, undefined, looser).settings.risk).toEqual({
      maxNotionalUsd: 500,
      maxLeverage: 3,
      maxSlippageBps: 35,
    });
  });

  it('validates pairing codes and explorer links', () => {
    expect(isPairingCode('123-456')).toBe(true);
    expect(isPairingCode('123456')).toBe(false);
    const tx = `0x${'ab'.repeat(32)}`;
    expect(hlTestnetTxUrl(tx)).toBe(`https://app.hyperliquid-testnet.xyz/explorer/tx/${tx}`);
    expect(hlTestnetTxUrl('0xdeadbeef')).toBeNull();
    expect(isHlTestnetExplorerUrl(hlTestnetTxUrl(tx))).toBe(true);
    expect(isHlTestnetExplorerUrl('https://app.hyperliquid.xyz/explorer/tx/0x1')).toBe(false);
    expect(isHlTestnetExplorerUrl('javascript:alert(1)')).toBe(false);
  });
});
