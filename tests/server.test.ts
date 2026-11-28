/**
 * Backend integration tests: real Express app + real domain modules, with every external
 * network call mocked (Hyperliquid venue port, HL info endpoint, Polymarket, Groq, Telegram).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGlintServer, findTonAddressInText, type GlintServer, type HlPort, type TelegramPort } from '../server/app.ts';
import { createMarketData } from '../server/market_data.ts';
import { createSettingsStore } from '../server/settings_store.ts';
import { createTrackRecordStore } from '../server/track_record_store.ts';
import { TelegramBot, type BotStatus, type IncomingTelegramMessage, type SendResult } from '../server/telegram/bot.ts';
import { buildDataCheckString, computeInitDataHash } from '../server/telegram/init_data.ts';
import { PairingManager } from '../server/telegram/pairing.ts';
import type { HlCloseResult, HlOrderResult, PlaceOrderParams } from '../server/venues/hyperliquid.ts';
import type { PolymarketResult } from '../server/venues/polymarket.ts';
import { transcribePcm } from '../server/voice/stt.ts';
import { resolveCeilings } from '../src/miniapp/settings.ts';
import { encodeFriendlyAddress } from '../src/domain/ton_links.ts';
import type { ExecutionReceipt, HydratedSignal } from '../src/types/glint.ts';

const BOT_TOKEN = '123456:TEST_TOKEN_abcdefghijklmnopqrstuvwxyz';
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const AGENT_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const TON_ADDR = encodeFriendlyAddress(0, 'ab'.repeat(32), { bounceable: false });
const ETH_MARK = 1684.6;

/* ------------------------------ mocks ------------------------------------ */

interface MockState {
  ethMark: number;
  positions: Array<{ coin: string; szi: string; entryPx: string; positionValue: string; unrealizedPnl: string; liquidationPx: string | null; leverage?: { type: 'isolated' | 'cross'; value: number } }>;
}

function hlInfoFetch(state: MockState) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { type: string; req?: { coin: string } };
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    switch (body.type) {
      case 'metaAndAssetCtxs':
        return json([
          { universe: [{ name: 'SOL' }, { name: 'BTC' }, { name: 'ETH' }, { name: 'TON', isDelisted: true }] },
          [
            { markPx: '69.0', midPx: '69.0', prevDayPx: '72.0', funding: '0.0000125' },
            { markPx: '59500', midPx: '59500', prevDayPx: '61000', funding: '0.0000125' },
            { markPx: String(state.ethMark), midPx: String(state.ethMark), prevDayPx: '1740', funding: '0.0000125' },
            { markPx: '1.8', midPx: null, prevDayPx: '1.8', funding: '0' },
          ],
        ]);
      case 'candleSnapshot':
        return json([1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ c: String(state.ethMark - 8 + i) })));
      case 'clearinghouseState':
        return json({
          marginSummary: { accountValue: '1000' },
          assetPositions: state.positions.map((p) => ({ position: { leverage: { type: 'isolated', value: 2 }, ...p } })),
        });
      case 'allMids':
        return json({ ETH: String(state.ethMark), SOL: '69', BTC: '59500' });
      default:
        return new Response('null', { status: 500 });
    }
  });
}

function fakeHl(state: MockState, configured = true) {
  const placed: PlaceOrderParams[] = [];
  const closed: Array<{ coin: string; fraction?: number; slippageBps?: number }> = [];
  let nextOrder: (p: PlaceOrderParams) => HlOrderResult = (p) => ({
    ok: true,
    status: 'filled',
    coin: p.coin,
    isBuy: p.isBuy,
    oid: 12345,
    oids: [12345, 12346, 12347],
    avgPx: state.ethMark,
    totalSz: 0.1484,
    requestedSz: '0.1484',
    limitPx: '1688.8',
    markPx: state.ethMark,
    takeProfitPx: '1735.1',
    stopLossPx: '1659.3',
    leverage: { type: 'isolated', value: 2, applied: true },
    legs: [],
    warnings: [],
    txHash: `0x${'ab'.repeat(32)}`,
    explorerUrl: `https://app.hyperliquid-testnet.xyz/explorer/tx/0x${'ab'.repeat(32)}`,
    accountExplorerUrl: `https://app.hyperliquid-testnet.xyz/explorer/address/${ACCOUNT}`,
  });
  const port: HlPort = {
    isConfigured: () => configured,
    getMarkPrice: vi.fn(async (coin: string) =>
      coin === 'ETH' ? { coin, markPx: state.ethMark, midPx: state.ethMark, oraclePx: state.ethMark } : coin === 'SOL' ? { coin, markPx: 69, midPx: 69, oraclePx: 69 } : { ok: false as const, error: 'HL_UNKNOWN_COIN' as const },
    ),
    getPosition: vi.fn(async () => ({ ok: false as const, error: 'HL_NOT_CONFIGURED' as const })),
    placeOrder: vi.fn(async (p: PlaceOrderParams) => {
      placed.push(p);
      return nextOrder(p);
    }),
    closePosition: vi.fn(async (coin: string, fraction?: number, opts?: { slippageBps?: number }): Promise<HlCloseResult> => {
      closed.push({ coin, fraction, slippageBps: opts?.slippageBps });
      return { ok: true, status: 'filled', coin, isBuy: false, oid: 999, oids: [999], avgPx: state.ethMark, totalSz: 0.5, legs: [], warnings: [], fraction: fraction ?? 1, cancelledTriggerOids: [], explorerUrl: `https://app.hyperliquid-testnet.xyz/explorer/address/${ACCOUNT}` };
    }),
  };
  return { port, placed, closed, setNextOrder: (f: typeof nextOrder) => (nextOrder = f) };
}

function fakeTelegram() {
  const followed = new Set<string>();
  const sent: Array<{ chatId: string | number; text: string; replyTo?: number }> = [];
  let failNext: string | null = null;
  const status: BotStatus = {
    state: 'polling',
    running: true,
    bot: { id: 1, username: 'GlintTestBot', firstName: 'Glint', canReadAllGroupMessages: true },
    offset: 1,
    lastPollOkAt: Date.now(),
    lastError: null,
    consecutiveErrors: 0,
    updatesProcessed: 0,
    messagesEmitted: 0,
    followedChatIds: [],
  };
  let onFollowChange: ((ids: string[]) => void) | null = null;
  const port: TelegramPort = {
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
    getStatus: () => ({ ...status, followedChatIds: [...followed] }),
    sendReply: vi.fn(async (chatId: string | number, text: string, replyTo?: number): Promise<SendResult> => {
      sent.push({ chatId, text, replyTo });
      if (failNext) {
        const e = failNext;
        failNext = null;
        return { ok: false, error: e, errorCode: 400 };
      }
      return { ok: true, messageId: 7000 + sent.length, chatId: String(chatId), date: 1 };
    }),
    isFollowing: (id) => followed.has(String(id)),
    follow: (id) => {
      followed.add(String(id));
      onFollowChange?.([...followed]);
    },
    unfollow: (id) => {
      followed.delete(String(id));
      onFollowChange?.([...followed]);
    },
    getFollowedChatIds: () => [...followed],
  };
  return { port, sent, followed, failNext: (e: string) => (failNext = e), setOnFollowChange: (f: (ids: string[]) => void) => (onFollowChange = f) };
}

function polyOk(): PolymarketResult {
  return {
    ok: true,
    odds: {
      conditionId: '0xcond',
      question: 'Will Ethereum dip to $1,500 by December 31, 2026?',
      slug: 'what-price-will-ethereum-hit-before-2027',
      marketSlug: 'eth-1500',
      eventTitle: 'ETH price',
      yesTokenId: '1',
      yesPriceCents: 56.1,
      delta1hCents: null,
      bestBidCents: 56,
      bestAskCents: 56.1,
      volumeUsd: 3_899_657,
      volume24hUsd: 1000,
      liquidityUsd: 1000,
      endDate: null,
      priceSource: 'clob_midpoint',
      url: 'https://polymarket.com/event/what-price-will-ethereum-hit-before-2027',
      marketUrl: 'https://polymarket.com/event/what-price-will-ethereum-hit-before-2027/eth-1500',
      fetchedAt: new Date().toISOString(),
      liveSource: true,
      cached: false,
    },
  };
}

interface Harness {
  glint: GlintServer;
  baseUrl: string;
  close: () => Promise<void>;
  hl: ReturnType<typeof fakeHl>;
  tg: ReturnType<typeof fakeTelegram> | null;
  state: MockState;
  pairing: PairingManager;
  infoFetch: ReturnType<typeof hlInfoFetch>;
  sttFetch: ReturnType<typeof vi.fn>;
  /** Session token from the last successful POST /api/pair (sent as Bearer by api()). */
  token: string | null;
}

const tmpDirs: string[] = [];
const harnesses: Harness[] = [];

async function startHarness(opts: { env?: Record<string, string | undefined>; telegram?: boolean; hlConfigured?: boolean; positions?: MockState['positions'] } = {}): Promise<Harness> {
  const env: Record<string, string | undefined> = {
    HL_TESTNET_ACCOUNT_ADDRESS: ACCOUNT,
    HL_TESTNET_AGENT_PRIVATE_KEY: AGENT_KEY,
    GLINT_TELEGRAM_OWNER_IDS: '77',
    GLINT_DEMO_PAIR_CODE: '123-456',
    ...(opts.telegram ? { TELEGRAM_BOT_TOKEN: BOT_TOKEN } : {}),
    ...opts.env,
  };
  const state: MockState = { ethMark: ETH_MARK, positions: opts.positions ?? [] };
  const infoFetch = hlInfoFetch(state);
  const hl = fakeHl(state, opts.hlConfigured ?? true);
  const tg = opts.telegram ? fakeTelegram() : null;
  const pairing = new PairingManager({ randomInt: () => 482913, issueCooldownMs: 0 });
  const ceilings = resolveCeilings({});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-test-'));
  tmpDirs.push(dir);
  const sttFetch = vi.fn(async () => new Response(JSON.stringify({ text: 'Long ETH 250' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const glint = createGlintServer({
    env,
    hl: hl.port,
    marketData: createMarketData({ fetchImpl: infoFetch as never, ctxTtlMs: 0, stateTtlMs: 0, sparkTtlMs: 0 }),
    polymarket: async (q) => (q === 'TON' ? { ok: false, error: 'NO_MARKET', message: 'no market', query: q } : polyOk()),
    stt: (req) => transcribePcm({ ...req, fetchImpl: sttFetch as never }),
    trackRecord: createTrackRecordStore({ filePath: path.join(dir, 'tr.json'), fetchImpl: vi.fn(async () => new Response('[]')) as never }),
    pairing,
    settings: createSettingsStore({ ceilings, persist: false }),
    createTelegram: tg
      ? (h) => {
          tg.setOnFollowChange(h.onFollowChange);
          return tg.port;
        }
      : undefined,
    log: () => undefined,
  });
  await glint.ready;
  const server: Server = await new Promise((resolve) => {
    const s = glint.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
  const h: Harness = {
    glint,
    baseUrl,
    hl,
    tg,
    state,
    pairing,
    infoFetch,
    sttFetch,
    token: null,
    close: async () => {
      await glint.stop();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
  harnesses.push(h);
  return h;
}

afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.close();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

/**
 * Calls the API like the glasses client does: sends the paired session token as Bearer, and for
 * POST /api/execute first asks /api/execute/preview for the fingerprint of the draft it confirms
 * (unless the body already carries draftFingerprint).
 */
async function api<T = Record<string, unknown>>(h: Harness, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const auth: Record<string, string> = h.token && !('Authorization' in headers) ? { Authorization: `Bearer ${h.token}` } : {};
  let payload = body;
  if (method === 'POST' && p === '/api/execute' && body && typeof body === 'object' && !('draftFingerprint' in body)) {
    const pv = await api<{ draftFingerprint?: string }>(h, 'POST', '/api/execute/preview', body, headers);
    if (pv.data.draftFingerprint) payload = { ...(body as object), draftFingerprint: pv.data.draftFingerprint };
  }
  const res = await fetch(`${h.baseUrl}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...auth, ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const data = (await res.json()) as T;
  if (p === '/api/pair' && method === 'POST' && res.ok) h.token = (data as { sessionToken?: string }).sessionToken ?? null;
  if (p === '/api/pair' && method === 'DELETE' && res.ok) h.token = null;
  return { status: res.status, data };
}

function tgMessage(over: Partial<IncomingTelegramMessage> = {}): IncomingTelegramMessage {
  return {
    chatId: '-1001',
    chatTitle: 'Alpha Desk',
    chatType: 'supergroup',
    messageId: 42,
    fromUsername: 'MacroDesk',
    fromUserId: 77,
    senderId: 'id:77',
    fromDisplayName: 'Macro Desk',
    senderHandle: '@MacroDesk',
    fromIsBot: false,
    text: 'ETH breaking out, longing now',
    date: Math.floor(Date.now() / 1000),
    // Another sender is another Telegram user: give each handle its own id unless one is set.
    ...(over.senderHandle && over.senderHandle !== '@MacroDesk' ? { senderId: `id:${[...over.senderHandle].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1_000_000_007, 7)}` } : {}),
    ...over,
  };
}

function signInitData(user: { id: number; first_name: string; username?: string }, token = BOT_TOKEN): string {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAH', user: JSON.stringify(user) };
  const hash = computeInitDataHash(buildDataCheckString(fields), token);
  return new URLSearchParams({ ...fields, hash }).toString();
}

async function pairViaTelegram(h: Harness, userId = 77): Promise<void> {
  const issued = h.pairing.issueCode({ userId, username: 'MacroDesk', displayName: 'Macro Desk', chatId: '-1001', chatTitle: 'Alpha Desk', chatType: 'supergroup' });
  expect(issued.ok).toBe(true);
  const code = issued.ok ? issued.issued.code : '';
  const r = await api<{ ok: boolean }>(h, 'POST', '/api/pair', { code });
  expect(r.status).toBe(200);
}

async function liveSignal(h: Harness, over: Partial<IncomingTelegramMessage> = {}): Promise<HydratedSignal> {
  h.tg!.port.follow(over.chatId ?? '-1001');
  expect(await h.glint.ingestTelegramMessage(tgMessage(over))).toBe('HUD');
  return h.glint.getSignals()[0];
}

/* ------------------------------ tests ------------------------------------ */

describe('what clients never receive', () => {
  it('the public digest route gives counts only, never the text of held-back messages', async () => {
    const h = await startHarness({ telegram: true });
    h.tg!.port.follow('-1001');
    expect(await h.glint.ingestTelegramMessage(tgMessage({ messageId: 81, text: 'gm everyone, coffee time' }))).toBe('DIGEST');
    const body = await fetch(`${h.baseUrl}/api/digest`).then((r) => r.text());
    expect(body).toContain('"totalCount":1');
    expect(body).not.toContain('coffee time');
  });

  it('a sender\'s numeric Telegram id is kept on the server: not in /api/signals, the track record or the SSE stream', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h, { messageId: 71, text: 'ETH breaking out, longing now' });
    // The server still keys the record by the id...
    expect(s.signal.senderId).toBe('id:77');
    // ...but no client payload carries it.
    const signals = await fetch(`${h.baseUrl}/api/signals`).then((r) => r.text());
    expect(signals).toContain('"senderHandle":"@MacroDesk"');
    expect(signals).not.toContain('senderId');
    expect(signals).not.toContain('id:77');
    const record = await fetch(`${h.baseUrl}/api/track-record`).then((r) => r.text());
    expect(record).not.toContain('senderId');
    const health = await fetch(`${h.baseUrl}/api/health`);
    expect(health.headers.get('x-powered-by')).toBeNull();
    // SSE: connect, then a second message is broadcast to the open stream.
    const ac = new AbortController();
    const stream = await fetch(`${h.baseUrl}/api/stream`, { signal: ac.signal });
    const reader = stream.body!.getReader();
    await liveSignal(h, { messageId: 72, text: 'SOL long, breakout above resistance' });
    let seen = '';
    const dec = new TextDecoder();
    for (let i = 0; i < 20 && !seen.includes('event: signal'); i++) seen += dec.decode((await reader.read()).value);
    ac.abort();
    expect(seen).toContain('event: signal');
    expect(seen).toContain('@MacroDesk');
    expect(seen).not.toContain('senderId');
  });
});

describe('health + demo mode', () => {
  it('reports integrations truthfully and labels demo seeds (hydrated with live-API data)', async () => {
    const h = await startHarness({ hlConfigured: false, env: { HL_TESTNET_AGENT_PRIVATE_KEY: '' } });
    const { data } = await api<{
      demoMode: boolean;
      pairingMode: string;
      integrations: Record<string, Record<string, unknown>>;
      pairing: { paired: boolean };
    }>(h, 'GET', '/api/health');
    expect(data.demoMode).toBe(true);
    expect(data.pairingMode).toBe('DEMO_BYPASS');
    expect(data.integrations.telegram.configured).toBe(false);
    expect(data.integrations.telegram.live).toBe(false);
    expect(data.integrations.hyperliquid.tradingConfigured).toBe(false);
    expect(data.integrations.hyperliquid.network).toBe('testnet');
    expect(data.integrations.stt.configured).toBe(false);
    expect(data.pairing.paired).toBe(false);

    const sig = await api<{ signals: HydratedSignal[] }>(h, 'GET', '/api/signals');
    expect(sig.data.signals).toHaveLength(4);
    for (const s of sig.data.signals) {
      expect(s.demo).toBe(true);
      expect(s.source).toBe('DEMO_SEED');
      expect(s.signal.chatId).toBe('demo');
    }
    const eth = sig.data.signals.find((s) => s.signal.detectedTicker === 'ETH')!;
    expect(eth.hyperliquid.markPx).toBe(ETH_MARK);
    expect(eth.hyperliquid.liveSource).toBe(true);
    expect(eth.hyperliquid.change24hPct).toBeCloseTo(((ETH_MARK - 1740) / 1740) * 100, 1);
    expect(eth.polymarket.liveSource).toBe(true);
    expect(eth.polymarket.yesPriceCents).toBe(56.1);
    expect(eth.polymarket.delta1hAvailable).toBe(false);
    const ton = sig.data.signals.find((s) => s.signal.detectedTicker === 'TON')!;
    expect(ton.hyperliquid.tradable).toBe(false);
    expect(ton.polymarket.liveSource).toBe(false);
    expect(ton.polymarket.status).toBe('NO_MARKET');
    expect(ton.smartDrafts.some((d) => d.actionType === 'HL_ORDER_AND_TG_REPLY')).toBe(false);
  });

  it('demo pairing bypass is labelled demo, and unpaired execution is blocked by the gate', async () => {
    const h = await startHarness();
    const blocked = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: 'demo:901', draftId: 1 });
    expect(blocked.status).toBe(400);
    expect(blocked.data.error).toBe('PAIRING_SESSION_ACTIVE');
    expect(h.hl.placed).toHaveLength(0);

    const bad = await api(h, 'POST', '/api/pair', { code: 'abc' });
    expect(bad.status).toBe(400);
    // DEMO bypass: only the server's demo code (GLINT_DEMO_PAIR_CODE / printed at start) pairs.
    const wrong = await api<{ error: string }>(h, 'POST', '/api/pair', { code: '654321' });
    expect(wrong.status).toBe(400);
    expect(wrong.data.error).toBe('PAIRING_UNKNOWN');
    const ok = await api<{ pairing: { demo: boolean; source: string; paired: boolean }; sessionToken: string }>(h, 'POST', '/api/pair', { code: '123456' });
    expect(ok.data.pairing).toMatchObject({ demo: true, source: 'DEMO_BYPASS', paired: true });
    expect(ok.data.sessionToken).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a demo signal executes on HL testnet but never fakes a Telegram reply', async () => {
    const h = await startHarness();
    await api(h, 'POST', '/api/pair', { code: '123456' });
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: 'demo:901', draftId: 1 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.demoSignal).toBe(true);
    expect(r.data.receipt.telegram.attempted).toBe(false);
    expect(r.data.receipt.telegram.skippedReason).toBe('DEMO_SIGNAL');
    expect(r.data.receipt.telegramDeliveredLive).toBe(false);
  });
});

describe('pairing (real codes)', () => {
  it('rejects unknown codes and binds the session to the Telegram user on a valid code', async () => {
    const h = await startHarness({ telegram: true });
    const health = await api<{ demoMode: boolean; pairingMode: string }>(h, 'GET', '/api/health');
    expect(health.data.demoMode).toBe(false);
    expect(health.data.pairingMode).toBe('TELEGRAM');

    const wrong = await api<{ error: string }>(h, 'POST', '/api/pair', { code: '111-111' });
    expect(wrong.status).toBe(400);
    expect(wrong.data.error).toBe('PAIRING_UNKNOWN');

    h.pairing.issueCode({ userId: 77, username: 'MacroDesk', displayName: 'Macro Desk', chatId: '-1001', chatTitle: 'Alpha Desk', chatType: 'supergroup' });
    const ok = await api<{ pairing: Record<string, unknown> }>(h, 'POST', '/api/pair', { code: '482913' });
    expect(ok.status).toBe(200);
    expect(ok.data.pairing).toMatchObject({ paired: true, demo: false, source: 'TELEGRAM', telegramHandle: '@MacroDesk', telegramUserId: 77, code: '482-913' });
    expect(String(ok.data.pairing.hlTestnetAgentAddress)).toMatch(/^0x[0-9a-fA-F]{40}$/);

    const reuse = await api<{ error: string }>(h, 'POST', '/api/pair', { code: '482913' });
    expect(reuse.data.error).toBe('PAIRING_USED');
  });
});

describe('Telegram signal pipeline', () => {
  it('hydrates followed HUD-worthy messages, digests noise, ignores unfollowed chats, pushes SSE', async () => {
    const h = await startHarness({ telegram: true });
    h.tg!.port.follow('-1001');

    const controller = new AbortController();
    const res = await fetch(`${h.baseUrl}/api/stream`, { signal: controller.signal });
    const reader = res.body!.getReader();
    const chunks: string[] = [];
    const reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          chunks.push(new TextDecoder().decode(value));
        }
      } catch {
        /* aborted */
      }
    })();

    expect(await h.glint.ingestTelegramMessage(tgMessage())).toBe('HUD');
    expect(await h.glint.ingestTelegramMessage(tgMessage({ messageId: 43, text: 'gm everyone, coffee time' }))).toBe('DIGEST');
    expect(await h.glint.ingestTelegramMessage(tgMessage({ chatId: '-999', messageId: 44 }))).toBe('IGNORED');

    const s = h.glint.getSignals()[0];
    expect(s.signalId).toBe('-1001:42');
    expect(s.source).toBe('LIVE_TELEGRAM');
    expect(s.demo).toBe(false);
    expect(s.signal.detectedTicker).toBe('ETH');
    expect(s.signal.detectedDirection).toBe('LONG');
    expect(s.hyperliquid.markPx).toBe(ETH_MARK);
    expect(s.trackRecord?.hudLabel).toContain('@MacroDesk');
    expect(s.noise?.reasons).toContain('ticker:ETH');

    const digest = await api<{ totalCount: number }>(h, 'GET', '/api/digest');
    expect(digest.data.totalCount).toBe(1);

    await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    await reading;
    const stream = chunks.join('');
    expect(stream).toContain('event: hello');
    expect(stream).toContain('event: signal');
    expect(stream).toContain('"signalId":"-1001:42"');
    expect(stream).toContain('event: digest');

    // the direction call was recorded for the track record
    await new Promise((r) => setTimeout(r, 20));
    const tr = await api<{ summary: { pending: number } }>(h, 'GET', '/api/track-record/MacroDesk');
    expect(tr.data.summary.pending).toBe(1);
  });
});

describe('POST /api/execute (server-side trust)', () => {
  it('ignores client prices, uses the server mark, places a real TP/SL order and threads the Telegram reply', async () => {
    // Sizing by record is off here so the entry uses the fixed $250 default this test is about;
    // the sized entry is covered in tests/server_plus.test.ts.
    const h = await startHarness({ telegram: true, env: { GLINT_SIZE_BY_RECORD: '0' } });
    const s = await liveSignal(h);
    await pairViaTelegram(h);

    const r = await api<{ ok: boolean; receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', {
      signalId: s.signalId,
      draftId: 1,
      // A malicious/buggy client cannot inject prices or sizes:
      hydrated: { hyperliquid: { markPx: 1 } },
      draft: { orderSpec: { limitPx: 1, markPx: 1, notionalUsd: 100_000, leverage: 50 } },
    });
    expect(r.status).toBe(200);
    expect(h.hl.port.getMarkPrice).toHaveBeenCalledWith('ETH');
    expect(h.hl.placed).toHaveLength(1);
    expect(h.hl.placed[0]).toMatchObject({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 2, takeProfitPct: 3, stopLossPct: 1.5 });
    expect(h.hl.placed[0].slippageBps).toBeLessThanOrEqual(35);

    const rc = r.data.receipt;
    expect(rc.oid).toBe('12345');
    expect(rc.explorerUrl).toMatch(/^https:\/\/app\.hyperliquid-testnet\.xyz\/explorer\/tx\/0x/);
    expect(rc.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(rc.hlExecutedLiveTestnet).toBe(true);
    expect(rc.status).toBe('FILLED');
    expect(rc.serverMarkPx).toBe(ETH_MARK);
    expect(rc.safety.markSource).toBe('SERVER_LIVE');
    expect(rc.safety.hudSummaryLine).toMatch(/^RISK PASS: 9\/9 CHECKS/);
    expect(rc.telegramDeliveredLive).toBe(true);
    expect('orderHash' in rc).toBe(false);

    const reply = h.tg!.sent.find((m) => m.chatId === '-1001')!;
    expect(reply.replyTo).toBe(42);
    expect(reply.text).toContain('oid 12345');
    expect(reply.text).toContain('https://app.hyperliquid-testnet.xyz/explorer/tx/');

    const dup = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(dup.status).toBe(400);
    expect(dup.data.error).toBe('DUPLICATE_REPLAY_GUARD');
    expect(h.hl.placed).toHaveLength(1);

    const execs = await api<{ executions: ExecutionReceipt[] }>(h, 'GET', '/api/executions');
    expect(execs.data.executions).toHaveLength(1);
  });

  it('returns an honest HL_NOT_CONFIGURED error with no receipt and no Telegram reply', async () => {
    const h = await startHarness({ telegram: true, hlConfigured: false });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const r = await api<{ ok: boolean; error: string; receipt?: unknown }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(r.status).toBe(503);
    expect(r.data).toMatchObject({ ok: false, error: 'HL_NOT_CONFIGURED' });
    expect(r.data.receipt).toBeUndefined();
    expect(h.tg!.sent.filter((m) => m.chatId === '-1001')).toHaveLength(0);
  });

  it('refuses to execute when the server cannot fetch the mark itself', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const pv = await api<{ draftFingerprint: string }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 1 });
    (h.hl.port.getMarkPrice as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, error: 'HL_REQUEST_FAILED', detail: 'timeout' });
    const r = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1, draftFingerprint: pv.data.draftFingerprint });
    expect(r.status).toBe(502);
    expect(r.data.error).toBe('HL_MARK_UNAVAILABLE');
    expect(h.hl.placed).toHaveLength(0);
  });

  it('on an exchange rejection: no Telegram reply, the error is surfaced and a retry is allowed', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    h.hl.setNextOrder((p) => ({ ok: false, status: 'error', error: 'HL_ORDER_REJECTED', detail: 'Order could not immediately match', coin: p.coin, isBuy: p.isBuy, oids: [], legs: [], warnings: [] }));
    const r = await api<{ error: string; message: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(r.status).toBe(422);
    expect(r.data.error).toBe('HL_ORDER_REJECTED');
    expect(r.data.message).toContain('could not immediately match');
    expect(h.tg!.sent.filter((m) => m.chatId === '-1001')).toHaveLength(0);

    h.hl.setNextOrder((p) => ({ ok: true, status: 'resting', coin: p.coin, isBuy: p.isBuy, oid: 5, oids: [5], legs: [], warnings: [], limitPx: '1688', requestedSz: '0.14' }));
    const retry = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(retry.status).toBe(200);
    expect(retry.data.receipt.status).toBe('RESTING');
    expect(retry.data.receipt.fillPx).toBeNull();
  });

  it('closes an entry again when it fills but TP/SL is rejected (PROTECTION_FAILED_CLOSED)', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    h.hl.setNextOrder((p) => ({ ok: false, status: 'filled', error: 'HL_TPSL_REJECTED', detail: 'trigger rejected', coin: p.coin, isBuy: p.isBuy, oid: 9, oids: [9], avgPx: ETH_MARK, totalSz: 0.1, legs: [], warnings: [], takeProfitPx: '1', stopLossPx: '1' }));
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.status).toBe('PROTECTION_FAILED_CLOSED');
    expect(r.data.receipt.hlExecutedLiveTestnet).toBe(true);
    expect(r.data.receipt.warnings.join(' ')).toContain('HL_TPSL_REJECTED');
    expect(r.data.receipt.warnings[0]).toMatch(/AUTO_CLOSED_UNPROTECTED/);
    expect(h.hl.closed).toEqual([{ coin: 'ETH', fraction: 1, slippageBps: 50 }]);
    expect(r.data.receipt.protectionClose?.oid).toBe(999);
    expect(r.data.receipt.telegramReplySent).toContain('closed again automatically');
  });

  it('keeps PROTECTION_FAILED (and warns) when auto-close is off or the coin already had a position', async () => {
    const h = await startHarness({ telegram: true, env: { GLINT_AUTO_CLOSE_UNPROTECTED: '0' } });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    h.hl.setNextOrder((p) => ({ ok: false, status: 'filled', error: 'HL_TPSL_REJECTED', detail: 'trigger rejected', coin: p.coin, isBuy: p.isBuy, oid: 9, oids: [9], avgPx: ETH_MARK, totalSz: 0.1, legs: [], warnings: [], takeProfitPx: '1', stopLossPx: '1' }));
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(r.data.receipt.status).toBe('PROTECTION_FAILED');
    expect(r.data.receipt.warnings[0]).toMatch(/UNPROTECTED_POSITION/);
    expect(h.hl.closed).toHaveLength(0);
  });

  it('compiles voice transcripts server-side and enforces Mini App limits that only tighten', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const auth = { Authorization: `tma ${signInitData({ id: 77, first_name: 'Macro', username: 'MacroDesk' })}` };

    const loose = await api<{ settings: { risk: { maxNotionalUsd: number; maxLeverage: number } }; adjusted: string[] }>(
      h, 'POST', '/api/miniapp/settings', { settings: { risk: { maxNotionalUsd: 10_000, maxLeverage: 20, maxSlippageBps: 500 }, guardian: { enabled: true, liqDistancePct: 10, takeProfitUsd: 50, stopLossUsd: 25 }, noiseFilter: { enabled: true } } }, auth,
    );
    expect(loose.data.settings.risk.maxNotionalUsd).toBe(500);
    expect(loose.data.settings.risk.maxLeverage).toBe(3);
    expect(loose.data.adjusted).toContain('risk.maxNotionalUsd');

    await api(h, 'POST', '/api/miniapp/settings', { settings: { risk: { maxNotionalUsd: 100, maxLeverage: 2, maxSlippageBps: 20 } } }, auth);
    const big = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'Long ETH 300' });
    expect(big.status).toBe(400);
    expect(big.data.error).toBe('MAX_NOTIONAL_CAP');

    const small = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'Short ETH 80' });
    expect(small.status).toBe(200);
    expect(small.data.receipt.draftSource).toBe('VOICE_STT');
    expect(h.hl.placed.at(-1)).toMatchObject({ coin: 'ETH', isBuy: false, notionalUsd: 80, slippageBps: 20 });
  });

  it('paper-logs Polymarket drafts with real odds, labelled PAPER', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const draft2 = s.smartDrafts.find((d) => d.id === 2)!;
    expect(draft2.actionType).toBe('POLY_PAPER_AND_TG_REPLY');
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 2 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.status).toBe('PAPER_LOGGED');
    // Bullish ETH signal vs a bearish question ("dip to"): the paper bet is NO, so it agrees.
    expect(r.data.receipt.paper?.side).toBe('NO');
    expect(r.data.receipt.paper?.priceCents).toBe(43.9);
    expect(r.data.receipt.paper?.note).toContain('PAPER ONLY');
    expect(r.data.receipt.oid).toBeNull();
    expect(r.data.receipt.hlExecutedLiveTestnet).toBe(false);
    expect(h.hl.placed).toHaveLength(0);
  });

  it('logs payments as PAPER by default: no link is built, shown or sent to the wearer', async () => {
    const h = await startHarness({ telegram: true, env: { GLINT_TON_RECIPIENT_ADDRESS: TON_ADDR } });
    const s = await liveSignal(h, { messageId: 52, text: 'Can you settle 180 USDT for the audit?' });
    await pairViaTelegram(h);
    expect(s.gramWallet.deepLink).toBe('');
    expect(s.gramWallet.tonUri).toBe('');
    expect(s.gramWallet.paper).toBe(true);
    // The draft and the group reply say paper: nothing is being signed.
    expect(s.smartDrafts[2].orderSpec?.paper).toBe(true);
    expect(s.smartDrafts[2].hudLine).toBe('3. TON PAY: 180 USDT paper + Reply');
    expect(s.smartDrafts[2].telegramReplyText).toBe('Glint paper payment (not a real transfer): 180 USDT logged');
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.status).toBe('PAPER_LOGGED');
    expect(r.data.receipt.ton).toMatchObject({ tonUri: '', tonkeeperUrl: '', dmDelivered: false });
    expect(r.data.receipt.ton?.note).toMatch(/^PAPER ONLY/);
    expect(h.tg!.sent.some((m) => m.text.includes('tonkeeper') || m.text.includes('ton://'))).toBe(false);
    expect(h.tg!.sent.some((m) => m.text.includes('signing on my phone'))).toBe(false);
    expect(h.tg!.sent.some((m) => m.text.startsWith('Glint paper payment (not a real transfer): 180 USDT logged'))).toBe(true);
  });

  it('builds a real ton:// link for invoices, or fails honestly without a recipient', async () => {
    const noAddr = await startHarness({ telegram: true });
    const s1 = await liveSignal(noAddr, { messageId: 50, text: 'Can you settle 180 USDT for the audit?' });
    await pairViaTelegram(noAddr);
    expect(s1.gramWallet.linkStatus).toBe('NO_RECIPIENT');
    const fail = await api<{ error: string }>(noAddr, 'POST', '/api/execute', { signalId: s1.signalId, draftId: 3 });
    expect(fail.status).toBe(409);
    expect(fail.data.error).toBe('TON_RECIPIENT_MISSING');

    const h = await startHarness({ telegram: true, env: { GLINT_TON_RECIPIENT_ADDRESS: TON_ADDR, GLINT_PAYMENT_LINKS: 'live' } });
    const s = await liveSignal(h, { messageId: 51, text: 'Can you settle 180 USDT for the audit?' });
    await pairViaTelegram(h);
    expect(s.gramWallet.linkStatus).toBe('READY');
    expect(s.gramWallet.tonUri).toMatch(/^ton:\/\/transfer\//);
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.status).toBe('LINK_READY');
    expect(r.data.receipt.ton?.tonUri).toMatch(/^ton:\/\/transfer\//);
    expect(r.data.receipt.ton?.dmDelivered).toBe(true);
    expect(h.tg!.sent.some((m) => m.chatId === 77 && m.text.includes('tonkeeper'))).toBe(true);
  });

  it('finds TON addresses inside message text', () => {
    expect(findTonAddressInText(`pay me at ${TON_ADDR} thanks`)).toBe(TON_ADDR);
    expect(findTonAddressInText('no address here')).toBeNull();
  });
});

describe('voice transcription', () => {
  function sinePcmBase64(seconds = 0.5): string {
    const n = Math.floor(16_000 * seconds);
    const buf = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((i / 16_000) * 2 * Math.PI * 440) * 8000), i * 2);
    return buf.toString('base64');
  }

  it('returns STT_NOT_CONFIGURED (503) without a key and never invents a transcript', async () => {
    const h = await startHarness();
    const unpaired = await api<{ error: string }>(h, 'POST', '/api/voice/transcribe', { pcmBase64: sinePcmBase64() });
    expect(unpaired.status).toBe(401);
    expect(unpaired.data.error).toBe('SESSION_REQUIRED');
    await api(h, 'POST', '/api/pair', { code: '123456' });
    const r = await api<{ ok: boolean; error: string; transcript?: string }>(h, 'POST', '/api/voice/transcribe', { pcmBase64: sinePcmBase64() });
    expect(r.status).toBe(503);
    expect(r.data).toMatchObject({ ok: false, error: 'STT_NOT_CONFIGURED' });
    expect(r.data.transcript).toBeUndefined();
    expect(h.sttFetch).not.toHaveBeenCalled();
  });

  it('sends WAV audio to Groq Whisper and returns the real transcript', async () => {
    const h = await startHarness({ env: { GROQ_API_KEY: 'gsk_test' } });
    await api(h, 'POST', '/api/pair', { code: '123456' });
    const r = await api<{ ok: boolean; transcript: string; engine: string; audioSeconds: number }>(h, 'POST', '/api/voice/transcribe', { pcmBase64: sinePcmBase64(), sampleRate: 16000 });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, transcript: 'Long ETH 250', engine: 'groq-whisper-large-v3-turbo', audioSeconds: 0.5 });
    expect(h.sttFetch).toHaveBeenCalledTimes(1);
    const bad = await api(h, 'POST', '/api/voice/transcribe', { pcmBase64: sinePcmBase64(), sampleRate: 3 });
    expect(bad.status).toBe(400);
  });
});

describe('position guardian', () => {
  it('alerts near liquidation and closes reduce-only through the gate on one tap', async () => {
    const h = await startHarness({
      telegram: true,
      positions: [{ coin: 'ETH', szi: '0.5', entryPx: '1700', positionValue: String(0.5 * ETH_MARK), unrealizedPnl: '-7.7', liquidationPx: '1640' }],
    });
    const alerts = await h.glint.runGuardianOnce();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].kind).toBe('LIQ_NEAR');
    const g = await api<{ alerts: Array<{ alertId: string; hudLine: string }> }>(h, 'GET', '/api/guardian');
    const alertId = g.data.alerts[0].alertId;

    const unpaired = await api<{ error: string }>(h, 'POST', '/api/guardian/close', { alertId });
    expect(unpaired.status).toBe(400);
    expect(unpaired.data.error).toBe('PAIRING_SESSION_ACTIVE');

    await pairViaTelegram(h);
    const r = await api<{ ok: boolean; oid: string }>(h, 'POST', '/api/guardian/close', { alertId });
    expect(r.status).toBe(200);
    expect(r.data.oid).toBe('999');
    expect(h.hl.closed).toEqual([{ coin: 'ETH', fraction: 1, slippageBps: 25 }]);
    const again = await api<{ error: string }>(h, 'POST', '/api/guardian/close', { alertId });
    expect(again.data.error).toBe('ALERT_ALREADY_HANDLED');
  });

  it('builds a 50% close draft from the real position and calls closePosition', async () => {
    const h = await startHarness({
      telegram: true,
      positions: [{ coin: 'ETH', szi: '0.2', entryPx: '1600', positionValue: String(0.2 * ETH_MARK), unrealizedPnl: '16.9', liquidationPx: null }],
    });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    expect(s.hyperliquid.openPosition.side).toBe('LONG');
    expect(s.smartDrafts[1].actionType).toBe('HL_CLOSE_AND_TG_REPLY');
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 2 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.sideLabel).toBe('CLOSE');
    expect(h.hl.closed[0]).toMatchObject({ coin: 'ETH', fraction: 0.5 });
  });
});

describe('Telegram Mini App API', () => {
  it('requires valid initData', async () => {
    const h = await startHarness({ telegram: true });
    expect((await api(h, 'GET', '/api/miniapp/state')).status).toBe(401);
    const forged = signInitData({ id: 1, first_name: 'X' }, '999:WRONG_TOKEN_abcdefghijklmnopqrstu');
    expect((await api(h, 'GET', '/api/miniapp/state', undefined, { Authorization: `tma ${forged}` })).status).toBe(401);
  });

  it('pairs via a Mini App code verified by the glasses, lists chats and follows', async () => {
    const h = await startHarness({ telegram: true, env: { GLINT_TELEGRAM_OWNER_IDS: '55' } });
    const auth = { Authorization: `tma ${signInitData({ id: 55, first_name: 'Ife', username: 'wearer' })}` };
    const stranger = { Authorization: `tma ${signInitData({ id: 66, first_name: 'Eve' })}` };
    expect((await api(h, 'GET', '/api/miniapp/state', undefined, stranger)).status).toBe(403);

    const st = await api<{ user: { id: number }; pairing: { status: string }; integrations: Record<string, unknown>; ceilings: unknown }>(h, 'GET', '/api/miniapp/state', undefined, auth);
    expect(st.status).toBe(200);
    expect(st.data.user.id).toBe(55);
    expect(st.data.pairing.status).toBe('UNPAIRED');
    expect(st.data.integrations).toEqual({ telegramBot: true, hyperliquidAgent: true, hyperliquidNetwork: 'testnet' });

    const p = await api<{ pairing: { status: string; code: string } }>(h, 'POST', '/api/miniapp/pair', {}, auth);
    expect(p.data.pairing.status).toBe('PENDING');
    expect(p.data.pairing.code).toMatch(/^\d{3}-\d{3}$/);
    const verify = await api<{ pairing: { telegramHandle: string; telegramUserId: number } }>(h, 'POST', '/api/pair', { code: p.data.pairing.code });
    expect(verify.data.pairing).toMatchObject({ telegramHandle: '@wearer', telegramUserId: 55 });
    const after = await api<{ pairing: { status: string } }>(h, 'GET', '/api/miniapp/state', undefined, auth);
    expect(after.data.pairing.status).toBe('PAIRED');

    // chats the bot has seen appear and can be followed
    await h.glint.ingestTelegramMessage(tgMessage({ chatId: '-2002', chatTitle: 'Seen Group' }));
    const unknown = await api(h, 'POST', '/api/miniapp/follow', { chatId: '-3003', follow: true }, auth);
    expect(unknown.status).toBe(404);
    const f = await api<{ chats: Array<{ chatId: string; followed: boolean; title: string }> }>(h, 'POST', '/api/miniapp/follow', { chatId: '-2002', follow: true }, auth);
    expect(f.data.chats.find((c) => c.chatId === '-2002')).toMatchObject({ followed: true, title: 'Seen Group' });
    expect(h.tg!.port.isFollowing('-2002')).toBe(true);

    const ex = await api<{ executions: unknown[] }>(h, 'GET', '/api/miniapp/executions?limit=5', undefined, auth);
    expect(ex.data.executions).toEqual([]);
  });
});

describe('real TelegramBot wired into the server', () => {
  it('a group message reaches the store and the threaded reply goes through the Bot API', async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const tgFetch = vi.fn(async (url: string, init?: RequestInit) => {
      const method = url.split('/').pop()!;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ method, body });
      const result = method === 'sendMessage' ? { message_id: 555, chat: { id: Number(body.chat_id), type: 'supergroup' }, date: 1 } : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    });
    const state: MockState = { ethMark: ETH_MARK, positions: [] };
    const hl = fakeHl(state);
    const pairing = new PairingManager({ randomInt: () => 123456 });
    let bot: TelegramBot | null = null;
    const glint = createGlintServer({
      env: { TELEGRAM_BOT_TOKEN: BOT_TOKEN, TELEGRAM_DEFAULT_CHAT_ID: '-1001', HL_TESTNET_ACCOUNT_ADDRESS: ACCOUNT, HL_TESTNET_AGENT_PRIVATE_KEY: AGENT_KEY, GLINT_TELEGRAM_OWNER_IDS: '77' },
      hl: hl.port,
      marketData: createMarketData({ fetchImpl: hlInfoFetch(state) as never, ctxTtlMs: 0, stateTtlMs: 0 }),
      polymarket: async () => polyOk(),
      stt: (req) => transcribePcm(req),
      trackRecord: null,
      pairing,
      settings: createSettingsStore({ ceilings: resolveCeilings({}), persist: false }),
      createTelegram: (h) => {
        const r = TelegramBot.fromEnv(
          { pairing: h.pairing, onMessage: h.onMessage, onFollowChange: h.onFollowChange, requireFollow: false, fetchImpl: tgFetch as never },
          { TELEGRAM_BOT_TOKEN: BOT_TOKEN, TELEGRAM_DEFAULT_CHAT_ID: '-1001' },
        );
        if (!r.ok) return { error: r.error };
        bot = r.bot;
        return r.bot;
      },
      log: () => undefined,
    });
    const server: Server = await new Promise((resolve) => {
      const s = glint.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const h = { baseUrl: typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '', token: null } as Harness;
    try {
      await bot!.handleUpdate({
        update_id: 1,
        message: { message_id: 900, from: { id: 77, is_bot: false, first_name: 'Macro', username: 'MacroDesk' }, chat: { id: -1001, type: 'supergroup', title: 'Alpha Desk' }, date: Math.floor(Date.now() / 1000), text: 'Short SOL here, breakdown confirmed' },
      });
      const sig = glint.getSignals()[0];
      expect(sig).toMatchObject({ signalId: '-1001:900', source: 'LIVE_TELEGRAM' });
      expect(sig.signal.detectedTicker).toBe('SOL');
      expect(sig.signal.detectedDirection).toBe('SHORT');

      const code = pairing.issueCode({ userId: 77, username: 'MacroDesk', displayName: 'Macro', chatId: '-1001', chatTitle: 'Alpha Desk', chatType: 'supergroup' });
      await api(h, 'POST', '/api/pair', { code: code.ok ? code.issued.code : '' });
      const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { messageId: 900, chatId: '-1001', draftId: 1 });
      expect(r.status).toBe(200);
      expect(r.data.receipt.telegram).toMatchObject({ attempted: true, delivered: true, messageId: 555, replyToMessageId: 900 });
      const send = calls.find((c) => c.method === 'sendMessage')!;
      expect(send.body.chat_id).toBe('-1001');
      expect(send.body.reply_parameters).toMatchObject({ message_id: 900 });
      expect(String(send.body.text)).toContain('oid 12345');
    } finally {
      await glint.stop();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
  it('/leaderboard and /record answer in the group from that chat only, grading its open calls first', async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const tgFetch = vi.fn(async (url: string, init?: RequestInit) => {
      const method = url.split('/').pop()!;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ method, body });
      const result = method === 'sendMessage' ? { message_id: 556, chat: { id: Number(body.chat_id), type: 'supergroup' }, date: 1 } : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-lb-'));
    tmpDirs.push(dir);
    const trPath = path.join(dir, 'tr.json');
    const base = Date.now() - 2 * 86_400_000;
    let msgId = 0;
    const graded = (chatId: string, sender: string, green: number, red: number) =>
      Array.from({ length: green + red }, (_, i) => ({
        sender, chatId, coin: 'ETH', direction: 'LONG', timestamp: base + i * 60_000, entryPx: 100, messageId: ++msgId, horizonHours: 4,
        horizonPx: i < green ? 102 : 99, status: 'RESOLVED', outcome: i < green ? 'GREEN' : 'RED', interval: '15m', source: 'LIVE_TELEGRAM',
        recordedAt: base, resolvedAt: base, lastError: null, resolveAttempts: 0,
      }));
    // One call of chat -1001 is still open and past its horizon: the command grades it first.
    const open = { ...graded('-1001', '@SolanaFlow', 1, 0)[0], entryPx: null, horizonPx: null, status: 'OPEN', outcome: 'PENDING', interval: null, resolvedAt: null };
    fs.writeFileSync(
      trPath,
      JSON.stringify({
        version: 1,
        calls: [...graded('-1001', '@MacroDesk', 3, 1), ...graded('-1001', '@SolanaFlow', 1, 1), open, ...graded('-1001', '@x', 1, 0), ...graded('-2002', '@OtherChatStar', 5, 0), ...graded('-2002', '@MacroDesk', 0, 4)],
      }),
    );
    const step = 15 * 60_000;
    const candleFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const { req } = JSON.parse(String(init?.body)) as { req: { coin: string; startTime: number; endTime: number } };
      const out: unknown[] = [];
      // 100 at the call, 103 from one hour later on: the open long grades green (+3%).
      for (let t = Math.floor(req.startTime / step) * step; t <= req.endTime; t += step) {
        const c = t < base + 3_600_000 ? '100' : '103';
        out.push({ t, T: t + step - 1, o: c, c, h: c, l: c });
      }
      return new Response(JSON.stringify(out));
    });
    const state: MockState = { ethMark: ETH_MARK, positions: [] };
    const hl = fakeHl(state);
    const pairing = new PairingManager({ randomInt: () => 123456 });
    let bot: TelegramBot | null = null;
    const glint = createGlintServer({
      env: { TELEGRAM_BOT_TOKEN: BOT_TOKEN, HL_TESTNET_ACCOUNT_ADDRESS: ACCOUNT, HL_TESTNET_AGENT_PRIVATE_KEY: AGENT_KEY, GLINT_TELEGRAM_OWNER_IDS: '77' },
      hl: hl.port,
      marketData: createMarketData({ fetchImpl: hlInfoFetch(state) as never, ctxTtlMs: 0, stateTtlMs: 0 }),
      polymarket: async () => polyOk(),
      stt: (req) => transcribePcm(req),
      trackRecord: createTrackRecordStore({ filePath: trPath, fetchImpl: candleFetch as never }),
      pairing,
      settings: createSettingsStore({ ceilings: resolveCeilings({}), persist: false }),
      createTelegram: (h) => {
        const r = TelegramBot.fromEnv(
          { pairing: h.pairing, recordProvider: h.recordProvider, onMessage: h.onMessage, onFollowChange: h.onFollowChange, requireFollow: false, fetchImpl: tgFetch as never },
          { TELEGRAM_BOT_TOKEN: BOT_TOKEN, TELEGRAM_FOLLOW_CHAT_IDS: '-1001,-2002' },
        );
        if (!r.ok) return { error: r.error };
        bot = r.bot;
        return r.bot;
      },
      log: () => undefined,
    });
    const say = (updateId: number, chatId: number, text: string) =>
      bot!.handleUpdate({
        update_id: updateId,
        message: { message_id: 900 + updateId, from: { id: 5, is_bot: false, first_name: 'Any', username: 'AnyMember' }, chat: { id: chatId, type: 'supergroup', title: 'Desk' }, date: Math.floor(Date.now() / 1000), text },
      });
    const sends = () => calls.filter((c) => c.method === 'sendMessage');
    try {
      // Anyone in the group may ask (user 5 is neither the owner nor paired).
      await say(1, -1001, '/leaderboard');
      expect(sends()).toHaveLength(1);
      expect(sends()[0].body.chat_id).toBe('-1001');
      expect(sends()[0].body.reply_parameters).toMatchObject({ message_id: 901 });
      expect(sends()[0].body.text).toBe(
        [
          'Caller records, last 30 days (graded 4h after each call)',
          '1. @MacroDesk  3/4 green  75%  avg +1.3%',
          '2. @SolanaFlow  2/3 green  67%  avg +1.3%',
          'Not enough graded calls yet: @x (1)',
        ].join('\n'),
      );
      expect(candleFetch).toHaveBeenCalledTimes(1);

      // The other chat sees only its own calls: a different @MacroDesk record, and nobody from -1001.
      await say(2, -2002, '/leaderboard');
      expect(sends()[1].body.chat_id).toBe('-2002');
      expect(sends()[1].body.text).toBe(
        ['Caller records, last 30 days (graded 4h after each call)', '1. @OtherChatStar  5/5 green  100%  avg +2.0%', '2. @MacroDesk  0/4 green  0%  avg -1.0%'].join('\n'),
      );
      expect(String(sends()[0].body.text)).not.toContain('@OtherChatStar');
      expect(String(sends()[1].body.text)).not.toMatch(/@SolanaFlow|@x /);

      // A chat that is not followed gets no data at all.
      await say(3, -3003, '/record @MacroDesk');
      expect(String(sends()[2].body.text)).toMatch(/not following this chat/);

      // Read-only: no order, no pairing, no signal on the glasses, no follow change.
      expect(hl.port.placeOrder).not.toHaveBeenCalled();
      expect(pairing.getActiveSession()).toBeNull();
      expect(glint.getSignals().filter((x) => x.source === 'LIVE_TELEGRAM')).toEqual([]);
      expect(bot!.getFollowedChatIds()).toEqual(['-1001', '-2002']);
    } finally {
      await glint.stop();
    }
  });
});

describe('review fixes: device session, draft fingerprint, leverage, hardening', () => {
  it('binds actions to the paired device: no token, a wrong token or a stale token cannot trade', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const good = h.token!;
    expect(good).toMatch(/^[0-9a-f]{64}$/);
    // Same server, same signal, but another device (no token): the gate's pairing check fails.
    const other = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 }, { Authorization: '' });
    expect(other.status).toBe(400);
    expect(other.data.error).toBe('PAIRING_SESSION_ACTIVE');
    const wrong = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 }, { Authorization: `Bearer ${'0'.repeat(64)}` });
    expect(wrong.data.error).toBe('PAIRING_SESSION_ACTIVE');
    const close = await api<{ error: string }>(h, 'POST', '/api/positions/close', { coin: 'ETH' }, { Authorization: '' });
    expect(close.status).toBe(400); // unpaired: refused before the per-coin lock, nothing sent
    expect(close.data.error).toBe('PAIRING_SESSION_ACTIVE');
    const inject = await api<{ error: string }>(h, 'POST', '/api/signals/inject', { rawText: 'ETH long now' }, { Authorization: '' });
    expect(inject.status).toBe(401);
    const unpair = await api<{ error: string }>(h, 'DELETE', '/api/pair', undefined, { Authorization: '' });
    expect(unpair.status).toBe(401);
    expect(h.hl.placed).toHaveLength(0);

    const pair = await api<{ sessionValid: boolean }>(h, 'GET', '/api/pair');
    expect(pair.data.sessionValid).toBe(true);
    const ok = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(ok.status).toBe(200);

    // Re-pairing (e.g. from another device) invalidates the old token.
    await pairViaTelegram(h);
    expect(h.token).not.toBe(good);
    const stale = await api<{ error: string }>(h, 'POST', '/api/signals/inject', { rawText: 'ETH long now' }, { Authorization: `Bearer ${good}` });
    expect(stale.status).toBe(401);
    expect(stale.data.error).toBe('SESSION_INVALID');
  });

  it('refuses pairing for Telegram users outside GLINT_TELEGRAM_OWNER_IDS', async () => {
    const h = await startHarness({ telegram: true });
    const issued = h.pairing.issueCode({ userId: 666, username: 'eve', displayName: 'Eve', chatId: '-1001', chatTitle: 'Alpha Desk', chatType: 'supergroup' });
    const r = await api<{ error: string; sessionToken?: string }>(h, 'POST', '/api/pair', { code: issued.ok ? issued.issued.code : '' });
    expect(r.status).toBe(403);
    expect(r.data.error).toBe('PAIRING_USER_NOT_ALLOWED');
    expect(r.data.sessionToken).toBeUndefined();
    expect(h.glint.getPairing().paired).toBe(false);
  });

  it('409 DRAFT_CHANGED when draft 2 turned from a Polymarket paper bet into a close after a fill', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    // What the HUD showed and the wearer confirmed: "2. POLY PAPER".
    expect(s.smartDrafts[1].actionType).toBe('POLY_PAPER_AND_TG_REPLY');
    const confirmed = await api<{ draftFingerprint: string }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 2 });
    expect(confirmed.data.draftFingerprint).toMatch(/^POLY_PAPER_AND_TG_REPLY\|/);

    // Draft 1 fills, so the account now holds ETH and draft 2 is rebuilt as "close 50%".
    const d1 = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(d1.status).toBe(200);
    h.state.positions = [{ coin: 'ETH', szi: '0.1484', entryPx: String(ETH_MARK), positionValue: '250', unrealizedPnl: '0', liquidationPx: '900' }];

    const r = await api<{ error: string; draft: { actionType: string } }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 2, draftFingerprint: confirmed.data.draftFingerprint });
    expect(r.status).toBe(409);
    expect(r.data.error).toBe('DRAFT_CHANGED');
    expect(r.data.draft.actionType).toBe('HL_CLOSE_AND_TG_REPLY');
    expect(h.hl.closed).toHaveLength(0);

    const missing = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 2, draftFingerprint: '' });
    expect(missing.data.error).toBe('DRAFT_FINGERPRINT_REQUIRED');
  });

  it('re-broadcasts the signal after an execution so the glasses get fresh drafts', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const controller = new AbortController();
    const res = await fetch(`${h.baseUrl}/api/stream`, { signal: controller.signal });
    const reader = res.body!.getReader();
    let text = '';
    await api(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    const deadline = Date.now() + 2000;
    while (!/event: signal/.test(text) && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<{ value: undefined }>((r) => setTimeout(() => r({ value: undefined }), 200))]);
      if (chunk.value) text += new TextDecoder().decode(chunk.value);
    }
    controller.abort();
    expect(text).toMatch(/event: execution/);
    expect(text).toMatch(/event: signal/);
  });

  it('checks the leverage of an already open position against the cap', async () => {
    const h = await startHarness({
      telegram: true,
      positions: [{ coin: 'ETH', szi: '0.05', entryPx: '1600', positionValue: '84', unrealizedPnl: '4', liquidationPx: '1500', leverage: { type: 'cross', value: 20 } }],
    });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const r = await api<{ error: string; message: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1 });
    expect(r.status).toBe(400);
    expect(r.data.error).toBe('MAX_LEVERAGE_CAP');
    expect(r.data.message).toMatch(/20\.0x exceeds/);
    expect(h.hl.placed).toHaveLength(0);
  });

  it('a double tap on close is refused by the replay guard', async () => {
    const h = await startHarness({
      telegram: true,
      positions: [{ coin: 'ETH', szi: '0.2', entryPx: '1600', positionValue: String(0.2 * ETH_MARK), unrealizedPnl: '16.9', liquidationPx: null }],
    });
    await pairViaTelegram(h);
    const [a, b] = await Promise.all([
      api<{ ok: boolean; error?: string }>(h, 'POST', '/api/positions/close', { coin: 'ETH', fraction: 0.5 }),
      api<{ ok: boolean; error?: string }>(h, 'POST', '/api/positions/close', { coin: 'ETH', fraction: 0.5 }),
    ]);
    // One closes; the other is refused (409 while the first runs, or 400 replay guard after).
    const sorted = [a.status, b.status].sort();
    expect(sorted[0]).toBe(200);
    expect([400, 409]).toContain(sorted[1]);
    const again = await api<{ error: string }>(h, 'POST', '/api/positions/close', { coin: 'ETH', fraction: 0.5 });
    expect(again.data.error).toBe('DUPLICATE_REPLAY_GUARD');
    expect(h.hl.closed).toHaveLength(1);
  });

  it('answers malformed JSON and unknown routes with the JSON error shape (no stack trace)', async () => {
    const h = await startHarness();
    for (const body of ['garbage', 'null']) {
      const res = await fetch(`${h.baseUrl}/api/execute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ ok: false, error: 'BAD_JSON' });
      expect(text).not.toMatch(/node_modules|at \w+ \(/);
    }
    const nf = await api<{ error: string }>(h, 'GET', '/api/nope');
    expect(nf.status).toBe(404);
    expect(nf.data.error).toBe('NOT_FOUND');
  });

  it('CORS allows the local Vite origin but not foreign origins by default', async () => {
    const h = await startHarness();
    const pre = (origin: string) =>
      fetch(`${h.baseUrl}/api/execute`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,authorization' } });
    expect((await pre('https://evil.example')).headers.get('access-control-allow-origin')).toBeNull();
    expect((await pre('http://localhost:5173')).headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
  });

  it('Mini App refuses everyone when GLINT_TELEGRAM_OWNER_IDS is empty, and tells the caller their id', async () => {
    const h = await startHarness({ telegram: true, env: { GLINT_TELEGRAM_OWNER_IDS: '' } });
    const auth = { Authorization: `tma ${signInitData({ id: 4242, first_name: 'Ife' })}` };
    const r = await api<{ code: string; error: string; message: string }>(h, 'GET', '/api/miniapp/state', undefined, auth);
    expect(r.status).toBe(403);
    expect(r.data.code).toBe('USER_NOT_ALLOWED');
    expect(r.data.error).toBe('USER_NOT_ALLOWED');
    expect(r.data.message).toContain('GLINT_TELEGRAM_OWNER_IDS=4242');
  });

  it('prefers the configured TON wallet over an address in the message, and caps TON by its USD value', async () => {
    const other = encodeFriendlyAddress(0, 'cd'.repeat(32), { bounceable: false });
    const h = await startHarness({ telegram: true, env: { GLINT_TON_RECIPIENT_ADDRESS: TON_ADDR } });
    const s = await liveSignal(h, { messageId: 60, text: `Please settle 100 USDT to ${other}` });
    expect(s.gramWallet.recipientAddress).not.toBe(other);
    await pairViaTelegram(h);
    const r = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3 });
    expect(r.status).toBe(200);
    expect(r.data.receipt.ton?.recipientAddress).toBe(TON_ADDR);

    // The testnet TON market is delisted, so its mark is frozen: a TON amount has no USD price to
    // check against the cap and is refused (never priced at a stale mark).
    const t = await liveSignal(h, { messageId: 61, text: 'Can you settle 300 TON for the audit?' });
    if (t.smartDrafts[2].actionType === 'GRAM_TRANSFER_AND_TG_REPLY') {
      const big = await api<{ error: string; message: string }>(h, 'POST', '/api/execute/preview', { signalId: t.signalId, draftId: 3 });
      expect(big.status).toBe(502);
      expect(big.data.error).toBe('TON_PRICE_UNAVAILABLE');
    } else {
      throw new Error(`expected a TON draft, got ${t.smartDrafts[2].actionType}`);
    }
  });
});
