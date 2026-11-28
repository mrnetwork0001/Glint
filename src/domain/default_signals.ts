import { buildSmartDraftsForSignal, type DraftOptions } from './voice_compiler.ts';
import type {
  GramWalletContext,
  HydratedSignal,
  HyperliquidContext,
  PairingSession,
  PolymarketContext,
  TelegramSignal,
} from '../types/glint.ts';

export const WHITELISTED_ORIGINS = {
  HYPERLIQUID_TESTNET: 'https://api.hyperliquid-testnet.xyz',
  POLYMARKET_CLOB: 'https://clob.polymarket.com',
  TELEGRAM_DEEP_LINK: 'https://t.me',
} as const;

/**
 * DEMO pairing session for the offline client preview / simulator only. It is labelled
 * `demo: true`; the server never starts paired and never uses this session.
 */
export const DEFAULT_PAIRING_SESSION: PairingSession = {
  code: '000-000',
  paired: true,
  telegramHandle: '@demo_wearer',
  telegramChatTitle: 'DEMO (offline preview)',
  hlTestnetAgentAddress: '',
  pairedAt: Date.now() - 120_000,
  demo: true,
  source: 'DEMO_BYPASS',
  telegramUserId: null,
  hlTestnetAccountAddress: '',
};

/** The server's initial state: nothing is paired until a real code is verified. */
export const UNPAIRED_SESSION: PairingSession = {
  code: '',
  paired: false,
  telegramHandle: '',
  telegramChatTitle: '',
  hlTestnetAgentAddress: '',
  pairedAt: 0,
  demo: false,
  telegramUserId: null,
  hlTestnetAccountAddress: '',
};

/** Chat id used for every demo seed signal (never a real Telegram chat). */
export const DEMO_CHAT_ID = 'demo';

export function signalIdOf(signal: Pick<TelegramSignal, 'chatId' | 'messageId'>): string {
  return `${signal.chatId}:${signal.messageId}`;
}

export function createHydratedSignal(
  params: {
    signal: TelegramSignal;
    hyperliquid: HyperliquidContext;
    polymarket: PolymarketContext;
    gramWallet: GramWalletContext;
  } & Partial<Omit<HydratedSignal, 'signal' | 'hyperliquid' | 'polymarket' | 'gramWallet' | 'smartDrafts'>>,
  draftOptions?: DraftOptions,
): HydratedSignal {
  const smartDrafts = buildSmartDraftsForSignal(
    params.signal,
    params.hyperliquid,
    params.polymarket,
    params.gramWallet,
    draftOptions,
  );
  return {
    signalId: signalIdOf(params.signal),
    ...params,
    smartDrafts,
  };
}

/**
 * DEMO seed messages (text only). The server hydrates these with REAL Hyperliquid testnet and
 * Polymarket data when GLINT_DEMO_SEED is on; they are always labelled demo and can never be
 * replied to in Telegram (they are not real messages).
 */
export function getDemoSeedMessages(now = Date.now()): TelegramSignal[] {
  return getInitialHydratedSignals(now).map((h) => h.signal);
}

/**
 * Fully static DEMO cards for the offline client preview (simulator without backend).
 * Every number here is made up: `demo: true`, `liveSource: false`, status 'DEMO'.
 */
export function getInitialHydratedSignals(now = Date.now()): HydratedSignal[] {

  const ethSignal: TelegramSignal = {
    messageId: 901,
    chatId: DEMO_CHAT_ID,
    chatTitle: 'DEMO Macro Desk',
    senderHandle: '@MacroDesk',
    rawText:
      'ETH breaking resistance after a spot ETF inflow surge - adding 2x long exposure on Hyperliquid now.',
    distilledText: 'ETH breaking resistance on ETF inflow surge - adding 2x long now',
    timestamp: now - 4_000,
    detectedTicker: 'ETH',
    detectedDirection: 'LONG',
    polymarketQuery: 'ETH above $4,000 in Dec 2026',
  };

  const ethHl: HyperliquidContext = {
    coin: 'ETH',
    markPx: 3452.4,
    change24hPct: 4.8,
    fundingRateBp: 1.4,
    sparklinePts: [3310, 3342, 3335, 3380, 3405, 3398, 3429, 3452.4],
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
    positionStatus: 'DEMO',
    openPosition: {
      szi: 0.45,
      entryPx: 3295.0,
      unrealizedPnl: 312.4,
      leverage: 2.0,
      side: 'LONG',
    },
  };

  const ethPoly: PolymarketContext = {
    conditionId: '0x9f2a8c1e74d50b21a930c18b47e12d45a6009001',
    question: 'ETH > $4k Dec 2026',
    yesPriceCents: 68,
    delta1hCents: 9,
    volumeUsd: 4_820_000,
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
    status: 'DEMO',
  };

  const ethGram: GramWalletContext = {
    recipientHandle: '@MacroDesk',
    suggestedUsdt: 150,
    deepLink: '',
    asset: 'USDT',
    linkStatus: 'DEMO',
  };

  const solSignal: TelegramSignal = {
    messageId: 902,
    chatId: DEMO_CHAT_ID,
    chatTitle: 'DEMO War-Room',
    senderHandle: '@SolanaFlow',
    rawText:
      'SOL perp funding turning positive as validator throughput hits a record - long the breakout.',
    distilledText: 'SOL funding flipping positive on throughput record - long breakout',
    timestamp: now - 25_000,
    detectedTicker: 'SOL',
    detectedDirection: 'LONG',
    polymarketQuery: 'SOL ETF approved Q4 2026',
  };

  const solHl: HyperliquidContext = {
    coin: 'SOL',
    markPx: 214.8,
    change24hPct: 6.4,
    fundingRateBp: 2.1,
    sparklinePts: [199.5, 202.1, 204.8, 203.9, 208.4, 211.0, 213.2, 214.8],
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
    positionStatus: 'DEMO',
    openPosition: {
      szi: 8.0,
      entryPx: 196.2,
      unrealizedPnl: 148.8,
      leverage: 2.0,
      side: 'LONG',
    },
  };

  const solPoly: PolymarketContext = {
    conditionId: '0x4b8e21a903f14d77c8910e321a6c9400e8112002',
    question: 'SOL new ATH in 2026',
    yesPriceCents: 74,
    delta1hCents: 11,
    volumeUsd: 3_190_000,
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
    status: 'DEMO',
  };

  const solGram: GramWalletContext = {
    recipientHandle: '@SolanaFlow',
    suggestedUsdt: 200,
    deepLink: '',
    asset: 'USDT',
    linkStatus: 'DEMO',
  };

  const btcSignal: TelegramSignal = {
    messageId: 903,
    chatId: DEMO_CHAT_ID,
    chatTitle: 'DEMO OTC Desk',
    senderHandle: '@DubaiDesk',
    rawText:
      'BTC rejected at the range high before FOMC minutes - hedging with a short here.',
    distilledText: 'BTC rejected at range high ahead of FOMC - hedging short',
    timestamp: now - 68_000,
    detectedTicker: 'BTC',
    detectedDirection: 'SHORT',
    polymarketQuery: 'Fed 25bps cut Dec 2026',
  };

  const btcHl: HyperliquidContext = {
    coin: 'BTC',
    markPx: 98420.0,
    change24hPct: -1.2,
    fundingRateBp: 0.9,
    sparklinePts: [99400, 99120, 99280, 98950, 98710, 98800, 98590, 98420],
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
    positionStatus: 'DEMO',
    openPosition: {
      szi: 0.05,
      entryPx: 95200.0,
      unrealizedPnl: 161.0,
      leverage: 2.0,
      side: 'LONG',
    },
  };

  const btcPoly: PolymarketContext = {
    conditionId: '0x7c1d3091f2a64891a2039e8400c319f47b223003',
    question: 'BTC > $100k before Dec 15',
    yesPriceCents: 61,
    delta1hCents: -4,
    volumeUsd: 9_450_000,
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
    status: 'DEMO',
  };

  const btcGram: GramWalletContext = {
    recipientHandle: '@DubaiDesk',
    suggestedUsdt: 250,
    deepLink: '',
    asset: 'USDT',
    linkStatus: 'DEMO',
  };

  const tonSignal: TelegramSignal = {
    messageId: 904,
    chatId: DEMO_CHAT_ID,
    chatTitle: 'DEMO Ventures Syndicate',
    senderHandle: '@TVMPartner',
    rawText:
      'TON mini-app settlement volume up 18% this week - can you settle 180 USDT for the audit tranche?',
    distilledText: 'TON mini-app volume +18% - settle 180 USDT tranche via Gram Wallet?',
    timestamp: now - 140_000,
    detectedTicker: 'TON',
    // A payment request is not a trade call: no direction, so no verdict.
    detectedDirection: 'NEUTRAL',
    polymarketQuery: 'TON Top 8 Market Cap 2026',
  };

  const tonHl: HyperliquidContext = {
    coin: 'TON',
    tradable: false,
    markPx: 6.48,
    change24hPct: 5.9,
    fundingRateBp: 1.1,
    sparklinePts: [6.08, 6.14, 6.19, 6.22, 6.31, 6.39, 6.44, 6.48],
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
    positionStatus: 'DEMO',
    openPosition: {
      szi: 120,
      entryPx: 5.95,
      unrealizedPnl: 63.6,
      leverage: 2.0,
      side: 'LONG',
    },
  };

  const tonPoly: PolymarketContext = {
    conditionId: '0x3a92d10e48c7112b904a7821f33e9012c4004004',
    question: 'Telegram > 1.1B MAU 2026',
    yesPriceCents: 82,
    delta1hCents: 3,
    volumeUsd: 1_640_000,
    liveSource: false,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
    status: 'DEMO',
  };

  const tonGram: GramWalletContext = {
    recipientHandle: '@TVMPartner',
    suggestedUsdt: 180,
    deepLink: '',
    asset: 'USDT',
    linkStatus: 'DEMO',
    paper: true, // the server default (GLINT_PAYMENT_LINKS unset): payments are logged on paper
  };

  const demoMeta = { demo: true, source: 'DEMO_SEED' as const, trackRecord: null, noise: null, invoice: null };
  return [
    createHydratedSignal({
      ...demoMeta,
      signal: ethSignal,
      hyperliquid: ethHl,
      polymarket: ethPoly,
      gramWallet: ethGram,
    }),
    createHydratedSignal({
      ...demoMeta,
      signal: solSignal,
      hyperliquid: solHl,
      polymarket: solPoly,
      gramWallet: solGram,
    }),
    createHydratedSignal({
      ...demoMeta,
      signal: btcSignal,
      hyperliquid: btcHl,
      polymarket: btcPoly,
      gramWallet: btcGram,
    }),
    createHydratedSignal({
      ...demoMeta,
      signal: tonSignal,
      hyperliquid: tonHl,
      polymarket: tonPoly,
      gramWallet: tonGram,
    }),
  ];
}
