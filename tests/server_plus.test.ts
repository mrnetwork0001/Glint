/**
 * Backend integration tests for the assistant-era features: wallet glance, Ask Glint, thread
 * summary, voice price alerts, sizing by the sender's record and the second opinion.
 *
 * Same style as tests/server.test.ts: the real Express app and the real domain modules, with
 * every external network call mocked (Hyperliquid info endpoint + venue port, Polymarket,
 * toncenter, Telegram). No language model is called: the assistant runs on its RULES provider,
 * or on an injected stand-in where a test needs to hold a request open.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALERT_DM_LIMIT, callOutcomeDmText, callOutcomeHudLine, createGlintServer, type GlintServer, type HlPort, type TelegramPort } from '../server/app.ts';
import { ACTED_CALL_MAX_AGE_MS, createActedCallsStore, type ActedCall } from '../server/acted_calls_store.ts';
import { createAssistant, type Assistant, type AssistantDataPort } from '../server/assistant/index.ts';
import { createMarketData } from '../server/market_data.ts';
import { createSettingsStore } from '../server/settings_store.ts';
import { createTrackRecordStore, type StoredCall, type TrackRecordStore } from '../server/track_record_store.ts';
import type { BotStatus, IncomingTelegramMessage, SendResult } from '../server/telegram/bot.ts';
import { buildDataCheckString, computeInitDataHash } from '../server/telegram/init_data.ts';
import { PairingManager } from '../server/telegram/pairing.ts';
import type { HlCloseResult, HlOrderResult, PlaceOrderParams } from '../server/venues/hyperliquid.ts';
import type { PolymarketResult } from '../server/venues/polymarket.ts';
import { createTonBalance } from '../server/venues/ton_balance.ts';
import type { TrustNativeMarks, TrustWalletReader } from '../server/venues/trust_wallet.ts';
import { transcribePcm } from '../server/voice/stt.ts';
import { PRICE_ALERT_LIMITS } from '../src/domain/price_alerts.ts';
import { encodeFriendlyAddress } from '../src/domain/ton_links.ts';
import { DEFAULT_MINIAPP_SETTINGS, resolveCeilings } from '../src/miniapp/settings.ts';
import type { MiniAppSettings } from '../src/miniapp/api_types.ts';
import type { ExecutionReceipt, HydratedSignal, SmartDraft } from '../src/types/glint.ts';
import type { AlertDmResultEvent, AlertTelegramDm, AskAnswer, CallOutcomeEvent, PriceAlert, PriceAlertEvent, RecordSizing, SecondOpinion, ThreadAssist, TrustChainBalances, WalletView } from '../src/types/glint_plus.ts';

const BOT_TOKEN = '123456:TEST_TOKEN_abcdefghijklmnopqrstuvwxyz';
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const AGENT_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
/** A valid non-bounceable mainnet wallet address (checksum computed, not a real account). */
const TON_WALLET = encodeFriendlyAddress(0, 'ab'.repeat(32), { bounceable: false });
const ETH_MARK = 1684.6;
const DAY_MS = 86_400_000;

/* ------------------------------ mocks ------------------------------------ */

interface MockState {
  ethMark: number;
  positions: Array<{ coin: string; szi: string; entryPx: string; positionValue: string; unrealizedPnl: string; liquidationPx: string | null; leverage?: { type: 'isolated' | 'cross'; value: number } }>;
  /** Make one info request type answer HTTP 500. */
  fail: { clearinghouseState?: boolean; allMids?: boolean };
  /** Drop TON from the asset contexts (no TON USD price). */
  noTonMark?: boolean;
}

function hlInfoFetch(state: MockState) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { type: string };
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    const down = () => new Response('upstream down', { status: 500 });
    switch (body.type) {
      case 'metaAndAssetCtxs':
        return json([
          { universe: [{ name: 'SOL' }, { name: 'BTC' }, { name: 'ETH' }, ...(state.noTonMark ? [] : [{ name: 'TON', isDelisted: true }])] },
          [
            { markPx: '69.0', midPx: '69.0', prevDayPx: '72.0', funding: '0.0000125' },
            { markPx: '59500', midPx: '59500', prevDayPx: '61000', funding: '0.0000125' },
            { markPx: String(state.ethMark), midPx: String(state.ethMark), prevDayPx: '1740', funding: '0.0000125' },
            ...(state.noTonMark ? [] : [{ markPx: '1.8', midPx: null, prevDayPx: '1.8', funding: '0' }]),
          ],
        ]);
      case 'candleSnapshot':
        return json([1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ c: String(state.ethMark - 8 + i) })));
      case 'clearinghouseState':
        if (state.fail.clearinghouseState) return down();
        return json({
          marginSummary: { accountValue: '1000', totalMarginUsed: '420.5' },
          assetPositions: state.positions.map((p) => ({ position: { leverage: { type: 'isolated', value: 2 }, ...p } })),
        });
      case 'allMids':
        if (state.fail.allMids) return down();
        return json({ ETH: String(state.ethMark), SOL: '69', BTC: '59500' });
      default:
        return new Response('null', { status: 500 });
    }
  });
}

function fakeHl(state: MockState) {
  const placed: PlaceOrderParams[] = [];
  const port: HlPort = {
    isConfigured: () => true,
    getMarkPrice: vi.fn(async (coin: string) =>
      coin === 'ETH' ? { coin, markPx: state.ethMark, midPx: state.ethMark, oraclePx: state.ethMark } : coin === 'SOL' ? { coin, markPx: 69, midPx: 69, oraclePx: 69 } : { ok: false as const, error: 'HL_UNKNOWN_COIN' as const },
    ),
    getPosition: vi.fn(async () => ({ ok: false as const, error: 'HL_NOT_CONFIGURED' as const })),
    placeOrder: vi.fn(async (p: PlaceOrderParams): Promise<HlOrderResult> => {
      placed.push(p);
      return {
        ok: true,
        status: 'filled',
        coin: p.coin,
        isBuy: p.isBuy,
        oid: 12345,
        oids: [12345, 12346, 12347],
        avgPx: state.ethMark,
        totalSz: 0.0356,
        requestedSz: '0.0356',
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
      };
    }),
    closePosition: vi.fn(async (coin: string, fraction?: number): Promise<HlCloseResult> => ({
      ok: true, status: 'filled', coin, isBuy: false, oid: 999, oids: [999], avgPx: state.ethMark, totalSz: 0.5, legs: [], warnings: [], fraction: fraction ?? 1, cancelledTriggerOids: [],
    })),
  };
  return { port, placed };
}

function fakeTelegram() {
  const followed = new Set<string>();
  const sent: Array<{ chatId: string | number; text: string; replyTo?: number }> = [];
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
  const port: TelegramPort = {
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
    getStatus: () => ({ ...status, followedChatIds: [...followed] }),
    sendReply: vi.fn(async (chatId: string | number, text: string, replyTo?: number): Promise<SendResult> => {
      sent.push({ chatId, text, replyTo });
      return { ok: true, messageId: 7000 + sent.length, chatId: String(chatId), date: 1 };
    }),
    isFollowing: (id) => followed.has(String(id)),
    follow: (id) => void followed.add(String(id)),
    unfollow: (id) => void followed.delete(String(id)),
    getFollowedChatIds: () => [...followed],
  };
  return { port, sent, followed };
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

/** `green` + `red` graded calls for one sender, written the way the track record store persists them. */
function gradedCalls(sender: string, green: number, red: number): StoredCall[] {
  const base = Date.now() - 2 * DAY_MS;
  return Array.from({ length: green + red }, (_, i): StoredCall => ({
    sender,
    chatId: '-1001',
    coin: 'ETH',
    direction: 'LONG',
    timestamp: base + i * 60_000,
    entryPx: 100,
    messageId: 5000 + i,
    horizonHours: 4,
    horizonPx: i < green ? 110 : 90,
    status: 'RESOLVED',
    outcome: i < green ? 'GREEN' : 'RED',
    interval: '15m',
    source: 'LIVE_TELEGRAM',
    recordedAt: base,
    resolvedAt: base + 5 * 3_600_000,
    lastError: null,
    resolveAttempts: 0,
  }));
}

interface HarnessOptions {
  env?: Record<string, string | undefined>;
  telegram?: boolean;
  positions?: MockState['positions'];
  /** Graded track record to start with: sender -> [green, red]. */
  records?: Record<string, [number, number]>;
  /** toncenter reply for the wearer's TON wallet; omit to leave the wallet unconfigured. */
  tonReply?: () => Response;
  /** Replace the assistant (default: the real one on its RULES provider). */
  wrapAssistant?: (real: Assistant) => Assistant;
  /** Env for the real assistant (default {} = RULES). */
  assistantEnv?: Record<string, string | undefined>;
  /**
   * Mainnet candle closes for the track record (close of the 15m candle opening at `t`). When set,
   * the track record store also runs on the harness clock, so calls can reach their horizon.
   */
  candleClose?: (coin: string, t: number) => number;
  /** Reuse a data directory (track record + acted calls files), as after a restart. */
  dataDir?: string;
  /** Persist acted calls to <dataDir>/acted_calls.json instead of keeping them in memory. */
  persistActedCalls?: boolean;
  /** The wearer's Trust Wallet reader (default: not configured). */
  trustWallet?: TrustWalletReader;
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
  tonFetch: ReturnType<typeof vi.fn>;
  /** The read-only port the server handed to the assistant. */
  assistantData: AssistantDataPort;
  /** Model transport of the assistant: must never be called in these tests. */
  llmFetch: ReturnType<typeof vi.fn>;
  logs: string[];
  /** Shift the server clock (ms). */
  clock: { offset: number };
  token: string | null;
  track: TrackRecordStore;
  dir: string;
}

const tmpDirs: string[] = [];
const harnesses: Harness[] = [];

async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const env: Record<string, string | undefined> = {
    HL_TESTNET_ACCOUNT_ADDRESS: ACCOUNT,
    HL_TESTNET_AGENT_PRIVATE_KEY: AGENT_KEY,
    GLINT_TELEGRAM_OWNER_IDS: '77',
    GLINT_DEMO_PAIR_CODE: '123-456',
    ...(opts.telegram ? { TELEGRAM_BOT_TOKEN: BOT_TOKEN } : {}),
    ...opts.env,
  };
  const state: MockState = { ethMark: ETH_MARK, positions: opts.positions ?? [], fail: {} };
  const infoFetch = hlInfoFetch(state);
  const hl = fakeHl(state);
  const tg = opts.telegram ? fakeTelegram() : null;
  const pairing = new PairingManager({ randomInt: () => 482913, issueCooldownMs: 0 });
  const dir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'glint-plus-'));
  if (!opts.dataDir) tmpDirs.push(dir);
  const trPath = path.join(dir, 'tr.json');
  if (opts.records) {
    const calls = Object.entries(opts.records).flatMap(([sender, [green, red]]) => gradedCalls(sender, green, red));
    // Unique message ids across senders.
    calls.forEach((c, i) => (c.messageId = 5000 + i));
    fs.writeFileSync(trPath, JSON.stringify({ version: 1, calls }));
  }
  const clock = { offset: 0 };
  const now = () => Date.now() + clock.offset;
  const tonFetch = vi.fn(async () => (opts.tonReply ? opts.tonReply() : new Response('not mocked', { status: 500 })));
  const llmFetch = vi.fn(async () => new Response('{}', { status: 500 }));
  const logs: string[] = [];
  let assistantData: AssistantDataPort | null = null;
  const candleClose = opts.candleClose;
  const candleFetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!candleClose) return new Response('[]');
    const { req } = JSON.parse(String(init?.body)) as { req: { coin: string; startTime: number; endTime: number } };
    const step = 15 * 60_000;
    const out: Array<Record<string, unknown>> = [];
    for (let t = Math.floor(req.startTime / step) * step; t <= req.endTime; t += step) {
      const c = String(candleClose(req.coin, t));
      out.push({ t, T: t + step - 1, s: req.coin, i: '15m', o: c, c, h: c, l: c });
    }
    return new Response(JSON.stringify(out));
  });
  const track = createTrackRecordStore({ filePath: trPath, fetchImpl: candleFetch as never, ...(candleClose ? { now } : {}) });
  const glint = createGlintServer({
    env,
    hl: hl.port,
    marketData: createMarketData({ fetchImpl: infoFetch as never, ctxTtlMs: 0, stateTtlMs: 0, sparkTtlMs: 0 }),
    polymarket: async (q) => (q === 'TON' || /nothing/i.test(q) ? { ok: false, error: 'NO_MARKET', message: 'no market', query: q } : polyOk()),
    stt: (req) => transcribePcm(req),
    trackRecord: track,
    actedCalls: opts.persistActedCalls ? createActedCallsStore({ filePath: path.join(dir, 'acted_calls.json') }) : undefined,
    pairing,
    settings: createSettingsStore({ ceilings: resolveCeilings({}), persist: false }),
    createTelegram: tg ? () => tg.port : undefined,
    createAssistant: (data) => {
      assistantData = data;
      const real = createAssistant({ env: opts.assistantEnv ?? {}, data, fetchImpl: llmFetch as never, now });
      return opts.wrapAssistant ? opts.wrapAssistant(real) : real;
    },
    tonBalance: opts.tonReply ? createTonBalance({ address: TON_WALLET, fetchImpl: tonFetch as never, now }) : undefined,
    trustWallet: opts.trustWallet,
    now,
    log: (m) => void logs.push(m),
  });
  await glint.ready;
  const server: Server = await new Promise((resolve) => {
    const s = glint.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const h: Harness = {
    glint,
    baseUrl: typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '',
    hl,
    tg,
    state,
    pairing,
    infoFetch,
    tonFetch,
    assistantData: assistantData!,
    llmFetch,
    logs,
    clock,
    token: null,
    track,
    dir,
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

async function api<T = Record<string, unknown>>(h: Harness, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const auth: Record<string, string> = h.token && !('Authorization' in headers) ? { Authorization: `Bearer ${h.token}` } : {};
  const res = await fetch(`${h.baseUrl}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...auth, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json()) as T;
  if (p === '/api/pair' && method === 'POST' && res.ok) h.token = (data as { sessionToken?: string }).sessionToken ?? null;
  return { status: res.status, data };
}

/** No session token on this request. */
const NO_SESSION = { Authorization: '' };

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

async function pairViaTelegram(h: Harness): Promise<void> {
  const issued = h.pairing.issueCode({ userId: 77, username: 'MacroDesk', displayName: 'Macro Desk', chatId: '-1001', chatTitle: 'Alpha Desk', chatType: 'supergroup' });
  const r = await api(h, 'POST', '/api/pair', { code: issued.ok ? issued.issued.code : '' });
  expect(r.status).toBe(200);
}

/** DEMO pairing (harness without a Telegram bot). */
async function pairDemo(h: Harness): Promise<void> {
  expect((await api(h, 'POST', '/api/pair', { code: '123456' })).status).toBe(200);
}

async function liveSignal(h: Harness, over: Partial<IncomingTelegramMessage> = {}): Promise<HydratedSignal> {
  h.tg!.port.follow(over.chatId ?? '-1001');
  expect(await h.glint.ingestTelegramMessage(tgMessage(over))).toBe('HUD');
  return h.glint.getSignals()[0];
}

function miniAppAuth(): Record<string, string> {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'AAH',
    user: JSON.stringify({ id: 77, first_name: 'Macro', username: 'MacroDesk' }),
  };
  const hash = computeInitDataHash(buildDataCheckString(fields), BOT_TOKEN);
  return { Authorization: `tma ${new URLSearchParams({ ...fields, hash }).toString()}` };
}

function settingsWith(over: Partial<MiniAppSettings>): MiniAppSettings {
  return { ...structuredClone(DEFAULT_MINIAPP_SETTINGS), ...over } as MiniAppSettings;
}

/** Reads /api/stream until closed and exposes the events received so far. */
async function openStream(h: Harness) {
  const controller = new AbortController();
  const res = await fetch(`${h.baseUrl}/api/stream`, { signal: controller.signal });
  const reader = res.body!.getReader();
  let text = '';
  const reading = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
    } catch {
      /* aborted */
    }
  })();
  /** Parsed `data` of every complete event with this name, in arrival order. */
  const events = <T>(name: string): T[] =>
    text
      .split('\n\n')
      .filter((block) => block.split('\n').includes(`event: ${name}`))
      .map((block) => JSON.parse(block.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as T);
  return {
    events,
    waitFor: async (name: string, count = 1, ms = 2000): Promise<boolean> => {
      const end = Date.now() + ms;
      while (events(name).length < count && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      return events(name).length >= count;
    },
    close: async () => {
      controller.abort();
      await reading;
    },
  };
}

const entryDraft = (s: HydratedSignal): SmartDraft => s.smartDrafts.find((d) => d.actionType === 'HL_ORDER_AND_TG_REPLY')!;

/* ------------------------------ wallet ----------------------------------- */

describe('GET /api/wallet', () => {
  const ETH_LONG = { coin: 'ETH', szi: '0.5', entryPx: '1700', positionValue: String(0.5 * ETH_MARK), unrealizedPnl: '-7.7', liquidationPx: '1640' };

  it('LIVE: account value, positions with a liquidation meter, and the TON balance (no session needed)', async () => {
    const h = await startHarness({ positions: [ETH_LONG], tonReply: () => new Response(JSON.stringify({ ok: true, result: '12500000000' })) });
    const r = await api<{ ok: boolean; wallet: WalletView }>(h, 'GET', '/api/wallet');
    expect(r.status).toBe(200);
    const w = r.data.wallet;
    expect(w).toMatchObject({ status: 'LIVE', network: 'HYPERLIQUID_TESTNET', account: ACCOUNT, accountValueUsd: 1000, marginUsedUsd: 420.5, totalUnrealizedPnlUsd: -7.7, error: null });
    expect(w.positions).toHaveLength(1);
    // (1684.6 - 1640) / 1684.6 = 2.65 % from liquidation: inside the 10 % guardian setting.
    expect(w.positions[0]).toMatchObject({ coin: 'ETH', side: 'LONG', size: 0.5, markPx: ETH_MARK, liquidationPx: 1640, liqLevel: 'DANGER', meter: '[#---------]', leverage: 2 });
    expect(w.positions[0].liqDistancePct).toBeCloseTo(2.65, 1);
    expect(w.worstLiqLevel).toBe('DANGER');
    // PnL is shown in whole dollars on the HUD (-7.7 -> -$8); the exact value stays in the fields above.
    expect(w.headerLine).toBe('WALLET | HL testnet $1,000.00 | uPnL -$8');
    expect(w.hudLines[0]).toContain('ETH LONG 0.5');
    expect(w.hudLines[0]).toContain('LIQ [#---------] 2.6%');
    // 12.5 TON at the testnet TON mark (1.8) = $22.50.
    expect(w.ton).toEqual({ status: 'LIVE', address: TON_WALLET, balanceTon: 12.5, usdValue: 22.5, error: null });
    // The TON line, then the Trust Wallet line (not configured in this server: an honest state).
    expect(w.hudLines.at(-2)).toBe('TON 12.50 ($22.50)');
    expect(w.hudLines.at(-1)).toBe('Trust Wallet: not set (GLINT_TRUST_WALLET_ADDRESS)');
    for (const line of [w.headerLine, ...w.hudLines]) expect(line).toMatch(/^[\x20-\x7E]{1,50}$/);
    expect(String(h.tonFetch.mock.calls[0][0])).toContain(`address=${encodeURIComponent(TON_WALLET)}`);
  });

  it('NOT_CONFIGURED: no Hyperliquid account and no TON wallet are states, not errors', async () => {
    const h = await startHarness({ env: { HL_TESTNET_ACCOUNT_ADDRESS: '' } });
    const r = await api<{ wallet: WalletView }>(h, 'GET', '/api/wallet');
    expect(r.status).toBe(200);
    expect(r.data.wallet).toMatchObject({ status: 'NOT_CONFIGURED', account: null, accountValueUsd: null, positions: [], worstLiqLevel: 'NA' });
    expect(r.data.wallet.ton).toEqual({ status: 'NOT_CONFIGURED', address: null, balanceTon: null, usdValue: null, error: null });
    expect(r.data.wallet.hudLines).toEqual(['Hyperliquid: set HL_TESTNET_ACCOUNT_ADDRESS', 'TON wallet: not set (GLINT_TON_WALLET_ADDRESS)', 'Trust Wallet: not set (GLINT_TRUST_WALLET_ADDRESS)']);
    expect(r.data.wallet.trust).toMatchObject({ status: 'NOT_CONFIGURED', address: null, chains: [], totalUsd: null });
    // Nothing was fetched for an account that is not configured.
    expect(h.infoFetch.mock.calls.some(([, init]) => String(init?.body).includes('clearinghouseState'))).toBe(false);
    expect(h.tonFetch).not.toHaveBeenCalled();
  });

  it('UNAVAILABLE: a failed Hyperliquid or toncenter request is reported inside the view, never as a 5xx', async () => {
    const h = await startHarness({ positions: [ETH_LONG], tonReply: () => new Response(JSON.stringify({ ok: false, error: 'Ratelimit exceed' }), { status: 429 }) });
    h.state.fail.clearinghouseState = true;
    const r = await api<{ ok: boolean; wallet: WalletView }>(h, 'GET', '/api/wallet');
    expect(r.status).toBe(200);
    expect(r.data.ok).toBe(true);
    expect(r.data.wallet).toMatchObject({ status: 'UNAVAILABLE', account: ACCOUNT, accountValueUsd: null, positions: [] });
    expect(r.data.wallet.error).toContain('HTTP 500');
    expect(r.data.wallet.headerLine).toBe('WALLET | Hyperliquid data unavailable');
    expect(r.data.wallet.ton).toMatchObject({ status: 'UNAVAILABLE', address: TON_WALLET, balanceTon: null, usdValue: null });
    expect(r.data.wallet.ton.error).toContain('Ratelimit exceed');
    expect(r.data.wallet.hudLines.at(-2)).toBe('TON balance unavailable');
  });

  it('stays LIVE when only the mids call fails, and leaves the TON USD value null without a TON price', async () => {
    const h = await startHarness({ positions: [ETH_LONG], tonReply: () => new Response(JSON.stringify({ ok: true, result: '2000000000' })) });
    h.state.fail.allMids = true;
    h.state.noTonMark = true;
    const w = (await api<{ wallet: WalletView }>(h, 'GET', '/api/wallet')).data.wallet;
    expect(w.status).toBe('LIVE');
    expect(w.error).toMatch(/^Live marks unavailable \(.*HTTP 500.*\): marks derived from position value$/);
    // No mid: the mark is positionValue / size, which the mock sets to the same price.
    expect(w.positions[0].markPx).toBeCloseTo(ETH_MARK, 6);
    expect(w.ton).toMatchObject({ status: 'LIVE', balanceTon: 2, usdValue: null });
    expect(w.hudLines.at(-2)).toBe('TON 2.00');
  });
});

/* ------------------------------ ask -------------------------------------- */

describe('POST /api/ask', () => {
  it('needs the paired device session', async () => {
    const h = await startHarness();
    const none = await api<{ error: string }>(h, 'POST', '/api/ask', { question: 'how is my wallet?' });
    expect(none.status).toBe(401);
    expect(none.data.error).toBe('SESSION_REQUIRED');
    const wrong = await api<{ error: string }>(h, 'POST', '/api/ask', { question: 'how is my wallet?' }, { Authorization: `Bearer ${'0'.repeat(64)}` });
    expect(wrong.status).toBe(401);
    expect(wrong.data.error).toBe('SESSION_INVALID');
  });

  it('validates the question and the optional signalId', async () => {
    const h = await startHarness();
    await pairDemo(h);
    for (const body of [{}, { question: 7 }, { question: ' a ' }, { question: 'x'.repeat(201) }, { question: 'what did I miss?', signalId: 12 }, { question: 'what did I miss?', signalId: 'x'.repeat(81) }]) {
      const r = await api<{ ok: boolean; error: string; message: string }>(h, 'POST', '/api/ask', body);
      expect(r.status).toBe(400);
      expect(r.data).toMatchObject({ ok: false, error: 'BAD_REQUEST' });
      expect(r.data.message.length).toBeGreaterThan(5);
    }
    // 200 chars after trimming is still accepted.
    const edge = await api<{ ok: boolean }>(h, 'POST', '/api/ask', { question: `  ${'eth price '.repeat(20).trim()}  ` });
    expect(edge.status).toBe(200);
  });

  it('answers from live server data with the RULES provider and says that no model was used', async () => {
    const h = await startHarness({
      positions: [{ coin: 'ETH', szi: '0.5', entryPx: '1700', positionValue: String(0.5 * ETH_MARK), unrealizedPnl: '-7.7', liquidationPx: '1640' }],
    });
    await pairDemo(h);
    const ask = async (question: string, signalId?: string) => (await api<{ ok: boolean; answer: AskAnswer }>(h, 'POST', '/api/ask', { question, signalId })).data.answer;

    const wallet = await ask("how's my wallet?");
    expect(wallet).toMatchObject({ question: "how's my wallet?", source: 'RULES', model: null, toolsUsed: ['get_wallet'] });
    expect(wallet.note).toBe('No AI key configured: rule-based answer.');
    expect(wallet.lines[0]).toBe('HL testnet $1,000 | uPnL -$8');
    expect(wallet.lines[1]).toBe('ETH LONG 0.5 | uPnL -$8 | liq 2.6% away');
    expect(wallet.answer).toBe(wallet.lines.join(' '));

    const missed = await ask('what did I miss?');
    expect(missed.toolsUsed).toEqual(['get_signals', 'get_digest']);
    // The count covers all four demo cards, not only the three rows the rules read.
    expect(missed.lines[0]).toBe('4 recent signals | 0 msgs in digest');
    // Newest signal first, clipped at a word boundary to the 48 char HUD line.
    expect(missed.lines[1]).toBe('@MacroDesk ETH LONG 0m: ETH breaking...');

    const market = await ask('eth price?');
    expect(market.toolsUsed).toEqual(['get_market']);
    expect(market.lines[0]).toBe('ETH $1,685 | 24h -3.18%');
    expect(market.lines[1]).toBe('Funding +0.125 bp/h (longs pay)');

    // The focus signal supplies the coin when the question names none.
    const focus = await ask('what is the price?', 'demo:902');
    expect(focus.lines[0]).toMatch(/^SOL \$69/);

    const odds = await ask('polymarket odds on eth?');
    expect(odds.toolsUsed).toEqual(['get_polymarket']);
    expect(odds.lines).toEqual(['Will Ethereum dip to $1,500 by December 31...', 'YES 56.1c | 1h n/a']);

    // A demo sender has no graded record: the answer says so instead of inventing one.
    const caller = await ask('is this caller any good?', 'demo:901');
    expect(caller.toolsUsed).toEqual(['get_signals', 'get_sender_record']);
    expect(caller.lines).toEqual(['@MacroDesk: no data (no record).']);

    for (const a of [wallet, missed, market, focus, odds, caller]) {
      expect(a.lines.length).toBeGreaterThanOrEqual(1);
      expect(a.lines.length).toBeLessThanOrEqual(3);
      for (const line of a.lines) expect(line).toMatch(/^[\x20-\x7E]{1,48}$/);
    }
    // RULES never touches a model endpoint.
    expect(h.llmFetch).not.toHaveBeenCalled();
  });

  it("answers a caller question from the sender's graded record", async () => {
    const h = await startHarness({ telegram: true, records: { '@MacroDesk': [7, 3] } });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const r = await api<{ answer: AskAnswer }>(h, 'POST', '/api/ask', { question: 'is this caller any good?', signalId: s.signalId });
    expect(r.data.answer.lines[0]).toBe('@MacroDesk 7/10 green 30d');
    expect(r.data.answer.lines[1]).toMatch(/^Win rate 70% \| avg move /);
    expect(r.data.answer.lines[2]).toBe('7 green 3 red (10 graded) | 1 pending');
  });

  it('allows 20 questions per rolling minute, then answers 429 ASK_RATE_LIMITED until the window moves', async () => {
    const h = await startHarness();
    await pairDemo(h);
    for (let i = 0; i < 20; i++) {
      expect((await api(h, 'POST', '/api/ask', { question: 'any alerts?' })).status).toBe(200);
    }
    const limited = await api<{ ok: boolean; error: string; message: string; retryAfterMs: number }>(h, 'POST', '/api/ask', { question: 'any alerts?' });
    expect(limited.status).toBe(429);
    expect(limited.data).toMatchObject({ ok: false, error: 'ASK_RATE_LIMITED' });
    expect(limited.data.retryAfterMs).toBeGreaterThan(0);
    expect(limited.data.retryAfterMs).toBeLessThanOrEqual(60_000);
    // A rejected request (invalid or rate limited) does not use up the budget.
    expect((await api(h, 'POST', '/api/ask', { question: '' })).status).toBe(400);
    h.clock.offset += 61_000;
    expect((await api(h, 'POST', '/api/ask', { question: 'any alerts?' })).status).toBe(200);
  });

  it('answers one question at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const started = new Promise<void>((r) => (entered = r));
    const h = await startHarness({
      wrapAssistant: (real) => ({
        provider: real.provider,
        model: real.model,
        summarizeThread: (i) => real.summarizeThread(i),
        ask: async (i) => {
          entered();
          await gate;
          return real.ask(i);
        },
      }),
    });
    await pairDemo(h);
    const first = api<{ ok: boolean; answer: AskAnswer }>(h, 'POST', '/api/ask', { question: 'any alerts?' });
    await started;
    const second = await api<{ error: string }>(h, 'POST', '/api/ask', { question: 'eth price?' });
    expect(second.status).toBe(429);
    expect(second.data.error).toBe('ASK_RATE_LIMITED');
    release();
    const done = await first;
    expect(done.status).toBe(200);
    expect(done.data.answer.lines).toEqual(['No active price alerts.']);
    // The slot is free again.
    expect((await api(h, 'POST', '/api/ask', { question: 'eth price?' })).status).toBe(200);
  });
});

/* ------------------------------ assistant data port ---------------------- */

describe('AssistantDataPort (what the assistant can see)', () => {
  it('is read-only: exactly the ten read methods, nothing that trades, replies or cancels', async () => {
    const h = await startHarness();
    expect(Object.keys(h.assistantData).sort()).toEqual(
      ['getChatMessages', 'getDigest', 'getExecutions', 'getMarket', 'getPolymarket', 'getPriceAlerts', 'getSenderRecord', 'getSignalCounts', 'getSignals', 'getWallet'].sort(),
    );
  });

  it('serves signals, records, market, odds, digest, executions and chat history from the server stores', async () => {
    const h = await startHarness({ telegram: true, records: { '@MacroDesk': [7, 3] } });
    const s = await liveSignal(h);
    expect(await h.glint.ingestTelegramMessage(tgMessage({ messageId: 43, text: 'gm everyone, coffee time', senderHandle: '@Lurker' }))).toBe('DIGEST');
    await pairViaTelegram(h);
    const d = h.assistantData;

    const rows = await d.getSignals(5);
    expect(rows).toHaveLength(1);
    expect(await d.getSignalCounts()).toEqual({ total: 1, live: 1, demo: 0 });
    expect(rows[0]).toMatchObject({ signalId: '-1001:42', sender: '@MacroDesk', chatTitle: 'Alpha Desk', coin: 'ETH', direction: 'LONG', demo: false, callerRecord: '@MacroDesk 7/10 green 30d', markPx: ETH_MARK });
    expect(rows[0].secondOpinion).toBe(s.secondOpinion!.hudLine);
    expect(rows[0].ageMinutes).toBe(0);

    expect(await d.getSenderRecord('@MacroDesk')).toMatchObject({ green: 7, red: 3, total: 10, winRatePct: 70 });
    expect(await d.getSenderRecord('@nobody')).toBeNull();

    expect(await d.getMarket('ETH')).toEqual({ coin: 'ETH', markPx: ETH_MARK, change24hPct: -3.18, fundingRateBp: 0.125, network: 'HYPERLIQUID_TESTNET' });
    expect(await d.getPolymarket('ETH')).toEqual({
      question: 'Will Ethereum dip to $1,500 by December 31, 2026?',
      yesPriceCents: 56.1,
      delta1hCents: null,
      url: 'https://polymarket.com/event/what-price-will-ethereum-hit-before-2027',
    });
    expect(await d.getPolymarket('nothing here')).toBeNull();

    expect(await d.getDigest()).toEqual({ totalCount: 1, chats: [{ chatTitle: 'Alpha Desk', count: 1, hudLine: 'Alpha Desk: 1 msg' }] });

    expect(await d.getExecutions(5)).toEqual([]);
    const pv = await api<{ draftFingerprint: string }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 1 });
    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(200);
    expect(await d.getExecutions(5)).toEqual([{ at: ex.data.receipt.timestamp, coin: 'ETH', side: 'LONG', notionalUsd: 250, status: 'FILLED', fillPx: ETH_MARK }]);

    // Oldest first, digest-bound messages included, limit honoured from the newest end.
    expect((await d.getChatMessages('-1001', 40)).map((m) => [m.sender, m.text])).toEqual([
      ['@MacroDesk', 'ETH breaking out, longing now'],
      ['@Lurker', 'gm everyone, coffee time'],
    ]);
    expect((await d.getChatMessages('-1001', 1)).map((m) => m.sender)).toEqual(['@Lurker']);
    expect(await d.getChatMessages('-404', 40)).toEqual([]);

    // When Hyperliquid is down the market row is null (no data), not a stale or invented price.
    h.infoFetch.mockImplementation(async () => new Response('down', { status: 500 }));
    expect(await d.getMarket('ETH')).toBeNull();
  });
});

/* ------------------------------ thread ----------------------------------- */

describe('POST /api/assist/thread', () => {
  it('needs a session, a signalId and a known signal', async () => {
    const h = await startHarness();
    const unauth = await api<{ error: string }>(h, 'POST', '/api/assist/thread', { signalId: 'demo:901' });
    expect(unauth.status).toBe(401);
    expect(unauth.data.error).toBe('SESSION_REQUIRED');
    await pairDemo(h);
    const missing = await api<{ error: string }>(h, 'POST', '/api/assist/thread', {});
    expect(missing.status).toBe(400);
    expect(missing.data.error).toBe('BAD_REQUEST');
    const unknown = await api<{ ok: boolean; error: string }>(h, 'POST', '/api/assist/thread', { signalId: 'demo:999' });
    expect(unknown.status).toBe(404);
    expect(unknown.data).toMatchObject({ ok: false, error: 'SIGNAL_NOT_FOUND' });
  });

  it('summarizes the followed chat from the server-side history (RULES) and suggests exactly 3 replies', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await h.glint.ingestTelegramMessage(tgMessage({ messageId: 43, text: 'gm everyone, coffee time', senderHandle: '@Lurker' }));
    await h.glint.ingestTelegramMessage(tgMessage({ messageId: 44, text: 'Short SOL here, breakdown confirmed', senderHandle: '@SolanaFlow' }));
    // A chat that is not followed never enters the history.
    await h.glint.ingestTelegramMessage(tgMessage({ chatId: '-999', messageId: 45, text: 'BTC long now' }));
    await pairViaTelegram(h);

    const r = await api<{ ok: boolean; thread: ThreadAssist }>(h, 'POST', '/api/assist/thread', { signalId: s.signalId });
    expect(r.status).toBe(200);
    const t = r.data.thread;
    expect(t).toMatchObject({ signalId: '-1001:42', chatTitle: 'Alpha Desk', messageCount: 3, source: 'RULES', model: null });
    expect(t.note).toBe('No AI key configured: rule-based summary.');
    // Counts of the stored messages: 3 messages, 3 senders, tickers, direction words, newest text.
    expect(t.summary).toBe('3 msgs, 3 senders | ETH x1 SOL x1 | 0 bull 1 bear | last: Short SOL here, breakdown confirmed');
    expect(t.summary.length).toBeLessThanOrEqual(96);
    expect(t.replies).toEqual(['Thanks, watching ETH for the long.', 'What is your stop on this one?', 'Noted, sitting this one out for now.']);
    for (const reply of t.replies) expect(reply).toMatch(/^[\x20-\x7E]{1,60}$/);
    expect(typeof t.ms).toBe('number');
    expect(h.llmFetch).not.toHaveBeenCalled();
    // Suggestions only: asking for them sends nothing to Telegram.
    expect(h.tg!.sent).toHaveLength(0);
  });

  it('keeps the last 40 messages per chat, and the demo chat holds the demo seed messages', async () => {
    const h = await startHarness({ telegram: true, env: { GLINT_DEMO_SEED: '1' } });
    h.tg!.port.follow('-1001');
    for (let i = 0; i < 45; i++) {
      await h.glint.ingestTelegramMessage(tgMessage({ messageId: 100 + i, text: `gm number ${i}`, senderHandle: '@Lurker' }));
    }
    const kept = await h.assistantData.getChatMessages('-1001', 100);
    expect(kept).toHaveLength(40);
    expect(kept[0].text).toBe('gm number 5');
    expect(kept.at(-1)!.text).toBe('gm number 44');

    await pairViaTelegram(h);
    const demo = await api<{ thread: ThreadAssist }>(h, 'POST', '/api/assist/thread', { signalId: 'demo:901' });
    expect(demo.status).toBe(200);
    expect(demo.data.thread).toMatchObject({ signalId: 'demo:901', chatTitle: 'DEMO Macro Desk', messageCount: 4, source: 'RULES' });
    const seeds = await h.assistantData.getChatMessages('demo', 40);
    expect(seeds.map((m) => m.sender)).toEqual(['@TVMPartner', '@DubaiDesk', '@SolanaFlow', '@MacroDesk']);
  });
});

/* ------------------------------ price alerts ----------------------------- */

describe('/api/alerts', () => {
  type AlertRes = { ok: boolean; alert: PriceAlert; error?: string; message?: string };

  it('lists without a session; creating and cancelling need one', async () => {
    const h = await startHarness();
    const list = await api<{ ok: boolean; alerts: PriceAlert[] }>(h, 'GET', '/api/alerts', undefined, NO_SESSION);
    expect(list.status).toBe(200);
    expect(list.data).toEqual({ ok: true, alerts: [] });
    const create = await api<{ error: string }>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 1700' }, NO_SESSION);
    expect(create.status).toBe(401);
    expect(create.data.error).toBe('SESSION_REQUIRED');
    const cancel = await api<{ error: string }>(h, 'DELETE', '/api/alerts/pa_x_0', undefined, NO_SESSION);
    expect(cancel.status).toBe(401);
    expect((await api<{ alerts: PriceAlert[] }>(h, 'GET', '/api/alerts')).data.alerts).toEqual([]);
  });

  it('creates from spoken text: an explicit side is kept, "hits" is inferred from the testnet mid', async () => {
    const h = await startHarness();
    await pairDemo(h);

    const below = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'Alert me if bitcoin drops below 58k' });
    expect(below.status).toBe(200);
    expect(below.data.alert).toMatchObject({ coin: 'BTC', targetPx: 58_000, direction: 'BELOW', status: 'ACTIVE', createdPx: 59_500, sourceText: 'Alert me if bitcoin drops below 58k', triggeredAt: null, triggeredPx: null });
    expect(below.data.alert.hudLine).toBe('BTC below $58,000 (now $59,500)');
    expect(below.data.alert.expiresAt - below.data.alert.createdAt).toBe(PRICE_ALERT_LIMITS.ttlMs);

    // ETH mid is 1684.6: 1700 is above it, 1600 below it.
    const up = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 1700' });
    expect(up.data.alert).toMatchObject({ coin: 'ETH', targetPx: 1700, direction: 'ABOVE', createdPx: ETH_MARK });
    const down = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when eth hits 1600' });
    expect(down.data.alert).toMatchObject({ coin: 'ETH', targetPx: 1600, direction: 'BELOW' });

    // No coin spoken: the card on screen supplies it; without a card it cannot be parsed.
    const fromCard = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'notify me at 75', signalId: 'demo:902' });
    expect(fromCard.data.alert).toMatchObject({ coin: 'SOL', targetPx: 75, direction: 'ABOVE', createdPx: 69 });
    const noCoin = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'notify me at 75' });
    expect(noCoin.status).toBe(400);
    expect(noCoin.data.error).toBe('ALERT_UNPARSEABLE');

    const list = await api<{ alerts: PriceAlert[] }>(h, 'GET', '/api/alerts');
    expect(list.data.alerts.map((a) => a.id)).toEqual([fromCard.data.alert.id, down.data.alert.id, up.data.alert.id, below.data.alert.id]);
  });

  it('accepts the structured form and validates it', async () => {
    const h = await startHarness();
    await pairDemo(h);
    const explicit = await api<AlertRes>(h, 'POST', '/api/alerts', { coin: 'sol', targetPx: 80, direction: 'ABOVE' });
    expect(explicit.status).toBe(200);
    expect(explicit.data.alert).toMatchObject({ coin: 'SOL', targetPx: 80, direction: 'ABOVE', createdPx: 69 });
    const inferred = await api<AlertRes>(h, 'POST', '/api/alerts', { coin: 'SOL', targetPx: 60 });
    expect(inferred.data.alert).toMatchObject({ coin: 'SOL', targetPx: 60, direction: 'BELOW' });

    for (const body of [{}, { coin: 'DOGE', targetPx: 1 }, { coin: 'ETH' }, { coin: 'ETH', targetPx: -5 }, { coin: 'ETH', targetPx: 'abc' }, { coin: 'ETH', targetPx: 1700, direction: 'UP' }, { text: 7 }, { text: 'x'.repeat(201) }, { text: 'tell me when ETH hits 1700', signalId: 5 }]) {
      const r = await api<AlertRes>(h, 'POST', '/api/alerts', body);
      expect(r.status).toBe(400);
      expect(r.data).toMatchObject({ ok: false, error: 'BAD_REQUEST' });
    }
    expect((await api<{ alerts: PriceAlert[] }>(h, 'GET', '/api/alerts')).data.alerts).toHaveLength(2);
  });

  it('answers 400 ALERT_UNPARSEABLE with an example when the text is not an alert', async () => {
    const h = await startHarness();
    await pairDemo(h);
    for (const text of ['long eth 250', 'tell him I am in at 1700', 'tell me when eth moons']) {
      const r = await api<AlertRes>(h, 'POST', '/api/alerts', { text });
      expect(r.status).toBe(400);
      expect(r.data).toMatchObject({ ok: false, error: 'ALERT_UNPARSEABLE' });
      expect(r.data.message).toContain('Say for example: tell me when ETH hits 1700');
    }
  });

  it('answers 502 PRICE_UNAVAILABLE when "hits" cannot be resolved; an explicit side still works without a price', async () => {
    const h = await startHarness();
    await pairDemo(h);
    h.state.fail.allMids = true;
    const hits = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 1700' });
    expect(hits.status).toBe(502);
    expect(hits.data).toMatchObject({ ok: false, error: 'PRICE_UNAVAILABLE' });
    expect(hits.data.message).toContain('ETH');
    const above = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when ETH is above 1700' });
    expect(above.status).toBe(200);
    expect(above.data.alert).toMatchObject({ direction: 'ABOVE', createdPx: null, hudLine: 'ETH above $1,700' });
    // TON has no mid on the testnet mock at all: same honest answer.
    h.state.fail.allMids = false;
    const ton = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when toncoin hits 3' });
    expect(ton.status).toBe(502);
    expect(ton.data.error).toBe('PRICE_UNAVAILABLE');
  });

  it('caps active alerts (409 ALERT_LIMIT) and cancels by id (404 for unknown or already closed)', async () => {
    const h = await startHarness();
    await pairDemo(h);
    const ids: string[] = [];
    for (let i = 0; i < PRICE_ALERT_LIMITS.maxActive; i++) {
      const r = await api<AlertRes>(h, 'POST', '/api/alerts', { coin: 'ETH', targetPx: 2000 + i, direction: 'ABOVE' });
      expect(r.status).toBe(200);
      ids.push(r.data.alert.id);
    }
    expect(new Set(ids).size).toBe(PRICE_ALERT_LIMITS.maxActive);
    const full = await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 3000' });
    expect(full.status).toBe(409);
    expect(full.data).toMatchObject({ ok: false, error: 'ALERT_LIMIT' });

    const cancelled = await api<AlertRes>(h, 'DELETE', `/api/alerts/${ids[0]}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.alert).toMatchObject({ id: ids[0], status: 'CANCELLED', hudLine: 'ETH above $2,000 (cancelled)' });
    const again = await api<AlertRes>(h, 'DELETE', `/api/alerts/${ids[0]}`);
    expect(again.status).toBe(404);
    expect(again.data).toMatchObject({ ok: false, error: 'ALERT_NOT_FOUND' });
    expect((await api<AlertRes>(h, 'DELETE', '/api/alerts/nope')).status).toBe(404);

    // One slot is free again; the cancelled alert stays in the list as history.
    expect((await api<AlertRes>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 3000' })).status).toBe(200);
    const list = (await api<{ alerts: PriceAlert[] }>(h, 'GET', '/api/alerts')).data.alerts;
    expect(list).toHaveLength(PRICE_ALERT_LIMITS.maxActive + 1);
    expect(list.filter((a) => a.status === 'ACTIVE')).toHaveLength(PRICE_ALERT_LIMITS.maxActive);
    expect(list.find((a) => a.id === ids[0])!.status).toBe('CANCELLED');
    const health = await api<{ priceAlerts: { active: number } }>(h, 'GET', '/api/health');
    expect(health.data.priceAlerts.active).toBe(PRICE_ALERT_LIMITS.maxActive);
  });
});

describe('price alert loop', () => {
  const midsCalls = (h: Harness) => h.infoFetch.mock.calls.filter(([, init]) => String(init?.body).includes('allMids')).length;

  it('pushes price_alert + alerts on the stream when the testnet mid crosses the target', async () => {
    const h = await startHarness();
    await pairDemo(h);
    const stream = await openStream(h);

    // Nothing active: the loop does not even fetch mids.
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    expect(midsCalls(h)).toBe(0);

    const created = await api<{ alert: PriceAlert }>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 1700' });
    expect(await stream.waitFor('alerts', 1)).toBe(true);
    expect(stream.events<{ alerts: PriceAlert[] }>('alerts')[0].alerts.map((a) => [a.id, a.status])).toEqual([[created.data.alert.id, 'ACTIVE']]);

    // Still below the target: no event, the alert stays active.
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    expect(stream.events('price_alert')).toHaveLength(0);

    h.state.ethMark = 1702.4;
    const fired = await h.glint.runPriceAlertsOnce();
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ markPx: 1702.4, hudLine: 'ETH crossed above $1,700 | now $1,702' });
    expect(fired[0].alert).toMatchObject({ id: created.data.alert.id, status: 'TRIGGERED', triggeredPx: 1702.4 });

    expect(await stream.waitFor('price_alert', 1)).toBe(true);
    expect(await stream.waitFor('alerts', 2)).toBe(true);
    const pushed = stream.events<PriceAlertEvent>('price_alert');
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toEqual(fired[0]);
    expect(stream.events<{ alerts: PriceAlert[] }>('alerts')[1].alerts[0]).toMatchObject({ id: created.data.alert.id, status: 'TRIGGERED' });

    // It fires once: the next check has nothing active and fetches nothing.
    const before = midsCalls(h);
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    expect(midsCalls(h)).toBe(before);
    expect(stream.events('price_alert')).toHaveLength(1);
    const list = (await api<{ alerts: PriceAlert[] }>(h, 'GET', '/api/alerts')).data.alerts;
    expect(list[0]).toMatchObject({ status: 'TRIGGERED', triggeredPx: 1702.4 });
    await stream.close();
  });

  it('an alert whose condition is already true fires on the next check', async () => {
    const h = await startHarness();
    await pairDemo(h);
    const created = await api<{ alert: PriceAlert }>(h, 'POST', '/api/alerts', { text: 'alert me if eth is below 1700' });
    expect(created.data.alert.status).toBe('ACTIVE');
    const fired = await h.glint.runPriceAlertsOnce();
    expect(fired).toHaveLength(1);
    expect(fired[0].hudLine).toBe('ETH is below $1,700 | now $1,685');
  });

  it('cancel and expiry push an alerts event; expiry pushes no price_alert', async () => {
    const h = await startHarness();
    await pairDemo(h);
    const stream = await openStream(h);
    const a = await api<{ alert: PriceAlert }>(h, 'POST', '/api/alerts', { text: 'tell me when ETH hits 9000' });
    const b = await api<{ alert: PriceAlert }>(h, 'POST', '/api/alerts', { text: 'tell me when SOL hits 500' });
    await api(h, 'DELETE', `/api/alerts/${a.data.alert.id}`);
    expect(await stream.waitFor('alerts', 3)).toBe(true);
    expect(stream.events<{ alerts: PriceAlert[] }>('alerts')[2].alerts.find((x) => x.id === a.data.alert.id)!.status).toBe('CANCELLED');

    h.clock.offset += PRICE_ALERT_LIMITS.ttlMs + 1_000;
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    expect(await stream.waitFor('alerts', 4)).toBe(true);
    expect(stream.events<{ alerts: PriceAlert[] }>('alerts')[3].alerts.find((x) => x.id === b.data.alert.id)).toMatchObject({ status: 'EXPIRED', hudLine: 'SOL above $500 (expired)' });
    expect(stream.events('price_alert')).toHaveLength(0);
    await stream.close();
  });

  it('a failed mids call triggers nothing, keeps the alert active and is visible in /api/health', async () => {
    const h = await startHarness();
    await pairDemo(h);
    await api(h, 'POST', '/api/alerts', { text: 'tell me when ETH is above 1600' });
    h.state.fail.allMids = true;
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    const health = await api<{ priceAlerts: { active: number; lastError: string | null; lastCheckAt: number | null } }>(h, 'GET', '/api/health');
    expect(health.data.priceAlerts.active).toBe(1);
    expect(health.data.priceAlerts.lastError).toContain('HTTP 500');
    expect(health.data.priceAlerts.lastCheckAt).toBeGreaterThan(0);
    h.state.fail.allMids = false;
    expect(await h.glint.runPriceAlertsOnce()).toHaveLength(1);
    expect((await api<{ priceAlerts: { lastError: string | null } }>(h, 'GET', '/api/health')).data.priceAlerts.lastError).toBeNull();
  });
});

/* ------------------------------ alert DMs -------------------------------- */

describe('alert Telegram messages', () => {
  type GuardianRow = { alertId: string; kind: string; telegramDm?: AlertTelegramDm };
  type AlertDmHealth = { enabled: boolean; available: boolean; reason: string | null; sentLast10Min: number; attemptedLast10Min: number; maxPer10Min: number; suppressed: number; lastError: string | null };

  const NEAR_LIQ: MockState['positions'] = [{ coin: 'ETH', szi: '0.5', entryPx: '1700', positionValue: String(0.5 * ETH_MARK), unrealizedPnl: '-7.7', liquidationPx: '1640' }];
  const AT_STOP: MockState['positions'] = [{ coin: 'ETH', szi: '-0.5', entryPx: '1620', positionValue: String(0.5 * ETH_MARK), unrealizedPnl: '-30.4', liquidationPx: null }];
  const AT_PROFIT: MockState['positions'] = [{ coin: 'ETH', szi: '0.5', entryPx: '1560', positionValue: String(0.5 * ETH_MARK), unrealizedPnl: '62.3', liquidationPx: null }];
  const SENT: AlertTelegramDm = { attempted: true, delivered: true, error: null, skippedReason: null };
  const skipped = (skippedReason: AlertTelegramDm['skippedReason']): AlertTelegramDm => ({ attempted: false, delivered: null, error: null, skippedReason });

  const alertDmHealth = async (h: Harness) => (await api<{ alertDm: AlertDmHealth }>(h, 'GET', '/api/health')).data.alertDm;
  const guardianRows = async (h: Harness) => (await api<{ alerts: GuardianRow[] }>(h, 'GET', '/api/guardian')).data.alerts;
  /** Creates an ETH alert above the current mid and moves the mid past it. */
  async function armPriceAlert(h: Harness, target = 1700): Promise<PriceAlert> {
    const created = await api<{ alert: PriceAlert }>(h, 'POST', '/api/alerts', { coin: 'ETH', targetPx: target, direction: 'ABOVE' });
    expect(created.status).toBe(200);
    return created.data.alert;
  }

  it('a fired price alert is sent to the paired owner, after the event reached the glasses', async () => {
    const h = await startHarness({ telegram: true });
    await pairViaTelegram(h);
    const stream = await openStream(h);
    const alert = await armPriceAlert(h);

    // Hold the Telegram send open: the realtime event must not wait for it.
    let release: (r: SendResult) => void = () => undefined;
    vi.mocked(h.tg!.port.sendReply).mockImplementationOnce(async (chatId, text) => {
      h.tg!.sent.push({ chatId, text });
      return new Promise<SendResult>((resolve) => (release = resolve));
    });
    h.state.ethMark = 1702.4;
    const running = h.glint.runPriceAlertsOnce();
    expect(await stream.waitFor('price_alert', 1)).toBe(true);
    expect(stream.events<PriceAlertEvent>('price_alert')[0].telegramDm).toEqual({ attempted: true, delivered: null, error: null, skippedReason: null });
    expect(stream.events('alert_dm')).toHaveLength(0);

    release({ ok: true, messageId: 1, chatId: '77', date: 1 });
    const fired = await running;
    expect(fired).toHaveLength(1);
    expect(fired[0].telegramDm).toEqual(SENT);
    expect(h.tg!.sent).toEqual([{ chatId: 77, text: 'Glint: ETH crossed above $1,700, now $1,702.' }]);
    expect(await stream.waitFor('alert_dm', 1)).toBe(true);
    expect(stream.events<AlertDmResultEvent>('alert_dm')).toEqual([{ source: 'price_alert', alertId: alert.id, telegramDm: SENT }]);

    // Fired once, messaged once.
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    expect(h.tg!.sent).toHaveLength(1);
    expect(await alertDmHealth(h)).toMatchObject({ enabled: true, available: true, reason: null, sentLast10Min: 1, attemptedLast10Min: 1, suppressed: 0, lastError: null });
    await stream.close();
  });

  it('an urgent guardian alert is sent once per emitted alert: near liquidation and stop level', async () => {
    const h = await startHarness({ telegram: true, positions: NEAR_LIQ });
    await pairViaTelegram(h);
    const stream = await openStream(h);
    expect((await h.glint.runGuardianOnce()).map((a) => a.kind)).toEqual(['LIQ_NEAR']);
    expect(h.tg!.sent).toEqual([{ chatId: 77, text: 'Glint: ETH LONG is 2.6% from liquidation ($1,640). The close action is on your glasses if you want it.' }]);
    const rows = await guardianRows(h);
    expect(rows[0].telegramDm).toEqual(SENT);
    expect(await stream.waitFor('alert_dm', 1)).toBe(true);
    expect(stream.events<GuardianRow>('guardian')[0]).toMatchObject({ alertId: rows[0].alertId, telegramDm: { attempted: true, delivered: null } });
    expect(stream.events<AlertDmResultEvent>('alert_dm')[0]).toEqual({ source: 'guardian', alertId: rows[0].alertId, telegramDm: SENT });

    // Still near liquidation on the next polls: the guardian cooldown emits nothing, so no message.
    expect(await h.glint.runGuardianOnce()).toEqual([]);
    expect(await h.glint.runGuardianOnce()).toEqual([]);
    expect(h.tg!.sent).toHaveLength(1);
    await stream.close();

    const stop = await startHarness({ telegram: true, positions: AT_STOP });
    await pairViaTelegram(stop);
    expect((await stop.glint.runGuardianOnce()).map((a) => a.kind)).toEqual(['PNL_STOP']);
    expect(stop.tg!.sent).toEqual([{ chatId: 77, text: 'Glint: ETH SHORT hit your stop level (-$30). The close action is on your glasses if you want it.' }]);
    for (const m of [...h.tg!.sent, ...stop.tg!.sent]) {
      expect(m.text).toMatch(/^[\x20-\x7E]+$/);
      expect(m.text.length).toBeLessThanOrEqual(120);
      expect(m.replyTo).toBeUndefined();
    }
  });

  it('a profit-level alert reaches the glasses but is not messaged', async () => {
    const h = await startHarness({ telegram: true, positions: AT_PROFIT });
    await pairViaTelegram(h);
    expect((await h.glint.runGuardianOnce()).map((a) => a.kind)).toEqual(['PNL_TP']);
    expect(h.tg!.sent).toEqual([]);
    expect((await guardianRows(h))[0].telegramDm).toEqual(skipped('NOT_URGENT'));
    expect(await alertDmHealth(h)).toMatchObject({ available: true, sentLast10Min: 0, attemptedLast10Min: 0, suppressed: 0 });
  });

  it('nothing is sent in demo pairing or without a bot, and the payload says why', async () => {
    const h = await startHarness({ positions: NEAR_LIQ });
    expect(await alertDmHealth(h)).toMatchObject({ enabled: true, available: false, reason: 'NO_TELEGRAM_BOT' });
    await pairDemo(h);
    expect(h.glint.getPairing()).toMatchObject({ paired: true, demo: true, telegramUserId: null });
    await armPriceAlert(h);
    h.state.ethMark = 1702.4;
    const fired = await h.glint.runPriceAlertsOnce();
    expect(fired[0].telegramDm).toEqual(skipped('NO_TELEGRAM_BOT'));
    await h.glint.runGuardianOnce();
    expect((await guardianRows(h))[0].telegramDm).toEqual(skipped('NO_TELEGRAM_BOT'));
    expect(await alertDmHealth(h)).toMatchObject({ enabled: true, available: false, reason: 'NO_TELEGRAM_BOT', sentLast10Min: 0, attemptedLast10Min: 0 });
  });

  it('nothing is sent while unpaired, and never to a user who is not the paired owner', async () => {
    const h = await startHarness({ telegram: true, positions: NEAR_LIQ });
    expect(await alertDmHealth(h)).toMatchObject({ enabled: true, available: false, reason: 'NOT_PAIRED' });
    await h.glint.runGuardianOnce();
    expect((await guardianRows(h))[0].telegramDm).toEqual(skipped('NOT_PAIRED'));

    // Paired, an alert is armed, then the glasses are unpaired before it fires.
    await pairViaTelegram(h);
    expect(await alertDmHealth(h)).toMatchObject({ available: true, reason: null });
    await armPriceAlert(h);
    expect((await api(h, 'DELETE', '/api/pair')).status).toBe(200);
    h.state.ethMark = 1702.4;
    expect((await h.glint.runPriceAlertsOnce())[0].telegramDm).toEqual(skipped('NOT_PAIRED'));
    expect(h.tg!.sent).toEqual([]);

    // A message only ever goes to the paired user id, and only while that id is an owner.
    const other = await startHarness({ telegram: true, positions: NEAR_LIQ, env: { GLINT_TELEGRAM_OWNER_IDS: '77' } });
    await pairViaTelegram(other);
    await other.glint.runGuardianOnce();
    expect(other.tg!.sent.map((m) => m.chatId)).toEqual([77]);
  });

  it('the wearer can turn it off in the Mini App, and back on', async () => {
    const h = await startHarness({ telegram: true, positions: NEAR_LIQ });
    await pairViaTelegram(h);
    const state = await api<{ settings: MiniAppSettings; alertDmOperatorEnabled: boolean }>(h, 'GET', '/api/miniapp/state', undefined, miniAppAuth());
    expect(state.data.settings.alerts).toEqual({ telegramDm: true });
    expect(state.data.alertDmOperatorEnabled).toBe(true);

    const saved = await api<{ settings: MiniAppSettings; adjusted: string[] }>(h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ alerts: { telegramDm: false } }) }, miniAppAuth());
    expect(saved.data.settings.alerts).toEqual({ telegramDm: false });
    expect(saved.data.adjusted).toEqual([]);
    expect(await alertDmHealth(h)).toMatchObject({ enabled: false, available: false, reason: 'SETTING_OFF' });
    await h.glint.runGuardianOnce();
    await armPriceAlert(h);
    h.state.ethMark = 1702.4;
    expect((await h.glint.runPriceAlertsOnce())[0].telegramDm).toEqual(skipped('SETTING_OFF'));
    expect((await guardianRows(h))[0].telegramDm).toEqual(skipped('SETTING_OFF'));
    expect(h.tg!.sent).toEqual([]);

    // A client from before the field existed saves without it: the choice is kept.
    const { alerts: _alerts, ...legacy } = settingsWith({});
    const kept = await api<{ settings: MiniAppSettings }>(h, 'POST', '/api/miniapp/settings', { settings: legacy }, miniAppAuth());
    expect(kept.data.settings.alerts).toEqual({ telegramDm: false });

    await api(h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ alerts: { telegramDm: true } }) }, miniAppAuth());
    await armPriceAlert(h, 1710);
    h.state.ethMark = 1711;
    expect((await h.glint.runPriceAlertsOnce())[0].telegramDm).toEqual(SENT);
    expect(h.tg!.sent.map((m) => m.text)).toEqual(['Glint: ETH crossed above $1,710, now $1,711.']);
  });

  it('the operator can force it off with GLINT_ALERT_TELEGRAM_DM (0 / false), whatever the user setting says', async () => {
    for (const flag of ['0', 'false']) {
      const h = await startHarness({ telegram: true, positions: NEAR_LIQ, env: { GLINT_ALERT_TELEGRAM_DM: flag } });
      await pairViaTelegram(h);
      expect(await alertDmHealth(h)).toMatchObject({ enabled: false, available: false, reason: 'OPERATOR_OFF' });
      await h.glint.runGuardianOnce();
      expect((await guardianRows(h))[0].telegramDm).toEqual(skipped('OPERATOR_OFF'));
      expect(h.tg!.sent).toEqual([]);
      const state = await api<{ settings: MiniAppSettings; alertDmOperatorEnabled: boolean }>(h, 'GET', '/api/miniapp/state', undefined, miniAppAuth());
      expect(state.data.settings.alerts.telegramDm).toBe(true);
      expect(state.data.alertDmOperatorEnabled).toBe(false);
      h.glint.start();
      expect(h.logs.find((l) => l.includes('alert-dm='))).toContain('alert-dm=off (GLINT_ALERT_TELEGRAM_DM)');
    }
    // Any other value (and unset) leaves it on.
    const on = await startHarness({ telegram: true, positions: NEAR_LIQ, env: { GLINT_ALERT_TELEGRAM_DM: '1' } });
    await pairViaTelegram(on);
    await on.glint.runGuardianOnce();
    expect(on.tg!.sent).toHaveLength(1);
  });

  it(`sends at most ${ALERT_DM_LIMIT.max} messages per 10 minutes and counts what it held back`, async () => {
    const h = await startHarness({ telegram: true });
    await pairViaTelegram(h);
    const total = ALERT_DM_LIMIT.max + 2;
    for (let i = 0; i < total; i += 1) await armPriceAlert(h, 1700 + i);
    h.state.ethMark = 1750;
    const fired = await h.glint.runPriceAlertsOnce();
    expect(fired).toHaveLength(total);
    expect(fired.filter((e) => e.telegramDm?.delivered === true)).toHaveLength(ALERT_DM_LIMIT.max);
    expect(fired.filter((e) => e.telegramDm?.skippedReason === 'RATE_LIMITED')).toHaveLength(2);
    expect(h.tg!.sent).toHaveLength(ALERT_DM_LIMIT.max);
    expect(new Set(h.tg!.sent.map((m) => m.text)).size).toBe(ALERT_DM_LIMIT.max);
    expect(await alertDmHealth(h)).toEqual({ enabled: true, available: false, reason: 'RATE_LIMITED', sentLast10Min: ALERT_DM_LIMIT.max, attemptedLast10Min: ALERT_DM_LIMIT.max, maxPer10Min: ALERT_DM_LIMIT.max, suppressed: 2, lastError: null });

    // The window moves on: messages are sent again, the count of held-back alerts stays.
    h.clock.offset += ALERT_DM_LIMIT.windowMs + 1;
    expect(await alertDmHealth(h)).toMatchObject({ available: true, reason: null, sentLast10Min: 0, attemptedLast10Min: 0, suppressed: 2 });
    await armPriceAlert(h, 1760);
    h.state.ethMark = 1761;
    expect((await h.glint.runPriceAlertsOnce())[0].telegramDm).toEqual(SENT);
    expect(h.tg!.sent).toHaveLength(ALERT_DM_LIMIT.max + 1);
  });

  it('a failing send is reported in the payload and does not break the alert loops', async () => {
    const h = await startHarness({ telegram: true, positions: NEAR_LIQ });
    await pairViaTelegram(h);
    const stream = await openStream(h);

    // Telegram refuses (the wearer never started the bot).
    vi.mocked(h.tg!.port.sendReply).mockResolvedValueOnce({ ok: false, error: 'Forbidden: bot was blocked by the user', errorCode: 403 });
    expect(await h.glint.runGuardianOnce()).toHaveLength(1);
    const failed: AlertTelegramDm = { attempted: true, delivered: false, error: 'Forbidden: bot was blocked by the user', skippedReason: null };
    const rows = await guardianRows(h);
    expect(rows[0].telegramDm).toEqual(failed);
    expect(await stream.waitFor('guardian', 1)).toBe(true);
    expect(await stream.waitFor('alert_dm', 1)).toBe(true);
    expect(stream.events<AlertDmResultEvent>('alert_dm')[0]).toEqual({ source: 'guardian', alertId: rows[0].alertId, telegramDm: failed });

    // The transport throws, with the bot token in its message: reported, without the token.
    const alert = await armPriceAlert(h);
    vi.mocked(h.tg!.port.sendReply).mockRejectedValueOnce(new Error(`fetch failed for https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`));
    h.state.ethMark = 1702.4;
    const fired = await h.glint.runPriceAlertsOnce();
    expect(fired).toHaveLength(1);
    expect(fired[0].alert).toMatchObject({ id: alert.id, status: 'TRIGGERED' });
    expect(fired[0].telegramDm).toEqual({ attempted: true, delivered: false, error: 'fetch failed for https://api.telegram.org/bot[token]/sendMessage', skippedReason: null });
    expect(await stream.waitFor('price_alert', 1)).toBe(true);
    expect(h.tg!.sent).toEqual([]);
    const health = await alertDmHealth(h);
    expect(health).toMatchObject({ available: true, sentLast10Min: 0, attemptedLast10Min: 2, lastError: 'fetch failed for https://api.telegram.org/bot[token]/sendMessage' });
    expect(JSON.stringify(health)).not.toContain(BOT_TOKEN);
    expect(h.logs.join('\n')).not.toContain(BOT_TOKEN);
    // A failed alert is not retried (one message per alert id), and nothing fake is recorded.
    expect(await h.glint.runPriceAlertsOnce()).toEqual([]);
    expect(await h.glint.runGuardianOnce()).toEqual([]);

    // Both loops keep working: the next alert is delivered.
    await armPriceAlert(h, 1710);
    h.state.ethMark = 1711;
    expect((await h.glint.runPriceAlertsOnce())[0].telegramDm).toEqual(SENT);
    expect(h.tg!.sent).toHaveLength(1);
    await stream.close();
  });
});

/* ------------------------------ sizing ----------------------------------- */

describe('size by the sender record', () => {
  it('an unproven caller gets a quarter of the default on the hydrated signal and its entry draft', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    expect(s.trackRecord).toMatchObject({ green: 0, red: 0, pending: 1 });
    expect(s.sizing).toEqual<RecordSizing>({
      enabled: true,
      tier: 'UNPROVEN',
      multiplier: 0.25,
      baseNotionalUsd: 250,
      notionalUsd: 60,
      hudLine: 'SIZE $60 = 0.25x | unproven caller (0 graded)',
      reason: '@MacroDesk has 0 graded calls in 30 days (needs 5): quarter size until proven.',
    });
    expect(entryDraft(s).orderSpec!.notionalUsd).toBe(60);
    expect(entryDraft(s).hudLine).toContain('LONG $60 ETH');
    // The API serves the same object the glasses render.
    const viaApi = (await api<{ signals: HydratedSignal[] }>(h, 'GET', '/api/signals')).data.signals[0];
    expect(viaApi.sizing).toEqual(s.sizing);
    expect(entryDraft(viaApi).orderSpec!.notionalUsd).toBe(60);
  });

  it('scales with the graded record: proven 1x, mixed 0.5x, weak 0.25x, never above the default', async () => {
    const h = await startHarness({ telegram: true, records: { '@Proven': [7, 3], '@Mixed': [5, 5], '@Weak': [2, 8] } });
    const proven = await liveSignal(h, { messageId: 61, senderHandle: '@Proven' });
    const mixed = await liveSignal(h, { messageId: 62, senderHandle: '@Mixed' });
    const weak = await liveSignal(h, { messageId: 63, senderHandle: '@Weak' });
    expect(proven.sizing).toMatchObject({ tier: 'PROVEN', multiplier: 1, baseNotionalUsd: 250, notionalUsd: 250, hudLine: 'SIZE $250 = 1x | proven caller 70% (7/10)' });
    expect(mixed.sizing).toMatchObject({ tier: 'MIXED', multiplier: 0.5, notionalUsd: 125, hudLine: 'SIZE $125 = 0.5x | mixed caller 50% (5/10)' });
    expect(weak.sizing).toMatchObject({ tier: 'WEAK', multiplier: 0.25, notionalUsd: 60, hudLine: 'SIZE $60 = 0.25x | weak caller 20% (2/10)' });
    for (const s of [proven, mixed, weak]) {
      expect(entryDraft(s).orderSpec!.notionalUsd).toBe(s.sizing!.notionalUsd);
      expect(s.sizing!.notionalUsd).toBeLessThanOrEqual(s.sizing!.baseNotionalUsd);
    }
  });

  it('demo and manually injected signals have no record, so they are sized as unproven', async () => {
    const h = await startHarness();
    await pairDemo(h);
    for (const s of h.glint.getSignals()) {
      expect(s.sizing).toMatchObject({ enabled: true, tier: 'UNPROVEN', notionalUsd: 60, hudLine: 'SIZE $60 = 0.25x | unproven caller (no record)' });
    }
    const eth = h.glint.getSignals().find((s) => s.signalId === 'demo:901')!;
    expect(entryDraft(eth).orderSpec!.notionalUsd).toBe(60);
    const manual = await api<{ hydrated: HydratedSignal }>(h, 'POST', '/api/signals/inject', { rawText: 'SOL breaking down, shorting now', senderHandle: '@MacroDesk' });
    expect(manual.data.hydrated.sizing).toMatchObject({ tier: 'UNPROVEN', notionalUsd: 60 });
    expect(entryDraft(manual.data.hydrated).orderSpec).toMatchObject({ coin: 'SOL', isBuy: false, notionalUsd: 60 });
  });

  it('preview and execute rebuild the same sized entry, so the confirmed fingerprint matches', async () => {
    const h = await startHarness({ telegram: true, records: { '@MacroDesk': [5, 5] } });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    expect(s.sizing).toMatchObject({ tier: 'MIXED', notionalUsd: 125 });

    const pv = await api<{ draft: SmartDraft; draftFingerprint: string; sizing: RecordSizing; safety: { passed: boolean } }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 1 });
    expect(pv.status).toBe(200);
    expect(pv.data.draft.orderSpec!.notionalUsd).toBe(125);
    expect(pv.data.draftFingerprint).toBe('HL_ORDER_AND_TG_REPLY|HYPERLIQUID_TESTNET|ETH|B|$125|2x');
    expect(pv.data.sizing).toEqual(s.sizing);
    expect(pv.data.safety.passed).toBe(true);

    // A fingerprint for the unsized $250 entry is not what the server would place: refused.
    const stale = await api<{ error: string; draftFingerprint: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1, draftFingerprint: 'HL_ORDER_AND_TG_REPLY|HYPERLIQUID_TESTNET|ETH|B|$250|2x' });
    expect(stale.status).toBe(409);
    expect(stale.data.error).toBe('DRAFT_CHANGED');
    expect(stale.data.draftFingerprint).toBe(pv.data.draftFingerprint);
    expect(h.hl.placed).toHaveLength(0);

    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(200);
    expect(h.hl.placed).toHaveLength(1);
    expect(h.hl.placed[0]).toMatchObject({ coin: 'ETH', isBuy: true, notionalUsd: 125, leverage: 2, takeProfitPct: 3, stopLossPct: 1.5 });
    expect(ex.data.receipt.notionalUsd).toBe(125);
    expect(ex.data.receipt.telegramReplySent).toContain('going LONG $125 ETH-PERP');
  });

  it('a spoken amount overrides the size; a voice entry without an amount uses the sized default', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    expect(s.sizing!.notionalUsd).toBe(60);

    const spoken = await api<{ draft: SmartDraft; draftFingerprint: string; sizing: RecordSizing }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'Long ETH 200' });
    expect(spoken.data.draft.orderSpec!.notionalUsd).toBe(200);
    expect(spoken.data.draftFingerprint).toContain('|$200|');
    // The sizing is still reported, so the HUD can show what the default would have been.
    expect(spoken.data.sizing.notionalUsd).toBe(60);
    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'Long ETH 200', draftFingerprint: spoken.data.draftFingerprint });
    expect(ex.status).toBe(200);
    expect(h.hl.placed.at(-1)).toMatchObject({ coin: 'ETH', isBuy: true, notionalUsd: 200 });

    const bare = await api<{ draft: SmartDraft }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'short eth' });
    expect(bare.data.draft.orderSpec).toMatchObject({ isBuy: false, notionalUsd: 60 });

    // The override never beats the cap: a spoken amount above it is still blocked by the gate.
    const big = await api<{ safety: { passed: boolean; rejectCode: string } }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'Long ETH 400' });
    expect(big.data.safety).toMatchObject({ passed: false, rejectCode: 'MAX_NOTIONAL_CAP' });
  });

  it('follows the Mini App setting: turning it off re-hydrates the cards to the default size and pushes them', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    const auth = miniAppAuth();
    const state = await api<{ settings: MiniAppSettings; sizingOperatorEnabled: boolean }>(h, 'GET', '/api/miniapp/state', undefined, auth);
    expect(state.data.settings.sizing).toEqual({ byRecord: true });
    expect(state.data.sizingOperatorEnabled).toBe(true);

    const stream = await openStream(h);
    const saved = await api<{ settings: MiniAppSettings; adjusted: string[] }>(h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ sizing: { byRecord: false } }) }, auth);
    expect(saved.status).toBe(200);
    expect(saved.data.settings.sizing).toEqual({ byRecord: false });
    expect(saved.data.adjusted).toEqual([]);

    expect(await stream.waitFor('signal', 1)).toBe(true);
    const pushed = stream.events<HydratedSignal>('signal').at(-1)!;
    expect(pushed.signalId).toBe(s.signalId);
    expect(pushed.sizing).toMatchObject({ enabled: false, tier: 'UNPROVEN', multiplier: 1, baseNotionalUsd: 250, notionalUsd: 250, hudLine: 'SIZE $250 | sizing by record is off' });
    expect(entryDraft(pushed).orderSpec!.notionalUsd).toBe(250);
    expect(h.glint.getSignals()[0].sizing!.enabled).toBe(false);

    const pv = await api<{ draft: SmartDraft; draftFingerprint: string }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 1 });
    expect(pv.data.draft.orderSpec!.notionalUsd).toBe(250);
    const ex = await api(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 1, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(200);
    expect(h.hl.placed[0].notionalUsd).toBe(250);

    // An older Mini App that does not send the field leaves the stored choice alone.
    const { sizing: _dropped, ...withoutSizing } = settingsWith({});
    const old = await api<{ settings: MiniAppSettings; adjusted: string[] }>(h, 'POST', '/api/miniapp/settings', { settings: withoutSizing }, auth);
    expect(old.data.settings.sizing).toEqual({ byRecord: false });
    expect(old.data.adjusted).toEqual([]);
    await stream.close();
  });

  it('scales down from the capped default: a lower max order size lowers the base', async () => {
    const h = await startHarness({ telegram: true, records: { '@Mixed': [5, 5] } });
    await liveSignal(h, { senderHandle: '@Mixed' });
    const stream = await openStream(h);
    const risk = { ...DEFAULT_MINIAPP_SETTINGS.risk, maxNotionalUsd: 100 };
    await api(h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ risk }) }, miniAppAuth());
    expect(await stream.waitFor('signal', 1)).toBe(true);
    const pushed = stream.events<HydratedSignal>('signal').at(-1)!;
    expect(pushed.sizing).toMatchObject({ tier: 'MIXED', baseNotionalUsd: 100, notionalUsd: 50 });
    expect(entryDraft(pushed).orderSpec!.notionalUsd).toBe(50);
    await stream.close();
  });

  it('the operator can force it off with GLINT_SIZE_BY_RECORD (0 / false), whatever the user setting says', async () => {
    for (const flag of ['0', 'false']) {
      const h = await startHarness({ telegram: true, env: { GLINT_SIZE_BY_RECORD: flag } });
      const s = await liveSignal(h);
      expect(s.sizing).toMatchObject({ enabled: false, multiplier: 1, notionalUsd: 250 });
      expect(entryDraft(s).orderSpec!.notionalUsd).toBe(250);
      const state = await api<{ settings: MiniAppSettings; sizingOperatorEnabled: boolean }>(h, 'GET', '/api/miniapp/state', undefined, miniAppAuth());
      expect(state.data.settings.sizing.byRecord).toBe(true);
      expect(state.data.sizingOperatorEnabled).toBe(false);
      const health = await api<{ sizing: { byRecord: boolean; operatorEnabled: boolean; baseNotionalUsd: number } }>(h, 'GET', '/api/health');
      expect(health.data.sizing).toEqual({ byRecord: false, operatorEnabled: false, baseNotionalUsd: 250 });
    }
    // Any other value (and unset) leaves it on.
    const on = await startHarness({ telegram: true, env: { GLINT_SIZE_BY_RECORD: '1' } });
    expect((await liveSignal(on)).sizing!.enabled).toBe(true);
  });
});

/* ------------------------------ second opinion --------------------------- */

describe('second opinion', () => {
  it('rides on every directional hydrated signal, built from the live context of the card', async () => {
    const h = await startHarness({ telegram: true });
    const s = await liveSignal(h);
    const op = s.secondOpinion!;
    expect(op).toMatchObject({ direction: 'LONG', coin: 'ETH', verdict: 'AGAINST' });
    expect(op.factors.map((f) => [f.id, f.stance, f.short])).toEqual([
      ['CALLER', 'NA', 'caller unproven'], // 0 graded calls
      ['FUNDING', 'NEUTRAL', 'funding flat'], // 0.125 bp/h baseline
      ['ODDS', 'NEUTRAL', 'odds 56.1c'], // "dip to $1,500" at 56.1c YES = 43.9 % for a long
      ['MOMENTUM', 'AGAINST', '24h -3.2%'], // 1684.6 vs 1740 the day before
      ['POSITION', 'NA', 'no position'], // account read, flat
    ]);
    expect(op.hudLine).toBe('2ND: AGAINST | 24h -3.2% | funding flat');
    expect(op.hudLine.length).toBeLessThanOrEqual(50);
  });

  it('counts a proven caller and an opposing open position', async () => {
    const h = await startHarness({
      telegram: true,
      records: { '@MacroDesk': [7, 3] },
      positions: [{ coin: 'ETH', szi: '-0.2', entryPx: '1650', positionValue: String(0.2 * ETH_MARK), unrealizedPnl: '-6.9', liquidationPx: '2400' }],
    });
    const s = await liveSignal(h);
    const byId = Object.fromEntries(s.secondOpinion!.factors.map((f) => [f.id, f]));
    expect(byId.CALLER).toMatchObject({ stance: 'FOR', short: 'caller 70%' });
    expect(byId.POSITION).toMatchObject({ stance: 'AGAINST', short: 'you hold SHORT' });
    // 1 for, 2 against (momentum, position).
    expect(s.secondOpinion!.verdict).toBe('AGAINST');
    expect(s.secondOpinion!.hudLine).toMatch(/^2ND: AGAINST \| you hold SHORT \| 24h -3\.2%/);
  });

  it('does not read a delisted market as evidence: frozen funding and 24h numbers are n/a', async () => {
    const h = await startHarness();
    // The TON demo card is a payment request: no direction, so no opinion at all.
    expect(h.glint.getSignals().find((s) => s.signalId === 'demo:904')!.secondOpinion).toBeNull();
    await pairDemo(h);
    const ton = (await api<{ hydrated: HydratedSignal }>(h, 'POST', '/api/signals/inject', { rawText: 'long $TON here' })).data.hydrated;
    // The testnet mock lists TON as delisted with a mark, a 0 funding rate and a 0 % day.
    expect(ton.hyperliquid).toMatchObject({ coin: 'TON', tradable: false, liveSource: true, markPx: 1.8 });
    expect(ton.secondOpinion!.factors.map((f) => [f.id, f.stance])).toEqual([
      ['CALLER', 'NA'],
      ['FUNDING', 'NA'],
      ['ODDS', 'NA'], // no Polymarket market for TON
      ['MOMENTUM', 'NA'],
      ['POSITION', 'NA'],
    ]);
    expect(ton.secondOpinion).toMatchObject({ direction: 'LONG', coin: 'TON', verdict: 'NO_DATA', hudLine: '2ND: no data yet' });
    // The card itself is unchanged: it still shows the mark and that TON is not tradable.
    expect(ton.smartDrafts.some((d) => d.actionType === 'HL_ORDER_AND_TG_REPLY')).toBe(false);
  });

  it('is null for a call without a direction', async () => {
    const h = await startHarness();
    await pairDemo(h);
    const r = await api<{ hydrated: HydratedSignal }>(h, 'POST', '/api/signals/inject', { rawText: 'ETH is on my watchlist today' });
    expect(r.data.hydrated.signal.detectedDirection).toBe('NEUTRAL');
    expect(r.data.hydrated.secondOpinion).toBeNull();
    expect(r.data.hydrated.sizing).toMatchObject({ tier: 'UNPROVEN' });
  });

  it('the preview carries the opinion for the direction the draft really takes', async () => {
    const h = await startHarness({ telegram: true, records: { '@MacroDesk': [7, 3] } });
    const s = await liveSignal(h);
    await pairViaTelegram(h);
    type Preview = { draft: SmartDraft; secondOpinion: SecondOpinion | null; sizing: RecordSizing };
    const preview = async (body: Record<string, unknown>) => (await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, ...body })).data;
    const caller = (op: SecondOpinion | null) => op!.factors.find((f) => f.id === 'CALLER')!;

    // One-tap entry: follows the call.
    const follow = await preview({ draftId: 1 });
    expect(follow.secondOpinion).toMatchObject({ direction: 'LONG', coin: 'ETH' });
    expect(caller(follow.secondOpinion)).toMatchObject({ stance: 'FOR', short: 'caller 70%' });
    expect(follow.sizing).toMatchObject({ tier: 'PROVEN', notionalUsd: 250 });

    // Spoken short on a long call: the wearer is fading a 70 % caller, with momentum on their side.
    const fade = await preview({ draftId: 'voice', voiceTranscript: 'Short ETH 80' });
    expect(fade.draft.orderSpec).toMatchObject({ isBuy: false, notionalUsd: 80 });
    expect(fade.secondOpinion).toMatchObject({ direction: 'SHORT', coin: 'ETH' });
    expect(caller(fade.secondOpinion)).toMatchObject({ stance: 'AGAINST', short: 'vs caller 70%' });
    expect(fade.secondOpinion!.factors.find((f) => f.id === 'MOMENTUM')).toMatchObject({ stance: 'FOR' });

    // Spoken entry on another coin: that coin's own market data; the ETH call and the ETH odds
    // on the card are not evidence about SOL.
    const other = await preview({ draftId: 'voice', voiceTranscript: 'Long SOL 100' });
    expect(other.draft.orderSpec).toMatchObject({ coin: 'SOL', isBuy: true, notionalUsd: 100 });
    expect(other.secondOpinion).toMatchObject({ direction: 'LONG', coin: 'SOL' });
    expect(caller(other.secondOpinion)).toMatchObject({ stance: 'NA', short: 'no SOL call' });
    expect(other.secondOpinion!.factors.find((f) => f.id === 'ODDS')!.stance).toBe('NA');
    // SOL: 69 vs 72 the day before = -4.17 %.
    expect(other.secondOpinion!.factors.find((f) => f.id === 'MOMENTUM')).toMatchObject({ stance: 'AGAINST', short: '24h -4.2%' });

    // Not an entry: no opinion.
    const paper = await preview({ draftId: 2 });
    expect(paper.draft.actionType).toBe('POLY_PAPER_AND_TG_REPLY');
    expect(paper.secondOpinion).toBeNull();
    const reply = await preview({ draftId: 'voice', voiceTranscript: 'reply watching this one' });
    expect(reply.draft.actionType).toBe('TG_REPLY_ONLY');
    expect(reply.secondOpinion).toBeNull();
  });
});

/* ------------------------------ settings + health ------------------------ */

describe('settings store and health', () => {
  it('a settings file from before sizing existed still loads, with sizing on', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-plus-settings-'));
    tmpDirs.push(dir);
    const filePath = path.join(dir, 'settings.json');
    const old = {
      version: 1,
      settings: { risk: { maxNotionalUsd: 120, maxLeverage: 2, maxSlippageBps: 20 }, guardian: { enabled: false, liqDistancePct: 8, takeProfitUsd: 0, stopLossUsd: 40 }, noiseFilter: { enabled: false } },
      orderProtection: { takeProfitPct: 4, stopLossPct: 2 },
      followedChatIds: ['-1001'],
      knownChats: [],
    };
    fs.writeFileSync(filePath, JSON.stringify(old));
    const store = createSettingsStore({ filePath, ceilings: resolveCeilings({}) });
    expect(store.get().settings).toEqual({ ...old.settings, sizing: { byRecord: true }, alerts: { telegramDm: true } });
    expect(store.get().followedChatIds).toEqual(['-1001']);

    // The choice is persisted and survives a restart.
    store.saveSettings({ ...store.get().settings, sizing: { byRecord: false } }, resolveCeilings({}));
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).settings.sizing).toEqual({ byRecord: false });
    expect(createSettingsStore({ filePath, ceilings: resolveCeilings({}) }).get().settings.sizing).toEqual({ byRecord: false });

    // Same for the alert message setting, added after sizing.
    store.saveSettings({ ...store.get().settings, alerts: { telegramDm: false } }, resolveCeilings({}));
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).settings.alerts).toEqual({ telegramDm: false });
    const reloaded = createSettingsStore({ filePath, ceilings: resolveCeilings({}) }).get().settings;
    expect(reloaded.alerts).toEqual({ telegramDm: false });
    expect(reloaded.sizing).toEqual({ byRecord: false });
  });

  it('health reports the assistant provider, the TON wallet and the active price alerts', async () => {
    const rules = await startHarness();
    type Health = {
      assistant: { provider: string; model: string | null; configured: boolean };
      tonWallet: { configured: boolean };
      priceAlerts: { active: number };
      integrations: { assistant: unknown; tonWallet: unknown; priceAlerts: unknown };
    };
    const a = (await api<Health>(rules, 'GET', '/api/health')).data;
    expect(a.assistant).toEqual({ provider: 'RULES', model: null, configured: false });
    expect(a.tonWallet).toEqual({ configured: false });
    expect(a.priceAlerts).toMatchObject({ active: 0 });
    expect(a.integrations).toMatchObject({ assistant: a.assistant, tonWallet: a.tonWallet, priceAlerts: a.priceAlerts });

    const model = await startHarness({
      assistantEnv: { GROQ_API_KEY: 'gsk_secret_value' },
      tonReply: () => new Response(JSON.stringify({ ok: true, result: '0' })),
    });
    await pairDemo(model);
    await api(model, 'POST', '/api/alerts', { text: 'tell me when ETH hits 1700' });
    const b = (await api<Health>(model, 'GET', '/api/health')).data;
    expect(b.assistant).toMatchObject({ provider: 'GROQ', configured: true });
    expect(typeof b.assistant.model).toBe('string');
    expect(b.tonWallet).toEqual({ configured: true });
    expect(b.priceAlerts.active).toBe(1);
    expect(JSON.stringify(b)).not.toContain('gsk_secret_value');

    // One startup line names the provider and the wallet state, never a key.
    model.glint.start();
    const line = model.logs.find((l) => l.includes('assistant='))!;
    expect(line).toContain('assistant=GROQ');
    expect(line).toContain('ton-wallet=configured');
    expect(model.logs.join('\n')).not.toContain('gsk_secret_value');
    rules.glint.start();
    expect(rules.logs.find((l) => l.includes('assistant='))).toContain('assistant=RULES (no model: rule-based answers) ton-wallet=not set');
  });

  it('works without the optional deps: RULES assistant, no TON wallet, in-memory alerts', async () => {
    const state: MockState = { ethMark: ETH_MARK, positions: [], fail: {} };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-plus-bare-'));
    tmpDirs.push(dir);
    const glint = createGlintServer({
      env: { GLINT_DEMO_PAIR_CODE: '123-456' },
      hl: fakeHl(state).port,
      marketData: createMarketData({ fetchImpl: hlInfoFetch(state) as never, ctxTtlMs: 0, stateTtlMs: 0, sparkTtlMs: 0 }),
      polymarket: async () => polyOk(),
      stt: (req) => transcribePcm(req),
      trackRecord: null,
      pairing: new PairingManager(),
      settings: createSettingsStore({ ceilings: resolveCeilings({}), persist: false }),
      log: () => undefined,
    });
    await glint.ready;
    const server: Server = await new Promise((resolve) => {
      const s = glint.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const h = { baseUrl: typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '', token: null } as Harness;
    try {
      await api(h, 'POST', '/api/pair', { code: '123456' });
      const health = await api<{ assistant: unknown; tonWallet: unknown }>(h, 'GET', '/api/health');
      expect(health.data.assistant).toEqual({ provider: 'RULES', model: null, configured: false });
      expect(health.data.tonWallet).toEqual({ configured: false });
      const ask = await api<{ answer: AskAnswer }>(h, 'POST', '/api/ask', { question: 'sol price?' });
      expect(ask.data.answer).toMatchObject({ source: 'RULES', model: null, lines: ['SOL $69 | 24h -4.17%', 'Funding +0.125 bp/h (longs pay)', 'Hyperliquid testnet mark.'] });
      const wallet = await api<{ wallet: WalletView }>(h, 'GET', '/api/wallet');
      expect(wallet.data.wallet.status).toBe('NOT_CONFIGURED');
      const alert = await api<{ alert: PriceAlert }>(h, 'POST', '/api/alerts', { text: 'tell me when SOL hits 80' });
      expect(alert.data.alert).toMatchObject({ coin: 'SOL', direction: 'ABOVE' });
      // Without a track record store every caller is unproven.
      expect(glint.getSignals()[0].sizing).toMatchObject({ tier: 'UNPROVEN', notionalUsd: 60 });
    } finally {
      await glint.stop();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

/* ------------------------------ how did it go? --------------------------- */

describe('call outcomes ("how did it go?")', () => {
  const HOUR_MS = 3_600_000;
  const STEP = 15 * 60_000;
  type Health = { outcomeCount: number; actedCallsPending: number };
  const health = async (h: Harness) => (await api<Health>(h, 'GET', '/api/health')).data;
  const outcomes = async (h: Harness) => api<{ ok: boolean; outcomes: CallOutcomeEvent[] }>(h, 'GET', '/api/outcomes', undefined, NO_SESSION);

  /** Candle closes: 1000 until the candle that contains `callAt` + 4h, then `exit`. */
  function closes(callAt: () => number, exit: number) {
    return (_coin: string, t: number) => (t >= Math.floor((callAt() + 4 * HOUR_MS) / STEP) * STEP ? exit : 1000);
  }

  /** Ingests a live call (posted now), waits until the track record has it, and returns the signal. */
  async function liveCall(h: Harness, over: Partial<IncomingTelegramMessage> = {}): Promise<HydratedSignal> {
    const s = await liveSignal(h, { date: Math.floor((Date.now() + h.clock.offset) / 1000), ...over });
    if (s.signal.detectedDirection !== 'NEUTRAL') {
      await vi.waitFor(async () => expect(await h.track.getCall(s.signal.chatId, s.signal.messageId)).not.toBeNull());
    }
    return s;
  }

  async function act(h: Harness, s: HydratedSignal, body: Record<string, unknown>): Promise<ExecutionReceipt> {
    const pv = await api<{ draftFingerprint: string }>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, ...body });
    expect(pv.status).toBe(200);
    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, ...body, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(200);
    return ex.data.receipt;
  }

  /** Moves the clock past the horizon (and the close of its candle) and grades. */
  async function passHorizonAndGrade(h: Harness): Promise<void> {
    h.clock.offset += 4 * HOUR_MS + 20 * 60_000;
    expect((await h.track.resolvePending()).resolved).toBeGreaterThan(0);
  }

  it('emits one call_outcome after the call is graded, with a Telegram message to the paired owner', async () => {
    let callAt = 0;
    const h = await startHarness({ telegram: true, records: { '@MacroDesk': [3, 5] }, candleClose: closes(() => callAt, 1021) });
    await pairViaTelegram(h);
    const s = await liveCall(h);
    callAt = s.signal.timestamp;
    const receipt = await act(h, s, { draftId: entryDraft(s).id });
    expect(receipt).toMatchObject({ status: 'FILLED', sideLabel: 'LONG' });
    expect(await health(h)).toMatchObject({ outcomeCount: 0, actedCallsPending: 1 });

    // Not graded yet: nothing is said, nothing is invented.
    const stream = await openStream(h);
    const sentBefore = h.tg!.sent.length;
    expect(await h.glint.runCallOutcomesOnce()).toEqual([]);
    expect((await outcomes(h)).data.outcomes).toEqual([]);

    await passHorizonAndGrade(h);
    const emitted = await h.glint.runCallOutcomesOnce();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({
      executionId: receipt.executionId,
      signalId: s.signalId,
      sender: '@MacroDesk',
      coin: 'ETH',
      direction: 'LONG',
      movePct: 2.1,
      outcome: 'GREEN',
      horizonHours: 4,
      callerLabel: '@MacroDesk 4/9 green 30d',
      hudLine: 'Your ETH long from @MacroDesk moved +2.1% in 4h',
      at: expect.any(Number),
    });
    expect(emitted[0].hudLine).toMatch(/^[\x20-\x7E]{1,50}$/);
    expect(await stream.waitFor('call_outcome', 1)).toBe(true);
    expect(stream.events<CallOutcomeEvent>('call_outcome')).toEqual(emitted);
    // The outcome message is not an alert: no alert_dm event.
    expect(stream.events('alert_dm')).toHaveLength(0);
    await stream.close();

    const dms = h.tg!.sent.slice(sentBefore);
    expect(dms).toEqual([
      {
        chatId: 77,
        text: 'Glint: your ETH long from @MacroDesk moved +2.1% in 4 hours (green). @MacroDesk is now 4 of 9 green. This is the market move after the call, not your PnL.',
        replyTo: undefined,
      },
    ]);

    // Once per execution.
    expect(await h.glint.runCallOutcomesOnce()).toEqual([]);
    expect(h.tg!.sent.length).toBe(sentBefore + 1);
    expect(await health(h)).toMatchObject({ outcomeCount: 1, actedCallsPending: 0 });
    const list = await outcomes(h);
    expect(list.status).toBe(200);
    expect(list.data).toEqual({ ok: true, outcomes: emitted });
    // The message used one slot of the alert-message cap.
    expect((await api<{ alertDm: { attemptedLast10Min: number; sentLast10Min: number } }>(h, 'GET', '/api/health')).data.alertDm).toMatchObject({ attemptedLast10Min: 1, sentLast10Min: 1 });
  });

  it('a red call, a paper trade and an entry against the call are worded as "the call", newest first', async () => {
    let callAt = 0;
    const h = await startHarness({ telegram: true, candleClose: closes(() => callAt, 985) });
    await pairViaTelegram(h);
    const s = await liveCall(h);
    callAt = s.signal.timestamp;
    const paper = await act(h, s, { draftId: 2 });
    expect(paper.status).toBe('PAPER_LOGGED');
    h.clock.offset += 1000;
    const fade = await act(h, s, { draftId: 'voice', voiceTranscript: 'Short ETH 80' });
    expect(fade).toMatchObject({ status: 'FILLED', sideLabel: 'SHORT' });
    expect((await health(h)).actedCallsPending).toBe(2);

    await passHorizonAndGrade(h);
    const sentBefore = h.tg!.sent.length;
    const emitted = await h.glint.runCallOutcomesOnce();
    expect(emitted.map((e) => e.executionId)).toEqual([paper.executionId, fade.executionId]);
    for (const e of emitted) {
      // The grade is the call's (long, -1.5%), whatever side the wearer took.
      expect(e).toMatchObject({ direction: 'LONG', movePct: -1.5, outcome: 'RED', callerLabel: '@MacroDesk 0/1 green 30d', hudLine: 'ETH long call from @MacroDesk moved -1.5% in 4h' });
    }
    expect(h.tg!.sent.slice(sentBefore).map((m) => m.text)).toEqual(
      Array(2).fill('Glint: the ETH long call from @MacroDesk that you acted on moved -1.5% in 4 hours (red). @MacroDesk is now 0 of 1 green. This is the market move after the call, not your PnL.'),
    );
    expect((await outcomes(h)).data.outcomes.map((e) => e.executionId)).toEqual([fade.executionId, paper.executionId]);
  });

  it('not for demo, manual or neutral signals, a reply-only action, or an entry on another coin', async () => {
    // Demo seeds (no Telegram bot, demo pairing).
    const demo = await startHarness();
    await pairDemo(demo);
    const seed = demo.glint.getSignals().find((x) => x.signal.detectedDirection !== 'NEUTRAL' && x.smartDrafts.some((d) => d.actionType === 'HL_ORDER_AND_TG_REPLY'))!;
    expect((await act(demo, seed, { draftId: entryDraft(seed).id })).demoSignal).toBe(true);
    expect((await health(demo)).actedCallsPending).toBe(0);

    const h = await startHarness({ telegram: true });
    await pairViaTelegram(h);
    // Manual inject.
    const inj = await api<{ hydrated: HydratedSignal }>(h, 'POST', '/api/signals/inject', { rawText: 'ETH long here', senderHandle: '@me' });
    expect(inj.status).toBe(200);
    expect((await act(h, inj.data.hydrated, { draftId: entryDraft(inj.data.hydrated).id })).status).toBe('FILLED');
    // A live message with a ticker but no direction.
    await api(h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ noiseFilter: { enabled: false } }) }, miniAppAuth());
    const neutral = await liveCall(h, { messageId: 60, text: 'ETH funding just flipped' });
    expect(neutral.signal.detectedDirection).toBe('NEUTRAL');
    expect((await act(h, neutral, { draftId: 'voice', voiceTranscript: 'Long ETH 80' })).status).toBe('FILLED');
    // A real directional call, but the wearer only replied, or traded another coin.
    const call = await liveCall(h, { messageId: 61 });
    expect((await act(h, call, { draftId: 'voice', voiceTranscript: 'reply watching this one' })).status).toBe('REPLY_SENT');
    expect((await act(h, call, { draftId: 'voice', voiceTranscript: 'Long SOL 80' })).coin).toBe('SOL');
    expect(await health(h)).toMatchObject({ outcomeCount: 0, actedCallsPending: 0 });
    expect(await h.glint.runCallOutcomesOnce()).toEqual([]);
  });

  it('the Telegram message respects the alert-message setting, operator switch and rate cap; the event is still emitted', async () => {
    let callAt = 0;
    const run = async (opts: HarnessOptions, prepare?: (h: Harness) => Promise<void>) => {
      const h = await startHarness({ telegram: true, candleClose: closes(() => callAt, 1021), ...opts });
      await pairViaTelegram(h);
      const s = await liveCall(h);
      callAt = s.signal.timestamp;
      await act(h, s, { draftId: entryDraft(s).id });
      await passHorizonAndGrade(h);
      await prepare?.(h);
      const before = h.tg!.sent.length;
      const emitted = await h.glint.runCallOutcomesOnce();
      return { h, emitted, dms: h.tg!.sent.slice(before) };
    };

    const off = await run({}, async (h) => {
      await api(h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ alerts: { telegramDm: false } }) }, miniAppAuth());
    });
    expect(off.emitted).toHaveLength(1);
    expect(off.dms).toEqual([]);
    expect(off.h.logs.some((l) => /no Telegram message \(SETTING_OFF\)/.test(l))).toBe(true);
    // Still once: switching the setting back on does not send it later.
    await api(off.h, 'POST', '/api/miniapp/settings', { settings: settingsWith({ alerts: { telegramDm: true } }) }, miniAppAuth());
    expect(await off.h.glint.runCallOutcomesOnce()).toEqual([]);
    expect(off.h.tg!.sent.filter((m) => m.chatId === 77 && /moved/.test(m.text))).toEqual([]);

    const operatorOff = await run({ env: { GLINT_ALERT_TELEGRAM_DM: '0' } });
    expect(operatorOff.emitted).toHaveLength(1);
    expect(operatorOff.dms).toEqual([]);

    // The cap is shared with the alerts: six fired price alerts in the window leave no room.
    const capped = await run({}, async (h) => {
      for (let i = 0; i < ALERT_DM_LIMIT.max; i += 1) {
        expect((await api(h, 'POST', '/api/alerts', { text: `tell me when ETH hits ${1700 + i}` })).status).toBe(200);
      }
      h.state.ethMark = 1800;
      const fired = await h.glint.runPriceAlertsOnce();
      expect(fired.filter((e) => e.telegramDm?.delivered === true)).toHaveLength(ALERT_DM_LIMIT.max);
    });
    expect(capped.emitted).toHaveLength(1);
    expect(capped.dms).toEqual([]);
    expect(capped.h.logs.some((l) => /no Telegram message \(RATE_LIMITED\)/.test(l))).toBe(true);
  });

  it('survives a restart: the waiting list is persisted and the outcome is still reported once', async () => {
    let callAt = 0;
    const a = await startHarness({ telegram: true, persistActedCalls: true, candleClose: closes(() => callAt, 1021) });
    await pairViaTelegram(a);
    const s = await liveCall(a);
    callAt = s.signal.timestamp;
    const receipt = await act(a, s, { draftId: entryDraft(s).id });
    const file = path.join(a.dir, 'acted_calls.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; pending: ActedCall[]; outcomes: CallOutcomeEvent[] };
    expect(saved).toMatchObject({ version: 1, outcomes: [] });
    expect(saved.pending).toEqual([
      { executionId: receipt.executionId, signalId: s.signalId, chatId: '-1001', messageId: 42, sender: '@MacroDesk', coin: 'ETH', direction: 'LONG', sameSide: true, actedAt: receipt.timestamp },
    ]);
    await a.close();
    harnesses.splice(harnesses.indexOf(a), 1);

    // "Restart": a new server over the same data files, later.
    const b = await startHarness({ telegram: true, persistActedCalls: true, dataDir: a.dir, candleClose: closes(() => callAt, 1021) });
    expect((await health(b)).actedCallsPending).toBe(1);
    await pairViaTelegram(b);
    await passHorizonAndGrade(b);
    const emitted = await b.glint.runCallOutcomesOnce();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ executionId: receipt.executionId, movePct: 2.1, outcome: 'GREEN' });
    expect(b.tg!.sent.filter((m) => m.chatId === 77 && /moved \+2\.1% in 4 hours/.test(m.text))).toHaveLength(1);
    await b.close();
    harnesses.splice(harnesses.indexOf(b), 1);

    // And after another restart it is an outcome, not a waiting entry: never reported twice.
    const c = await startHarness({ telegram: true, persistActedCalls: true, dataDir: a.dir });
    expect(await health(c)).toMatchObject({ outcomeCount: 1, actedCallsPending: 0 });
    expect((await outcomes(c)).data.outcomes).toEqual(emitted);
    expect(await c.glint.runCallOutcomesOnce()).toEqual([]);
  });

  it('drops a waiting entry after 48 hours without a grade, or when the call can never be graded', async () => {
    // No candles are served: the call stays ungraded.
    const h = await startHarness({ telegram: true });
    await pairViaTelegram(h);
    const s = await liveCall(h);
    await act(h, s, { draftId: entryDraft(s).id });
    h.clock.offset += ACTED_CALL_MAX_AGE_MS - 60_000;
    expect(await h.glint.runCallOutcomesOnce()).toEqual([]);
    expect((await health(h)).actedCallsPending).toBe(1);
    h.clock.offset += 2 * 60_000;
    expect(await h.glint.runCallOutcomesOnce()).toEqual([]);
    expect(await health(h)).toMatchObject({ outcomeCount: 0, actedCallsPending: 0 });
    expect(h.logs.some((l) => /dropped 1 acted call/.test(l))).toBe(true);

    // The track record gave up on the call (no candles on mainnet): nothing to report, entry removed.
    const g = await startHarness({ telegram: true, persistActedCalls: true });
    await pairViaTelegram(g);
    const s2 = await liveCall(g);
    await act(g, s2, { draftId: entryDraft(s2).id });
    const trFile = path.join(g.dir, 'tr.json');
    await vi.waitFor(() => expect(fs.existsSync(trFile)).toBe(true));
    const stored = JSON.parse(fs.readFileSync(trFile, 'utf8')) as { calls: StoredCall[] };
    expect(stored.calls).toHaveLength(1);
    await g.close();
    harnesses.splice(harnesses.indexOf(g), 1);
    fs.writeFileSync(trFile, JSON.stringify({ version: 1, calls: stored.calls.map((c) => ({ ...c, status: 'UNRESOLVABLE', lastError: 'NO_CANDLES' })) }));
    const g2 = await startHarness({ telegram: true, dataDir: g.dir, persistActedCalls: true });
    expect((await health(g2)).actedCallsPending).toBe(1);
    expect(await g2.glint.runCallOutcomesOnce()).toEqual([]);
    expect(await health(g2)).toMatchObject({ outcomeCount: 0, actedCallsPending: 0 });
    expect(JSON.parse(fs.readFileSync(path.join(g.dir, 'acted_calls.json'), 'utf8'))).toEqual({ version: 1, pending: [], outcomes: [] });
  });

  it('acted calls store: round trip, tolerant load, 48-hour prune, at most 20 outcomes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-acted-'));
    tmpDirs.push(dir);
    const filePath = path.join(dir, 'nested', 'acted_calls.json');
    const entry = (n: number, actedAt: number): ActedCall => ({ executionId: `exe_${n}`, signalId: `-1001:${n}`, chatId: '-1001', messageId: n, sender: '@x', coin: 'ETH', direction: 'LONG', sameSide: true, actedAt });
    const outcome = (n: number, at: number): CallOutcomeEvent => ({
      executionId: `exe_${n}`, signalId: `-1001:${n}`, sender: '@x', coin: 'ETH', direction: 'LONG', movePct: 2.1, outcome: 'GREEN', horizonHours: 4, callerLabel: '@x 1/1 green 30d', hudLine: 'Your ETH long from @x moved +2.1% in 4h', at,
    });

    const store = createActedCallsStore({ filePath });
    expect(store.add(entry(1, 1000))).toBe(true);
    expect(store.add(entry(1, 1000))).toBe(false); // once per execution
    expect(store.add(entry(2, 2000))).toBe(true);
    expect(store.add({ ...entry(3, 3000), direction: 'NEUTRAL' as never })).toBe(false);
    expect(createActedCallsStore({ filePath }).pending()).toEqual([entry(1, 1000), entry(2, 2000)]);

    expect(store.complete(outcome(1, 5000))).toBe(true);
    expect(store.complete(outcome(1, 6000))).toBe(false);
    const reloaded = createActedCallsStore({ filePath });
    expect(reloaded.pending()).toEqual([entry(2, 2000)]);
    expect(reloaded.outcomes()).toEqual([outcome(1, 5000)]);
    expect(reloaded.add(entry(1, 1000))).toBe(false); // already reported

    expect(reloaded.prune(2000 + ACTED_CALL_MAX_AGE_MS)).toBe(0);
    expect(reloaded.prune(2000 + ACTED_CALL_MAX_AGE_MS + 1)).toBe(1);
    expect(createActedCallsStore({ filePath }).pending()).toEqual([]);

    for (let n = 10; n < 35; n += 1) {
      store.add(entry(n, n));
      store.complete(outcome(n, 10_000 + n));
    }
    expect(store.outcomes()).toHaveLength(20);
    expect(store.outcomes()[0].executionId).toBe('exe_34');

    // Broken or partly invalid files never crash the server.
    fs.writeFileSync(filePath, '{ not json');
    expect(createActedCallsStore({ filePath }).pending()).toEqual([]);
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, pending: [entry(7, 7), { executionId: 'bad' }, null, entry(7, 7)], outcomes: 'nope' }));
    const tolerant = createActedCallsStore({ filePath });
    expect(tolerant.pending()).toEqual([entry(7, 7)]);
    expect(tolerant.outcomes()).toEqual([]);
    // persist: false never touches the disk.
    const memory = createActedCallsStore({ filePath: path.join(dir, 'never.json'), persist: false });
    memory.add(entry(1, 1));
    expect(fs.existsSync(path.join(dir, 'never.json'))).toBe(false);
  });

  it('texts say "moved", stay ASCII and fit the HUD line', () => {
    const base = { coin: 'ETH', direction: 'SHORT' as const, sender: '@AVeryLongTelegramHandleIndeed', movePct: -12.345, horizonHours: 4, sameSide: true };
    const line = callOutcomeHudLine(base);
    expect(line).toBe('Your ETH short from @AVeryLong~ moved -12.3% in 4h');
    expect(line.length).toBe(50);
    expect(callOutcomeHudLine({ ...base, sender: '@x', movePct: 2.14, direction: 'LONG' })).toBe('Your ETH long from @x moved +2.1% in 4h');
    expect(callOutcomeHudLine({ ...base, sender: '@x', movePct: 0, sameSide: false })).toBe('ETH short call from @x moved 0.0% in 4h');
    const dm = callOutcomeDmText({ ...base, sender: '@x', movePct: 2.14, direction: 'LONG', outcome: 'GREEN' }, { green: 4, total: 9 });
    expect(dm).toBe('Glint: your ETH long from @x moved +2.1% in 4 hours (green). @x is now 4 of 9 green. This is the market move after the call, not your PnL.');
    expect(callOutcomeDmText({ ...base, sender: '@x', outcome: 'RED', horizonHours: 1 }, null)).toBe(
      'Glint: your ETH short from @x moved -12.3% in 1 hour (red). This is the market move after the call, not your PnL.',
    );
    for (const text of [line, dm]) {
      expect(text).toMatch(/^[\x20-\x7E]+$/);
      expect(text).toMatch(/moved/);
      expect(text).not.toMatch(/profit|gain|earned|made|lost|you are up|you are down/i);
    }
  });
});

/* ------------------------------ Trust Wallet ----------------------------- */

describe('Trust Wallet', () => {
  /** The wearer's own (read-only) address, and two payees. All valid EIP-55, none a real account of ours. */
  const OWN = '0x650b5E446EdabaD7EBa7FA7BB2F6119B2630bFBB';
  const CHAT_PAYEE = '0x1234567890AbcdEF1234567890aBcdef12345678';
  const CONFIG_PAYEE = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
  const USDC_ARB = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
  type Chain = TrustChainBalances;

  function usdcArb(units: bigint, over: Partial<Chain> = {}): Chain {
    return {
      chain: 'arbitrum',
      label: 'Arbitrum',
      chainId: 42161,
      status: 'LIVE',
      blockNumber: 300_000_000,
      holdings: [
        { chain: 'arbitrum', asset: 'ETH', native: true, contract: null, decimals: 18, decimalsSource: 'KNOWN', balanceUnits: String(10n ** 16n), balance: 0.01, usdValue: null },
        { chain: 'arbitrum', asset: 'USDC', native: false, contract: USDC_ARB, decimals: 6, decimalsSource: 'CONTRACT', balanceUnits: units.toString(), balance: Number(units) / 1e6, usdValue: Number(units) / 1e6 },
      ],
      missing: [],
      notes: [],
      rpcHost: 'arb1.arbitrum.io',
      fetchedAt: Date.now(),
      error: null,
      ...over,
    };
  }

  function downArb(error = 'RPC HTTP 429'): Chain {
    return { ...usdcArb(0n), status: 'UNAVAILABLE', blockNumber: null, holdings: [], fetchedAt: null, error };
  }

  /** A stand-in reader: serves `box.chains`, records the marks it was given. */
  function fakeTrust(chains: Chain[]) {
    const box = { chains, marks: [] as TrustNativeMarks[] };
    const reader: TrustWalletReader = {
      configured: true,
      address: OWN,
      read: async (m) => {
        box.marks.push(m);
        const live = box.chains.filter((c) => c.status === 'LIVE').length;
        return {
          status: live === box.chains.length ? 'LIVE' : live > 0 ? 'PARTIAL' : 'UNAVAILABLE',
          address: OWN,
          chains: box.chains.map((c) => ({ ...c, holdings: c.holdings.map((h) => ({ ...h, usdValue: h.asset === 'ETH' ? (m.ETH === null ? null : h.balance * m.ETH) : h.usdValue })) })),
          error: live === box.chains.length ? null : 'Arbitrum: down',
        };
      },
    };
    return { box, reader };
  }

  type Preview = { draft: SmartDraft; draftFingerprint: string; safety: { passed: boolean; rejectCode: string | null; hudSummaryLine: string; checks: Array<{ id: string; passed: boolean; detail: string }> } };

  async function trustCard(h: Harness, text: string): Promise<HydratedSignal> {
    const s = await liveSignal(h, { text, messageId: 900 + Math.floor(Math.random() * 1000) });
    await pairViaTelegram(h);
    return s;
  }

  it('GET /api/wallet carries the Trust section, valued with the server marks, and its HUD line', async () => {
    const t = fakeTrust([usdcArb(310_000_000n)]);
    const h = await startHarness({ trustWallet: t.reader });
    const r = await api<{ wallet: WalletView }>(h, 'GET', '/api/wallet');
    expect(r.status).toBe(200);
    const w = r.data.wallet;
    expect(t.box.marks.at(-1)).toEqual({ ETH: ETH_MARK, BNB: null }); // no BNB market in the mock: unpriced, not guessed
    expect(w.trust).toMatchObject({ status: 'LIVE', address: OWN, totalUsd: Math.round((310 + 0.01 * ETH_MARK) * 100) / 100, totalUsdComplete: true });
    expect(w.trust!.chains[0]).toMatchObject({ chain: 'arbitrum', blockNumber: 300_000_000, status: 'LIVE' });
    expect(w.hudLines.at(-1)).toBe('Trust $327: 310 USDC arb, 0.01 ETH arb');
    for (const l of w.hudLines) expect(l).toMatch(/^[\x20-\x7E]{1,50}$/);
  });

  it('a payment that names an EVM chain and address becomes a Trust Wallet draft, end to end through preview and execute', async () => {
    const t = fakeTrust([usdcArb(310_000_000n)]);
    const h = await startHarness({ telegram: true, trustWallet: t.reader, env: { GLINT_PAYMENT_LINKS: 'live' } });
    const s = await trustCard(h, `send 50 USDC on Arbitrum to ${CHAT_PAYEE}`);
    expect(s.invoice).toMatchObject({ amount: 50, asset: 'USDC', trust: { chain: 'arbitrum', chainAssumed: false, address: CHAT_PAYEE } });
    expect(s.gramWallet).toMatchObject({ linkStatus: 'READY', hudLine: 'PAY 50 USDC (Arbitrum) to 0x1234...5678 via Trust' });
    expect(s.gramWallet.trust).toMatchObject({ chain: 'arbitrum', assetId: `c10042221_t${USDC_ARB}`, recipientSource: 'MESSAGE', amount: '50' });
    const d3 = s.smartDrafts[2];
    expect(d3.hudLine).toBe('3. PAY 50 USDC (arb) to 0x1234...5678 via Trust');
    expect(d3.orderSpec).toMatchObject({ venue: 'TRUST_WALLET', notionalUsd: 50, payment: { chain: 'arbitrum', asset: 'USDC', amount: '50', recipient: CHAT_PAYEE, recipientSource: 'MESSAGE' } });

    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(pv.status).toBe(200);
    expect(pv.data.draftFingerprint).toBe(`GRAM_TRANSFER_AND_TG_REPLY|TRUST_WALLET|ETH|B|$50|1x|pay=arbitrum:USDC:50:${CHAT_PAYEE.toLowerCase()}`);
    expect(pv.data.safety.passed).toBe(true);
    expect(pv.data.safety.checks).toHaveLength(10);
    expect(pv.data.safety.checks.at(-1)).toEqual({ id: 'WALLET_BALANCE_COVERS_PAYMENT', name: 'Wallet Balance Covers Payment', passed: true, detail: 'Trust balance 310 USDC >= 50 USDC on Arbitrum' });
    expect(pv.data.safety.hudSummaryLine).toMatch(/^RISK PASS: 10\/10 CHECKS/);

    // A confirmed fingerprint for another recipient is not this payment.
    const stale = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3, draftFingerprint: pv.data.draftFingerprint.replace(CHAT_PAYEE.toLowerCase(), CONFIG_PAYEE.toLowerCase()) });
    expect(stale.status).toBe(409);
    expect(stale.data.error).toBe('DRAFT_CHANGED');

    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(200);
    const rc = ex.data.receipt;
    expect(rc).toMatchObject({ status: 'LINK_READY', venue: 'TRUST_WALLET', sideLabel: 'PAY', ton: null });
    const link = `https://link.trustwallet.com/send?asset=c10042221_t${USDC_ARB}&address=${CHAT_PAYEE}&amount=50`;
    expect(rc.trust).toMatchObject({
      chain: 'arbitrum',
      asset: 'USDC',
      amount: '50',
      usdValue: 50,
      recipientAddress: CHAT_PAYEE,
      recipientSource: 'MESSAGE',
      chainAssumed: false,
      trustLink: link,
      trustUri: link.replace('https://link.trustwallet.com/', 'trust://'),
      balanceChecked: '310 USDC',
      dmDelivered: true,
    });
    expect(rc.warnings.join()).toMatch(/RECIPIENT_FROM_MESSAGE/);
    // The link went to the paired owner's DM only; the group got the plain reply.
    const dm = h.tg!.sent.find((m) => m.chatId === 77)!;
    expect(dm.text).toBe(`Glint payment link (Trust Wallet): PAY 50 USDC (Arbitrum) to 0x1234...5678 via Trust\n${link}`);
    const group = h.tg!.sent.find((m) => m.chatId === '-1001')!;
    expect(group.text).toBe('Glint: settling 50 USDC on Arbitrum via a Trust Wallet link (signing on my phone)');
    expect(group.text).not.toContain('trustwallet');
    // Nothing was sent anywhere else: Glint only built a link.
    expect(h.hl.placed).toHaveLength(0);
  });

  it('the configured recipient wins over an address typed in the chat', async () => {
    const h = await startHarness({ telegram: true, env: { GLINT_TRUST_RECIPIENT_ADDRESS: CONFIG_PAYEE.toLowerCase() } });
    const s = await trustCard(h, `pay 20 USDT on base to ${CHAT_PAYEE}`);
    expect(s.gramWallet.trust).toMatchObject({ recipientAddress: CONFIG_PAYEE, recipientSource: 'CONFIG' });
    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(pv.data.draft.orderSpec!.payment).toMatchObject({ recipient: CONFIG_PAYEE, recipientSource: 'CONFIG' });
    const ex = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.data.receipt.trust).toMatchObject({ recipientAddress: CONFIG_PAYEE, recipientSource: 'CONFIG' });
    // Default (paper) mode: logged only, no wallet link, no DM.
    expect(ex.data.receipt.status).toBe('PAPER_LOGGED');
    expect(ex.data.receipt.trust).toMatchObject({ trustLink: '', trustUri: '', dmDelivered: false });
    expect(h.tg!.sent.filter((m) => m.chatId === 77)).toHaveLength(0);
    expect(ex.data.receipt.warnings.join()).not.toMatch(/RECIPIENT_FROM_MESSAGE/);
  });

  it('an invalid configured recipient is never used, and health says why', async () => {
    const bad = CONFIG_PAYEE.replace('fB69', 'Fb69');
    const h = await startHarness({ env: { GLINT_TRUST_RECIPIENT_ADDRESS: bad } });
    const health = (await api<{ trustWallet: { recipientConfigured: boolean; recipientError: string } }>(h, 'GET', '/api/health')).data;
    expect(health.trustWallet.recipientConfigured).toBe(false);
    expect(health.trustWallet.recipientError).toMatch(/checksum/);
  });

  it('no recipient anywhere: the card says so and execute refuses', async () => {
    const h = await startHarness({ telegram: true });
    const s = await trustCard(h, 'settle 180 USDT on Arbitrum');
    expect(s.gramWallet).toMatchObject({ linkStatus: 'NO_RECIPIENT', hudLine: 'No EVM wallet address for 180 USDT' });
    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    const ex = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(409);
    expect(ex.data.error).toBe('TRUST_RECIPIENT_MISSING');
    expect(h.tg!.sent.filter((m) => m.chatId === 77)).toHaveLength(0);
  });

  it('the USD cap uses $1 for stablecoins and the server ETH mark; BNB without a server price is refused', async () => {
    const h = await startHarness({ telegram: true });
    const big = await trustCard(h, `pay 0.5 ETH on base to ${CHAT_PAYEE}`);
    const pvBig = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: big.signalId, draftId: 3 });
    expect(pvBig.data.safety.passed).toBe(false);
    expect(pvBig.data.safety.rejectCode).toBe('MAX_NOTIONAL_CAP');
    // The cap is the harness's effective one (the default notional cap of the settings).
    const cap = pvBig.data.safety.checks.find((c) => c.id === 'MAX_NOTIONAL_CAP')!;
    expect(cap.detail.startsWith(`$${(0.5 * ETH_MARK).toFixed(0)} exceeds $`)).toBe(true);

    const small = await trustCard(h, `pay 0.1 ETH on base to ${CHAT_PAYEE}`);
    const pvSmall = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: small.signalId, draftId: 3 });
    expect(pvSmall.data.safety.passed).toBe(true);
    expect(pvSmall.data.safety.checks.find((c) => c.id === 'MAX_NOTIONAL_CAP')!.detail.startsWith(`$${(0.1 * ETH_MARK).toFixed(0)} <= $`)).toBe(true);

    const usdc = await trustCard(h, `send 600 USDC on Arbitrum to ${CHAT_PAYEE}`);
    expect((await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: usdc.signalId, draftId: 3 })).data.safety.rejectCode).toBe('MAX_NOTIONAL_CAP');

    const bnb = await trustCard(h, `send 0.2 BNB on bsc to ${CHAT_PAYEE}`);
    const pvBnb = await api<{ error: string; message: string }>(h, 'POST', '/api/execute/preview', { signalId: bnb.signalId, draftId: 3 });
    expect(pvBnb.status).toBe(502);
    expect(pvBnb.data.error).toBe('TRUST_PRICE_UNAVAILABLE');
    expect(pvBnb.data.message).toMatch(/No BNB price/);
  });

  it('balance check: blocks when the LIVE balance is short, passes "not checked" when it is unknown', async () => {
    const t = fakeTrust([usdcArb(40_000_000n)]);
    const h = await startHarness({ telegram: true, trustWallet: t.reader });
    const s = await trustCard(h, `send 180 USDC on Arbitrum to ${CHAT_PAYEE}`);
    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(pv.data.safety.passed).toBe(false);
    expect(pv.data.safety.rejectCode).toBe('WALLET_BALANCE_COVERS_PAYMENT');
    expect(pv.data.safety.checks.at(-1)!.detail).toBe('TRUST BALANCE 40 USDC < 180 USDC on Arbitrum');
    const ex = await api<{ error: string }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3, draftFingerprint: pv.data.draftFingerprint });
    expect(ex.status).toBe(400);
    expect(ex.data.error).toBe('WALLET_BALANCE_COVERS_PAYMENT');
    expect(h.tg!.sent.filter((m) => m.chatId === 77)).toHaveLength(0);

    // The RPC for that chain is down: the check passes and says why (the wallet refuses an overdraft itself).
    t.box.chains = [downArb('timeout after 3000 ms')];
    const pv2 = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(pv2.data.safety.passed).toBe(true);
    expect(pv2.data.safety.checks.at(-1)!.detail).toBe('balance not checked: Arbitrum RPC unavailable: timeout after 3000 ms');
    const ex2 = await api<{ receipt: ExecutionReceipt }>(h, 'POST', '/api/execute', { signalId: s.signalId, draftId: 3, draftFingerprint: pv2.data.draftFingerprint });
    expect(ex2.data.receipt.trust!.balanceChecked).toBeNull();
    expect(ex2.data.receipt.warnings.join()).toMatch(/BALANCE_NOT_CHECKED/);
    // A paper payment is never signed, so its warnings do not say so.
    expect(ex2.data.receipt.warnings.join(' ')).not.toMatch(/signing|link pays/);
  });

  it('without GLINT_TRUST_WALLET_ADDRESS the balance check passes as not checked', async () => {
    const h = await startHarness({ telegram: true });
    const s = await trustCard(h, `send 10 USDC on Arbitrum to ${CHAT_PAYEE}`);
    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(pv.data.safety.checks.at(-1)).toMatchObject({ id: 'WALLET_BALANCE_COVERS_PAYMENT', passed: true, detail: 'balance not checked: GLINT_TRUST_WALLET_ADDRESS not set' });
  });

  it('"pay 50 usdc on arbitrum" on a Trust card compiles to the Trust draft with the spoken amount', async () => {
    const h = await startHarness({ telegram: true, trustWallet: fakeTrust([usdcArb(310_000_000n)]).reader });
    const s = await trustCard(h, `send 180 USDC on Arbitrum to ${CHAT_PAYEE}`);
    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 'voice', voiceTranscript: 'pay 50 usdc on arbitrum' });
    expect(pv.status).toBe(200);
    expect(pv.data.draft.orderSpec).toMatchObject({ venue: 'TRUST_WALLET', notionalUsd: 50, payment: { chain: 'arbitrum', asset: 'USDC', amount: '50' } });
    // Default (paper) mode: the first form ends with "paper" (47 characters), so it fits.
    expect(pv.data.draft.hudLine).toBe('VOICE: PAY 50 USDC (arb) to 0x1234...5678 paper');
    expect(pv.data.safety.passed).toBe(true);
  });

  it('the TON path is unchanged: "settle 180 USDT" is still a TON draft with nine checks', async () => {
    const h = await startHarness({ telegram: true });
    const s = await trustCard(h, 'settle 180 USDT');
    expect(s.invoice).toEqual({ amount: 180, asset: 'USDT', matched: 'settle 180 USDT' });
    expect(s.gramWallet.trust).toBeUndefined();
    expect(s.smartDrafts[2].orderSpec).toMatchObject({ venue: 'GRAM_WALLET_TON', coin: 'TON', notionalUsd: 180 });
    expect(s.smartDrafts[2].orderSpec!.payment).toBeUndefined();
    const pv = await api<Preview>(h, 'POST', '/api/execute/preview', { signalId: s.signalId, draftId: 3 });
    expect(pv.data.safety.checks).toHaveLength(9);
    expect(pv.data.draftFingerprint).toBe('GRAM_TRANSFER_AND_TG_REPLY|GRAM_WALLET_TON|TON|B|$180|1x');
  });

  it('wallet_received: fires once on an increase, never on the first read, an error, a down chain or a decrease', async () => {
    const t = fakeTrust([usdcArb(100_000_000n)]);
    const h = await startHarness({ telegram: true, trustWallet: t.reader });
    await pairViaTelegram(h);
    const stream = await openStream(h);

    expect(await h.glint.runWalletWatchOnce()).toEqual([]); // first read: baseline only
    expect(await h.glint.runWalletWatchOnce()).toEqual([]); // same balance

    t.box.chains = [usdcArb(280_000_000n, { blockNumber: 300_000_100 })];
    const fired = await h.glint.runWalletWatchOnce();
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ chain: 'arbitrum', chainLabel: 'Arbitrum', asset: 'USDC', amount: 180, newBalance: 280, hudLine: 'RECEIVED 180 USDC on Arbitrum (Trust)', id: 'wr_arbitrum_USDC_280000000' });
    expect(fired[0].telegramDm).toMatchObject({ attempted: true });
    expect(await stream.waitFor('wallet_received')).toBe(true);
    const dm = h.tg!.sent.filter((m) => m.chatId === 77);
    expect(dm).toHaveLength(1);
    expect(dm[0].text).toBe(`Glint: your Trust Wallet 0x650b...bFBB received 180 USDC on Arbitrum (block 300000100). New balance 280 USDC. Read from the chain; Glint never moves funds.`);
    expect(await h.glint.runWalletWatchOnce()).toEqual([]); // no change: nothing again

    // Decrease: nothing.
    t.box.chains = [usdcArb(200_000_000n)];
    expect(await h.glint.runWalletWatchOnce()).toEqual([]);
    // The chain goes down, then comes back higher: not an increase "since the last read" of that chain.
    t.box.chains = [downArb()];
    expect(await h.glint.runWalletWatchOnce()).toEqual([]);
    t.box.chains = [usdcArb(900_000_000n)];
    expect(await h.glint.runWalletWatchOnce()).toEqual([]);
    // A reader that throws: nothing, and the next normal increase still fires.
    const read = t.reader.read;
    (t.reader as { read: TrustWalletReader['read'] }).read = async () => {
      throw new Error('boom');
    };
    expect(await h.glint.runWalletWatchOnce()).toEqual([]);
    (t.reader as { read: TrustWalletReader['read'] }).read = read;
    expect(await h.glint.runWalletWatchOnce()).toEqual([]); // baseline again after the error
    t.box.chains = [usdcArb(905_000_000n)];
    expect(await h.glint.runWalletWatchOnce()).toHaveLength(1);

    // Kept on the wallet view, newest first.
    const w = (await api<{ wallet: WalletView }>(h, 'GET', '/api/wallet')).data.wallet;
    expect(w.trust!.received.map((e) => e.amount)).toEqual([5, 180]);
    await stream.close();
  });

  it('wallet_received respects the alert-message gate: no DM in demo pairing, the event still fires', async () => {
    const t = fakeTrust([usdcArb(1_000_000n)]);
    const h = await startHarness({ trustWallet: t.reader });
    await pairDemo(h);
    await h.glint.runWalletWatchOnce();
    t.box.chains = [usdcArb(2_000_000n)];
    const [e] = await h.glint.runWalletWatchOnce();
    expect(e.telegramDm).toEqual({ attempted: false, delivered: null, error: null, skippedReason: 'NO_TELEGRAM_BOT' });

    // With a bot but the wearer's setting off: no message either.
    const t2 = fakeTrust([usdcArb(1_000_000n)]);
    const h2 = await startHarness({ telegram: true, trustWallet: t2.reader, env: { GLINT_ALERT_TELEGRAM_DM: '0' } });
    await pairViaTelegram(h2);
    await h2.glint.runWalletWatchOnce();
    t2.box.chains = [usdcArb(3_000_000n)];
    const [e2] = await h2.glint.runWalletWatchOnce();
    expect(e2.telegramDm!.skippedReason).toBe('OPERATOR_OFF');
    expect(h2.tg!.sent.filter((m) => m.chatId === 77)).toHaveLength(0);
  });

  it('runWalletWatchOnce does nothing without an address', async () => {
    const h = await startHarness();
    expect(await h.glint.runWalletWatchOnce()).toEqual([]);
  });

  it('health: trustWallet { configured, status, chains }', async () => {
    const off = await startHarness();
    type H = { trustWallet: { configured: boolean; status: string; chains: Record<string, string> }; integrations: { trustWallet: unknown } };
    const a = (await api<H>(off, 'GET', '/api/health')).data;
    expect(a.trustWallet).toMatchObject({ configured: false, status: 'NOT_CONFIGURED', chains: {} });
    expect(a.integrations.trustWallet).toEqual(a.trustWallet);

    const on = await startHarness({ trustWallet: fakeTrust([usdcArb(1n), downArb()].map((c, i) => (i === 1 ? { ...c, chain: 'base', label: 'Base' } : c))).reader });
    expect((await api<H>(on, 'GET', '/api/health')).data.trustWallet).toMatchObject({ configured: true, status: 'NOT_READ' });
    const b = (await api<H>(on, 'GET', '/api/health?probe=1')).data;
    expect(b.trustWallet).toMatchObject({ configured: true, status: 'PARTIAL', chains: { arbitrum: 'LIVE', base: 'UNAVAILABLE' } });
    on.glint.start();
    expect(on.logs.find((l) => l.includes('assistant='))).toContain('trust-wallet=configured');
  });
});
