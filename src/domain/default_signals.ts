import { buildSmartDraftsForSignal } from './voice_compiler.ts';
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

export const DEFAULT_PAIRING_SESSION: PairingSession = {
  code: '482-910',
  paired: true,
  telegramHandle: '@mrnetwork_it',
  telegramChatTitle: 'Daos Hub Dubai VIP Alpha',
  hlTestnetAgentAddress: '0x71C95911E9a5D330f4D621842EC243EE1343292e',
  pairedAt: Date.now() - 120_000,
};

export function createHydratedSignal(params: {
  signal: TelegramSignal;
  hyperliquid: HyperliquidContext;
  polymarket: PolymarketContext;
  gramWallet: GramWalletContext;
}): HydratedSignal {
  const smartDrafts = buildSmartDraftsForSignal(
    params.signal,
    params.hyperliquid,
    params.polymarket,
    params.gramWallet
  );
  return {
    ...params,
    smartDrafts,
  };
}

export function getInitialHydratedSignals(): HydratedSignal[] {
  const now = Date.now();

  const ethSignal: TelegramSignal = {
    messageId: 901,
    chatId: '-100219847102',
    chatTitle: 'Daos Hub Macro Desk',
    senderHandle: '@MacroDesk',
    rawText:
      'ETH breaking 3,450 resistance after spot ETF inflow surge — adding 2x long exposure on Hyperliquid.',
    distilledText: 'ETH breaking 3,450 on ETF inflow surge - adding 2x long here',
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
  };

  const ethGram: GramWalletContext = {
    recipientHandle: '@MacroDesk',
    suggestedUsdt: 150,
    deepLink: `${WHITELISTED_ORIGINS.TELEGRAM_DEEP_LINK}/wallet?startattach=send-USDT-150`,
  };

  const solSignal: TelegramSignal = {
    messageId: 902,
    chatId: '-100219847102',
    chatTitle: 'TVM Founders War-Room',
    senderHandle: '@SolanaFlow',
    rawText:
      'SOL perp funding turning positive as Firedancer validator throughput hits record — watching 215 breakout.',
    distilledText: 'SOL perp funding flipping positive on Firedancer record - 215 breakout',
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
  };

  const solGram: GramWalletContext = {
    recipientHandle: '@SolanaFlow',
    suggestedUsdt: 200,
    deepLink: `${WHITELISTED_ORIGINS.TELEGRAM_DEEP_LINK}/wallet?startattach=send-USDT-200`,
  };

  const btcSignal: TelegramSignal = {
    messageId: 903,
    chatId: '-100219847102',
    chatTitle: 'Dubai OTC Desk',
    senderHandle: '@DubaiDesk',
    rawText:
      'BTC testing 98,500 psychological wall before FOMC minutes — trimming leveraged longs or hedging short.',
    distilledText: 'BTC testing 98,500 wall ahead of FOMC - hedging short exposure',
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
  };

  const btcGram: GramWalletContext = {
    recipientHandle: '@DubaiDesk',
    suggestedUsdt: 250,
    deepLink: `${WHITELISTED_ORIGINS.TELEGRAM_DEEP_LINK}/wallet?startattach=send-USDT-250`,
  };

  const tonSignal: TelegramSignal = {
    messageId: 904,
    chatId: '-100219847102',
    chatTitle: 'TVM Ventures Syndicate',
    senderHandle: '@TVMPartner',
    rawText:
      'TON ecosystem mini-app settlement volume up 18% this week — can we settle the 180 USDT audit tranche via Gram Wallet?',
    distilledText: 'TON mini-app volume +18% - settle 180 USDT tranche via Gram Wallet?',
    timestamp: now - 140_000,
    detectedTicker: 'TON',
    detectedDirection: 'LONG',
    polymarketQuery: 'TON Top 8 Market Cap 2026',
  };

  const tonHl: HyperliquidContext = {
    coin: 'TON',
    markPx: 6.48,
    change24hPct: 5.9,
    fundingRateBp: 1.1,
    sparklinePts: [6.08, 6.14, 6.19, 6.22, 6.31, 6.39, 6.44, 6.48],
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`,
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
    liveSource: true,
    endpointUrl: `${WHITELISTED_ORIGINS.POLYMARKET_CLOB}/markets`,
  };

  const tonGram: GramWalletContext = {
    recipientHandle: '@TVMPartner',
    suggestedUsdt: 180,
    deepLink: `${WHITELISTED_ORIGINS.TELEGRAM_DEEP_LINK}/wallet?startattach=send-USDT-180`,
  };

  return [
    createHydratedSignal({
      signal: ethSignal,
      hyperliquid: ethHl,
      polymarket: ethPoly,
      gramWallet: ethGram,
    }),
    createHydratedSignal({
      signal: solSignal,
      hyperliquid: solHl,
      polymarket: solPoly,
      gramWallet: solGram,
    }),
    createHydratedSignal({
      signal: btcSignal,
      hyperliquid: btcHl,
      polymarket: btcPoly,
      gramWallet: btcGram,
    }),
    createHydratedSignal({
      signal: tonSignal,
      hyperliquid: tonHl,
      polymarket: tonPoly,
      gramWallet: tonGram,
    }),
  ];
}
