import {
  AudioInputSource,
  AudioSpeakerRole,
  CreateStartUpPageContainer,
  DeviceConnectType,
  DeviceStatus,
  EventSourceType,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { getTextWidth } from '@evenrealities/pretext';
import {
  G2_DISPLAY,
  fitG2Block,
  fitG2Line,
  generateSparklineRawData,
  sanitizeForG2Font,
  wrapG2Lines,
} from './pretext_layout.ts';
import { BUSY_OFF, busyExpired, HELD_SUMMARY_MAX_LINES, isUrgentAlert, startBusy, summarizeHeld } from '../domain/busy_mode.ts';
import { defaultReplayKey, evaluateSafetyGate } from '../domain/safety_gate.ts';
import { callVerdictForSignal, verdictNamesCaller } from '../domain/call_verdict.ts';
import { compileVoiceCommand } from '../domain/voice_compiler.ts';
import { formatTokenAmount } from '../domain/wallet_view.ts';
import { classifyVoiceIntent } from '../domain/voice_intent.ts';
import type { GuardianAlert } from '../domain/position_guardian.ts';
import type {
  ExecutionReceipt,
  HudPhase,
  HydratedSignal,
  PairingSession,
  SafetyGateEvaluation,
  SmartDraft,
  TelegramDeliveryDetail,
} from '../types/glint.ts';
import type {
  AskAnswer,
  AssistSource,
  BusyState,
  CallOutcomeEvent,
  CallVerdict,
  HeldSummary,
  PriceAlert,
  PriceAlertEvent,
  WalletReceivedEvent,
  ThreadAssist,
  WalletView,
} from '../types/glint_plus.ts';

/**
 * Minimal bridge interface compatible with both `@evenrealities/even_hub_sdk` EvenAppBridge
 * and `@maticsh/testing` FakeBridge.
 */
export interface EvenGlassesBridgeLike {
  createStartUpPageContainer(
    container: CreateStartUpPageContainer
  ): Promise<StartUpPageCreateResult>;
  rebuildPageContainer(container: RebuildPageContainer): Promise<boolean>;
  textContainerUpgrade(container: TextContainerUpgrade): Promise<boolean>;
  updateImageRawData(data: ImageRawDataUpdate): Promise<ImageRawDataUpdateResult>;
  audioControl(isOpen: boolean, source?: AudioInputSource): Promise<boolean>;
  setLocalStorage(key: string, value: string): Promise<boolean>;
  getLocalStorage(key: string): Promise<string>;
  onEvenHubEvent(callback: (event: EvenHubEvent) => void): () => void;
  onDeviceStatusChanged?(callback: (status: DeviceStatus) => void): () => void;
  /** Asks the glasses to close the app. exitMode 1 shows the system's exit confirmation. */
  shutDownPageContainer?(exitMode?: number): Promise<boolean>;
}

/** HUD frames. Extends the shared HudPhase with the frames only the glasses client needs. */
export type GlintHudPhase =
  | HudPhase
  | 'VOICE_TRANSCRIBING'
  | 'UNDO_COUNTDOWN'
  | 'EXECUTING'
  | 'GUARDIAN_ALERT'
  | 'DIGEST'
  /** Wallet glance: account value, positions with a liquidation meter, TON balance. */
  | 'WALLET'
  /** Waiting for the assistant's answer / showing it. */
  | 'ASKING'
  | 'ASK_ANSWER'
  /** Waiting for the thread summary / showing it with 3 replies to pick from. */
  | 'THREAD_LOADING'
  | 'THREAD'
  /** A price alert the wearer set has fired (interrupts like a guardian alert). */
  | 'PRICE_ALERT'
  /** A call the wearer acted on has been graded: how it went, and the caller's record after it. */
  | 'CALL_OUTCOME'
  /** A stablecoin balance of the wearer's Trust Wallet address went up (incoming payment notice). */
  | 'WALLET_RECEIVED'
  /** Busy mode's quiet frame / the "while you were busy" summary shown when it ends. */
  | 'BUSY'
  | 'CATCH_UP';

/** Guardian alert as pushed by the server (`guardian` SSE event). */
export type HudGuardianAlert = GuardianAlert & { alertId?: string; resolved?: boolean };

export type DraftRef = 1 | 2 | 3 | 'voice';
/** SUGGESTED = a reply the assistant proposed and the wearer picked (neither spoken nor typed). */
export type CommandSource = 'PRESET' | 'STT' | 'TYPED' | 'SUGGESTED';

/** A failure as the client can honestly know it. */
export interface FailureOutcome {
  /** NOT_EXECUTED = definitely nothing happened; UNKNOWN = the request may have reached the exchange. */
  kind: 'NOT_EXECUTED' | 'UNKNOWN';
  error: string;
  message: string;
}

export type ExecuteOutcome = { kind: 'RECEIPT'; receipt: ExecutionReceipt } | FailureOutcome;

export interface CloseResult {
  coin: string;
  fraction: number;
  oid: string | null;
  explorerUrl: string | null;
  txHash: string | null;
  fillPx: number | null;
}

export type CloseOutcome = { kind: 'CLOSED'; result: CloseResult } | FailureOutcome;

export type TranscribeOutcome =
  | { ok: true; text: string; engine: string; ms: number }
  | { ok: false; error: string; message: string };

/** A failed read / assistant call: the server's code and message, or a client-side one. */
export interface AssistFailure {
  ok: false;
  error: string;
  message: string;
}

export type WalletOutcome = { ok: true; wallet: WalletView } | AssistFailure;
export type AskOutcome = { ok: true; answer: AskAnswer } | AssistFailure;
export type ThreadOutcome = { ok: true; thread: ThreadAssist } | AssistFailure;
export type PriceAlertOutcome = { ok: true; alert: PriceAlert } | AssistFailure;

/** Server answer of POST /api/execute/preview (the authoritative safety gate). */
export interface ServerPreview {
  safety: SafetyGateEvaluation;
  draft: SmartDraft;
  serverMarkPx: number | null;
  hlConfigured: boolean;
  telegramReply: { available: boolean; reason?: string };
}

export type PreviewOutcome =
  | { ok: true; preview: ServerPreview }
  | { ok: false; error: string; message: string; unreachable: boolean };

export interface ExecuteRequest {
  hydrated: HydratedSignal;
  signalId: string;
  draft: SmartDraft;
  draftId: DraftRef;
  voiceTranscript?: string;
}

export interface CloseRequest {
  coin: string;
  fraction: number;
  /** Set when the close comes from a guardian alert (server marks the alert handled). */
  alertId?: string;
}

/**
 * A short confirmation or error of a feature that sends nothing to an exchange or to Telegram
 * (ask, wallet, price alerts, thread summary, busy mode). `message` is one plain sentence for the
 * companion; `hudLines` is what the glasses show under the `title` header.
 */
export interface HudNotice {
  kind: 'NOTICE';
  tone: 'INFO' | 'ERROR';
  title: string;
  message: string;
  hudLines: string[];
  /** True while the request behind it is still running (e.g. "Setting price alert..."). */
  pending?: boolean;
}

export type HudToast =
  | { kind: 'RECEIPT'; receipt: ExecutionReceipt }
  | { kind: 'FAILED'; outcome: FailureOutcome; what: string }
  | { kind: 'CLOSED'; result: CloseResult }
  | { kind: 'VOICE_ERROR'; error: string; message: string }
  | HudNotice;

export interface DigestView {
  totalCount: number;
  chats: Array<{ chatTitle: string; count: number; hudLine: string }>;
}

export interface HudSnapshot {
  phase: GlintHudPhase;
  headerText: string;
  mainText: string;
  footerText: string;
  sparklinePoints: number[];
  signalCount: number;
  activeSignalIndex: number;
  activeSignalKey: string | null;
  selectedDraftIndex: number;
  activeDraft: SmartDraft | null;
  /** Server evaluation when available, else the local preview. */
  safetyEvaluation: SafetyGateEvaluation | null;
  safetySource: 'SERVER' | 'LOCAL_PREVIEW' | null;
  lastReceipt: ExecutionReceipt | null;
  toast: HudToast | null;
  countdownRemaining: number;
  guardianAlert: HudGuardianAlert | null;
  queuedAlerts: number;
  micActive: boolean;
  pcmBytesCaptured: number;
  lastVoiceTranscript: string;
  voiceSource: CommandSource | null;
  lastInputSourceLabel: string;
  batteryLevel: number;
  connected: boolean;
  digestCount: number;
  linkStatus: string;
  /** The wallet view on screen (WALLET phase, refreshed every 10 s); null while loading, on error and in every other frame. */
  wallet: WalletView | null;
  /** Last assistant answer (kept after the frame is left). */
  askAnswer: AskAnswer | null;
  /** Last thread summary (kept after the frame is left). */
  thread: ThreadAssist | null;
  selectedReplyIndex: number;
  busy: BusyState;
  /**
   * While busy: what is held so far. After busy mode ended: the catch-up summary, until the wearer
   * has dismissed it. Otherwise null.
   */
  held: HeldSummary | null;
  /** The price alert on screen (PRICE_ALERT phase), else null. */
  priceAlert: PriceAlertEvent | null;
  /** The graded call on screen (CALL_OUTCOME phase), else null. */
  callOutcome: CallOutcomeEvent | null;
  /** Graded calls held back by busy mode (they are part of `held.hudLines`). */
  heldOutcomes: number;
  /** The incoming Trust Wallet payment on screen (WALLET_RECEIVED phase), else null. */
  walletReceived: WalletReceivedEvent | null;
  /** Incoming payment notices held back by busy mode (they are part of `held.hudLines`). */
  heldReceived: number;
  /** Plain sentence of the notice on screen (`toast.kind === 'NOTICE'`), else null. */
  notice: string | null;
}

export interface GlintHudCallbacks {
  onStateChange?: (snapshot: HudSnapshot) => void;
  /** Server-side safety preview. Without it the gate shows the local preview only. */
  onPreview?: (req: ExecuteRequest) => Promise<PreviewOutcome>;
  /** Sends only ids to the server. Without it nothing is ever executed. */
  onExecute?: (req: ExecuteRequest) => Promise<ExecuteOutcome>;
  onClosePosition?: (req: CloseRequest) => Promise<CloseOutcome>;
  /** `hydrated` is the signal on screen, or null when voice is used with no signal (ask, wallet, ...). */
  onTranscribePcm?: (pcmChunks: Uint8Array[], hydrated: HydratedSignal | null) => Promise<TranscribeOutcome>;
  /** GET /api/wallet. Without it the wallet frame says that no backend is connected. */
  onWallet?: () => Promise<WalletOutcome>;
  /** POST /api/ask: a read-only question for the assistant. It can never trade. */
  onAsk?: (question: string, focusSignalId: string | null) => Promise<AskOutcome>;
  /** POST /api/assist/thread: summary + 3 suggested replies for the chat of a signal. */
  onThreadAssist?: (signalId: string) => Promise<ThreadOutcome>;
  /** POST /api/alerts: the server parses the spoken text and watches the mark. */
  onCreatePriceAlert?: (text: string, focusSignalId: string | null) => Promise<PriceAlertOutcome>;
}

export interface GlintHudOptions {
  bridge: EvenGlassesBridgeLike;
  signals: HydratedSignal[];
  pairing: PairingSession;
  callbacks?: GlintHudCallbacks;
  /** Undo window before anything is sent (default 3). */
  undoSeconds?: number;
  /** Length of one countdown step in ms (default 1000; tests use a few ms). */
  undoTickMs?: number;
  /** Clock for busy mode (default Date.now). */
  now?: () => number;
  /**
   * Text write budget: one container write is earned back every this many ms (default 250, i.e.
   * about 4 per second, the practical ceiling over Bluetooth). 0 turns the limiter off (tests).
   */
  hudWriteIntervalMs?: number;
  /**
   * Taps and double taps are ignored for this long after an alert frame appears (default 700), so
   * a tap meant for the frame before it never acts on the alert. 0 turns the guard off.
   */
  interruptTapGuardMs?: number;
}

interface PendingAction {
  seq: number;
  signalKey: string;
  hydrated: HydratedSignal;
  draft: SmartDraft;
  draftId: DraftRef;
  voiceTranscript?: string;
  inputSource: CommandSource;
  /** Gate line for a SUGGESTED reply: who proposed it. */
  inputLabel?: string;
  localSafety: SafetyGateEvaluation;
  preview: 'PENDING' | PreviewOutcome | null;
}

type QueuedInterrupt =
  | { kind: 'GUARDIAN'; alert: HudGuardianAlert }
  | { kind: 'PRICE'; event: PriceAlertEvent }
  | { kind: 'OUTCOME'; event: CallOutcomeEvent }
  | { kind: 'RECEIVED'; event: WalletReceivedEvent };
type RawFrame = { header: string; lines: string[]; footer: string };

const MAX_SIGNALS = 50;
const MAIN_LINES = 5;
/** Body lines of the glance card: a glance, not a dashboard. */
export const CARD_LINES = 3;
/** Longest line of the held summary (the display's 50 characters). */
const HELD_LINE_MAX = 50;
/** localStorage key (via the bridge) of the busy mode state, so it survives a WebView reload. */
export const BUSY_STORAGE_KEY = 'glint_busy';
/** The wallet frame refreshes this often while it is open, and blinks danger lines once per tick. */
export const WALLET_REFRESH_MS = 10_000;
export const WALLET_TICK_MS = 1_000;
const WALLET_REFRESH_TICKS = WALLET_REFRESH_MS / WALLET_TICK_MS;
/** setTimeout cannot wait longer than this (2^31 - 1 ms); longer busy windows re-arm the timer. */
const MAX_TIMER_MS = 2_147_483_647;
/** init() waits this long for the stored busy state before starting without it. */
const STORAGE_READ_TIMEOUT_MS = 1_500;
/** Telegram dates are whole seconds on another clock: slack when comparing them with the busy start. */
const HELD_CLOCK_SKEW_MS = 120_000;
/** Default refill time of one text write (about 4 per second over Bluetooth). */
export const HUD_WRITE_INTERVAL_MS = 250;
/** Writes that may go out at once after a quiet period: one full frame (3 containers) plus one. */
export const HUD_WRITE_BURST = 4;
/** The 5 items of the glasses menu, in order. Tap and swipe already do everything else. */
export const HUD_MENU_ITEMS = [
  { itemID: 1, itemName: 'Voice command' },
  { itemID: 2, itemName: 'Wallet' },
  { itemID: 3, itemName: 'Thread summary' },
  { itemID: 4, itemName: 'Busy mode' },
  { itemID: 5, itemName: 'Digest' },
] as const;
const NO_BACKEND_MESSAGE = 'No Glint backend connected';
const NO_SIGNAL_MESSAGE = 'No signal on screen for that command';

/** Frames a NEW signal may replace (never while busy). */
const FOCUSABLE_PHASES: ReadonlySet<GlintHudPhase> = new Set(['GLANCE_READ', 'DIGEST']);
/** Default of GlintHudOptions.interruptTapGuardMs. */
export const INTERRUPT_TAP_GUARD_MS = 700;

/**
 * Guardian and price alerts wait in the queue while one of these is on screen. The drafts, the gate
 * and the thread are in it because the wearer's next tap there sends something: an alert taking
 * the display a moment before that tap would receive it (a guardian alert's tap closes a position).
 */
const ALERT_DEFER_PHASES: ReadonlySet<GlintHudPhase> = new Set([
  'INTENT_WRITE',
  'SAFETY_GATE',
  'THREAD',
  'UNDO_COUNTDOWN',
  'EXECUTING',
  'VOICE_CAPTURE',
  'VOICE_TRANSCRIBING',
  'ASKING',
  'THREAD_LOADING',
]);
/** No new command, menu choice or voice capture can start from these. */
const NO_ACTION_PHASES: ReadonlySet<GlintHudPhase> = new Set([
  'UNDO_COUNTDOWN',
  'EXECUTING',
  'VOICE_TRANSCRIBING',
  'GUARDIAN_ALERT',
  'PRICE_ALERT',
  'CALL_OUTCOME',
  'WALLET_RECEIVED',
  'ASKING',
  'THREAD_LOADING',
]);
/** Frames that come back after an alert was dismissed (everything else returns home). */
const RESTORABLE_PHASES: ReadonlySet<GlintHudPhase> = new Set([
  'INTENT_WRITE',
  'DIGEST',
  'WALLET',
  'ASK_ANSWER',
  'THREAD',
  'RECEIPT_TOAST',
]);
/** Frames with nothing in progress: busy mode may replace them the moment it is switched. */
const IDLE_PHASES: ReadonlySet<GlintHudPhase> = new Set(['GLANCE_READ', 'DIGEST', 'BUSY', 'CATCH_UP']);

export function signalKeyOf(h: HydratedSignal): string {
  return h.signalId ?? `${h.signal.chatId}:${h.signal.messageId}`;
}

/* ------------------------------- formatting ------------------------------- */

export function fmtPx(px: number | null | undefined): string {
  if (typeof px !== 'number' || !Number.isFinite(px) || px <= 0) return '--';
  if (px >= 1000) return px.toFixed(1);
  if (px >= 10) return px.toFixed(2);
  return px.toFixed(4);
}

export function shortHex(h: string, head = 6, tail = 4): string {
  return h.length <= head + tail + 3 ? h : `${h.slice(0, head)}...${h.slice(-tail)}`;
}

/** Short, glasses-friendly reference to the Hyperliquid testnet explorer page of a result. */
export function explorerRef(txHash: string | null | undefined, explorerUrl: string | null | undefined): string {
  if (txHash) return `tx ${shortHex(txHash)}`;
  const addr = explorerUrl?.match(/\/explorer\/address\/(0x[0-9a-fA-F]{40})/)?.[1];
  if (addr) return `account ${shortHex(addr)} (tx not indexed yet)`;
  return 'n/a';
}

/** Marks a card that is not a real Telegram message. A live one needs no tag. */
function sourceTag(h: HydratedSignal): string {
  if (h.source === 'MANUAL_INJECT') return '[MANUAL]';
  if (h.demo || h.source === 'DEMO_SEED') return '[DEMO]';
  return '';
}

function skippedReasonText(reason: string | null): string {
  switch (reason) {
    case 'DEMO_SIGNAL':
      return 'demo signal';
    case 'MANUAL_SIGNAL':
      return 'manual inject';
    case 'TELEGRAM_NOT_CONFIGURED':
      return 'bot not configured';
    default:
      return reason ? reason.toLowerCase() : 'not attempted';
  }
}

export function telegramStatusLine(t: TelegramDeliveryDetail, chatTitle: string): string {
  if (t.delivered) return `TG: reply sent to ${chatTitle} (msg ${t.messageId ?? '?'})`;
  if (t.attempted) return `TG: REPLY FAILED - ${t.error ?? 'unknown error'}`;
  return `TG: no reply (${skippedReasonText(t.skippedReason)})`;
}

function tpSlPrices(markPx: number, isBuy: boolean, tpPct: number, slPct: number): { tp: number; sl: number } {
  const dir = isBuy ? 1 : -1;
  return { tp: markPx * (1 + (dir * tpPct) / 100), sl: markPx * (1 - (dir * slPct) / 100) };
}

/** One-line description of what a draft will do (used on the gate, countdown and failure frames). */
export function describeDraft(draft: SmartDraft): string {
  const o = draft.orderSpec;
  switch (draft.actionType) {
    case 'HL_ORDER_AND_TG_REPLY':
      return `HL TESTNET ${o?.isBuy ? 'BUY' : 'SELL'} $${o?.notionalUsd} ${o?.coin} ~$${fmtPx(o?.limitPx)} ${o?.leverage ?? 1}x ISO`;
    case 'HL_CLOSE_AND_TG_REPLY':
      return `HL TESTNET CLOSE ${Math.round((o?.closeFraction ?? 1) * 100)}% ${o?.coin} (reduce-only)`;
    case 'POLY_PAPER_AND_TG_REPLY':
      return `POLYMARKET PAPER ${o?.isBuy ? 'YES' : 'NO'} $${o?.notionalUsd} (no real bet)`;
    case 'GRAM_TRANSFER_AND_TG_REPLY':
      if (o?.venue === 'TRUST_WALLET' && o.payment) return trustPayLine(o.payment);
      return o?.paper ? `TON PAYMENT ${o.notionalUsd} (paper, nothing moves)` : `TON WALLET LINK ${o?.notionalUsd} (you sign in your wallet)`;
    default:
      return 'TELEGRAM REPLY ONLY (no order)';
  }
}

/** "PAY 50 USDC (Arbitrum) to 0x12ab...9f3c via Trust", shortened in steps to 50 characters. */
function trustPayLine(p: NonNullable<NonNullable<SmartDraft['orderSpec']>['payment']>): string {
  const to = p.recipient ? shortHex(p.recipient) : 'no recipient';
  const candidates = [
    `PAY ${p.amount} ${p.asset} (${p.chainLabel}) to ${to} via Trust`,
    `PAY ${p.amount} ${p.asset} (${p.chainLabel}) to ${to}`,
    `PAY ${p.amount} ${p.asset} to ${to} via Trust`,
  ];
  return candidates.find((c) => c.length <= 50) ?? candidates[candidates.length - 1].slice(0, 50);
}

/** Second gate line: the protection that will be attached, or the reply text. */
export function protectionLine(draft: SmartDraft): string {
  const o = draft.orderSpec;
  if (o?.venue === 'TRUST_WALLET' && o.payment) {
    // A chat-supplied address is flagged on the gate: the wearer must look at it before signing.
    if (!o.payment.recipient) return 'NO RECIPIENT: set GLINT_TRUST_RECIPIENT_ADDRESS';
    if (o.paper) return o.payment.recipientSource === 'MESSAGE' ? 'ADDRESS FROM CHAT, check it (paper payment)' : 'TO your configured payee (paper payment)';
    return o.payment.recipientSource === 'MESSAGE'
      ? 'ADDRESS FROM CHAT, check it in Trust Wallet'
      : 'TO your configured payee; you sign in Trust Wallet';
  }
  if (draft.actionType === 'HL_ORDER_AND_TG_REPLY' && o) {
    const tpPct = o.takeProfitPct;
    const slPct = o.stopLossPct;
    if (typeof tpPct !== 'number' || typeof slPct !== 'number') return 'NO TP/SL ATTACHED - gate will block';
    const ref = o.markPx > 0 ? o.markPx : o.limitPx;
    const { tp, sl } = tpSlPrices(ref, o.isBuy, tpPct, slPct);
    return `AUTO TP +${tpPct}% (~$${fmtPx(tp)}) / SL -${slPct}% (~$${fmtPx(sl)})`;
  }
  return `REPLY: "${draft.telegramReplyText}"`;
}

export function undoHeaderLine(remaining: number): string {
  return `SENDING IN ${remaining}..`;
}

/** One-line footer: each hint is a gesture in capitals and what it does ("TAP drafts"). */
function hints(...parts: string[]): string {
  return parts.filter((p) => p.length > 0).join('  ');
}

/** "NO_MARKET" -> "no market" for a status shown in a sentence. */
function plainStatus(code: string | null | undefined): string {
  return (code ?? '').replace(/_/g, ' ').trim().toLowerCase();
}

/** Who answered: "CLAUDE opus-5-5", "GROQ llama-3.3-70b-versatile", or RULES for a deterministic answer. */
export function assistLabel(source: AssistSource, model?: string | null): string {
  if (source === 'RULES') return 'RULES (no AI model)';
  const short = (model ?? '').split('/').pop()?.replace(/^claude-/i, '').trim() ?? '';
  const name = source === 'ZEROG' ? '0G' : source;
  return short ? `${name} ${short}` : name;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Local time as ASCII "14:05", with the date ("14:05 Nov 27") when it is not the same day as `now`. */
export function clockLabel(at: number, now: number = at): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return '--:--';
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const n = new Date(now);
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? hhmm : `${hhmm} ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

function fitsHud(text: string, maxPx: number): boolean {
  return getTextWidth(sanitizeForG2Font(text).text) <= maxPx;
}

/**
 * Header with one part that may be shortened (a chat title), so the part after it (who wrote the
 * summary) is never the one the 420 px header container cuts off.
 */
function fitHeader(prefix: string, flex: string, suffix: string): string {
  let mid = flex.replace(/\s+/g, ' ').trim();
  if (fitsHud(`${prefix}${mid}${suffix}`, G2_DISPLAY.HEADER_WIDTH)) return `${prefix}${mid}${suffix}`;
  while (mid.length > 1 && !fitsHud(`${prefix}${mid}..${suffix}`, G2_DISPLAY.HEADER_WIDTH)) mid = mid.slice(0, -1).trimEnd();
  return `${prefix}${mid}..${suffix}`;
}

/**
 * Header of the signal card: "[DEMO] @handle | Chat title 2/4". The index always shows: the chat
 * title is shortened first (down to nothing), then the handle.
 */
export function cardHeader(tag: string, handle: string, chatTitle: string, index: string): string {
  const max = G2_DISPLAY.HEADER_WIDTH;
  const lead = tag ? `${tag} ` : '';
  const who = handle.replace(/\s+/g, ' ').trim();
  let title = chatTitle.replace(/\s+/g, ' ').trim();
  const full = `${lead}${who} | ${title} ${index}`;
  if (fitsHud(full, max)) return full;
  while (title.length > 1) {
    title = title.slice(0, -1).trimEnd();
    const c = `${lead}${who} | ${title}.. ${index}`;
    if (fitsHud(c, max)) return c;
  }
  if (fitsHud(`${lead}${who} ${index}`, max)) return `${lead}${who} ${index}`;
  let h = who;
  while (h.length > 1) {
    h = h.slice(0, -1).trimEnd();
    const c = `${lead}${h}.. ${index}`;
    if (fitsHud(c, max)) return c;
  }
  return `${lead}${index}`;
}

/**
 * Footers are one line. Takes the first candidate that fits with `suffix` (digest count, link
 * status), so a long status shortens the gesture hints instead of being cut off itself.
 */
function fitFooter(candidates: string[], suffix = ''): string {
  for (const c of candidates) {
    if (fitsHud(`${c}${suffix}`, G2_DISPLAY.CONTENT_WIDTH)) return `${c}${suffix}`;
  }
  return `${candidates[candidates.length - 1] ?? ''}${suffix}`;
}

/** "3 signals | 1 alert" -> "3 signals, 1 alert": a list reads easier with commas than with pipes. */
function commaList(line: string): string {
  return line.split(' | ').join(', ');
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * Body lines for a failed request: the server's own message, except for the session errors, whose
 * message is written for developers ("POST /api/pair ... Bearer"); the wearer just needs to pair.
 */
function failureLines(f: Pick<AssistFailure, 'error' | 'message'>, fallback: string): string[] {
  if (f.error === 'SESSION_REQUIRED' || f.error === 'SESSION_INVALID') {
    return ['This device is not paired with the Glint server.', 'Pair it first: send /pair to the Glint bot for a code.'];
  }
  return wrapG2Lines(f.message || fallback, G2_DISPLAY.CONTENT_WIDTH, 3);
}

function failureFromError(err: unknown): AssistFailure {
  return { ok: false, error: 'CLIENT_ERROR', message: err instanceof Error ? err.message : String(err) };
}

/** Validates a stored busy state; anything else (missing, corrupt, off) is "not busy". */
function parseBusyState(raw: string, now: number): BusyState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<BusyState> | null;
    if (!v || v.enabled !== true) return null;
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    return { enabled: true, since: num(v.since) ?? now, until: num(v.until) };
  } catch {
    return null;
  }
}

/* ------------------------------- controller ------------------------------- */

/**
 * GLINT Even G2 HUD controller (576 x 288 monochrome green), built on
 * `@evenrealities/even_hub_sdk` and `@evenrealities/pretext`.
 *
 * Honesty rules: the HUD never invents a receipt, order id, hash, transcript or "pass" result.
 * Everything that claims an action happened comes from the server's response. The same holds for
 * the assistant-era frames: wallet lines, answers, summaries and price alerts are shown as the
 * server sent them (labelled RULES when no language model wrote them), and a failed request shows
 * the failure, never a stand-in value.
 *
 * Gestures per frame (the footer of each frame says the same):
 *   feed / idle     tap = drafts, swipe = next / previous signal, hold = voice. 2x tap asks
 *                   the glasses to exit (shutDownPageContainer(1), their exit dialog)
 *   drafts          swipe = pick, tap = safety gate, 2x tap = back
 *   safety gate     tap = start the undo countdown, 2x tap = cancel
 *   undo countdown  2x tap = undo (nothing sent)
 *   wallet          swipe = page, tap / 2x tap = back
 *   ask answer      tap / 2x tap = back, hold = ask again
 *   thread          swipe = pick a reply, tap = safety gate for `reply <text>`, 2x tap = back
 *   guardian alert  tap = close the position, 2x tap = dismiss
 *   price alert     tap / 2x tap = dismiss
 *   busy            2x tap = end busy mode (then the catch-up summary), hold = voice
 *   catch-up        tap / 2x tap = continue (held alerts, then the feed)
 * Everything that sends something (an order, a paper trade, a wallet link, a Telegram reply) goes
 * safety gate -> undo countdown -> server. Questions, the wallet, summaries and busy mode send
 * nothing; a price alert only asks the server to watch a price.
 * The wallet opens from the glasses menu (HUD_MENU_ITEMS) or by saying / typing "wallet".
 *
 * Text writes are rate limited (see flushText): about 4 container writes per second, latest frame wins.
 */
export class GlintHudController {
  private bridge: EvenGlassesBridgeLike;
  private signals: HydratedSignal[];
  private pairing: PairingSession;
  private callbacks: GlintHudCallbacks;
  private readonly undoSeconds: number;
  private readonly undoTickMs: number;
  private readonly now: () => number;
  private readonly writeIntervalMs: number;

  private phase: GlintHudPhase = 'GLANCE_READ';
  private activeKey: string | null = null;
  private selectedDraftIndex = 0;

  private pending: PendingAction | null = null;
  private pendingSeq = 0;
  private gateNotice: string | null = null;
  private countdownRemaining = 0;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every arm, undo and clear: a tick of an older countdown never touches a newer one. */
  private countdownGen = 0;
  private readonly interruptTapGuardMs: number;
  /** Date.now() when the alert frame on screen appeared (see interruptTapGuardMs). */
  private interruptShownAt = 0;
  private executingLabel = '';
  private recentExecutionKeys = new Set<string>();

  private toast: HudToast | null = null;
  private lastReceipt: ExecutionReceipt | null = null;

  private guardianAlert: HudGuardianAlert | null = null;
  private alertQueue: HudGuardianAlert[] = [];
  private seenAlertIds = new Set<string>();
  /** Frame to restore after the alert on screen; GLANCE_READ means "home" (feed, or BUSY while busy). */
  private alertReturnPhase: GlintHudPhase = 'GLANCE_READ';

  private priceAlert: PriceAlertEvent | null = null;
  private priceAlertQueue: PriceAlertEvent[] = [];
  private seenPriceAlertIds = new Set<string>();
  /** A graded call on screen / waiting behind an action or another alert / held by busy mode. */
  private callOutcome: CallOutcomeEvent | null = null;
  private callOutcomeQueue: CallOutcomeEvent[] = [];
  private heldOutcomes: CallOutcomeEvent[] = [];
  private seenOutcomeIds = new Set<string>();
  /** An incoming Trust Wallet payment on screen / waiting / held by busy mode. */
  private walletReceived: WalletReceivedEvent | null = null;
  private receivedQueue: WalletReceivedEvent[] = [];
  private heldReceived: WalletReceivedEvent[] = [];
  private seenReceivedIds = new Set<string>();

  private wallet: WalletView | null = null;
  private walletError: AssistFailure | null = null;
  private walletLoading = false;
  private walletPage = 0;
  private walletTicks = 0;
  private walletBlinkOn = true;
  private walletTimer: ReturnType<typeof setInterval> | null = null;

  private askQuestion = '';
  private askSource: CommandSource = 'TYPED';
  private askAnswer: AskAnswer | null = null;
  private askSeq = 0;
  private askInFlight = false;

  private thread: ThreadAssist | null = null;
  private threadSignalKey: string | null = null;
  private threadNotice: string | null = null;
  private selectedReplyIndex = 0;
  private threadSeq = 0;
  private threadInFlight = false;

  private busy: BusyState = BUSY_OFF;
  /** True while the busy state on screen came from storage (the HUD did not see it start). */
  private busyRestored = false;
  private busyTimer: ReturnType<typeof setTimeout> | null = null;
  /** Held while busy. Kept until the catch-up frame is dismissed, so nothing is dropped unseen. */
  private heldSignals = new Map<string, HydratedSignal>();
  private heldAlerts: HudGuardianAlert[] = [];
  private heldPriceAlerts: PriceAlertEvent[] = [];
  /** Summary to show (or being shown) after busy mode ended; null once dismissed. */
  private catchUp: HeldSummary | null = null;

  private digest: DigestView = { totalCount: 0, chats: [] };
  private linkStatus = 'CONNECTING';

  private pageCreated = false;
  /** Set by destroy(): no timer may be (re)started afterwards, e.g. by a late server answer. */
  private destroyed = false;
  private micActive = false;
  private pcmChunks: Uint8Array[] = [];
  private transcribeSeq = 0;
  private pcmBytesCaptured = 0;
  private lastVoiceTranscript = '';
  private voiceSource: CommandSource | null = null;
  private lastInputSourceLabel = 'R1 RING';
  private batteryLevel = 0;
  private connected = false;

  private imageSendChain: Promise<void> = Promise.resolve();
  private unsubEvents: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;

  /** The frame the HUD wants on the glasses (the snapshot reports this one). */
  private currentHeader = '';
  private currentMain = '';
  private currentFooter = '';
  /** What was last written to the glasses; differs from current* only while the limiter holds a frame. */
  private sentHeader = '';
  private sentMain = '';
  private sentFooter = '';
  private writeTokens = HUD_WRITE_BURST;
  private writeTokensAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(params: GlintHudOptions) {
    this.bridge = params.bridge;
    this.signals = [...params.signals];
    this.pairing = params.pairing;
    this.callbacks = params.callbacks ?? {};
    this.undoSeconds = Math.max(1, Math.floor(params.undoSeconds ?? 3));
    this.undoTickMs = Math.max(1, params.undoTickMs ?? 1000);
    this.now = params.now ?? (() => Date.now());
    this.writeIntervalMs = Math.max(0, params.hudWriteIntervalMs ?? HUD_WRITE_INTERVAL_MS);
    this.interruptTapGuardMs = Math.max(0, params.interruptTapGuardMs ?? INTERRUPT_TAP_GUARD_MS);
    this.activeKey = this.signals[0] ? signalKeyOf(this.signals[0]) : null;
  }

  /**
   * Creates the G2 startup containers (`hdr`, `main`, `ftr`, `spk`) and subscribes to
   * temple touchpad, R1 ring, menu and microphone events.
   */
  async init(): Promise<void> {
    await this.restoreBusy();
    const frames = this.composeContainerTexts();
    this.currentHeader = frames.header;
    this.currentMain = frames.main;
    this.currentFooter = frames.footer;
    this.sentHeader = frames.header;
    this.sentMain = frames.main;
    this.sentFooter = frames.footer;

    const pageSpec = {
      containerTotalNum: 4,
      textObject: [
        new TextContainerProperty({
          containerID: 1,
          containerName: 'hdr',
          xPosition: 12,
          yPosition: 6,
          width: G2_DISPLAY.HEADER_WIDTH,
          height: 34,
          textColor: 3,
          isEventCapture: 0,
          zOrderIndex: 1,
          content: this.currentHeader,
        }),
        new TextContainerProperty({
          containerID: 2,
          containerName: 'main',
          xPosition: 12,
          yPosition: 46,
          width: G2_DISPLAY.CONTENT_WIDTH,
          height: 182,
          textColor: 4,
          isEventCapture: 1,
          zOrderIndex: 2,
          content: this.currentMain,
        }),
        new TextContainerProperty({
          containerID: 3,
          containerName: 'ftr',
          xPosition: 12,
          yPosition: 236,
          width: G2_DISPLAY.CONTENT_WIDTH,
          height: 42,
          textColor: 2,
          isEventCapture: 0,
          zOrderIndex: 3,
          content: this.currentFooter,
        }),
      ],
      imageObject: [
        new ImageContainerProperty({
          containerID: 4,
          containerName: 'spk',
          xPosition: 444,
          yPosition: 6,
          width: G2_DISPLAY.SPARKLINE_WIDTH,
          height: G2_DISPLAY.SPARKLINE_HEIGHT,
          zOrderIndex: 4,
        }),
      ],
      menuObject: new MenuContainerProperty({
        menuItems: HUD_MENU_ITEMS.map((m) => new MenuItemProperty({ itemID: m.itemID, itemName: m.itemName })),
      }),
    };

    const createRes = await this.bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer(pageSpec)
    );
    if (createRes !== StartUpPageCreateResult.success) {
      // The WebView reloaded while the glasses still held a page from before: rebuild cleanly.
      await this.bridge.rebuildPageContainer(new RebuildPageContainer(pageSpec));
    }
    this.pageCreated = true;

    await this.enqueueSparklineUpdate();

    const current = this.getCurrentSignal();
    if (current) await this.bridge.setLocalStorage('glint_active_msg', signalKeyOf(current));

    this.unsubEvents = this.bridge.onEvenHubEvent((event) => {
      void this.handleBridgeEvent(event);
    });

    if (this.bridge.onDeviceStatusChanged) {
      this.unsubStatus = this.bridge.onDeviceStatusChanged((status) => {
        this.connected = status.connectType === DeviceConnectType.Connected;
        if (typeof status.batteryLevel === 'number') this.batteryLevel = status.batteryLevel;
        this.notifyState();
      });
    }

    this.notifyState();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearCountdown();
    this.stopWalletTimer();
    this.clearBusyTimer();
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.unsubEvents?.();
    this.unsubStatus?.();
  }

  /* ------------------------------ public state ----------------------------- */

  getCurrentSignal(): HydratedSignal | null {
    if (this.signals.length === 0) return null;
    return this.signals.find((s) => signalKeyOf(s) === this.activeKey) ?? this.signals[0];
  }

  getSignals(): readonly HydratedSignal[] {
    return this.signals;
  }

  getActiveDraft(): SmartDraft | null {
    if (this.pending) return this.pending.draft;
    const h = this.getCurrentSignal();
    if (!h) return null;
    return h.smartDrafts[this.selectedDraftIndex] ?? h.smartDrafts[0] ?? null;
  }

  getSnapshot(): HudSnapshot {
    const h = this.getCurrentSignal();
    const preview = this.pending?.preview;
    const serverSafety = preview && preview !== 'PENDING' && preview.ok ? preview.preview.safety : null;
    return {
      phase: this.phase,
      headerText: this.currentHeader,
      mainText: this.currentMain,
      footerText: this.currentFooter,
      sparklinePoints: h?.hyperliquid.sparklinePts ?? [],
      signalCount: this.signals.length,
      activeSignalIndex: h ? this.signals.indexOf(h) : -1,
      activeSignalKey: h ? signalKeyOf(h) : null,
      selectedDraftIndex: this.selectedDraftIndex,
      activeDraft: this.getActiveDraft(),
      safetyEvaluation: serverSafety ?? this.pending?.localSafety ?? null,
      safetySource: serverSafety ? 'SERVER' : this.pending ? 'LOCAL_PREVIEW' : null,
      lastReceipt: this.lastReceipt,
      toast: this.toast,
      countdownRemaining: this.countdownRemaining,
      guardianAlert: this.guardianAlert,
      queuedAlerts: this.queuedCount(),
      micActive: this.micActive,
      pcmBytesCaptured: this.pcmBytesCaptured,
      lastVoiceTranscript: this.lastVoiceTranscript,
      voiceSource: this.voiceSource,
      lastInputSourceLabel: this.lastInputSourceLabel,
      batteryLevel: this.batteryLevel,
      connected: this.connected,
      digestCount: this.digest.totalCount,
      linkStatus: this.linkStatus,
      wallet: this.wallet,
      askAnswer: this.askAnswer,
      thread: this.thread,
      selectedReplyIndex: this.selectedReplyIndex,
      busy: this.busy,
      held: this.busy.enabled ? this.heldSummary() : this.catchUp,
      priceAlert: this.priceAlert,
      callOutcome: this.callOutcome,
      heldOutcomes: this.heldOutcomes.length,
      walletReceived: this.walletReceived,
      heldReceived: this.heldReceived.length,
      notice: this.toast?.kind === 'NOTICE' ? this.toast.message : null,
    };
  }

  /**
   * Inserts or updates a hydrated signal (realtime stream / polling). A NEW signal takes over the
   * glasses only while the wearer is reading the feed; during a draft, gate, countdown, receipt,
   * alert, wallet or answer it is queued silently so it never interrupts. While busy it is stored
   * and counted for the catch-up summary, and never takes the display. Updates are applied in place.
   */
  async pushSignal(hydrated: HydratedSignal): Promise<void> {
    const key = signalKeyOf(hydrated);
    const idx = this.signals.findIndex((s) => signalKeyOf(s) === key);
    const isActive = key === this.activeKey;
    if (idx >= 0) {
      this.signals[idx] = hydrated;
      if (this.heldSignals.has(key)) this.heldSignals.set(key, hydrated);
      if (isActive) await this.refreshHudContainers(this.phase === 'GLANCE_READ');
      else this.notifyState();
      return;
    }
    this.signals.unshift(hydrated);
    if (this.signals.length > MAX_SIGNALS) this.signals.length = MAX_SIGNALS;
    if (this.activeKey === null) this.activeKey = key;
    if (this.busy.enabled) {
      // New to this HUD while busy = held. After a WebView reload the server re-sends its whole
      // list, so then only messages from the busy window count (with slack for clock skew).
      const fromBusyWindow = hydrated.signal.timestamp >= (this.busy.since ?? 0) - HELD_CLOCK_SKEW_MS;
      if (!this.busyRestored || fromBusyWindow) {
        this.heldSignals.set(key, hydrated);
      } else if (this.phase === 'BUSY') {
        // A card from before busy mode (re-sent after a reload): it is the feed the wearer already
        // had, so the newest of them is where the feed stands when busy mode ends. No frame changes.
        this.activeKey = key;
      }
      await this.refreshHudContainers(false);
      return;
    }
    if (FOCUSABLE_PHASES.has(this.phase)) {
      this.activeKey = key;
      this.selectedDraftIndex = 0;
      this.phase = 'GLANCE_READ';
      await this.refreshHudContainers(true);
      return;
    }
    await this.refreshHudContainers(false);
  }

  /**
   * Companion click on a feed card: shows that signal (ignored while an action is in flight, and
   * while busy mode hides the feed).
   */
  async focusSignal(key: string): Promise<void> {
    if (!this.canStartAction() || this.micActive || this.busy.enabled) return;
    if (!this.signals.some((s) => signalKeyOf(s) === key)) return;
    this.activeKey = key;
    await this.goHome();
  }

  async updatePairing(pairing: PairingSession): Promise<void> {
    this.pairing = pairing;
    if (this.pending) {
      this.pending.localSafety = this.evaluateLocal(this.pending.hydrated, this.pending.draft);
    }
    await this.refreshHudContainers(false);
  }

  async setDigest(digest: DigestView): Promise<void> {
    this.digest = { totalCount: digest.totalCount, chats: digest.chats.slice(0, 20) };
    await this.refreshHudContainers(false);
  }

  /** Short realtime link label shown on the HUD, e.g. "LIVE", "POLLING", "OFFLINE". */
  async setLinkStatus(label: string): Promise<void> {
    if (label === this.linkStatus) return;
    this.linkStatus = label;
    await this.refreshHudContainers(false);
  }

  /**
   * Interrupts with a guardian alert (deferred while an action is in flight). While busy only
   * urgent alerts (near liquidation, stop level) interrupt; the others are held for the catch-up.
   */
  async pushGuardianAlert(alert: HudGuardianAlert): Promise<void> {
    if (alert.resolved) return;
    const id = alert.alertId ?? `${alert.suggestedAction.coin}:${alert.kind}:${alert.at}`;
    if (this.seenAlertIds.has(id)) return;
    this.seenAlertIds.add(id);
    if (this.busy.enabled && !isUrgentAlert(alert)) {
      this.heldAlerts.push(alert);
      await this.refreshHudContainers(false);
      return;
    }
    if (this.interruptBlocked()) {
      this.alertQueue.push(alert);
      await this.refreshHudContainers(false); // an alert on screen shows how many more are waiting
      return;
    }
    await this.presentInterrupt({ kind: 'GUARDIAN', alert }, true);
  }

  /**
   * A price alert the wearer set has fired (`price_alert` realtime event). Same queue rules as a
   * guardian alert: never over a countdown, a send, a transcription or another alert. Held while busy.
   */
  async pushPriceAlert(event: PriceAlertEvent): Promise<void> {
    const id = event?.alert?.id;
    if (typeof id !== 'string' || !id || this.seenPriceAlertIds.has(id)) return;
    this.seenPriceAlertIds.add(id);
    if (this.busy.enabled) {
      this.heldPriceAlerts.push(event);
      await this.refreshHudContainers(false);
      return;
    }
    if (this.interruptBlocked()) {
      this.priceAlertQueue.push(event);
      await this.refreshHudContainers(false);
      return;
    }
    await this.presentInterrupt({ kind: 'PRICE', event }, true);
  }

  /**
   * "How did it go?": a call the wearer acted on has been graded (`call_outcome` realtime event).
   * Same rules as a price alert: it never interrupts a countdown, a send, a voice capture, a
   * question on its way or another alert (it waits in the queue), and while busy it is held and
   * counted for the catch-up summary. One frame per execution: a repeated event is ignored.
   */
  async pushCallOutcome(e: CallOutcomeEvent): Promise<void> {
    const id = e?.executionId;
    if (typeof id !== 'string' || !id || this.seenOutcomeIds.has(id)) return;
    this.seenOutcomeIds.add(id);
    if (this.busy.enabled) {
      this.heldOutcomes.push(e);
      await this.refreshHudContainers(false);
      return;
    }
    if (this.interruptBlocked()) {
      this.callOutcomeQueue.push(e);
      await this.refreshHudContainers(false);
      return;
    }
    await this.presentInterrupt({ kind: 'OUTCOME', event: e }, true);
  }

  /**
   * A stablecoin balance of the wearer's Trust Wallet address went up (`wallet_received` realtime
   * event). Same rules as a price alert: never over a countdown, a send, a voice capture, a
   * question on its way or another alert (it waits in the queue); held while busy. One frame per id.
   */
  async pushWalletReceived(e: WalletReceivedEvent): Promise<void> {
    const id = e?.id;
    if (typeof id !== 'string' || !id || this.seenReceivedIds.has(id)) return;
    this.seenReceivedIds.add(id);
    if (this.busy.enabled) {
      this.heldReceived.push(e);
      await this.refreshHudContainers(false);
      return;
    }
    if (this.interruptBlocked()) {
      this.receivedQueue.push(e);
      await this.refreshHudContainers(false);
      return;
    }
    await this.presentInterrupt({ kind: 'RECEIVED', event: e }, true);
  }

  /**
   * Turns busy mode on (optionally with an auto-off after `minutes`) or off. The state changes at
   * once; the frame changes at once only when nothing is in progress on screen, otherwise the
   * busy / catch-up frame appears when the wearer gets back.
   */
  async setBusy(enable: boolean, minutes: number | null = null): Promise<void> {
    await this.applyBusy(enable, minutes, IDLE_PHASES.has(this.phase) && !this.micActive);
  }

  /** Opens the wallet glance (refreshes on open and every 10 s while it is open). */
  async openWallet(): Promise<void> {
    if (!this.canStartAction()) return;
    await this.enterWallet();
  }

  /** Asks the assistant for a summary of the current signal's chat and 3 replies to pick from. */
  async openThreadAssist(): Promise<void> {
    if (!this.canStartAction()) return;
    await this.enterThread();
  }

  /** Asks the read-only assistant a question. Ignored while another question is on its way. */
  async ask(question: string, source: CommandSource = 'TYPED'): Promise<void> {
    const q = question.trim();
    if (q.length < 2 || !this.canStartAction()) return;
    this.lastVoiceTranscript = q;
    this.voiceSource = source;
    await this.enterAsk(q, source);
  }

  /**
   * Applies a command transcript: from speech-to-text (`STT`) or the browser twin's typed
   * fallback (`TYPED`). `classifyVoiceIntent` decides what it is first: a question, a price alert,
   * the wallet, busy mode and the thread summary never reach the trade compiler. A trade / reply
   * command is compiled locally for the preview; the server rebuilds it on execute.
   */
  async applyVoiceTranscript(transcript: string, source: CommandSource = 'TYPED'): Promise<void> {
    if (!this.canStartAction()) return;
    await this.routeTranscript(transcript, source);
  }

  private async routeTranscript(transcript: string, source: CommandSource): Promise<void> {
    const text = transcript.trim();
    if (text.length < 2) return;
    if (this.micActive) await this.stopMic(); // a typed command replaces a capture in progress
    this.lastVoiceTranscript = text;
    this.voiceSource = source;
    const intent = classifyVoiceIntent(text);
    switch (intent.kind) {
      case 'ASK':
        await this.enterAsk(intent.question, source);
        return;
      case 'PRICE_ALERT':
        await this.createPriceAlert(intent.text);
        return;
      case 'WALLET':
        await this.enterWallet();
        return;
      case 'BUSY':
        if (!intent.enable && !this.busy.enabled) {
          await this.showNotice('BUSY MODE IS OFF', 'Busy mode was not on.');
          return;
        }
        await this.applyBusy(intent.enable, intent.minutes, true);
        return;
      case 'THREAD':
        await this.enterThread();
        return;
      default:
        break;
    }
    const hydrated = this.getCurrentSignal();
    if (!hydrated) {
      await this.showNotice('NO SIGNAL', `${NO_SIGNAL_MESSAGE}.`, 'ERROR', [
        NO_SIGNAL_MESSAGE,
        `Command: "${text}"`,
        'Nothing was compiled or sent.',
      ]);
      return;
    }
    await this.enterTradeCommand(hydrated, text, source);
  }

  private async enterTradeCommand(hydrated: HydratedSignal, text: string, source: CommandSource): Promise<void> {
    const compiled = compileVoiceCommand(
      text,
      hydrated.signal,
      hydrated.hyperliquid,
      hydrated.polymarket,
      hydrated.gramWallet,
      // Same default size the server uses for this sender, so the local preview matches its draft.
      hydrated.sizing ? { notionalUsd: hydrated.sizing.notionalUsd } : {}
    );
    await this.enterSafetyGate(hydrated, compiled, 'voice', source, text);
  }

  /* ------------------------------ bridge events ---------------------------- */

  async handleBridgeEvent(event: EvenHubEvent): Promise<void> {
    // 1. Raw PCM frame from the G2 microphone
    if (event.audioEvent) {
      const pcm = event.audioEvent.audioPcm;
      if (this.micActive && pcm && pcm.length > 0) {
        this.pcmChunks.push(pcm);
        this.pcmBytesCaptured += pcm.length;
        if (event.audioEvent.speakerRole === AudioSpeakerRole.Self) {
          this.lastInputSourceLabel = 'G2 MIC (SELF)';
        }
        this.notifyState();
      }
      return;
    }

    // 2. OS menu item
    if (event.menuItemClickEvent?.itemID) {
      const itemID = event.menuItemClickEvent.itemID;
      this.lastInputSourceLabel = 'G2 OS MENU';
      if (!this.canStartAction()) return;
      if (itemID === 1) {
        await this.startVoiceCapture();
        return;
      }
      if (itemID < 1 || itemID > HUD_MENU_ITEMS.length) return;
      if (this.micActive) await this.stopMic(); // any other menu choice ends a capture in progress
      if (itemID === 2) {
        await this.enterWallet();
      } else if (itemID === 3) {
        await this.enterThread();
      } else if (itemID === 4) {
        await this.applyBusy(!this.busy.enabled, null, true);
      } else if (itemID === 5) {
        this.resetToFeedState();
        this.phase = 'DIGEST';
        await this.refreshHudContainers(false);
      }
      return;
    }

    // 3. Gestures. Protobuf omits 0 on the wire, so a tap (CLICK_EVENT = 0) has no eventType.
    const sys = event.sysEvent;
    const txt = event.textEvent;
    if (!sys && !txt) return;

    const srcCode = sys?.eventSource;
    if (srcCode === EventSourceType.TOUCH_EVENT_FROM_RING) this.lastInputSourceLabel = 'R1 RING';
    else if (srcCode === EventSourceType.TOUCH_EVENT_FROM_GLASSES_R) this.lastInputSourceLabel = 'TEMPLE R';
    else if (srcCode === EventSourceType.TOUCH_EVENT_FROM_GLASSES_L) this.lastInputSourceLabel = 'TEMPLE L';

    const sysType = sys ? (sys.eventType ?? OsEventTypeList.CLICK_EVENT) : null;
    const txtType = txt ? (txt.eventType ?? OsEventTypeList.CLICK_EVENT) : null;
    const matches = (target: OsEventTypeList) => sysType === target || txtType === target;

    if (
      sysType === OsEventTypeList.FOREGROUND_ENTER_EVENT ||
      sysType === OsEventTypeList.FOREGROUND_EXIT_EVENT ||
      sysType === OsEventTypeList.SYSTEM_EXIT_EVENT ||
      sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT ||
      sysType === OsEventTypeList.IMU_DATA_REPORT
    ) {
      return;
    }

    if (sysType === OsEventTypeList.LONG_PRESS_EVENT) {
      await this.startVoiceCapture();
      return;
    }
    if (sysType === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) {
      if (this.micActive) await this.stopVoiceCaptureAndTranscribe();
      return;
    }
    if (matches(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
      if (this.interruptJustShown()) return;
      await this.onDoubleTap();
      return;
    }
    if (matches(OsEventTypeList.SCROLL_TOP_EVENT)) {
      await this.onScroll(-1);
      return;
    }
    if (matches(OsEventTypeList.SCROLL_BOTTOM_EVENT)) {
      await this.onScroll(1);
      return;
    }
    if (matches(OsEventTypeList.CLICK_EVENT)) {
      if (this.interruptJustShown()) return;
      await this.onSingleTap();
    }
  }

  /* --------------------------------- voice --------------------------------- */

  private canStartAction(): boolean {
    return !NO_ACTION_PHASES.has(this.phase) && !this.unprotectedOnScreen();
  }

  /**
   * The "filled, TP/SL failed" frame: an open position with no protection. Only its own tap (close
   * it) or double tap (keep it open) leaves it; hold, the menu, a companion click and alerts wait.
   */
  private unprotectedOnScreen(): boolean {
    return this.phase === 'RECEIPT_TOAST' && this.toast?.kind === 'RECEIPT' && this.toast.receipt.status === 'PROTECTION_FAILED';
  }

  /** True for a moment after an alert frame appeared: a tap then was meant for the frame before it. */
  private interruptJustShown(): boolean {
    if (this.interruptTapGuardMs === 0) return false;
    const alertUp = this.phase === 'GUARDIAN_ALERT' || this.phase === 'PRICE_ALERT' || this.phase === 'CALL_OUTCOME' || this.phase === 'WALLET_RECEIVED';
    return alertUp && Date.now() - this.interruptShownAt < this.interruptTapGuardMs;
  }

  /** Voice works with or without a signal on screen: only trade / thread commands need one. */
  private async startVoiceCapture(): Promise<void> {
    if (!this.pageCreated || this.micActive || !this.canStartAction()) return;
    this.resetToFeedState();
    this.pcmChunks = [];
    this.pcmBytesCaptured = 0;
    this.micActive = true;
    this.phase = 'VOICE_CAPTURE';
    await this.bridge.audioControl(true, AudioInputSource.Glasses);
    await this.refreshHudContainers(false);
  }

  private async stopMic(): Promise<void> {
    if (!this.micActive) return;
    this.micActive = false;
    await this.bridge.audioControl(false, AudioInputSource.Glasses);
  }

  private async stopVoiceCaptureAndTranscribe(): Promise<void> {
    await this.stopMic();
    if (this.pcmBytesCaptured === 0) {
      await this.showToast({
        kind: 'VOICE_ERROR',
        error: 'AUDIO_EMPTY',
        message: 'No microphone audio was captured. Hold longer, or use the typed command on the companion.',
      });
      return;
    }
    if (!this.callbacks.onTranscribePcm) {
      await this.showToast({ kind: 'VOICE_ERROR', error: 'NO_BACKEND', message: 'No Glint backend connected for speech-to-text.' });
      return;
    }
    this.phase = 'VOICE_TRANSCRIBING';
    const seq = ++this.transcribeSeq;
    await this.refreshHudContainers(false);
    let r: TranscribeOutcome;
    try {
      r = await this.callbacks.onTranscribePcm(this.pcmChunks, this.getCurrentSignal());
    } catch (err) {
      r = { ok: false, error: 'CLIENT_ERROR', message: (err as Error).message };
    }
    // Cancelled meanwhile (or cancelled and superseded by a newer recording): drop this transcript.
    if (this.phase !== 'VOICE_TRANSCRIBING' || this.transcribeSeq !== seq) return;
    if (!r.ok) {
      await this.showToast({ kind: 'VOICE_ERROR', error: r.error, message: r.message });
      return;
    }
    if (r.text.trim().length < 2) {
      await this.showToast({ kind: 'VOICE_ERROR', error: 'STT_EMPTY_TRANSCRIPT', message: 'Speech-to-text heard too little to make a command.' });
      return;
    }
    await this.routeTranscript(r.text, 'STT');
    // Defensive: every route shows its own frame. (The seq check keeps this from touching a newer
    // recording that started while a slow route, e.g. a question, was still running.)
    if (this.phase === 'VOICE_TRANSCRIBING' && this.transcribeSeq === seq) await this.goHome();
  }

  /* -------------------------------- gestures ------------------------------- */

  private async onSingleTap(): Promise<void> {
    switch (this.phase) {
      case 'GLANCE_READ':
        if (!this.getCurrentSignal()) return;
        this.selectedDraftIndex = 0;
        this.phase = 'INTENT_WRITE';
        await this.refreshHudContainers(false);
        return;
      case 'INTENT_WRITE': {
        const h = this.getCurrentSignal();
        const d = this.getActiveDraft();
        if (h && d) await this.enterSafetyGate(h, d, d.id, 'PRESET');
        return;
      }
      case 'VOICE_CAPTURE':
        await this.stopVoiceCaptureAndTranscribe();
        return;
      case 'SAFETY_GATE':
        await this.armCountdown();
        return;
      case 'GUARDIAN_ALERT':
        await this.closeFromAlert();
        return;
      case 'PRICE_ALERT':
      case 'CALL_OUTCOME':
      case 'WALLET_RECEIVED':
        await this.dismissInterrupt();
        return;
      case 'RECEIPT_TOAST':
        if (this.toast?.kind === 'RECEIPT' && this.toast.receipt.status === 'PROTECTION_FAILED') {
          const r = this.toast.receipt;
          await this.runClose({ coin: r.coin, fraction: 1 }, `CLOSE 100% ${r.coin} (unprotected)`);
          return;
        }
        await this.goHome();
        return;
      case 'DIGEST':
      case 'WALLET':
      case 'ASK_ANSWER':
        await this.goHome();
        return;
      case 'THREAD':
        await this.sendSelectedReply();
        return;
      case 'CATCH_UP':
        await this.dismissCatchUp();
        return;
      default:
        return; // UNDO_COUNTDOWN / EXECUTING / VOICE_TRANSCRIBING / ASKING / THREAD_LOADING / BUSY ignore single taps
    }
  }

  private async onDoubleTap(): Promise<void> {
    if (this.phase === 'UNDO_COUNTDOWN') {
      this.clearCountdown(); // bumps the generation: a tick still being written stops there
      this.gateNotice = 'UNDONE - NOTHING WAS SENT';
      this.phase = 'SAFETY_GATE';
      await this.refreshHudContainers(false);
      return;
    }
    if (this.phase === 'EXECUTING') return; // already sent: cannot be undone from here
    if (this.phase === 'GUARDIAN_ALERT' || this.phase === 'PRICE_ALERT' || this.phase === 'CALL_OUTCOME' || this.phase === 'WALLET_RECEIVED') {
      await this.dismissInterrupt();
      return;
    }
    // Feed and idle frame: the app's first page. Even Hub's review rules require double tap here
    // to call shutDownPageContainer(1), which shows the glasses' exit confirmation ("Apps that do
    // nothing on double-tap are rejected", hub.evenrealities.com/docs/ship/app-submission).
    if (this.phase === 'GLANCE_READ') {
      if (this.micActive) await this.stopMic();
      await this.bridge.shutDownPageContainer?.(1);
      return;
    }
    if (this.micActive) await this.stopMic();
    if (this.phase === 'BUSY') {
      await this.applyBusy(false, null, true);
      return;
    }
    if (this.phase === 'CATCH_UP') {
      await this.dismissCatchUp();
      return;
    }
    // Everything else goes back: drafts, gate, receipt, digest, wallet, answer, thread, and it
    // cancels a transcription / question / summary that is still on its way (its result is dropped).
    await this.goHome();
  }

  private async onScroll(delta: -1 | 1): Promise<void> {
    if (this.phase === 'GLANCE_READ') {
      await this.cycleSignal(delta);
      return;
    }
    if (this.phase === 'INTENT_WRITE') {
      const h = this.getCurrentSignal();
      const total = h?.smartDrafts.length ?? 0;
      if (total === 0) return;
      this.selectedDraftIndex = (this.selectedDraftIndex + delta + total) % total;
      await this.refreshHudContainers(false);
      return;
    }
    if (this.phase === 'WALLET') {
      const pages = this.walletPageCount();
      if (pages < 2) return;
      this.walletPage = (this.walletPage + delta + pages) % pages;
      await this.refreshHudContainers(false);
      return;
    }
    if (this.phase === 'THREAD') {
      const total = this.thread?.replies.length ?? 0;
      if (total === 0) return;
      this.selectedReplyIndex = (this.selectedReplyIndex + delta + total) % total;
      this.threadNotice = null;
      await this.refreshHudContainers(false);
      return;
    }
    if (this.phase === 'RECEIPT_TOAST' || this.phase === 'DIGEST') {
      if (this.toast?.kind === 'RECEIPT' && this.toast.receipt.status === 'PROTECTION_FAILED') return;
      await this.goHome();
    }
  }

  private async cycleSignal(delta: -1 | 1): Promise<void> {
    const total = this.signals.length;
    if (total === 0) return;
    const cur = this.getCurrentSignal();
    const idx = cur ? this.signals.indexOf(cur) : 0;
    const next = this.signals[(idx + delta + total) % total];
    this.activeKey = signalKeyOf(next);
    this.resetToFeedState();
    this.selectedDraftIndex = 0;
    this.phase = 'GLANCE_READ';
    await this.bridge.setLocalStorage('glint_active_msg', this.activeKey);
    await this.refreshHudContainers(true);
    await this.maybeShowQueuedAlert();
  }

  private resetToFeedState(): void {
    this.clearCountdown();
    this.pending = null;
    this.gateNotice = null;
    this.toast = null;
    this.threadNotice = null;
  }

  /**
   * Back to the resting frame: the busy frame while busy mode is on, the catch-up summary when it
   * just ended with something held, else the feed.
   */
  private async goHome(): Promise<void> {
    this.resetToFeedState();
    this.selectedDraftIndex = 0;
    this.phase = this.busy.enabled ? 'BUSY' : this.catchUp ? 'CATCH_UP' : 'GLANCE_READ';
    await this.refreshHudContainers(this.phase === 'GLANCE_READ');
    await this.maybeShowQueuedAlert();
  }

  /** A short confirmation / error frame (RECEIPT_TOAST phase, `notice` in the snapshot). Tap goes back. */
  private async showNotice(
    title: string,
    message: string,
    tone: HudNotice['tone'] = 'INFO',
    hudLines?: string[],
    pending = false
  ): Promise<HudNotice> {
    const notice: HudNotice = {
      kind: 'NOTICE',
      tone,
      title,
      message,
      hudLines: hudLines ?? wrapG2Lines(message, G2_DISPLAY.CONTENT_WIDTH, 4),
      pending,
    };
    if (this.micActive) await this.stopMic();
    this.pending = null;
    this.gateNotice = null;
    await this.showToast(notice);
    return notice;
  }

  private async showNoSignalNotice(): Promise<void> {
    await this.showNotice('NO SIGNAL', `${NO_SIGNAL_MESSAGE}.`, 'ERROR', [NO_SIGNAL_MESSAGE, 'Nothing was compiled or sent.']);
  }

  /* --------------------------------- wallet -------------------------------- */

  private async enterWallet(): Promise<void> {
    if (this.micActive) await this.stopMic();
    this.resetToFeedState();
    // Never show a wallet from an earlier visit as if it were current: start from "Loading".
    this.wallet = null;
    this.walletError = null;
    this.walletPage = 0;
    this.phase = 'WALLET';
    await this.refreshHudContainers(false); // starts the wallet timer
    await this.refreshWallet();
  }

  private async refreshWallet(): Promise<void> {
    const onWallet = this.callbacks.onWallet;
    if (!onWallet) {
      this.wallet = null;
      this.walletError = { ok: false, error: 'NO_BACKEND', message: NO_BACKEND_MESSAGE };
      if (this.phase === 'WALLET') await this.refreshHudContainers(false);
      return;
    }
    if (this.walletLoading) return; // one request at a time
    this.walletLoading = true;
    let r: WalletOutcome;
    try {
      r = await onWallet();
    } catch (err) {
      r = failureFromError(err);
    }
    this.walletLoading = false;
    if (this.phase !== 'WALLET') return; // the frame was left meanwhile: nothing to show, nothing to keep
    if (r.ok) {
      this.wallet = r.wallet;
      this.walletError = null;
    } else {
      // A failed refresh replaces the last view: stale balances are never left on screen.
      this.wallet = null;
      this.walletError = r;
    }
    const pages = this.walletPageCount();
    if (this.walletPage >= pages) this.walletPage = Math.max(0, pages - 1);
    await this.refreshHudContainers(false);
  }

  private walletPageCount(): number {
    return Math.max(1, Math.ceil((this.wallet?.hudLines.length ?? 0) / MAIN_LINES));
  }

  /** HUD lines of positions that are close to liquidation (the wallet view marks them DANGER). */
  private walletDangerLines(): Set<string> {
    return new Set((this.wallet?.positions ?? []).filter((p) => p.liqLevel === 'DANGER').map((p) => p.hudLine));
  }

  /**
   * One timer for the wallet frame: every tick toggles the "!!" marker of danger lines (a
   * text-only update), every 10th tick re-fetches the wallet. It runs only while the frame is open.
   */
  private syncWalletTimer(): void {
    if (this.phase === 'WALLET' && !this.destroyed) {
      if (this.walletTimer !== null) return;
      this.walletTicks = 0;
      this.walletBlinkOn = true;
      this.walletTimer = setInterval(() => void this.onWalletTick(), WALLET_TICK_MS);
      return;
    }
    if (this.walletTimer !== null) {
      // The frame was left: a wallet view is only ever kept while it is on screen and refreshing.
      this.stopWalletTimer();
      this.wallet = null;
      this.walletError = null;
    }
  }

  private stopWalletTimer(): void {
    if (this.walletTimer !== null) clearInterval(this.walletTimer);
    this.walletTimer = null;
  }

  private async onWalletTick(): Promise<void> {
    if (this.phase !== 'WALLET') {
      this.stopWalletTimer();
      return;
    }
    this.walletTicks += 1;
    this.walletBlinkOn = !this.walletBlinkOn;
    if (this.walletDangerLines().size > 0) await this.refreshHudContainers(false);
    if (this.walletTicks % WALLET_REFRESH_TICKS === 0) await this.refreshWallet();
  }

  /* ---------------------------------- ask ---------------------------------- */

  private focusSignalId(): string | null {
    const h = this.getCurrentSignal();
    return h ? signalKeyOf(h) : null;
  }

  private async enterAsk(question: string, source: CommandSource): Promise<void> {
    const q = question.trim().slice(0, 200);
    if (q.length < 2) return;
    const onAsk = this.callbacks.onAsk;
    if (!onAsk) {
      await this.showNotice('ASK FAILED: NO_BACKEND', `${NO_BACKEND_MESSAGE}.`, 'ERROR', [NO_BACKEND_MESSAGE, 'Glint cannot answer questions without it.']);
      return;
    }
    if (this.askInFlight) {
      // The wearer left the waiting frame and asked again before the first answer arrived.
      await this.showNotice('ASK: STILL WORKING', 'Glint is still answering your last question. Try again in a moment.');
      return;
    }
    if (this.micActive) await this.stopMic();
    this.resetToFeedState();
    this.askQuestion = q;
    this.askSource = source;
    this.askAnswer = null;
    this.askInFlight = true;
    const seq = ++this.askSeq;
    this.phase = 'ASKING';
    await this.refreshHudContainers(false);
    let r: AskOutcome;
    try {
      r = await onAsk(q, this.focusSignalId());
    } catch (err) {
      r = failureFromError(err);
    }
    this.askInFlight = false;
    if (this.phase !== 'ASKING' || this.askSeq !== seq) return; // cancelled meanwhile: the answer is dropped
    if (!r.ok) {
      await this.showNotice(`ASK FAILED: ${r.error}`, r.message || 'The assistant did not answer.', 'ERROR', [
        ...failureLines(r, 'The assistant did not answer.'),
        'No answer was made up.',
      ]);
      return;
    }
    this.askAnswer = r.answer;
    this.phase = 'ASK_ANSWER';
    await this.refreshHudContainers(false);
    await this.maybeShowQueuedAlert();
  }

  /* --------------------------------- thread -------------------------------- */

  private async enterThread(): Promise<void> {
    const h = this.getCurrentSignal();
    if (!h) {
      await this.showNoSignalNotice();
      return;
    }
    const onThreadAssist = this.callbacks.onThreadAssist;
    if (!onThreadAssist) {
      await this.showNotice('THREAD FAILED: NO_BACKEND', `${NO_BACKEND_MESSAGE}.`, 'ERROR', [NO_BACKEND_MESSAGE, 'Glint cannot summarize a chat without it.']);
      return;
    }
    if (this.threadInFlight) {
      await this.showNotice('THREAD: STILL WORKING', 'Glint is still summarizing the last chat. Try again in a moment.');
      return;
    }
    if (this.micActive) await this.stopMic();
    this.resetToFeedState();
    const key = signalKeyOf(h);
    this.threadSignalKey = key;
    this.thread = null;
    this.selectedReplyIndex = 0;
    this.threadInFlight = true;
    const seq = ++this.threadSeq;
    this.phase = 'THREAD_LOADING';
    await this.refreshHudContainers(false);
    let r: ThreadOutcome;
    try {
      r = await onThreadAssist(key);
    } catch (err) {
      r = failureFromError(err);
    }
    this.threadInFlight = false;
    if (this.phase !== 'THREAD_LOADING' || this.threadSeq !== seq) return; // cancelled meanwhile
    if (!r.ok) {
      await this.showNotice(`THREAD FAILED: ${r.error}`, r.message || 'No summary was returned.', 'ERROR', [
        ...failureLines(r, 'No summary was returned.'),
        'No summary was made up. Nothing was sent.',
      ]);
      return;
    }
    this.thread = r.thread;
    this.selectedReplyIndex = 0;
    this.phase = 'THREAD';
    await this.refreshHudContainers(false);
    await this.maybeShowQueuedAlert();
  }

  /**
   * Sends the picked reply through the normal voice path as `reply <text>`: safety gate, undo
   * countdown, then the server. Nothing is sent from this frame itself.
   */
  private async sendSelectedReply(): Promise<void> {
    const thread = this.thread;
    const text = thread?.replies[this.selectedReplyIndex]?.trim();
    if (!thread || !text) return;
    const hydrated = this.signals.find((s) => signalKeyOf(s) === this.threadSignalKey);
    if (!hydrated) {
      await this.showNoSignalNotice();
      return;
    }
    const transcript = `reply ${text}`;
    // The command compiler reads trade words anywhere in a sentence ("close", "no", "pay"...). A
    // suggested reply must only ever become a plain Telegram reply with exactly this text.
    const compiled = compileVoiceCommand(transcript, hydrated.signal, hydrated.hyperliquid, hydrated.polymarket, hydrated.gramWallet);
    if (compiled.actionType !== 'TG_REPLY_ONLY' || compiled.orderSpec || compiled.telegramReplyText !== text) {
      this.threadNotice = 'PICK ANOTHER: this one reads like a trade';
      await this.refreshHudContainers(false);
      return;
    }
    this.lastVoiceTranscript = transcript;
    this.voiceSource = 'SUGGESTED';
    this.activeKey = signalKeyOf(hydrated);
    await this.enterSafetyGate(hydrated, compiled, 'voice', 'SUGGESTED', transcript, `SUGGESTED REPLY (${thread.source}), picked by you`);
  }

  /* ------------------------------ price alerts ----------------------------- */

  /** Voice / typed "tell me when ETH hits 1700": the server parses it and watches the mark. */
  private async createPriceAlert(text: string): Promise<void> {
    const onCreate = this.callbacks.onCreatePriceAlert;
    if (!onCreate) {
      await this.showNotice('ALERT NOT SET: NO_BACKEND', `${NO_BACKEND_MESSAGE}.`, 'ERROR', [NO_BACKEND_MESSAGE, 'No alert was created.']);
      return;
    }
    const waiting = await this.showNotice('SETTING PRICE ALERT...', `Setting a price alert for "${text}".`, 'INFO', [`"${text}"`, 'Asking the server to watch this price.'], true);
    let r: PriceAlertOutcome;
    try {
      r = await onCreate(text, this.focusSignalId());
    } catch (err) {
      r = failureFromError(err);
    }
    const result: HudNotice = r.ok
      ? {
          kind: 'NOTICE',
          tone: 'INFO',
          title: 'PRICE ALERT SET',
          message: `Price alert set: ${r.alert.hudLine}`,
          hudLines: [r.alert.hudLine, 'The server watches the mark and alerts you here.', `Expires ${clockLabel(r.alert.expiresAt, this.now())}`],
        }
      : {
          kind: 'NOTICE',
          tone: 'ERROR',
          title: `ALERT NOT SET: ${r.error}`,
          message: r.message || 'The price alert was not created.',
          hudLines: [...failureLines(r, 'The price alert was not created.'), 'No alert was created.'],
        };
    if (this.toast === waiting) {
      // Still the notice the wearer saw last (possibly under an alert that interrupted it).
      this.toast = result;
      if (this.phase === 'RECEIPT_TOAST') {
        await this.refreshHudContainers(false);
        await this.maybeShowQueuedAlert();
      } else {
        this.notifyState();
      }
      return;
    }
    // The wearer moved on before the server answered: tell them on a resting frame, but never
    // put a notice over a draft, a gate or anything else they started meanwhile.
    if (this.phase === 'GLANCE_READ' || this.phase === 'BUSY') await this.showToast(result);
  }

  /* -------------------------------- busy mode ------------------------------ */

  /**
   * What busy mode is holding. Graded calls are added here: the totals line counts them
   * ("2 signals | 1 result") and the newest one is the first item, because it is about an order
   * the wearer placed.
   */
  private heldSummary(): HeldSummary {
    const held = summarizeHeld({ signals: [...this.heldSignals.values()], alerts: this.heldAlerts, priceAlerts: this.heldPriceAlerts });
    const n = this.heldOutcomes.length;
    const r = this.heldReceived.length;
    if (n === 0 && r === 0) return held;
    const others = held.signals + held.alerts + held.priceAlerts > 0;
    const totals = [others ? held.hudLines[0] : '', n > 0 ? plural(n, 'result') : '', r > 0 ? plural(r, 'payment in') : '']
      .filter((l) => l.length > 0)
      .join(' | ');
    // Results first (they are about an order the wearer placed), then the newest incoming payment.
    const newestOutcome = n > 0 ? [...this.heldOutcomes].sort((a, b) => b.at - a.at)[0].hudLine : '';
    const newestReceived = r > 0 ? [...this.heldReceived].sort((a, b) => b.at - a.at)[0].hudLine : '';
    return {
      ...held,
      hudLines: [totals.slice(0, HELD_LINE_MAX), newestOutcome, newestReceived, ...(others ? held.hudLines.slice(1) : [])]
        .filter((l, i) => i === 0 || l.length > 0)
        .slice(0, HELD_SUMMARY_MAX_LINES),
    };
  }

  private async restoreBusy(): Promise<void> {
    // Runs before the first frame, so a host that never answers must not keep the HUD from starting.
    let giveUp: ReturnType<typeof setTimeout> | null = null;
    let raw = '';
    try {
      raw = await Promise.race([
        this.bridge.getLocalStorage(BUSY_STORAGE_KEY),
        new Promise<string>((resolve) => {
          giveUp = setTimeout(() => resolve(''), STORAGE_READ_TIMEOUT_MS);
        }),
      ]);
    } catch {
      raw = '';
    }
    if (giveUp !== null) clearTimeout(giveUp);
    const stored = parseBusyState(raw, this.now());
    if (!stored) return;
    if (busyExpired(stored, this.now())) {
      // It ran out while the app was closed: nothing was held by this session, so no catch-up.
      void this.persistBusy();
      return;
    }
    this.busy = stored;
    this.busyRestored = true;
    this.phase = 'BUSY';
    this.scheduleBusyTimer();
  }

  private async persistBusy(): Promise<void> {
    try {
      await this.bridge.setLocalStorage(BUSY_STORAGE_KEY, JSON.stringify(this.busy));
    } catch {
      // storage is best effort: busy mode still works for this session
    }
  }

  private clearBusyTimer(): void {
    if (this.busyTimer !== null) clearTimeout(this.busyTimer);
    this.busyTimer = null;
  }

  private scheduleBusyTimer(): void {
    this.clearBusyTimer();
    const until = this.busy.until;
    if (!this.busy.enabled || until === null || this.destroyed) return;
    const delay = Math.min(Math.max(0, until - this.now()), MAX_TIMER_MS);
    this.busyTimer = setTimeout(() => {
      this.busyTimer = null;
      if (busyExpired(this.busy, this.now())) void this.setBusy(false);
      else this.scheduleBusyTimer();
    }, delay);
  }

  /**
   * `takeDisplay`: show the busy / catch-up frame now (a command of the wearer, or nothing in
   * progress). Otherwise only the state changes and the frame follows at the next goHome().
   */
  private async applyBusy(enable: boolean, minutes: number | null, takeDisplay: boolean): Promise<void> {
    if (enable) {
      const fresh = startBusy(this.now(), minutes);
      // Saying it again only moves the auto-off time; what is already held stays held.
      if (!this.busy.enabled) this.busyRestored = false;
      this.busy = this.busy.enabled ? { ...fresh, since: this.busy.since } : fresh;
      // A catch-up that was not read yet is not lost: its items are still held and summarized next time.
      this.catchUp = null;
      this.scheduleBusyTimer();
    } else {
      if (!this.busy.enabled) return;
      const summary = this.heldSummary();
      this.busy = BUSY_OFF;
      this.busyRestored = false;
      this.clearBusyTimer();
      this.catchUp = summary.signals + summary.alerts + summary.priceAlerts + this.heldOutcomes.length + this.heldReceived.length > 0 ? summary : null;
    }
    if (takeDisplay) {
      if (this.micActive) await this.stopMic();
      await this.goHome();
    } else {
      this.notifyState();
    }
    await this.persistBusy(); // after the frame: slow storage never delays what the wearer sees
  }

  /**
   * Leaves the catch-up frame: the held guardian alerts go into the normal alert queue (their
   * close action is still useful), the feed moves to the newest held signal. Held price alerts
   * were read in the summary and are not raised again: their "now" price is stale. Held results
   * were read there too.
   */
  private async dismissCatchUp(): Promise<void> {
    const newest = this.signals.find((s) => this.heldSignals.has(signalKeyOf(s)));
    if (newest) this.activeKey = signalKeyOf(newest);
    this.alertQueue.push(...this.heldAlerts);
    this.heldAlerts = [];
    this.heldPriceAlerts = [];
    this.heldOutcomes = [];
    this.heldReceived = [];
    this.heldSignals.clear();
    this.catchUp = null;
    await this.goHome();
  }

  /* ------------------------------ safety gate ------------------------------ */

  private evaluateLocal(hydrated: HydratedSignal, draft: SmartDraft): SafetyGateEvaluation {
    return evaluateSafetyGate({
      hydrated,
      draft,
      pairing: this.pairing,
      recentExecutionKeys: this.recentExecutionKeys,
    });
  }

  private async enterSafetyGate(
    hydrated: HydratedSignal,
    draft: SmartDraft,
    draftId: DraftRef,
    inputSource: CommandSource,
    voiceTranscript?: string,
    inputLabel?: string
  ): Promise<void> {
    this.clearCountdown();
    this.toast = null;
    this.gateNotice = null;
    this.threadNotice = null;
    const pending: PendingAction = {
      seq: ++this.pendingSeq,
      signalKey: signalKeyOf(hydrated),
      hydrated,
      draft,
      draftId,
      voiceTranscript,
      inputSource,
      inputLabel,
      localSafety: this.evaluateLocal(hydrated, draft),
      preview: this.callbacks.onPreview ? 'PENDING' : null,
    };
    this.pending = pending;
    this.phase = 'SAFETY_GATE';
    await this.refreshHudContainers(false);
    if (this.callbacks.onPreview) void this.fetchPreview(pending);
  }

  private executeRequest(p: PendingAction): ExecuteRequest {
    return {
      hydrated: p.hydrated,
      signalId: p.signalKey,
      // The draft on the gate screen (server-rebuilt once the preview arrived): its fingerprint is
      // what the wearer confirmed, and the server refuses with DRAFT_CHANGED if it no longer matches.
      draft: this.displayDraft(p),
      draftId: p.draftId,
      voiceTranscript: p.voiceTranscript,
    };
  }

  private async fetchPreview(p: PendingAction): Promise<void> {
    let out: PreviewOutcome;
    try {
      out = await this.callbacks.onPreview!(this.executeRequest(p));
    } catch (err) {
      out = { ok: false, error: 'CLIENT_ERROR', message: (err as Error).message, unreachable: true };
    }
    if (this.pending?.seq !== p.seq) return; // gate was left meanwhile
    p.preview = out;
    if (this.phase === 'UNDO_COUNTDOWN' && this.blockReason(p)) {
      // The server vetoed while the countdown ran: stop it, nothing was sent.
      this.clearCountdown();
      this.phase = 'SAFETY_GATE';
      this.gateNotice = null;
    }
    if (this.phase === 'SAFETY_GATE' || this.phase === 'UNDO_COUNTDOWN') {
      await this.refreshHudContainers(false);
    }
  }

  /** Why this action must not be sent, or null. */
  private blockReason(p: PendingAction): string | null {
    if (!p.localSafety.passed) return p.localSafety.rejectCode ?? 'LOCAL_CHECK_FAILED';
    const pv = p.preview;
    if (!pv || pv === 'PENDING') return null;
    if (!pv.ok) return pv.unreachable ? null : pv.error;
    if (!pv.preview.safety.passed) return pv.preview.safety.rejectCode ?? 'SERVER_CHECK_FAILED';
    const isHl = p.draft.actionType === 'HL_ORDER_AND_TG_REPLY' || p.draft.actionType === 'HL_CLOSE_AND_TG_REPLY';
    if (isHl && !pv.preview.hlConfigured) return 'HL_NOT_CONFIGURED';
    if (p.draft.actionType === 'TG_REPLY_ONLY' && !pv.preview.telegramReply.available) {
      return 'TELEGRAM_REPLY_UNAVAILABLE';
    }
    return null;
  }

  /** The draft to display: the server-rebuilt one when the preview returned it. */
  private displayDraft(p: PendingAction): SmartDraft {
    const pv = p.preview;
    return pv && pv !== 'PENDING' && pv.ok ? pv.preview.draft : p.draft;
  }

  private async armCountdown(): Promise<void> {
    const p = this.pending;
    if (!p) return;
    if (this.blockReason(p)) {
      await this.refreshHudContainers(false);
      return;
    }
    this.gateNotice = null;
    this.clearCountdown();
    const gen = this.countdownGen;
    this.countdownRemaining = this.undoSeconds;
    this.phase = 'UNDO_COUNTDOWN';
    await this.refreshHudContainers(false);
    // Undone (or left) while the first frame was being written: this countdown is over.
    if (!this.countdownStillCurrent(p.seq, gen)) return;
    this.scheduleTick(p.seq, gen);
  }

  /** The countdown of action `seq`, generation `gen`, is the one on screen. */
  private countdownStillCurrent(seq: number, gen: number): boolean {
    return !this.destroyed && this.phase === 'UNDO_COUNTDOWN' && this.pending?.seq === seq && this.countdownGen === gen;
  }

  private scheduleTick(seq: number, gen: number): void {
    if (this.destroyed) return;
    // One timer chain at a time, whatever happened in between.
    if (this.countdownTimer !== null) clearTimeout(this.countdownTimer);
    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      void this.onCountdownTick(seq, gen);
    }, this.undoTickMs);
  }

  private async onCountdownTick(seq: number, gen: number): Promise<void> {
    if (!this.countdownStillCurrent(seq, gen)) return;
    this.countdownRemaining -= 1;
    if (this.countdownRemaining > 0) {
      await this.refreshHudContainers(false);
      // The write takes a while over Bluetooth: an undo, a re-arm or destroy() may have come meanwhile.
      if (!this.countdownStillCurrent(seq, gen)) return;
      this.scheduleTick(seq, gen);
      return;
    }
    await this.executePending();
  }

  private clearCountdown(): void {
    this.countdownGen += 1;
    if (this.countdownTimer !== null) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    this.countdownRemaining = 0;
  }

  private async executePending(): Promise<void> {
    const p = this.pending;
    if (!p) return;
    const block = this.blockReason(p);
    if (block) {
      this.phase = 'SAFETY_GATE';
      await this.refreshHudContainers(false);
      return;
    }
    const draft = this.displayDraft(p);
    this.executingLabel = describeDraft(draft);
    this.phase = 'EXECUTING';
    await this.refreshHudContainers(false);

    let outcome: ExecuteOutcome;
    if (!this.callbacks.onExecute) {
      outcome = { kind: 'NOT_EXECUTED', error: 'NO_BACKEND', message: 'No Glint backend connected; nothing was sent.' };
    } else {
      try {
        outcome = await this.callbacks.onExecute(this.executeRequest(p));
      } catch (err) {
        outcome = { kind: 'UNKNOWN', error: 'CLIENT_ERROR', message: (err as Error).message };
      }
    }

    if (outcome.kind === 'RECEIPT') {
      this.recentExecutionKeys.add(defaultReplayKey(p.hydrated, p.draft));
      this.lastReceipt = outcome.receipt;
      this.pending = null;
      await this.showToast({ kind: 'RECEIPT', receipt: outcome.receipt });
    } else {
      this.pending = null;
      await this.showToast({ kind: 'FAILED', outcome, what: describeDraft(draft) });
    }
  }

  private async showToast(t: HudToast): Promise<void> {
    this.clearCountdown();
    this.toast = t;
    this.phase = 'RECEIPT_TOAST';
    await this.refreshHudContainers(false);
    if (t.kind !== 'RECEIPT' || t.receipt.status !== 'PROTECTION_FAILED') await this.maybeShowQueuedAlert();
  }

  /* --------------------------- guardian + price alerts ---------------------- */

  private queuedCount(): number {
    return this.alertQueue.length + this.priceAlertQueue.length + this.callOutcomeQueue.length + this.receivedQueue.length;
  }

  /** True while an alert must wait: another alert is up, or an action is in flight. */
  private interruptBlocked(): boolean {
    return (
      Boolean(this.guardianAlert || this.priceAlert || this.callOutcome || this.walletReceived) ||
      ALERT_DEFER_PHASES.has(this.phase) ||
      this.unprotectedOnScreen()
    );
  }

  /** Next queued alert: guardian alerts first, results last. While busy only urgent ones; the rest become held. */
  private takeNextInterrupt(): QueuedInterrupt | null {
    if (this.busy.enabled) {
      this.heldAlerts.push(...this.alertQueue.filter((a) => !isUrgentAlert(a)));
      this.alertQueue = this.alertQueue.filter((a) => isUrgentAlert(a));
      this.heldPriceAlerts.push(...this.priceAlertQueue);
      this.priceAlertQueue = [];
      this.heldOutcomes.push(...this.callOutcomeQueue);
      this.callOutcomeQueue = [];
      this.heldReceived.push(...this.receivedQueue);
      this.receivedQueue = [];
    }
    const alert = this.alertQueue.shift();
    if (alert) return { kind: 'GUARDIAN', alert };
    const event = this.priceAlertQueue.shift();
    if (event) return { kind: 'PRICE', event };
    const received = this.receivedQueue.shift();
    if (received) return { kind: 'RECEIVED', event: received };
    const outcome = this.callOutcomeQueue.shift();
    return outcome ? { kind: 'OUTCOME', event: outcome } : null;
  }

  /**
   * Puts an alert on screen. `fresh` = it interrupts a frame (remember where to go back to);
   * otherwise it follows another alert and keeps that alert's way back.
   */
  private async presentInterrupt(next: QueuedInterrupt, fresh: boolean): Promise<void> {
    if (this.micActive) await this.stopMic();
    if (fresh) {
      const restorable = RESTORABLE_PHASES.has(this.phase);
      this.alertReturnPhase = restorable ? this.phase : 'GLANCE_READ';
      if (!restorable) this.resetToFeedState();
    }
    this.guardianAlert = next.kind === 'GUARDIAN' ? next.alert : null;
    this.priceAlert = next.kind === 'PRICE' ? next.event : null;
    this.callOutcome = next.kind === 'OUTCOME' ? next.event : null;
    this.walletReceived = next.kind === 'RECEIVED' ? next.event : null;
    this.phase =
      next.kind === 'GUARDIAN' ? 'GUARDIAN_ALERT' : next.kind === 'PRICE' ? 'PRICE_ALERT' : next.kind === 'RECEIVED' ? 'WALLET_RECEIVED' : 'CALL_OUTCOME';
    this.interruptShownAt = Date.now();
    await this.refreshHudContainers(false);
  }

  private async maybeShowQueuedAlert(): Promise<void> {
    if (this.destroyed || this.interruptBlocked()) return;
    const next = this.takeNextInterrupt();
    if (next) await this.presentInterrupt(next, true);
  }

  /** Dismisses the alert on screen: the next queued one follows, else the interrupted frame returns. */
  private async dismissInterrupt(): Promise<void> {
    this.guardianAlert = null;
    this.priceAlert = null;
    this.callOutcome = null;
    this.walletReceived = null;
    const next = this.takeNextInterrupt();
    if (next) {
      await this.presentInterrupt(next, false);
      return;
    }
    const back = this.alertReturnPhase;
    this.alertReturnPhase = 'GLANCE_READ';
    if (back === 'WALLET') {
      await this.enterWallet(); // re-fetch: the view under the alert may be minutes old
      return;
    }
    const stillThere =
      (back === 'INTENT_WRITE' && this.getCurrentSignal() !== null) ||
      back === 'DIGEST' ||
      (back === 'ASK_ANSWER' && this.askAnswer !== null) ||
      (back === 'THREAD' && this.thread !== null) ||
      (back === 'RECEIPT_TOAST' && this.toast !== null);
    if (!stillThere) {
      await this.goHome();
      return;
    }
    this.phase = back;
    await this.refreshHudContainers(false);
  }

  private async closeFromAlert(): Promise<void> {
    const a = this.guardianAlert;
    if (!a) return;
    this.guardianAlert = null;
    const pct = Math.round(a.suggestedAction.fraction * 100);
    await this.runClose(
      { coin: a.suggestedAction.coin, fraction: a.suggestedAction.fraction, alertId: a.alertId },
      `CLOSE ${pct}% ${a.suggestedAction.coin} (guardian)`
    );
  }

  private async runClose(req: CloseRequest, label: string): Promise<void> {
    this.executingLabel = `HL TESTNET ${label} reduce-only`;
    this.toast = null;
    this.phase = 'EXECUTING';
    await this.refreshHudContainers(false);
    let out: CloseOutcome;
    if (!this.callbacks.onClosePosition) {
      out = { kind: 'NOT_EXECUTED', error: 'NO_BACKEND', message: 'No Glint backend connected; nothing was sent.' };
    } else {
      try {
        out = await this.callbacks.onClosePosition(req);
      } catch (err) {
        out = { kind: 'UNKNOWN', error: 'CLIENT_ERROR', message: (err as Error).message };
      }
    }
    if (out.kind === 'CLOSED') await this.showToast({ kind: 'CLOSED', result: out.result });
    else await this.showToast({ kind: 'FAILED', outcome: out, what: label });
  }

  /* -------------------------------- frames --------------------------------- */

  /**
   * Composes pixel-measured text for the 3 G2 text containers (`hdr`, `main`, `ftr`) using
   * `@evenrealities/pretext`, so nothing clips or drops on the 576x288 HUD.
   */
  composeContainerTexts(): { header: string; main: string; footer: string } {
    const frame = this.composeRawFrame();
    return {
      header: fitG2Line(frame.header, G2_DISPLAY.HEADER_WIDTH),
      main: fitG2Block(frame.lines, G2_DISPLAY.CONTENT_WIDTH, MAIN_LINES).content,
      footer: fitG2Line(frame.footer, G2_DISPLAY.CONTENT_WIDTH),
    };
  }

  private composeRawFrame(): RawFrame {
    switch (this.phase) {
      case 'GUARDIAN_ALERT':
        if (this.guardianAlert) return this.guardianFrame(this.guardianAlert);
        break;
      case 'PRICE_ALERT':
        if (this.priceAlert) return this.priceAlertFrame(this.priceAlert);
        break;
      case 'CALL_OUTCOME':
        if (this.callOutcome) return this.callOutcomeFrame(this.callOutcome);
        break;
      case 'WALLET_RECEIVED':
        if (this.walletReceived) return this.walletReceivedFrame(this.walletReceived);
        break;
      case 'RECEIPT_TOAST':
        if (this.toast) return this.toastFrame(this.toast);
        break;
      case 'EXECUTING':
        return {
          header: 'SENDING... (cannot undo now)',
          lines: [this.executingLabel, 'Waiting for the result from the server.'],
          footer: 'Please wait',
        };
      case 'DIGEST':
        return this.digestFrame();
      case 'UNDO_COUNTDOWN':
        if (this.pending) return this.countdownFrame(this.pending);
        break;
      case 'SAFETY_GATE':
        if (this.pending) return this.gateFrame(this.pending);
        break;
      case 'VOICE_CAPTURE':
        return this.voiceCaptureFrame(this.getCurrentSignal());
      case 'VOICE_TRANSCRIBING': {
        const secs = (this.pcmBytesCaptured / 32_000).toFixed(1);
        return {
          header: 'TRANSCRIBING...',
          lines: [`Turning ${secs}s of speech into text.`, 'A trade or a reply goes to the safety gate next.'],
          footer: hints('2x TAP cancel'),
        };
      }
      case 'WALLET':
        return this.walletFrame();
      case 'ASKING':
        return {
          header: 'ASKING GLINT...',
          lines: [this.questionLine(), 'Reading live data. Read-only: it cannot trade.'],
          footer: hints('2x TAP cancel'),
        };
      case 'ASK_ANSWER':
        if (this.askAnswer) return this.askAnswerFrame(this.askAnswer);
        break;
      case 'THREAD_LOADING':
        return {
          header: 'THREAD | reading the chat...',
          lines: ['Summarizing the recent messages.', 'Nothing is sent to Telegram.'],
          footer: hints('2x TAP cancel'),
        };
      case 'THREAD':
        if (this.thread) return this.threadFrame(this.thread);
        break;
      case 'BUSY':
        return this.busyFrame();
      case 'CATCH_UP':
        if (this.catchUp) return this.catchUpFrame(this.catchUp);
        break;
      default:
        break;
    }
    const h = this.getCurrentSignal();
    if (!h) return this.idleFrame();
    if (this.phase === 'INTENT_WRITE') return this.intentFrame(h);
    return this.glanceFrame(h);
  }

  /** Where a tap leads from a result / reading frame: the feed, unless busy mode or its catch-up is next. */
  private backHint(): string {
    return this.busy.enabled || this.catchUp ? 'back' : 'back to feed';
  }

  private footerSuffix(): string {
    const parts: string[] = [];
    if (this.digest.totalCount > 0) parts.push(`DIGEST ${this.digest.totalCount}`);
    if (this.linkStatus !== 'LIVE') parts.push(this.linkStatus);
    return parts.length ? ` | ${parts.join(' | ')}` : '';
  }

  private idleFrame(): RawFrame {
    return {
      header: 'GLINT | WAITING FOR SIGNALS',
      lines: [
        'No signals yet.',
        'Post a ticker and a direction in a followed chat.',
        'Hold to ask a question or set a price alert.',
      ],
      // No double tap here: the glasses keep it for their exit dialog on an app's first page.
      footer: fitFooter([hints('HOLD voice', 'MENU wallet, busy, digest'), hints('HOLD voice', 'MENU more'), hints('HOLD voice')], this.footerSuffix()),
    };
  }

  /**
   * The caller's record: "Call LONG | caller 7/10 green 30d". The first line of a card that has no
   * verdict to show (a neutral message with nothing else to say about it).
   */
  private callerLine(h: HydratedSignal): string {
    return `Call ${h.signal.detectedDirection} | ${this.recordText(h)}`;
  }

  /** "caller 7/10 green 30d", or "caller has no graded calls". */
  private recordText(h: HydratedSignal): string {
    const tr = h.trackRecord;
    return tr && tr.total > 0 ? `caller ${tr.green}/${tr.total} green ${tr.windowDays}d` : 'caller has no graded calls';
  }

  /** "Odds 62c (+3c 1h): <question>", or "Odds: n/a (<status>)". */
  private oddsLine(h: HydratedSignal): string {
    const poly = h.polymarket;
    if (poly.liveSource && poly.yesPriceCents > 0) {
      const delta = poly.delta1hAvailable === false ? '' : ` (${poly.delta1hCents >= 0 ? '+' : ''}${poly.delta1hCents}c 1h)`;
      return `Odds ${poly.yesPriceCents}c${delta}: ${poly.question}`;
    }
    return `Odds: n/a (${plainStatus(poly.status) || 'unavailable'})`;
  }

  /** Price and the wearer's own position: "ETH $1761.9 +4.4% | You: LONG 0.18 +$312". */
  private priceLine(h: HydratedSignal): string {
    const hl = h.hyperliquid;
    if (hl.tradable === false) return `${hl.coin}: not on HL testnet (read-only card)`;
    if (!hl.liveSource || !(hl.markPx > 0)) return `${hl.coin}: no live price${hl.error ? ` (${hl.error})` : ''}`;
    const chg = `${hl.change24hPct >= 0 ? '+' : ''}${hl.change24hPct.toFixed(1)}%`;
    const pos = hl.openPosition;
    let posText: string;
    if (hl.positionStatus === 'LIVE') {
      posText =
        pos.side === 'FLAT'
          ? 'flat'
          : `${pos.side} ${Math.abs(pos.szi)} ${pos.unrealizedPnl >= 0 ? '+' : '-'}$${Math.abs(pos.unrealizedPnl).toFixed(0)}`;
    } else if (hl.positionStatus === 'NOT_CONFIGURED') {
      posText = 'no account set';
    } else {
      posText = `position ${plainStatus(hl.positionStatus) || 'n/a'}`;
    }
    return `${hl.coin} $${fmtPx(hl.markPx)} ${chg} | You: ${posText}`;
  }

  /**
   * The first line of the card: the verdict when the message is a call; otherwise the most
   * useful single fact (the payment line of a payment request, why a neutral message was shown,
   * else the caller's record).
   */
  private leadLine(h: HydratedSignal): string {
    const verdict = callVerdictForSignal(h);
    if (verdict) return verdict.hudLine;
    if (h.invoice) return h.gramWallet.hudLine ?? `PAY ${h.invoice.amount} ${h.invoice.asset}: ${h.gramWallet.linkStatus ?? 'n/a'}`;
    if (h.noise?.reasons?.length) return `Why shown: ${h.noise.reasons.join(', ')}`;
    return this.callerLine(h);
  }

  /**
   * The glance card: exactly three body lines, one thing to read and a few words.
   *   1. the verdict (or, without one, the payment line / why shown / the record)
   *   2. the message, distilled
   *   3. the price and the wearer's own position
   * The odds and the caller's record are on the safety gate (gateFrame), where the wearer decides:
   * every gesture on the feed is taken (swipe = next, tap = drafts, hold = voice, double tap = the
   * glasses' exit dialog) and the drafts frame already uses its five lines.
   */
  private glanceFrame(h: HydratedSignal): RawFrame {
    const { signal } = h;
    const idx = this.signals.indexOf(h) + 1;
    const tag = sourceTag(h);
    const header = cardHeader(tag, signal.senderHandle, signal.chatTitle, `${idx}/${this.signals.length}`);
    const lines = [this.leadLine(h), `"${signal.distilledText}"`, this.priceLine(h)].slice(0, CARD_LINES);

    const next = this.signals.length > 1 ? 'SWIPE next' : '';
    return {
      header,
      lines,
      // No double tap on the feed: the glasses keep it for their exit dialog on an app's first page.
      footer: fitFooter(
        [hints('TAP drafts', next, 'HOLD voice'), hints('TAP drafts', next), hints('TAP drafts')],
        this.footerSuffix()
      ),
    };
  }

  private intentFrame(h: HydratedSignal): RawFrame {
    const draftLines = h.smartDrafts.map((d, i) => `${i === this.selectedDraftIndex ? '> ' : '  '}${d.hudLine}`);
    const selected = h.smartDrafts[this.selectedDraftIndex] ?? h.smartDrafts[0];
    // How the entry size was derived from the sender's record (sent by the server with the card).
    const sizing = selected?.actionType === 'HL_ORDER_AND_TG_REPLY' ? (h.sizing?.hudLine ?? '') : '';
    const noReply = h.source === 'LIVE_TELEGRAM' && !h.demo ? '' : h.source === 'MANUAL_INJECT' ? 'manual' : 'demo';
    const replyText = selected?.telegramReplyText ?? '';
    const replyLine = noReply ? `Reply (not sent, ${noReply}): "${replyText}"` : `Reply: "${replyText}"`;
    const tag = sourceTag(h);
    return {
      header: `${tag ? `${tag} ` : ''}DRAFTS | ${h.signal.senderHandle}`,
      lines: [...draftLines, sizing, replyLine].filter((l) => l.length > 0),
      footer: this.withWaiting(hints('SWIPE pick', 'TAP safety gate', '2x TAP back')),
    };
  }

  /**
   * A footer with the number of alerts held back while this frame is open ("| 1 alert waiting"),
   * when it fits; the gesture hints are never shortened for it.
   */
  private withWaiting(footer: string): string {
    const n = this.queuedCount();
    if (n === 0) return footer;
    return fitFooter([`${footer} | ${plural(n, 'alert')} waiting`, `${footer} | ${n} waiting`, footer]);
  }

  private voiceCaptureFrame(h: HydratedSignal | null): RawFrame {
    return {
      header: 'LISTENING | max 10 seconds',
      lines: h
        ? [
            'Say a command or a question.',
            `Trade: "Long ${h.hyperliquid.coin} 250", "Close half"`,
            `Ask: "How is my ${h.hyperliquid.coin}?", "Wallet"`,
          ]
        : [
            'Say a question or a command.',
            'Ask: "How is my ETH?", "Wallet"',
            'Alert: "Tell me when ETH hits 1700"',
            'No signal on screen: trade commands need one.',
          ],
      footer: hints('RELEASE or TAP done', '2x TAP cancel'),
    };
  }

  private safetyLine(p: PendingAction): string {
    const local = p.localSafety;
    const n = local.checks.length;
    const passedCount = local.checks.filter((c) => c.passed).length;
    if (!local.passed) return `LOCAL BLOCK: ${local.rejectCode} (${passedCount}/${n})`;
    const pv = p.preview;
    if (pv === null) return `LOCAL CHECK ${passedCount}/${n} - server re-checks on send`;
    if (pv === 'PENDING') return `CHECKING WITH SERVER... (local ${passedCount}/${n})`;
    if (!pv.ok) {
      return pv.unreachable ? `SERVER CHECK UNAVAILABLE (local ${passedCount}/${n})` : `SERVER BLOCK: ${pv.error}`;
    }
    const isHl = p.draft.actionType === 'HL_ORDER_AND_TG_REPLY' || p.draft.actionType === 'HL_CLOSE_AND_TG_REPLY';
    if (isHl && !pv.preview.hlConfigured) return 'SERVER: HL testnet trading NOT CONFIGURED';
    // A pass shows the verdict ("RISK PASS: 9/9 CHECKS"); its tail repeats the size and leverage
    // of line 1 and ran off the display. A block keeps the server's whole reason.
    const summary = pv.preview.safety.hudSummaryLine;
    return `SERVER: ${pv.preview.safety.passed ? summary.split(' | ')[0] : summary}`;
  }

  private telegramPlanLine(p: PendingAction): string {
    const pv = p.preview;
    if (pv && pv !== 'PENDING' && pv.ok) {
      return pv.preview.telegramReply.available
        ? `TG: reply to ${p.hydrated.signal.senderHandle} in the chat`
        : `TG: no reply (${skippedReasonText(pv.preview.telegramReply.reason ?? null)})`;
    }
    if (p.hydrated.demo || p.hydrated.source !== 'LIVE_TELEGRAM') {
      return `TG: no reply (${p.hydrated.source === 'MANUAL_INJECT' ? 'manual inject' : 'demo signal'})`;
    }
    return `TG: reply to ${p.hydrated.signal.senderHandle} in the chat`;
  }

  private inputLine(p: PendingAction): string {
    if (p.inputSource === 'STT') return `VOICE: "${p.voiceTranscript ?? ''}"`;
    if (p.inputSource === 'TYPED') return `TYPED (not speech): "${p.voiceTranscript ?? ''}"`;
    if (p.inputSource === 'SUGGESTED') return p.inputLabel ?? 'SUGGESTED REPLY, picked by you';
    return `Preset draft ${p.draft.id}`;
  }

  /**
   * The verdict for the direction this draft actually trades (it may go against the caller). Only
   * for a Hyperliquid entry on the card's own coin: the card has no evidence about another coin.
   * A verdict without data says nothing here and is left out.
   */
  private gateVerdict(p: PendingAction, draft: SmartDraft): CallVerdict | null {
    const o = draft.orderSpec;
    if (draft.actionType !== 'HL_ORDER_AND_TG_REPLY' || !o || o.coin !== p.hydrated.hyperliquid.coin) return null;
    const verdict = callVerdictForSignal(p.hydrated, o.isBuy ? 'LONG' : 'SHORT');
    return verdict && verdict.word !== 'NO DATA' ? verdict : null;
  }

  /**
   * The detail the three-line card leaves out, on the frame where the wearer decides: the caller's
   * record and the Polymarket odds, "caller 3/8 green 30d | Odds 62c (+3c 1h): <question>". The
   * record is left out when the verdict line above already names the caller. Only for an entry on
   * the card's own coin or a Polymarket paper bet: the card has no evidence about anything else.
   */
  private gateEvidenceLine(p: PendingAction, draft: SmartDraft, verdict: CallVerdict | null): string {
    const o = draft.orderSpec;
    const h = p.hydrated;
    const related =
      (draft.actionType === 'HL_ORDER_AND_TG_REPLY' && o?.coin === h.hyperliquid.coin) || draft.actionType === 'POLY_PAPER_AND_TG_REPLY';
    if (!related) return '';
    const odds = this.oddsLine(h);
    return verdictNamesCaller(verdict) ? odds : `${this.recordText(h)} | ${odds}`;
  }

  private gateFrame(p: PendingAction): RawFrame {
    const draft = this.displayDraft(p);
    const block = this.blockReason(p);
    const pv = p.preview;
    const checked = pv && pv !== 'PENDING' && pv.ok ? 'SERVER CHECKED' : 'LOCAL PREVIEW';
    const verdict = this.gateVerdict(p, draft);
    const evidence = this.gateEvidenceLine(p, draft, verdict);
    const preset = p.inputSource === 'PRESET';
    const spoken = p.inputSource === 'STT' || p.inputSource === 'TYPED';
    // With a verdict and the evidence, a spoken / typed command shows what was heard in the header
    // (the safety line already says server checked or local preview).
    const heardInHeader = !!verdict && !!evidence && spoken;
    const confirm = heardInHeader
      ? fitHeader(`CONFIRM | ${p.inputSource === 'STT' ? 'VOICE' : 'TYPED'} "`, p.voiceTranscript ?? '', '"')
      : `CONFIRM | ${checked}`;
    const header = this.gateNotice ?? (block ? `SAFETY VETO | ${block}` : confirm);
    const d = describeDraft(draft);
    const prot = protectionLine(draft);
    // Five lines, never without the draft, its protection and the safety line. The verdict and the
    // evidence take the place of the least important lines: the preset label (the drafts frame
    // just showed which draft it is) and the Telegram plan (the drafts frame showed the reply, and
    // the countdown frame repeats the plan before anything is sent).
    let lines: string[];
    if (verdict && evidence) {
      lines = [d, prot, verdict.hudLine, evidence, this.safetyLine(p)];
    } else if (evidence) {
      lines = preset
        ? [d, prot, this.telegramPlanLine(p), evidence, this.safetyLine(p)]
        : [d, prot, evidence, this.safetyLine(p), this.inputLine(p)];
    } else if (verdict) {
      lines = preset
        ? [d, prot, verdict.hudLine, this.telegramPlanLine(p), this.safetyLine(p)]
        : [d, prot, verdict.hudLine, this.safetyLine(p), this.inputLine(p)];
    } else {
      lines = [d, prot, this.telegramPlanLine(p), this.safetyLine(p), this.inputLine(p)];
    }
    return {
      header,
      lines,
      footer: this.withWaiting(block ? hints('2x TAP back') : hints(`TAP send (${this.undoSeconds}s undo)`, '2x TAP cancel')),
    };
  }

  private countdownFrame(p: PendingAction): RawFrame {
    const draft = this.displayDraft(p);
    return {
      header: undoHeaderLine(this.countdownRemaining),
      lines: [
        describeDraft(draft),
        protectionLine(draft),
        this.telegramPlanLine(p),
      ],
      footer: hints('2x TAP UNDO (nothing sent yet)'),
    };
  }

  private guardianFrame(a: HudGuardianAlert): RawFrame {
    const s = a.suggestedAction;
    const kind = a.kind === 'LIQ_NEAR' ? 'NEAR LIQUIDATION' : a.kind === 'PNL_STOP' ? 'STOP LEVEL HIT' : 'PROFIT LEVEL HIT';
    return {
      header: `GUARDIAN ${a.severity} | ${s.coin} ${kind}`,
      lines: [
        a.hudLine,
        `Close ${Math.round(s.fraction * 100)}%: reduce-only ${s.isBuy ? 'BUY' : 'SELL'} ${s.size} ${s.coin}`,
        'Tap sends it to Hyperliquid testnet now (no undo).',
        this.queuedCount() > 0 ? `${plural(this.queuedCount(), 'more alert')} waiting` : '',
      ].filter((l) => l.length > 0),
      footer: hints('TAP CLOSE POSITION', '2x TAP dismiss'),
    };
  }

  private priceAlertFrame(e: PriceAlertEvent): RawFrame {
    const a = e.alert;
    return {
      header: `PRICE ALERT | ${a.coin}`,
      lines: [
        e.hudLine,
        // An alert can wait behind a countdown or another alert: say when it fired, not "now".
        `Fired at ${clockLabel(e.at, this.now())} (price at that moment)`,
        a.sourceText ? `You asked: "${a.sourceText}"` : '',
        this.queuedCount() > 0 ? `${plural(this.queuedCount(), 'more alert')} waiting` : '',
      ].filter((l) => l.length > 0),
      footer: hints('TAP dismiss'),
    };
  }

  /** "How did it go?": the graded move of a call the wearer acted on, and the caller's record after it. */
  private callOutcomeFrame(e: CallOutcomeEvent): RawFrame {
    return {
      header: `RESULT | ${e.coin} ${e.direction}`,
      lines: [
        e.hudLine,
        `Caller now: ${e.callerLabel}`,
        this.queuedCount() > 0 ? `${plural(this.queuedCount(), 'more alert')} waiting` : '',
      ].filter((l) => l.length > 0),
      footer: hints('TAP back'),
    };
  }

  /** An incoming payment, read from the chain: what came in, the new balance, when it was seen. */
  private walletReceivedFrame(e: WalletReceivedEvent): RawFrame {
    return {
      header: 'RECEIVED | Trust Wallet',
      lines: [
        e.hudLine,
        `New balance ${formatTokenAmount(e.newBalance)} ${e.asset} on ${e.chainLabel}`,
        `Seen at ${clockLabel(e.at, this.now())}, read from the chain`,
        this.queuedCount() > 0 ? `${plural(this.queuedCount(), 'more alert')} waiting` : '',
      ].filter((l) => l.length > 0),
      footer: hints('TAP dismiss'),
    };
  }

  private questionLine(): string {
    const how = this.askSource === 'STT' ? 'VOICE' : 'TYPED';
    return `${how} Q: "${this.askQuestion}"`;
  }

  private askAnswerFrame(a: AskAnswer): RawFrame {
    const answer = (Array.isArray(a.lines) ? a.lines : []).filter((l) => typeof l === 'string' && l.trim().length > 0).slice(0, 3);
    const body = answer.length > 0 ? answer : wrapG2Lines(a.answer || 'The assistant sent an empty answer.', G2_DISPLAY.CONTENT_WIDTH, 3);
    return {
      header: `ASK | ${assistLabel(a.source, a.model)}`,
      // Question, up to 3 answer lines, then the server's caveat when there is room for it.
      lines: [this.questionLine(), ...body, a.note ?? ''].filter((l) => l.length > 0),
      footer: hints(`TAP ${this.backHint()}`, 'HOLD ask again'),
    };
  }

  private threadFrame(t: ThreadAssist): RawFrame {
    const summary = wrapG2Lines(t.summary, G2_DISPLAY.CONTENT_WIDTH, 2);
    const replies = t.replies.slice(0, 3).map((r, i) => `${i === this.selectedReplyIndex ? '> ' : '  '}${r}`);
    return {
      header: this.threadNotice ?? fitHeader('THREAD ', t.chatTitle, `, ${t.messageCount} msgs | ${t.source}`),
      lines: [...summary, ...replies],
      footer: this.withWaiting(hints('SWIPE pick', 'TAP safety gate', '2x TAP back')),
    };
  }

  private walletFrame(): RawFrame {
    const w = this.wallet;
    if (!w) {
      const err = this.walletError;
      if (!err) return { header: 'WALLET', lines: ['Loading wallet...'], footer: hints('TAP back') };
      return {
        header: err.error === 'NO_BACKEND' ? 'WALLET' : `WALLET | ${err.error}`,
        lines: [...failureLines(err, 'The wallet could not be loaded.'), 'No balances are shown.'],
        footer: hints('TAP back'),
      };
    }
    const pages = this.walletPageCount();
    const page = Math.min(this.walletPage, pages - 1);
    const danger = this.walletDangerLines();
    const lines = w.hudLines.slice(page * MAIN_LINES, (page + 1) * MAIN_LINES).map((line) => {
      if (!this.walletBlinkOn || !danger.has(line)) return line;
      // "!! " costs 13 px; fall back to "!!" before the fit helper would cut the distance off.
      return fitsHud(`!! ${line}`, G2_DISPLAY.CONTENT_WIDTH) ? `!! ${line}` : `!!${line}`;
    });
    const paging = pages > 1 ? `SWIPE page ${page + 1}/${pages}` : '';
    const legend = danger.size > 0 ? '!! = near liquidation' : '';
    return {
      header: w.headerLine,
      lines: lines.length > 0 ? lines : ['Nothing to show.'],
      footer: fitFooter([hints(paging, 'TAP back', legend), hints(paging, 'TAP back'), hints('TAP back')]),
    };
  }

  private busyFrame(): RawFrame {
    const held = this.heldSummary();
    const total = held.signals + held.alerts + held.priceAlerts + this.heldOutcomes.length + this.heldReceived.length;
    const until = this.busy.until;
    return {
      header: 'BUSY MODE | urgent alerts only',
      lines: [
        // Line 1 of the summary is the totals line ("3 signals | 1 alert | 1 price alert").
        total > 0 ? `Held: ${commaList(held.hudLines[0])}` : 'Nothing held yet.',
        until !== null ? `Auto-off at ${clockLabel(until, this.now())}` : 'On until you turn it off.',
        'Liquidation and stop alerts still interrupt.',
      ],
      footer: hints('2x TAP end busy mode', 'HOLD voice'),
    };
  }

  private catchUpFrame(held: HeldSummary): RawFrame {
    return {
      header: 'WHILE YOU WERE BUSY',
      lines: held.hudLines.map((l, i) => (i === 0 ? commaList(l) : l)),
      footer: hints(this.heldAlerts.length > 0 ? `TAP next: ${plural(this.heldAlerts.length, 'held alert')}` : 'TAP back to feed'),
    };
  }

  private digestFrame(): RawFrame {
    const d = this.digest;
    return {
      header: `DIGEST | ${plural(d.totalCount, 'low-signal message')}`,
      lines: d.chats.length ? d.chats.slice(0, MAIN_LINES).map((c) => c.hudLine) : ['Nothing held back.'],
      footer: hints(`TAP ${this.backHint()}`),
    };
  }

  private toastFrame(t: HudToast): RawFrame {
    const back = `${hints(`TAP ${this.backHint()}`)}${this.footerSuffix()}`;
    if (t.kind === 'NOTICE') {
      return { header: t.title, lines: t.hudLines, footer: t.pending ? hints('Please wait', 'TAP back') : back };
    }
    if (t.kind === 'FAILED') {
      const o = t.outcome;
      const header = o.kind === 'UNKNOWN' ? `OUTCOME UNKNOWN: ${o.error}` : `NOT EXECUTED: ${o.error}`;
      return {
        header,
        lines: [
          t.what,
          ...wrapG2Lines(o.message, G2_DISPLAY.CONTENT_WIDTH, 3),
          o.kind === 'UNKNOWN' ? 'Check receipts / explorer before retrying.' : 'Nothing was sent.',
        ],
        footer: back,
      };
    }
    if (t.kind === 'VOICE_ERROR') {
      const hint =
        t.error === 'STT_NOT_CONFIGURED'
          ? 'Server needs GROQ_API_KEY (or OPENAI_API_KEY).'
          : t.error === 'AUDIO_SILENT'
            ? 'Only silence was captured. Speak closer to the glasses.'
            : t.error === 'AUDIO_TOO_LONG'
              ? 'Keep commands under 10 seconds.'
              : '';
      const unpaired = t.error === 'SESSION_REQUIRED' || t.error === 'SESSION_INVALID';
      return {
        header: unpaired ? 'VOICE NEEDS PAIRING' : `VOICE FAILED: ${t.error}`,
        lines: [...failureLines(t, 'Speech-to-text failed.'), hint, 'No command was compiled.'].filter((l) => l.length > 0),
        footer: hints('HOLD retry', `TAP ${this.backHint()}`),
      };
    }
    if (t.kind === 'CLOSED') {
      const r = t.result;
      return {
        header: `CLOSED ${Math.round(r.fraction * 100)}% ${r.coin} | oid ${r.oid ?? 'n/a'}`,
        lines: [
          `Filled @ $${fmtPx(r.fillPx)} (reduce-only, HL testnet)`,
          `Explorer: ${explorerRef(r.txHash, r.explorerUrl)}`,
          `Resting TP/SL orders for ${r.coin} were cancelled.`,
        ],
        footer: back,
      };
    }
    return this.receiptFrame(t.receipt, back);
  }

  private receiptFrame(r: ExecutionReceipt, back: string): RawFrame {
    const tg = telegramStatusLine(r.telegram, r.telegramChatTitle);
    if (r.status === 'PROTECTION_FAILED_CLOSED') {
      return {
        header: `TP/SL FAILED: CLOSED AGAIN | oid ${r.oid ?? 'n/a'}`,
        lines: [
          `${r.sideLabel} ${r.hl?.totalSz ?? '?'} ${r.coin} @ $${fmtPx(r.fillPx)} filled, then closed`,
          `CLOSE oid ${r.protectionClose?.oid ?? '?'} @ $${fmtPx(r.protectionClose?.avgPx ?? null)}`,
          `Explorer: ${explorerRef(r.txHash, r.explorerUrl)}`,
          'No open risk left from this order.',
          tg,
        ].filter((l) => l.length > 0),
        footer: back,
      };
    }
    if (r.status === 'FILLED' || r.status === 'RESTING' || r.status === 'PROTECTION_FAILED') {
      const hl = r.hl;
      const isClose = r.sideLabel === 'CLOSE';
      const header =
        r.status === 'PROTECTION_FAILED'
          ? `FILLED, TP/SL FAILED | oid ${r.oid ?? 'n/a'}`
          : `${r.status} ${r.sideLabel} ${r.coin} | oid ${r.oid ?? 'n/a'}`;
      const fillLine =
        r.status === 'RESTING'
          ? `RESTING ${hl?.requestedSz ?? '?'} ${r.coin} @ $${hl?.limitPx ?? '?'} (HL testnet)`
          : `${r.sideLabel} ${hl?.totalSz ?? '?'} ${r.coin} @ $${fmtPx(r.fillPx)} (mark $${fmtPx(r.serverMarkPx)})`;
      const protection = isClose
        ? 'Reduce-only close'
        : r.status === 'PROTECTION_FAILED'
          ? 'WARNING: TP/SL REJECTED - position is unprotected'
          : hl?.takeProfitPx || hl?.stopLossPx
            ? `TP $${hl?.takeProfitPx ?? '-'} / SL $${hl?.stopLossPx ?? '-'} attached`
            : 'No TP/SL legs reported';
      return {
        header,
        lines: [fillLine, `Explorer: ${explorerRef(r.txHash, r.explorerUrl)}`, protection, tg, r.warnings[0] ?? ''].filter(
          (l) => l.length > 0
        ),
        footer: r.status === 'PROTECTION_FAILED' ? hints('TAP CLOSE POSITION NOW', '2x TAP keep open') : back,
      };
    }
    if (r.status === 'PAPER_LOGGED' && (r.trust || r.ton)) {
      // Payments are paper by default (GLINT_PAYMENT_LINKS=live restores wallet links).
      const pay = r.trust ?? r.ton!;
      return {
        // 'TRUST', not 'TRUST WALLET': the longer header is cut at the 420 px header width.
        header: `PAPER ONLY | ${r.trust ? 'TRUST' : 'TON'} PAYMENT (nothing sent)`,
        lines: [pay.hudLine, tg, 'Logged only; no wallet link, nothing moved.'],
        footer: back,
      };
    }
    if (r.status === 'PAPER_LOGGED' && r.paper) {
      return {
        header: 'PAPER ONLY | POLYMARKET (no real bet)',
        lines: [`${r.paper.side} $${r.paper.notionalUsd} @ ${r.paper.priceCents}c (live odds)`, r.paper.question, tg, 'Logged only; nothing was sent to Polymarket.'],
        footer: back,
      };
    }
    if (r.status === 'LINK_READY' && r.trust) {
      return {
        header: 'TRUST WALLET LINK READY | sign in Trust',
        lines: [
          r.trust.hudLine,
          r.trust.recipientSource === 'MESSAGE' ? 'Address came from the chat: check it.' : 'Pays your configured payee.',
          r.trust.dmDelivered ? 'Link sent to your Telegram DM.' : 'Open the link from the phone companion.',
          tg,
          'Non-custodial: nothing moves until you sign.',
        ],
        footer: back,
      };
    }
    if (r.status === 'LINK_READY' && r.ton) {
      return {
        header: 'PAYMENT LINK READY | sign in your wallet',
        lines: [
          r.ton.hudLine,
          r.ton.dmDelivered ? 'Link sent to your Telegram DM.' : 'Open the link from the phone companion.',
          tg,
          'Non-custodial: nothing moves until you sign.',
        ],
        footer: back,
      };
    }
    return {
      header: 'TELEGRAM REPLY SENT',
      lines: [`"${r.telegramReplySent}"`, tg],
      footer: back,
    };
  }

  private async refreshHudContainers(updateSparkline: boolean): Promise<void> {
    this.syncWalletTimer(); // the wallet timer lives exactly as long as the wallet frame
    if (!this.pageCreated) {
      this.notifyState();
      return;
    }
    const frames = this.composeContainerTexts();
    this.currentHeader = frames.header;
    this.currentMain = frames.main;
    this.currentFooter = frames.footer;
    await this.flushText();
    if (updateSparkline) await this.enqueueSparklineUpdate();
    this.notifyState();
    // Every frame that does not hold alerts back releases the ones waiting (after an undo, a veto,
    // a block, a routed voice command, the wallet...). presentInterrupt comes back here with an
    // alert on screen, so this never recurses further.
    if (this.queuedCount() > 0 && !this.interruptBlocked()) await this.maybeShowQueuedAlert();
  }

  /** Tops the write budget up for the time that passed and returns the tokens available. */
  private availableWrites(): number {
    const now = Date.now();
    const earned = (now - this.writeTokensAt) / this.writeIntervalMs;
    if (earned > 0) this.writeTokens = Math.min(HUD_WRITE_BURST, this.writeTokens + earned);
    this.writeTokensAt = now;
    return this.writeTokens;
  }

  /**
   * Writes the changed text containers of the current frame, within the write budget: Even's
   * practical ceiling over Bluetooth is about 4 to 5 display updates per second. One container
   * write costs one token; a token comes back every `writeIntervalMs` (250 ms) and at most
   * HUD_WRITE_BURST are kept. So a frame after a quiet moment (a tap, a new signal) goes out at
   * once, and a run of frames is thinned to about 4 writes per second. A frame that has to wait
   * is not queued: when its turn comes the frame that is current THEN is written, so the latest
   * frame wins, nothing stale is sent, and the last frame is always delivered.
   */
  private async flushText(): Promise<void> {
    if (this.destroyed || this.flushTimer !== null) return; // a held frame is already scheduled
    const parts = [
      { id: 1, name: 'hdr', color: 3, current: () => this.currentHeader, sent: () => this.sentHeader, mark: (v: string) => (this.sentHeader = v) },
      { id: 2, name: 'main', color: 4, current: () => this.currentMain, sent: () => this.sentMain, mark: (v: string) => (this.sentMain = v) },
      { id: 3, name: 'ftr', color: 2, current: () => this.currentFooter, sent: () => this.sentFooter, mark: (v: string) => (this.sentFooter = v) },
    ];
    const limited = this.writeIntervalMs > 0;
    if (limited) {
      const need = parts.filter((p) => p.current() !== p.sent()).length;
      if (need === 0) return;
      const missing = need - this.availableWrites();
      if (missing > 0) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          if (this.destroyed) return;
          void this.flushText();
        }, Math.ceil(missing * this.writeIntervalMs));
        return;
      }
    }
    for (const p of parts) {
      // Read at write time: another frame may have been composed while the previous write was awaited.
      const content = p.current();
      if (content === p.sent()) continue;
      p.mark(content);
      if (limited) this.writeTokens -= 1;
      await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: p.id, containerName: p.name, content, textColor: p.color })
      );
    }
  }

  private enqueueSparklineUpdate(): Promise<void> {
    const pts = this.getCurrentSignal()?.hyperliquid.sparklinePts ?? [];
    const rawBytes = generateSparklineRawData(pts);
    const next = this.imageSendChain.then(async () => {
      await this.bridge.updateImageRawData(
        new ImageRawDataUpdate({ containerID: 4, containerName: 'spk', imageData: rawBytes })
      );
    });
    this.imageSendChain = next.catch(() => undefined);
    return next;
  }

  private notifyState(): void {
    this.callbacks.onStateChange?.(this.getSnapshot());
  }
}
