/**
 * Shared Glint types (browser + server). No secrets, no Node-only imports.
 *
 * Honesty rules encoded here:
 *  - `liveSource` / `status` flags are true/'LIVE' only when the value really came from the
 *    upstream API on this request. Demo seed data is always `demo: true` and `liveSource: false`.
 *  - Execution receipts carry the real Hyperliquid order id (`oid`) and explorer link, or null.
 *    Nothing in the server ever synthesizes an order hash.
 */

import type { RecordSizing, SecondOpinion, TrustAssetSymbol, TrustChainId, TrustPayContext } from './glint_plus.ts';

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
  /** A Trust Wallet send link on an EVM chain; the user reviews and signs it in Trust Wallet. */
  | 'TRUST_WALLET'
  | 'TELEGRAM_ONLY';

export type GlintCoin = 'ETH' | 'SOL' | 'BTC' | 'TON';

/** Where a signal came from. Only LIVE_TELEGRAM signals can be replied to in Telegram. */
export type SignalSource = 'LIVE_TELEGRAM' | 'DEMO_SEED' | 'MANUAL_INJECT';

export interface TelegramSignal {
  messageId: number;
  chatId: string;
  chatTitle: string;
  /** Label: "@username", or a display name (never starting with "@"). */
  senderHandle: string;
  /** Telegram identity the track record keys by ("id:42"). Absent on demo and manual cards. */
  senderId?: string;
  rawText: string;
  distilledText: string;
  timestamp: number;
  detectedTicker: GlintCoin;
  detectedDirection: 'LONG' | 'SHORT' | 'NEUTRAL';
  polymarketQuery: string;
}

/** Freshness / provenance of a piece of context data. */
export type DataStatus = 'LIVE' | 'NOT_CONFIGURED' | 'UNAVAILABLE' | 'DEMO';

export interface HyperliquidContext {
  coin: GlintCoin;
  /** Hyperliquid TESTNET mark price. 0 when unavailable (`liveSource: false`). */
  markPx: number;
  change24hPct: number;
  fundingRateBp: number;
  sparklinePts: number[];
  /** True only when markPx/change/funding came from api.hyperliquid-testnet.xyz on this hydration. */
  liveSource: boolean;
  endpointUrl: string;
  openPosition: {
    szi: number;
    entryPx: number;
    unrealizedPnl: number;
    leverage: number;
    side: 'LONG' | 'SHORT' | 'FLAT';
  };
  /** false when the coin is delisted / not listed on HL testnet (e.g. TON). Undefined = unknown. */
  tradable?: boolean;
  /** Provenance of `openPosition`: LIVE (read from clearinghouseState), NOT_CONFIGURED (no account), ... */
  positionStatus?: DataStatus;
  liquidationPx?: number | null;
  /** Epoch ms of the market data fetch. */
  fetchedAt?: number;
  /** Error text when liveSource is false. */
  error?: string | null;
}

export interface PolymarketContext {
  conditionId: string;
  question: string;
  /** YES price in cents. 0 when `liveSource` is false. */
  yesPriceCents: number;
  /** 1h change in cents. 0 when `delta1hAvailable` is false (render as "--", not "+0c"). */
  delta1hCents: number;
  volumeUsd: number;
  /** True only when the odds came from Polymarket's live Gamma/CLOB APIs. */
  liveSource: boolean;
  endpointUrl: string;
  /** 'LIVE' or the Polymarket error code (e.g. 'NO_MARKET'), or 'DEMO'. */
  status?: 'LIVE' | 'DEMO' | 'BAD_QUERY' | 'NO_MARKET' | 'GAMMA_UNAVAILABLE' | 'CLOB_UNAVAILABLE' | 'TIMEOUT';
  delta1hAvailable?: boolean;
  bestBidCents?: number | null;
  bestAskCents?: number | null;
  priceSource?: 'clob_midpoint' | 'clob_last_trade' | 'gamma_snapshot' | null;
  /** https://polymarket.com/event/<slug> (use for links / QR codes). */
  url?: string | null;
  fetchedAt?: string | null;
  error?: string | null;
}

export interface GramWalletContext {
  recipientHandle: string;
  /** Amount to settle (in `asset` units). Kept under this name for HUD compatibility. */
  suggestedUsdt: number;
  /** Real wallet link (Tonkeeper universal link) or '' when no link can be built. */
  deepLink: string;
  asset?: 'TON' | 'USDT';
  /** ton://transfer/... link, when available. */
  tonUri?: string | null;
  /** Recipient TON wallet (from GLINT_TON_RECIPIENT_ADDRESS or an address found in the message). */
  recipientAddress?: string | null;
  /** READY = link built; NO_RECIPIENT = no valid TON address configured/found; NO_INVOICE = message is not a payment request. */
  linkStatus?: 'READY' | 'NO_RECIPIENT' | 'NO_INVOICE' | 'DEMO';
  /** HUD-ready summary line from ton_links (<= ~74 chars). */
  hudLine?: string | null;
  error?: string | null;
  /**
   * Set when the payment goes through Trust Wallet (an EVM address or chain was named) instead of
   * a TON wallet. `deepLink` is then the https://link.trustwallet.com/send link and `asset` is unset.
   */
  trust?: TrustPayContext | null;
  /**
   * True when the server logs this payment on paper (the default; GLINT_PAYMENT_LINKS=live turns
   * it off). `deepLink` and `tonUri` are then empty, and the draft, the gate and the group reply
   * say "paper" instead of "link".
   */
  paper?: boolean;
}

/** Sender track record attached to the glance card (computed from real candles). */
export interface SenderTrackRecord {
  sender: string;
  green: number;
  red: number;
  total: number;
  pending: number;
  winRatePct: number | null;
  avgMovePct: number | null;
  windowDays: number;
  /** e.g. "@MacroDesk 7/10 green 30d" or "@x new sender". */
  hudLabel: string;
}

export interface HydratedSignal {
  signal: TelegramSignal;
  hyperliquid: HyperliquidContext;
  polymarket: PolymarketContext;
  gramWallet: GramWalletContext;
  smartDrafts: SmartDraft[];
  /** Server id: `${chatId}:${messageId}`. Use it for /api/execute. */
  signalId?: string;
  /** True for demo seed / manually injected data. Never true for a real Telegram message. */
  demo?: boolean;
  source?: SignalSource;
  /** Sender track record (null when the store has no data / failed). */
  trackRecord?: SenderTrackRecord | null;
  /** Why the noise filter put this message on the HUD. */
  noise?: { score: number; reasons: string[] } | null;
  /**
   * Payment request detected in the message. Without `trust` it drives the Gram/TON draft; with
   * `trust` (an EVM address or chain was named) it drives the Trust Wallet draft.
   */
  invoice?: {
    amount: number;
    asset: 'TON' | 'USDT' | TrustAssetSymbol;
    matched: string;
    trust?: { chain: TrustChainId; chainAssumed: boolean; address: string | null; amountText: string };
  } | null;
  /** Epoch ms of the last server hydration. */
  hydratedAt?: number;
  /** Second opinion for the signal's own direction (null when the call is NEUTRAL). */
  secondOpinion?: SecondOpinion | null;
  /** How the one-tap entry size was derived from the sender's graded record. */
  sizing?: RecordSizing | null;
}

export interface OrderSpec {
  venue: VenueKind;
  coin: GlintCoin;
  isBuy: boolean;
  notionalUsd: number;
  limitPx: number;
  markPx: number;
  leverage: number;
  reduceOnly: boolean;
  estimatedSlippageBps: number;
  /** Automatic take-profit, % price move from mark (HL entry orders). */
  takeProfitPct?: number;
  /** Automatic stop-loss, % price move from mark (HL entry orders). Required by the safety gate. */
  stopLossPct?: number;
  /** For reduce-only closes: fraction of the position to close (0 < f <= 1). */
  closeFraction?: number;
  /**
   * Trust Wallet payments only (venue TRUST_WALLET): what the link pays. `notionalUsd` then holds
   * the amount in token units, like the TON draft; the server converts it to USD for the cap.
   */
  payment?: TrustDraftPayment;
  /** Payment drafts only: true when the payment is logged on paper (no link, nothing signed). Wording only; not part of the fingerprint. */
  paper?: boolean;
}

/** The payment a Trust Wallet draft describes (part of its fingerprint). */
export interface TrustDraftPayment {
  chain: TrustChainId;
  chainLabel: string;
  asset: TrustAssetSymbol;
  /** Amount in token units, as text ("50", "0.05"). */
  amount: string;
  /** Recipient (EIP-55), or null when none is configured or found. */
  recipient: string | null;
  /** CONFIG = GLINT_TRUST_RECIPIENT_ADDRESS; MESSAGE = typed in the chat (flagged on the gate). */
  recipientSource?: 'CONFIG' | 'MESSAGE' | null;
}

export interface SmartDraft {
  id: 1 | 2 | 3;
  label: string;
  hudLine: string;
  actionType:
    | 'HL_ORDER_AND_TG_REPLY'
    | 'HL_CLOSE_AND_TG_REPLY'
    | 'POLY_PAPER_AND_TG_REPLY'
    /** A wallet payment link the user signs: TON wallet, or Trust Wallet when orderSpec.venue is TRUST_WALLET. */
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
  /**
   * SERVER_LIVE = the price band was checked against a mark the server fetched itself.
   * CLIENT_PREVIEW = evaluated on the client with display data; the server re-checks on execute.
   */
  markSource?: 'SERVER_LIVE' | 'CLIENT_PREVIEW';
  /** The reference mark used for the price band (null when no perp leg). */
  referenceMarkPx?: number | null;
}

export interface PairingSession {
  code: string;
  paired: boolean;
  telegramHandle: string;
  telegramChatTitle: string;
  hlTestnetAgentAddress: string;
  pairedAt: number;
  /** True for the dev-only demo bypass / client demo session. Real sessions are false. */
  demo?: boolean;
  /** TELEGRAM = verified code issued by the bot or Mini App; DEMO_BYPASS = dev-only, no Telegram. */
  source?: 'TELEGRAM' | 'DEMO_BYPASS';
  telegramUserId?: number | null;
  /** Master account whose positions are read (HL_TESTNET_ACCOUNT_ADDRESS), or ''. */
  hlTestnetAccountAddress?: string;
}

/**
 * @deprecated Legacy client-preview receipt shape (contains a client-fabricated `orderHash`).
 * The server never returns this. Use {@link ExecutionReceipt}. Kept only until the HUD/companion
 * client migrates; remove afterwards.
 */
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

export type ExecutionStatus =
  /** HL entry/close filled (a real position change happened). */
  | 'FILLED'
  /** HL order accepted and resting on the book. */
  | 'RESTING'
  /** HL entry FILLED but the TP/SL legs were rejected: warn and offer Close. */
  | 'PROTECTION_FAILED'
  /** HL entry FILLED, TP/SL rejected, and the server closed the new position again (reduce-only). */
  | 'PROTECTION_FAILED_CLOSED'
  /** TON/Gram or Trust Wallet link built; the user still has to sign in their wallet. */
  | 'LINK_READY'
  /** Polymarket paper trade logged with real odds (no real bet). */
  | 'PAPER_LOGGED'
  /** Only a Telegram reply was sent. */
  | 'REPLY_SENT';

export interface HlExecutionDetail {
  /** Entry (or close) order status as reported by the exchange. */
  status: 'filled' | 'resting' | 'error';
  ok: boolean;
  error: string | null;
  detail: string | null;
  oid: number | null;
  oids: number[];
  avgPx: number | null;
  totalSz: number | null;
  requestedSz: string | null;
  /** Mark price placeOrder actually used for sizing (fetched server-side). */
  markPx: number | null;
  limitPx: string | null;
  takeProfitPx: string | null;
  stopLossPx: string | null;
  leverage: { type: 'isolated'; value: number; applied: boolean } | null;
  legs: Array<{ role: string; status: string; oid?: number; avgPx?: number; totalSz?: number; error?: string }>;
  warnings: string[];
  txHash: string | null;
  explorerUrl: string | null;
  accountExplorerUrl: string | null;
  cancelledTriggerOids?: number[];
}

export interface TelegramDeliveryDetail {
  attempted: boolean;
  delivered: boolean;
  /** Real Telegram message id of the threaded reply. */
  messageId: number | null;
  /** The message it replied to. */
  replyToMessageId: number | null;
  chatId: string | null;
  error: string | null;
  /** Why no reply was attempted (e.g. DEMO_SIGNAL, TELEGRAM_NOT_CONFIGURED). */
  skippedReason: string | null;
}

/** Truthful receipt returned by POST /api/execute (and pushed on the realtime stream). */
export interface ExecutionReceipt {
  executionId: string;
  timestamp: number;
  signalId: string;
  signalMessageId: number;
  signalChatId: string;
  demoSignal: boolean;
  draftId: number;
  draftSource: SmartDraft['source'];
  actionType: SmartDraft['actionType'];
  venue: VenueKind;
  coin: string;
  sideLabel: 'LONG' | 'SHORT' | 'CLOSE' | 'PAPER_YES' | 'PAPER_NO' | 'PAY' | 'REPLY';
  notionalUsd: number;
  status: ExecutionStatus;
  /** Real Hyperliquid exchange order id as a string, or null when no HL order was placed. */
  oid: string | null;
  /** Hyperliquid TESTNET explorer link (tx page when the fill hash was found, else account page), or null. */
  explorerUrl: string | null;
  /** Real L1 tx hash from the account's fills, or null when not (yet) found. Never synthesized. */
  txHash: string | null;
  /** Average fill price, or null when not filled. */
  fillPx: number | null;
  /** Mark price the server fetched itself and used for the safety gate. */
  serverMarkPx: number | null;
  /** True only when Hyperliquid testnet accepted the order (filled or resting). */
  hlExecutedLiveTestnet: boolean;
  hl: HlExecutionDetail | null;
  /** Automatic reduce-only close sent because the entry's TP/SL legs were rejected (else null). */
  protectionClose?: HlExecutionDetail | null;
  paper: {
    venue: 'POLYMARKET_PAPER';
    question: string;
    side: 'YES' | 'NO';
    priceCents: number;
    notionalUsd: number;
    url: string | null;
    oddsFetchedAt: string | null;
    note: string;
  } | null;
  ton: {
    asset: 'TON' | 'USDT';
    amount: number;
    recipientAddress: string;
    tonUri: string;
    tonkeeperUrl: string;
    hudLine: string;
    /** The link was also sent to the paired user's Telegram DM. */
    dmDelivered: boolean;
    note: string;
  } | null;
  /** Trust Wallet payment link (venue TRUST_WALLET); null / absent for every other action. */
  trust?: {
    chain: TrustChainId;
    chainLabel: string;
    asset: TrustAssetSymbol;
    assetId: string;
    /** Amount in token units, as text (exactly what the link carries). */
    amount: string;
    /** USD value the cap was checked against (stablecoins at 1, ETH / BNB at the server mark). */
    usdValue: number;
    recipientAddress: string;
    recipientSource: 'CONFIG' | 'MESSAGE';
    chainAssumed: boolean;
    /** https://link.trustwallet.com/send?... */
    trustLink: string;
    /** trust://send?... */
    trustUri: string;
    hudLine: string;
    /** The wearer's balance of that token on that chain when the gate ran: text, or null = not checked. */
    balanceChecked: string | null;
    dmDelivered: boolean;
    note: string;
  } | null;
  telegram: TelegramDeliveryDetail;
  /** Kept for compatibility: equals telegram.delivered. */
  telegramDeliveredLive: boolean;
  /** The exact text sent (or that would have been sent) to Telegram. */
  telegramReplySent: string;
  telegramChatTitle: string;
  telegramSenderHandle: string;
  safetySummary: string;
  safety: SafetyGateEvaluation;
  warnings: string[];
}
