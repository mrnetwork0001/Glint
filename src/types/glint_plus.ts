/**
 * Shared types for the assistant-era features (browser + server). No secrets, no Node-only imports.
 *
 *   1. Ask Glint           -> AskAnswer
 *   2. Second opinion      -> SecondOpinion
 *   3. Wallet glance       -> WalletView
 *   4. Voice price alerts  -> PriceAlert, PriceAlertEvent
 *   5. Size by record      -> RecordSizing
 *   6. Busy mode           -> BusyState, HeldSummary
 *   7. Thread summary      -> ThreadAssist
 *
 * Honesty rules (same as ./glint.ts): a value is only reported as LIVE when it came from the
 * upstream API on this request; anything computed without a language model is labelled RULES.
 */
import type { GlintCoin } from './glint.ts';

/* ------------------------------------------------------------------------ */
/* 2. Second opinion                                                        */
/* ------------------------------------------------------------------------ */

/** How one piece of evidence relates to the trade direction being considered. */
export type OpinionStance = 'FOR' | 'AGAINST' | 'NEUTRAL' | 'NA';
export type OpinionVerdict = 'SUPPORTS' | 'MIXED' | 'AGAINST' | 'NO_DATA';
export type OpinionFactorId = 'CALLER' | 'FUNDING' | 'ODDS' | 'MOMENTUM' | 'POSITION';

export interface OpinionFactor {
  id: OpinionFactorId;
  stance: OpinionStance;
  /** HUD fragment, <= 18 ASCII chars, e.g. "caller 38%", "funding vs you", "odds 41c". */
  short: string;
  /** Full plain sentence for the companion, e.g. "Caller is 3 of 8 green over 30 days (38%)." */
  detail: string;
}

export interface SecondOpinion {
  direction: 'LONG' | 'SHORT';
  coin: GlintCoin;
  verdict: OpinionVerdict;
  /** Always one entry per OpinionFactorId that could be evaluated or was unavailable (stance NA). */
  factors: OpinionFactor[];
  /** One ASCII HUD line, <= 50 chars, e.g. "2ND: AGAINST | caller 38% | funding vs you". */
  hudLine: string;
}

/* ------------------------------------------------------------------------ */
/* 5. Size by the sender's record                                           */
/* ------------------------------------------------------------------------ */

export type SizingTier = 'PROVEN' | 'MIXED' | 'WEAK' | 'UNPROVEN';

export interface RecordSizing {
  /** False when the user turned the feature off: notionalUsd === baseNotionalUsd. */
  enabled: boolean;
  tier: SizingTier;
  multiplier: number;
  /** The default notional before sizing (already capped by the user's limit). */
  baseNotionalUsd: number;
  /** The notional the one-tap entry draft uses. Never above baseNotionalUsd. */
  notionalUsd: number;
  /** One ASCII HUD line, <= 50 chars, e.g. "SIZE $60 = 0.25x | unproven caller (2 graded)". */
  hudLine: string;
  /** Plain sentence for the companion. */
  reason: string;
}

/* ------------------------------------------------------------------------ */
/* 3. Wallet glance + liquidation meter                                     */
/* ------------------------------------------------------------------------ */

export type LiqLevel = 'SAFE' | 'WATCH' | 'DANGER' | 'NA';

export interface WalletPosition {
  coin: string;
  side: 'LONG' | 'SHORT';
  /** Absolute size in coin units. */
  size: number;
  entryPx: number;
  markPx: number | null;
  positionValueUsd: number;
  unrealizedPnlUsd: number;
  leverage: number;
  liquidationPx: number | null;
  /** Distance from mark to liquidation as % of mark; null when HL reports no liquidation price. */
  liqDistancePct: number | null;
  liqLevel: LiqLevel;
  /** ASCII meter, e.g. "[####------]". Full = far from liquidation. "[  n/a   ]" style when NA. */
  meter: string;
  /** One ASCII HUD line, <= 50 chars, e.g. "ETH LONG 0.5 +$12 LIQ [###-------] 8.2%". */
  hudLine: string;
}

export interface WalletTon {
  /** NOT_CONFIGURED = GLINT_TON_WALLET_ADDRESS is not set. */
  status: 'LIVE' | 'NOT_CONFIGURED' | 'UNAVAILABLE';
  address: string | null;
  balanceTon: number | null;
  usdValue: number | null;
  error: string | null;
}

export interface WalletView {
  /** NOT_CONFIGURED = no HL_TESTNET_ACCOUNT_ADDRESS; UNAVAILABLE = the HL request failed. */
  status: 'LIVE' | 'NOT_CONFIGURED' | 'UNAVAILABLE';
  network: 'HYPERLIQUID_TESTNET';
  account: string | null;
  accountValueUsd: number | null;
  marginUsedUsd: number | null;
  totalUnrealizedPnlUsd: number | null;
  /** Sorted most dangerous first (smallest liqDistancePct), positions without a liq price last. */
  positions: WalletPosition[];
  /** Worst liquidation level across positions (NA when flat). */
  worstLiqLevel: LiqLevel;
  ton: WalletTon;
  /** HUD header, <= 50 ASCII chars, e.g. "WALLET | HL testnet $1,234.56 | uPnL +$12". */
  headerLine: string;
  /** HUD body: one line per position, then the TON line. Each <= 50 ASCII chars. */
  hudLines: string[];
  fetchedAt: number;
  error: string | null;
}

/* ------------------------------------------------------------------------ */
/* 4. Voice price alerts                                                    */
/* ------------------------------------------------------------------------ */

export type PriceAlertDirection = 'ABOVE' | 'BELOW';
export type PriceAlertStatus = 'ACTIVE' | 'TRIGGERED' | 'CANCELLED' | 'EXPIRED';

export interface PriceAlert {
  id: string;
  coin: GlintCoin;
  targetPx: number;
  direction: PriceAlertDirection;
  status: PriceAlertStatus;
  createdAt: number;
  /** Mark price when the alert was created (null if unknown). */
  createdPx: number | null;
  /** The spoken / typed text it was created from. */
  sourceText: string;
  expiresAt: number;
  triggeredAt: number | null;
  triggeredPx: number | null;
  /** One ASCII HUD line, <= 50 chars, e.g. "ETH above $1,700 (now $1,680)". */
  hudLine: string;
}

/** Payload of the `price_alert` realtime event. */
export interface PriceAlertEvent {
  alert: PriceAlert;
  markPx: number;
  at: number;
  /** e.g. "ETH crossed above $1,700 | now $1,702". <= 50 ASCII chars. */
  hudLine: string;
  /** What happened to the Telegram message for this alert. Absent on servers from before it existed. */
  telegramDm?: AlertTelegramDm;
}

/**
 * Why no Telegram message was sent for an alert:
 *   NOT_URGENT        a profit-level guardian alert (only liquidation / stop alerts are sent)
 *   OPERATOR_OFF      GLINT_ALERT_TELEGRAM_DM is 0 / false on the server
 *   SETTING_OFF       the wearer turned it off in the Mini App
 *   NO_TELEGRAM_BOT   no Telegram bot is configured
 *   BOT_UNAUTHORIZED  Telegram rejected the bot token
 *   NOT_PAIRED        no glasses are paired
 *   DEMO_PAIRING      paired with the demo code, so there is no Telegram user to message
 *   NO_TELEGRAM_USER  the pairing carries no Telegram user id
 *   NOT_OWNER         the paired user is not in GLINT_TELEGRAM_OWNER_IDS
 *   DUPLICATE         a message for this alert id was already sent
 *   RATE_LIMITED      the cap on alert messages per 10 minutes was reached
 */
export type AlertDmSkipReason =
  | 'NOT_URGENT'
  | 'OPERATOR_OFF'
  | 'SETTING_OFF'
  | 'NO_TELEGRAM_BOT'
  | 'BOT_UNAUTHORIZED'
  | 'NOT_PAIRED'
  | 'DEMO_PAIRING'
  | 'NO_TELEGRAM_USER'
  | 'NOT_OWNER'
  | 'DUPLICATE'
  | 'RATE_LIMITED';

/**
 * Telegram direct message for one alert (optional field on the `guardian` and `price_alert`
 * realtime payloads). The glasses only show Glint while it is the open app; the message is how an
 * alert reaches the wearer otherwise (as a phone notification).
 *
 * The realtime event is pushed BEFORE the message is sent, so on that event `delivered` is null
 * when `attempted` is true. The outcome follows in an `alert_dm` event (AlertDmResultEvent), and
 * GET /api/guardian and the value returned by the alert loop carry the final state.
 */
export interface AlertTelegramDm {
  /** True when a message was handed to the Telegram bot for this alert. */
  attempted: boolean;
  /** true = Telegram accepted it, false = the send failed, null = not attempted or still in flight. */
  delivered: boolean | null;
  /** The send error when delivered is false. */
  error: string | null;
  /** Why nothing was sent, when attempted is false. */
  skippedReason: AlertDmSkipReason | null;
}

/** `alert_dm` realtime event: the outcome of the Telegram message for an alert pushed earlier. */
export interface AlertDmResultEvent {
  source: 'guardian' | 'price_alert';
  /** The guardian `alertId`, or the price alert `alert.id`. */
  alertId: string;
  telegramDm: AlertTelegramDm;
}

/* ------------------------------------------------------------------------ */
/* 1 + 7. Assistant                                                         */
/* ------------------------------------------------------------------------ */

/**
 * Who produced an assistant answer. ZEROG = a model served through the 0G Compute router.
 * RULES = deterministic fallback, no language model.
 */
export type AssistSource = 'CLAUDE' | 'ZEROG' | 'GROQ' | 'RULES';

export interface AskAnswer {
  question: string;
  /** Plain answer text (the lines joined with a space). */
  answer: string;
  /** 1-3 ASCII lines for the HUD, each <= 48 chars. */
  lines: string[];
  source: AssistSource;
  /** Model id when a language model answered, else null. */
  model: string | null;
  /** Names of the read-only tools the answer used, in call order. */
  toolsUsed: string[];
  ms: number;
  /** Honest caveat for the companion, e.g. "No AI key configured: rule-based answer." */
  note: string | null;
}

export interface ThreadAssist {
  signalId: string;
  chatTitle: string;
  /** How many recent messages of that chat were summarized. */
  messageCount: number;
  /** One line, <= 96 ASCII chars. */
  summary: string;
  /** Exactly 3 suggested replies, each <= 60 ASCII chars. */
  replies: string[];
  source: AssistSource;
  model: string | null;
  ms: number;
  note: string | null;
}

/* ------------------------------------------------------------------------ */
/* 6. Busy mode (state lives on the glasses client)                         */
/* ------------------------------------------------------------------------ */

export interface BusyState {
  enabled: boolean;
  since: number | null;
  /** Auto-off time (epoch ms), or null = until turned off. */
  until: number | null;
}

/** What was held back while busy mode was on. */
export interface HeldSummary {
  signals: number;
  alerts: number;
  priceAlerts: number;
  /** Up to 4 ASCII HUD lines, each <= 50 chars, newest first. */
  hudLines: string[];
}

/* ------------------------------------------------------------------------ */
/* Voice routing                                                            */
/* ------------------------------------------------------------------------ */

/** What a spoken / typed command is, before anything is compiled or sent. */
export type VoiceIntent =
  /** A trade / reply command for compileVoiceCommand (the existing path). */
  | { kind: 'TRADE' }
  | { kind: 'ASK'; question: string }
  | { kind: 'PRICE_ALERT'; text: string }
  | { kind: 'WALLET' }
  | { kind: 'BUSY'; enable: boolean; minutes: number | null }
  | { kind: 'THREAD' };

/* ------------------------------------------------------------------------ */
/* Verdict-first card and the "how did it go?" follow-up                    */
/* ------------------------------------------------------------------------ */

/** One-word advice derived from the second opinion and the sender's record. Rule-based, never a prediction. */
export type CallVerdictWord = 'FOLLOW' | 'FOLLOW SMALL' | 'CAUTION' | 'SKIP' | 'NO DATA';

export interface CallVerdict {
  word: CallVerdictWord;
  /** One ASCII HUD line, <= 50 chars, e.g. "SKIP: caller 3/8, funding against you". */
  hudLine: string;
  /** Plain sentence for the console, e.g. "Skip: the caller is 3 of 8 green and funding is against a long." */
  reason: string;
}

/** Payload of the `call_outcome` realtime event: a call the wearer acted on has been graded. */
export interface CallOutcomeEvent {
  executionId: string;
  signalId: string;
  sender: string;
  coin: string;
  direction: 'LONG' | 'SHORT';
  /** Direction-adjusted price move over the grading horizon, in percent. */
  movePct: number;
  outcome: 'GREEN' | 'RED';
  horizonHours: number;
  /** The sender's record after this call, e.g. "@x 4/9 green 30d". */
  callerLabel: string;
  /** One ASCII HUD line, <= 50 chars, e.g. "Your ETH long from @x: +2.1% after 4h". */
  hudLine: string;
  at: number;
}
