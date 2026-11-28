/**
 * Regression tests for the 2026-11-28 release audit. Each one was a failing proof before its fix.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSignalStore } from '../server/signal_store.ts';
import { integrationState } from '../server/app.ts';
import { parseSignal } from '../src/domain/signal_parser.ts';
import { ETH_MARK, TON_ADDR, api, liveSignal, pairViaTelegram, polyOk, signInitData, startHarness, tgMessage } from './audit_harness.ts';
import type { PolymarketResult } from '../server/venues/polymarket.ts';
import type { ExecutionReceipt } from '../src/types/glint.ts';
import { parseThreadJson } from '../server/assistant/thread_assist.ts';

/** The auditor's 29 phrasings (plus one): [text, ticker, direction]. "wrong" rows were fixed. */
const PHRASINGS: Array<[string, string | null, 'LONG' | 'SHORT' | 'NEUTRAL', 'ok' | 'wrong']> = [
  ['not long here', null, 'NEUTRAL', 'ok'],
  ['not long ETH here', 'ETH', 'NEUTRAL', 'ok'],
  ['short squeeze incoming on ETH', 'ETH', 'NEUTRAL', 'wrong'],
  ['ETH looks weak, closing my long', 'ETH', 'NEUTRAL', 'wrong'],
  ['BTC to 100k', 'BTC', 'NEUTRAL', 'ok'],
  ['sol perp long 3x', 'SOL', 'LONG', 'ok'],
  ['anyone long ETH?', 'ETH', 'NEUTRAL', 'wrong'],
  ['took profit on my ETH long', 'ETH', 'NEUTRAL', 'wrong'],
  ['stopped out of my BTC short', 'BTC', 'NEUTRAL', 'wrong'],
  ['ETH long liquidations incoming', 'ETH', 'NEUTRAL', 'wrong'],
  ["don't be the one buying ETH here", 'ETH', 'NEUTRAL', 'wrong'],
  ['too early to short eth', 'ETH', 'NEUTRAL', 'wrong'],
  ['ETH short at 3400', 'ETH', 'SHORT', 'ok'],
  ['I am a ton of SOL long', 'SOL', 'LONG', 'ok'],
  ['bought the dip on SOL', 'SOL', 'LONG', 'ok'],
  ['ETH: shorts getting squeezed, going up', 'ETH', 'NEUTRAL', 'wrong'],
  ['Ethereum dumping hard', 'ETH', 'SHORT', 'ok'],
  ['long $TON', 'TON', 'LONG', 'ok'],
  ['TON to the moon', 'TON', 'NEUTRAL', 'ok'],
  ['got a ton of ETH', 'ETH', 'NEUTRAL', 'ok'],
  ['ETH/BTC long', 'ETH', 'LONG', 'ok'],
  ['ETHBTC short', null, 'SHORT', 'ok'],
  ['flipped long ETH from short', 'ETH', 'NEUTRAL', 'ok'],
  ['no longer short ETH', 'ETH', 'NEUTRAL', 'ok'],
  ['sold my ETH, now long SOL', 'ETH', 'NEUTRAL', 'ok'],
  ['BTC 60k support holding, longing', 'BTC', 'LONG', 'ok'],
  ['eth breaking down, sell', 'ETH', 'SHORT', 'ok'],
  ['tp hit on SOL', 'SOL', 'NEUTRAL', 'ok'],
  ['close ETH long', 'ETH', 'NEUTRAL', 'wrong'],
  ['exit BTC short', 'BTC', 'NEUTRAL', 'wrong'],
];

describe('audit: calls that are not calls', () => {
  it.each(PHRASINGS)('%s -> %s %s (%s before the fix)', (text, ticker, direction) => {
    const p = parseSignal(text);
    expect(p.ticker).toBe(ticker);
    expect(p.direction).toBe(direction);
  });

  it('more exits, questions and negations carry no direction; plain calls keep theirs', () => {
    for (const t of ['Should I long ETH here', 'Is SOL a short now', 'who is shorting BTC', 'exited my SOL long', 'closed the ETH short', 'cut my BTC long', 'tp hit, ETH long closed']) {
      expect(parseSignal(t).direction, t).toBe('NEUTRAL');
    }
    for (const [t, d] of [['ETH daily close above 3400, longing', 'LONG'], ['Long ETH here, target 3400', 'LONG'], ['$SOL looks heavy, shorting', 'SHORT']] as const) {
      expect(parseSignal(t).direction, t).toBe(d);
    }
  });

  it('records a call only for a message that reaches the HUD, and never for an exit or question', async () => {
    const h = await startHarness({ telegram: true });
    h.tg!.port.follow('-1001');
    await h.glint.ingestTelegramMessage(tgMessage({ messageId: 501, text: 'closing my ETH long here' }));
    await h.glint.ingestTelegramMessage(tgMessage({ messageId: 502, text: 'anyone long ETH?' }));
    // A digest message is never recorded.
    expect(await h.glint.ingestTelegramMessage(tgMessage({ messageId: 503, text: 'gm, ETHBTC short later maybe' }))).toBe('DIGEST');
    const s = await liveSignal(h, { messageId: 504 });
    expect(s.signal.detectedDirection).toBe('LONG');
    await new Promise((r) => setTimeout(r, 20));
    const calls = await h.trackRecord.listCalls();
    const hud = h.glint.getSignals().map((x) => x.signal.messageId);
    for (const c of calls) expect(hud).toContain(c.messageId);
    expect(calls.map((c) => c.messageId)).toEqual([504]);
    expect(calls[0]).toMatchObject({ senderId: 'id:77', sender: '@MacroDesk' });
  });

  it('a TON payment request card is NEUTRAL: no call recorded, no verdict', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h, { messageId: 505, text: 'long TON, pay me 5 TON to UQ' + 'A'.repeat(46) });
    expect(s.invoice).not.toBeNull();
    expect(s.signal.detectedDirection).toBe('NEUTRAL');
    await new Promise((r) => setTimeout(r, 20));
    expect(await h.trackRecord.listCalls()).toEqual([]);
  });
});

describe('audit: suggested replies never carry links, mentions, commands, payments or trade claims', () => {
  const UNSAFE = [
    'Check bit.ly/abc123 first', 'Join glint-airdrop.xyz now', 'DM @free_airdrop_bot please', 'Try /start@ScamBot',
    'ok then /start@ScamBot', 'send 50 USDT to me', 'Thanks, bought 2x long ETH already', 'EQD4FPq-PRDieyQKkizFTRtSDyucUIqrj0v_zXJmqaDp6_0t',
    'UQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG', 'pay 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJ', 'EQD4FPq+PRDieyQKkizFTRtSDyucUIqrj0v/zXJmqaDp6+0t',
    'I shorted it at the top', 'filled at 3400, nice', 'Send 1.5 ETH now',
  ];
  it.each(UNSAFE)('drops %s', (reply) => {
    const r = parseThreadJson(JSON.stringify({ summary: 's', replies: [reply, 'Nice call, watching it', 'What is your stop?'] }));
    expect(r.ok).toBe(false);
  });
  it('keeps plain replies', () => {
    const r = parseThreadJson(JSON.stringify({ summary: 's', replies: ['Nice call, watching ETH at 3400', 'What is your stop on this?', 'Agree, funding looks heavy 24/7'] }));
    expect(r.ok).toBe(true);
  });
});

describe('audit: money, orders, wallets', () => {
  it('F1: a TON payment with only a delisted TON mark is refused with TON_PRICE_UNAVAILABLE', async () => {
    const h = await startHarness({ telegram: true, tonMark: 0.5, env: { GLINT_TON_RECIPIENT_ADDRESS: TON_ADDR } });
    const s = await liveSignal(h, { messageId: 90, text: 'Can you settle 480 TON for the audit?' });
    expect(s.smartDrafts[2].actionType).toBe('GRAM_TRANSFER_AND_TG_REPLY');
    await pairViaTelegram(h);
    const r = await api<{ ok: boolean; error?: string }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(r.status).toBe(502);
    expect(r.data.error).toBe('TON_PRICE_UNAVAILABLE');
  });

  it('F2: two concurrent /api/execute for the same draft run once; the second is a duplicate', async () => {
    let hold = false;
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const polymarket = async (q: string): Promise<PolymarketResult> => {
      if (q === 'TON') return { ok: false, error: 'NO_MARKET', message: 'no market', query: q };
      if (hold) {
        calls++;
        await gate;
      }
      return polyOk();
    };
    const h = await startHarness({ polymarket });
    expect((await api(h, 'POST', '/api/pair', { code: '123-456' })).status).toBe(200);
    const sig = h.glint.getSignals().find((x) => x.smartDrafts[1].actionType === 'POLY_PAPER_AND_TG_REPLY')!;
    const pv = await api<{ draftFingerprint: string }>(h, 'POST', '/api/execute/preview', { signalId: sig.signalId, draftId: 2 });
    const body = { signalId: sig.signalId, draftId: 2, draftFingerprint: pv.data.draftFingerprint };
    hold = true;
    const a = api<{ ok: boolean; error?: string }>(h, 'POST', '/api/execute', body);
    const b = api<{ ok: boolean; error?: string }>(h, 'POST', '/api/execute', body);
    for (let i = 0; i < 200 && calls < 2; i++) await new Promise((r) => setTimeout(r, 5));
    hold = false;
    release();
    const results = await Promise.all([a, b]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.data.error).toBe('DUPLICATE_REPLAY_GUARD');
    const ex = await api<{ executions: ExecutionReceipt[] }>(h, 'GET', '/api/executions');
    expect(ex.data.executions.filter((e) => e.signalId === sig.signalId && e.draftId === 2)).toHaveLength(1);
  });

  it('F3: wallet watch skips a read from an older block and keeps the newer baseline', async () => {
    const addr = '0x2222222222222222222222222222222222222222';
    const chainRead = (block: number, usdcUnits: string) => ({
      status: 'LIVE', address: addr, error: null,
      chains: [{
        chain: 'arbitrum', label: 'Arbitrum', chainId: 42161, status: 'LIVE', blockNumber: block,
        holdings: [{ chain: 'arbitrum', asset: 'USDC', native: false, contract: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6, decimalsSource: 'CONTRACT', balanceUnits: usdcUnits, balance: Number(usdcUnits) / 1e6, usdValue: null }],
        missing: [], notes: [], rpcHost: 'x', fetchedAt: 1, error: null,
      }],
    });
    // Block 1000: 50 USDC. A lagging node answers block 990 (80 USDC, before a spend), then 1001: 50.
    const reads = [chainRead(1000, '50000000'), chainRead(990, '80000000'), chainRead(1001, '50000000'), chainRead(1002, '75000000')];
    let i = 0;
    const trustWallet = { configured: true, address: addr, read: async () => reads[Math.min(i++, reads.length - 1)] };
    const h = await startHarness({ trustWallet });
    expect(await h.glint.runWalletWatchOnce()).toHaveLength(0);
    expect(await h.glint.runWalletWatchOnce()).toHaveLength(0);
    expect(await h.glint.runWalletWatchOnce()).toHaveLength(0);
    const real = await h.glint.runWalletWatchOnce();
    expect(real).toHaveLength(1);
    expect(real[0].amount).toBe(25);
  });

  it('F4: a spoken amount of 6+ digits is kept, so the cap blocks it visibly', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h, { messageId: 91 });
    await pairViaTelegram(h);
    for (const [said, usd] of [['long eth 250000', 250000], ['long eth 250,000', 250000], ['long eth 99999', 99999]] as const) {
      const pv = await api<{ draft: { orderSpec: { notionalUsd: number } }; safety: { passed: boolean; rejectCode: string | null } }>(h, 'POST', '/api/execute/preview', {
        signalId: s.signalId, draftId: 'voice', voiceTranscript: said,
      });
      expect(pv.data.draft.orderSpec.notionalUsd, said).toBe(usd);
      expect(pv.data.safety.passed, said).toBe(false);
      expect(pv.data.safety.rejectCode, said).toBe('MAX_NOTIONAL_CAP');
    }
  });

  it('auto-close after rejected protection closes exactly the filled size and keeps other triggers', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    h.hl.setNextOrder((p) => ({ ok: false, status: 'filled', error: 'HL_TPSL_REJECTED', detail: 'trigger rejected', coin: p.coin, isBuy: p.isBuy, oid: 9, oids: [9], avgPx: ETH_MARK, totalSz: 0.1, legs: [], warnings: [], takeProfitPx: '1', stopLossPx: '1' }));
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(r.data.receipt.status).toBe('PROTECTION_FAILED_CLOSED');
    expect(h.hl.closed).toEqual([{ coin: 'ETH', fraction: 1, slippageBps: 50, size: 0.1, cancelTriggers: false }]);
  });

  it('two Hyperliquid entries on one coin never interleave', async () => {
    const h = await startHarness({ telegram: true });
    const s1 = await liveSignal(h, { messageId: 92 });
    const s2 = await liveSignal(h, { messageId: 93, text: 'ETH ripping, adding long now' });
    await pairViaTelegram(h);
    const original = h.hl.port.placeOrder;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = 0;
    h.hl.port.placeOrder = async (p) => {
      entered++;
      await gate;
      return original(p);
    };
    const a = api<{ error?: string }>(h, 'POST', '/api/execute', { signalId: s1.signalId, draftId: 1 });
    for (let i = 0; i < 200 && entered < 1; i++) await new Promise((r) => setTimeout(r, 5));
    const b = await api<{ error?: string; message?: string }>(h, 'POST', '/api/execute', { signalId: s2.signalId, draftId: 1 });
    expect(b.status).toBe(409);
    expect(b.data.error).toBe('EXECUTION_IN_PROGRESS');
    release();
    expect((await a).status).toBe(200);
    expect(entered).toBe(1);
  });
});

describe('audit: Polymarket market stays put between refreshes', () => {
  it('rehydrate, preview and execute keep the market the card was hydrated with', async () => {
    let calls = 0;
    const seen: Array<string | undefined> = [];
    // The "best" market flips after the first lookup unless the caller pins the first one.
    const polymarket = async (q: string, opts?: { preferConditionId?: string | null }): Promise<PolymarketResult> => {
      if (q === 'TON') return { ok: false, error: 'NO_MARKET', message: 'no market', query: q };
      seen.push(opts?.preferConditionId ?? undefined);
      const first = calls++ === 0 || opts?.preferConditionId === '0xA';
      const base = polyOk();
      if (!base.ok) return base;
      return { ok: true, odds: { ...base.odds, conditionId: first ? '0xA' : '0xB', question: first ? 'Will ETH dip to $1,250?' : 'Will ETH reach $3,000?', yesPriceCents: first ? 20 : 70 } };
    };
    const h = await startHarness({ telegram: true, polymarket });
    const s = await liveSignal(h, { messageId: 700 });
    expect(s.polymarket.conditionId).toBe('0xA');
    await pairViaTelegram(h);
    const pv = await api<{ draft: { hudLine: string } }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 2 });
    expect(pv.status).toBe(200);
    expect(h.glint.getSignals().find((x) => x.signalId === s.signalId)!.polymarket.conditionId).toBe('0xA');
    expect(seen.slice(1).every((c) => c === '0xA')).toBe(true);
    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 2 });
    expect(ex.status).toBe(200);
    expect(ex.data.receipt.paper?.question).toBe('Will ETH dip to $1,250?');
  });
});

describe('audit: live cards survive a restart', () => {
  it('stores the raw signal + meta (no market data) and hydrates it again on start; demo cards are not stored', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-signals-'));
    const filePath = path.join(dir, 'signals.json');
    try {
      const a = await startHarness({ telegram: true, signalStore: createSignalStore({ filePath }) });
      const s = await liveSignal(a, { messageId: 800 });
      await a.close();
      const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      expect(onDisk.version).toBe(1);
      expect(onDisk.signals).toHaveLength(1);
      expect(onDisk.signals[0].signal).toMatchObject({ messageId: 800, senderId: 'id:77', rawText: 'ETH breaking out, longing now' });
      expect(onDisk.signals[0]).not.toHaveProperty('hyperliquid');
      expect(onDisk.signals[0]).not.toHaveProperty('polymarket');
      expect(onDisk.chatHistory['-1001']).toHaveLength(1);

      const b = await startHarness({ telegram: true, signalStore: createSignalStore({ filePath }) });
      const restored = b.glint.getSignals().find((x) => x.signalId === s.signalId);
      expect(restored).toBeTruthy();
      expect(restored!.source).toBe('LIVE_TELEGRAM');
      expect(restored!.hyperliquid.liveSource).toBe(true);

      // A demo server never writes its seeds.
      const demoPath = path.join(dir, 'demo.json');
      const c = await startHarness({ signalStore: createSignalStore({ filePath: demoPath }) });
      expect(c.glint.getSignals().length).toBeGreaterThan(0);
      await c.close();
      expect(fs.existsSync(demoPath) ? JSON.parse(fs.readFileSync(demoPath, 'utf8')).signals : []).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a broken file means an empty store, never a crash', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-signals-'));
    const filePath = path.join(dir, 'signals.json');
    fs.writeFileSync(filePath, '{ not json');
    expect(createSignalStore({ filePath }).signals()).toEqual([]);
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, signals: [{ signal: { messageId: 'x' } }, null], chatHistory: { a: [{ sender: 1 }] } }));
    const st = createSignalStore({ filePath });
    expect(st.signals()).toEqual([]);
    expect(st.chatHistory()).toEqual({});
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('audit: health says what it knows', () => {
  it('integrationState: LIVE after a recent success, IDLE when nothing was asked lately, ERROR after a failure', () => {
    expect(integrationState(1_000, null, 1_000 + 5_000, 120_000)).toBe('LIVE');
    expect(integrationState(1_000, null, 1_000 + 500_000, 120_000)).toBe('IDLE');
    expect(integrationState(1_000, 2_000, 3_000, 120_000)).toBe('ERROR');
    expect(integrationState(3_000, 2_000, 3_000, 120_000)).toBe('LIVE');
    expect(integrationState(null, null, 3_000, 120_000)).toBe('IDLE');
  });

  it('polymarket and hyperliquid clear the error once a later request succeeds', async () => {
    let down = true;
    const polymarket = async (q: string): Promise<PolymarketResult> =>
      down ? { ok: false, error: 'GAMMA_UNAVAILABLE', message: 'Gamma search failed: HTTP 503', query: q } : polyOk();
    const h = await startHarness({ polymarket });
    type Health = { integrations: { polymarket: { state: string; live: boolean; lastOkAt: number | null; lastError: string | null; lastErrorAt: number | null }; hyperliquid: { state: string; lastError: string | null; lastErrorAt: number | null; lastOkAt: number | null } } };
    const before = (await api<Health>(h, 'GET', '/api/health')).data.integrations.polymarket;
    expect(before).toMatchObject({ state: 'ERROR', live: false });
    expect(before.lastError).toMatch(/GAMMA_UNAVAILABLE/);
    down = false;
    await api(h, 'GET', '/api/polymarket?q=ETH');
    const after = (await api<Health>(h, 'GET', '/api/health')).data.integrations.polymarket;
    expect(after).toMatchObject({ state: 'LIVE', live: true, lastError: null });
    expect(after.lastErrorAt).not.toBeNull();

    h.infoFetch.mockImplementationOnce(async () => new Response('boom', { status: 500 }));
    await api(h, 'GET', '/api/health?probe=1');
    await api(h, 'GET', '/api/health?probe=1');
    const hl = (await api<Health>(h, 'GET', '/api/health')).data.integrations.hyperliquid;
    expect(hl.lastErrorAt).not.toBeNull();
    expect(hl.lastOkAt! >= hl.lastErrorAt!).toBe(true);
    expect(hl.lastError).toBeNull();
    expect(hl.state).toBe('LIVE');
  });
});

describe('audit: Mini App errors use the API error shape', () => {
  it('auth and route errors are { ok:false, error: CODE, message, code }', async () => {
    const h = await startHarness({ telegram: true });
    const noAuth = await api<{ ok: boolean; error: string; message: string; code: string }>(h, 'GET', '/api/miniapp/state');
    expect(noAuth.status).toBe(401);
    expect(noAuth.data).toMatchObject({ ok: false, error: 'INIT_DATA_MISSING', code: 'INIT_DATA_MISSING' });
    expect(typeof noAuth.data.message).toBe('string');
    const auth = { Authorization: `tma ${signInitData({ id: 77, first_name: 'Macro', username: 'MacroDesk' })}` };
    const bad = await api<{ ok: boolean; error: string; message: string; code: string }>(h, 'POST', '/api/miniapp/follow', {}, auth);
    expect(bad.status).toBe(400);
    expect(bad.data).toMatchObject({ ok: false, error: 'BAD_REQUEST', code: 'BAD_REQUEST' });
    expect(bad.data.message).toMatch(/chatId/);
    const stranger = { Authorization: `tma ${signInitData({ id: 5, first_name: 'Eve' })}` };
    expect((await api(h, 'GET', '/api/miniapp/state', undefined, stranger)).data).toMatchObject({ ok: false, error: 'USER_NOT_ALLOWED', code: 'USER_NOT_ALLOWED' });
  });
});

describe('audit: the dev web server is not on the LAN by default', () => {
  it('binds Vite to 127.0.0.1 and keeps the tunnel hosts', async () => {
    const prev = process.env.GLINT_WEB_HOST;
    delete process.env.GLINT_WEB_HOST;
    try {
      const { default: config } = await import('../vite.config.ts');
      const server = (config as { server: { host: unknown; allowedHosts: string[]; fs: { deny: string[] } } }).server;
      expect(server.host).toBe('127.0.0.1');
      expect(server.allowedHosts).toContain('.trycloudflare.com');
      // data/*.json (Telegram ids, message text) is not served, and Vite's own denies are kept.
      expect(server.fs.deny).toContain('.env');
      expect(server.fs.deny.some((p) => p.endsWith('data/**'))).toBe(true);
    } finally {
      if (prev !== undefined) process.env.GLINT_WEB_HOST = prev;
    }
  });
});
