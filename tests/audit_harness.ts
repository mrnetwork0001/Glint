/**
 * Shared harness for the release-audit regression tests (tests/audit_fixes.test.ts).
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
  tonMark?: number;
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
            { markPx: String(state.tonMark ?? 1.8), midPx: null, prevDayPx: '1.8', funding: '0' },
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
  const closed: Array<{ coin: string; fraction?: number; slippageBps?: number; size?: number; cancelTriggers?: boolean }> = [];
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
    closePosition: vi.fn(async (coin: string, fraction?: number, opts?: { slippageBps?: number; size?: number; cancelTriggers?: boolean }): Promise<HlCloseResult> => {
      closed.push({ coin, fraction, slippageBps: opts?.slippageBps, size: opts?.size, cancelTriggers: opts?.cancelTriggers });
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
  trackRecord: ReturnType<typeof createTrackRecordStore>;
  /** Session token from the last successful POST /api/pair (sent as Bearer by api()). */
  token: string | null;
}

const tmpDirs: string[] = [];
const harnesses: Harness[] = [];

async function startHarness(opts: { env?: Record<string, string | undefined>; telegram?: boolean; hlConfigured?: boolean; positions?: MockState['positions']; tonMark?: number; polymarket?: (q: string, opts?: { preferConditionId?: string | null }) => Promise<PolymarketResult>; trustWallet?: unknown; signalStore?: unknown } = {}): Promise<Harness> {
  const env: Record<string, string | undefined> = {
    HL_TESTNET_ACCOUNT_ADDRESS: ACCOUNT,
    HL_TESTNET_AGENT_PRIVATE_KEY: AGENT_KEY,
    GLINT_TELEGRAM_OWNER_IDS: '77',
    GLINT_DEMO_PAIR_CODE: '123-456',
    ...(opts.telegram ? { TELEGRAM_BOT_TOKEN: BOT_TOKEN } : {}),
    ...opts.env,
  };
  const state: MockState = { ethMark: ETH_MARK, tonMark: opts.tonMark, positions: opts.positions ?? [] };
  const infoFetch = hlInfoFetch(state);
  const hl = fakeHl(state, opts.hlConfigured ?? true);
  const tg = opts.telegram ? fakeTelegram() : null;
  const pairing = new PairingManager({ randomInt: () => 482913, issueCooldownMs: 0 });
  const ceilings = resolveCeilings({});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-test-'));
  tmpDirs.push(dir);
  const trackRecord = createTrackRecordStore({ filePath: path.join(dir, 'tr.json'), fetchImpl: vi.fn(async () => new Response('[]')) as never });
  const sttFetch = vi.fn(async () => new Response(JSON.stringify({ text: 'Long ETH 250' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const glint = createGlintServer({
    env,
    hl: hl.port,
    marketData: createMarketData({ fetchImpl: infoFetch as never, ctxTtlMs: 0, stateTtlMs: 0, sparkTtlMs: 0 }),
    polymarket: opts.polymarket ?? (async (q) => (q === 'TON' ? { ok: false, error: 'NO_MARKET', message: 'no market', query: q } : polyOk())),
    ...(opts.trustWallet ? { trustWallet: opts.trustWallet as never } : {}),
    ...(opts.signalStore ? { signalStore: opts.signalStore as never } : {}),
    stt: (req) => transcribePcm({ ...req, fetchImpl: sttFetch as never }),
    trackRecord,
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
    trackRecord,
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


export { startHarness, api, liveSignal, pairViaTelegram, tgMessage, polyOk, signInitData, TON_ADDR, ETH_MARK, ACCOUNT };
export type { Harness };
