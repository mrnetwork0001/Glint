export type HudPhase =
  | 'GLANCE_READ'
  | 'INTENT_WRITE'
  | 'VOICE_CAPTURE'
  | 'SAFETY_GATE'
  | 'RECEIPT_TOAST';

export type VenueKind =
  | 'HYPERLIQUID_TESTNET'
  | 'POLYMARKET_PAPER'
  | 'GRAM_WALLET_TON'
  | 'TELEGRAM_ONLY';

export interface TelegramSignal {
  messageId: number;
  chatId: string;
  chatTitle: string;
  senderHandle: string;
  rawText: string;
  distilledText: string;
  timestamp: number;
  detectedTicker: 'ETH' | 'SOL' | 'BTC' | 'TON';
  detectedDirection: 'LONG' | 'SHORT' | 'NEUTRAL';
  polymarketQuery: string;
}

export interface HyperliquidContext {
  coin: 'ETH' | 'SOL' | 'BTC' | 'TON';
  markPx: number;
  change24hPct: number;
  fundingRateBp: number;
  sparklinePts: number[];
  liveSource: boolean;
  endpointUrl: string;
  openPosition: {
    szi: number;
    entryPx: number;
    unrealizedPnl: number;
    leverage: number;
    side: 'LONG' | 'SHORT' | 'FLAT';
  };
}

export interface PolymarketContext {
  conditionId: string;
  question: string;
  yesPriceCents: number;
  delta1hCents: number;
  volumeUsd: number;
  liveSource: boolean;
  endpointUrl: string;
}

export interface GramWalletContext {
  recipientHandle: string;
  suggestedUsdt: number;
  deepLink: string;
}

export interface HydratedSignal {
  signal: TelegramSignal;
  hyperliquid: HyperliquidContext;
  polymarket: PolymarketContext;
  gramWallet: GramWalletContext;
  smartDrafts: SmartDraft[];
}

export interface OrderSpec {
  venue: VenueKind;
  coin: 'ETH' | 'SOL' | 'BTC' | 'TON';
  isBuy: boolean;
  notionalUsd: number;
  limitPx: number;
  markPx: number;
  leverage: number;
  reduceOnly: boolean;
  estimatedSlippageBps: number;
}

export interface SmartDraft {
  id: 1 | 2 | 3;
  label: string;
  hudLine: string;
  actionType:
    | 'HL_ORDER_AND_TG_REPLY'
    | 'HL_CLOSE_AND_TG_REPLY'
    | 'POLY_PAPER_AND_TG_REPLY'
    | 'GRAM_TRANSFER_AND_TG_REPLY'
    | 'TG_REPLY_ONLY';
  orderSpec?: OrderSpec;
  telegramReplyText: string;
  source: 'AI_PRESET' | 'VOICE_STT';
}

export interface SafetyCheckItem {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

export interface SafetyGateEvaluation {
  passed: boolean;
  rejectCode: string | null;
  hudSummaryLine: string;
  checks: SafetyCheckItem[];
  evaluatedAtUs: number;
}

export interface PairingSession {
  code: string;
  paired: boolean;
  telegramHandle: string;
  telegramChatTitle: string;
  hlTestnetAgentAddress: string;
  pairedAt: number;
}

export interface DualExecutionReceipt {
  executionId: string;
  timestamp: number;
  signalMessageId: number;
  draftId: number;
  venue: VenueKind;
  coin: string;
  sideLabel: string;
  notionalUsd: number;
  fillPx: number;
  orderHash: string;
  telegramChatTitle: string;
  telegramSenderHandle: string;
  telegramReplySent: string;
  telegramDeliveredLive: boolean;
  hlExecutedLiveTestnet: boolean;
  gramDeepLink?: string;
  safetySummary: string;
}
