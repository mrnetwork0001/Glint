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
import {
  G2_DISPLAY,
  fitG2Block,
  fitG2Line,
  generateSparklineRawData,
  wrapG2Lines,
} from './pretext_layout.ts';
import { defaultReplayKey, evaluateSafetyGate } from '../domain/safety_gate.ts';
import { compileVoiceCommand } from '../domain/voice_compiler.ts';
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
}

/** HUD frames. Extends the shared HudPhase with the frames only the glasses client needs. */
export type GlintHudPhase =
  | HudPhase
  | 'VOICE_TRANSCRIBING'
  | 'UNDO_COUNTDOWN'
  | 'EXECUTING'
  | 'GUARDIAN_ALERT'
  | 'DIGEST';

/** Guardian alert as pushed by the server (`guardian` SSE event). */
export type HudGuardianAlert = GuardianAlert & { alertId?: string; resolved?: boolean };

export type DraftRef = 1 | 2 | 3 | 'voice';
export type CommandSource = 'PRESET' | 'STT' | 'TYPED';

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

export type HudToast =
  | { kind: 'RECEIPT'; receipt: ExecutionReceipt }
  | { kind: 'FAILED'; outcome: FailureOutcome; what: string }
  | { kind: 'CLOSED'; result: CloseResult }
  | { kind: 'VOICE_ERROR'; error: string; message: string };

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
}

export interface GlintHudCallbacks {
  onStateChange?: (snapshot: HudSnapshot) => void;
  /** Server-side safety preview. Without it the gate shows the local preview only. */
  onPreview?: (req: ExecuteRequest) => Promise<PreviewOutcome>;
  /** Sends only ids to the server. Without it nothing is ever executed. */
  onExecute?: (req: ExecuteRequest) => Promise<ExecuteOutcome>;
  onClosePosition?: (req: CloseRequest) => Promise<CloseOutcome>;
  onTranscribePcm?: (pcmChunks: Uint8Array[], hydrated: HydratedSignal) => Promise<TranscribeOutcome>;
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
}

interface PendingAction {
  seq: number;
  signalKey: string;
  hydrated: HydratedSignal;
  draft: SmartDraft;
  draftId: DraftRef;
  voiceTranscript?: string;
  inputSource: CommandSource;
  localSafety: SafetyGateEvaluation;
  preview: 'PENDING' | PreviewOutcome | null;
}

const MAX_SIGNALS = 50;
const MAIN_LINES = 5;
const FOCUSABLE_PHASES: ReadonlySet<GlintHudPhase> = new Set(['GLANCE_READ', 'DIGEST']);
const ALERT_DEFER_PHASES: ReadonlySet<GlintHudPhase> = new Set([
  'UNDO_COUNTDOWN',
  'EXECUTING',
  'VOICE_CAPTURE',
  'VOICE_TRANSCRIBING',
]);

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

function sourceTag(h: HydratedSignal): string {
  if (h.source === 'MANUAL_INJECT') return '[MANUAL]';
  if (h.demo || h.source === 'DEMO_SEED') return '[DEMO]';
  return 'TG';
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
  if (t.delivered) return `TG: threaded reply sent to ${chatTitle} (msg ${t.messageId ?? '?'})`;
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
      return `TON WALLET LINK ${o?.notionalUsd} (you sign in your wallet)`;
    default:
      return 'TELEGRAM REPLY ONLY (no order)';
  }
}

/** Second gate line: the protection that will be attached, or the reply text. */
export function protectionLine(draft: SmartDraft): string {
  const o = draft.orderSpec;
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
  return `EXECUTING IN ${remaining}.. 2x TAP = UNDO`;
}

/* ------------------------------- controller ------------------------------- */

/**
 * GLINT Even G2 HUD controller (576 x 288 monochrome green), built on
 * `@evenrealities/even_hub_sdk` and `@evenrealities/pretext`.
 *
 * Honesty rules: the HUD never invents a receipt, order id, hash, transcript or "pass" result.
 * Everything that claims an action happened comes from the server's response.
 */
export class GlintHudController {
  private bridge: EvenGlassesBridgeLike;
  private signals: HydratedSignal[];
  private pairing: PairingSession;
  private callbacks: GlintHudCallbacks;
  private readonly undoSeconds: number;
  private readonly undoTickMs: number;

  private phase: GlintHudPhase = 'GLANCE_READ';
  private activeKey: string | null = null;
  private selectedDraftIndex = 0;

  private pending: PendingAction | null = null;
  private pendingSeq = 0;
  private gateNotice: string | null = null;
  private countdownRemaining = 0;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private executingLabel = '';
  private recentExecutionKeys = new Set<string>();

  private toast: HudToast | null = null;
  private lastReceipt: ExecutionReceipt | null = null;

  private guardianAlert: HudGuardianAlert | null = null;
  private alertQueue: HudGuardianAlert[] = [];
  private seenAlertIds = new Set<string>();
  private alertReturnPhase: GlintHudPhase = 'GLANCE_READ';

  private digest: DigestView = { totalCount: 0, chats: [] };
  private linkStatus = 'CONNECTING';

  private pageCreated = false;
  private micActive = false;
  private pcmChunks: Uint8Array[] = [];
  private pcmBytesCaptured = 0;
  private lastVoiceTranscript = '';
  private voiceSource: CommandSource | null = null;
  private lastInputSourceLabel = 'R1 RING';
  private batteryLevel = 0;
  private connected = false;

  private imageSendChain: Promise<void> = Promise.resolve();
  private unsubEvents: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;

  private currentHeader = '';
  private currentMain = '';
  private currentFooter = '';

  constructor(params: GlintHudOptions) {
    this.bridge = params.bridge;
    this.signals = [...params.signals];
    this.pairing = params.pairing;
    this.callbacks = params.callbacks ?? {};
    this.undoSeconds = Math.max(1, Math.floor(params.undoSeconds ?? 3));
    this.undoTickMs = Math.max(1, params.undoTickMs ?? 1000);
    this.activeKey = this.signals[0] ? signalKeyOf(this.signals[0]) : null;
  }

  /**
   * Creates the G2 startup containers (`hdr`, `main`, `ftr`, `spk`) and subscribes to
   * temple touchpad, R1 ring, menu and microphone events.
   */
  async init(): Promise<void> {
    const frames = this.composeContainerTexts();
    this.currentHeader = frames.header;
    this.currentMain = frames.main;
    this.currentFooter = frames.footer;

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
        menuItems: [
          new MenuItemProperty({ itemID: 1, itemName: 'Smart Drafts' }),
          new MenuItemProperty({ itemID: 2, itemName: 'Voice Command' }),
          new MenuItemProperty({ itemID: 3, itemName: 'Next Signal' }),
          new MenuItemProperty({ itemID: 4, itemName: 'Safety Gate' }),
          new MenuItemProperty({ itemID: 5, itemName: 'Digest' }),
        ],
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
    this.clearCountdown();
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
      queuedAlerts: this.alertQueue.length,
      micActive: this.micActive,
      pcmBytesCaptured: this.pcmBytesCaptured,
      lastVoiceTranscript: this.lastVoiceTranscript,
      voiceSource: this.voiceSource,
      lastInputSourceLabel: this.lastInputSourceLabel,
      batteryLevel: this.batteryLevel,
      connected: this.connected,
      digestCount: this.digest.totalCount,
      linkStatus: this.linkStatus,
    };
  }

  /**
   * Inserts or updates a hydrated signal (realtime stream / polling). A NEW signal takes over the
   * glasses only while the wearer is reading the feed; during a draft, gate, countdown, receipt or
   * alert it is queued silently so it never interrupts an action. Updates are applied in place.
   */
  async pushSignal(hydrated: HydratedSignal): Promise<void> {
    const key = signalKeyOf(hydrated);
    const idx = this.signals.findIndex((s) => signalKeyOf(s) === key);
    const isActive = key === this.activeKey;
    if (idx >= 0) {
      this.signals[idx] = hydrated;
      if (isActive) await this.refreshHudContainers(this.phase === 'GLANCE_READ');
      else this.notifyState();
      return;
    }
    this.signals.unshift(hydrated);
    if (this.signals.length > MAX_SIGNALS) this.signals.length = MAX_SIGNALS;
    if (this.activeKey === null || FOCUSABLE_PHASES.has(this.phase)) {
      this.activeKey = key;
      this.selectedDraftIndex = 0;
      this.phase = 'GLANCE_READ';
      await this.refreshHudContainers(true);
      return;
    }
    await this.refreshHudContainers(false);
  }

  /** Companion click on a feed card: shows that signal (ignored while an action is in flight). */
  async focusSignal(key: string): Promise<void> {
    if (!this.canStartAction() || this.micActive) return;
    if (!this.signals.some((s) => signalKeyOf(s) === key)) return;
    this.activeKey = key;
    await this.goFeed();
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

  /** Interrupts with a guardian alert (deferred while an action is in flight). */
  async pushGuardianAlert(alert: HudGuardianAlert): Promise<void> {
    if (alert.resolved) return;
    const id = alert.alertId ?? `${alert.suggestedAction.coin}:${alert.kind}:${alert.at}`;
    if (this.seenAlertIds.has(id)) return;
    this.seenAlertIds.add(id);
    if (this.guardianAlert || ALERT_DEFER_PHASES.has(this.phase)) {
      this.alertQueue.push(alert);
      this.notifyState();
      return;
    }
    await this.showAlert(alert);
  }

  /**
   * Applies a command transcript: from speech-to-text (`STT`) or the browser twin's typed
   * fallback (`TYPED`). Compiles it locally for the preview; the server rebuilds it on execute.
   */
  async applyVoiceTranscript(transcript: string, source: CommandSource = 'TYPED'): Promise<void> {
    const text = transcript.trim();
    const hydrated = this.getCurrentSignal();
    if (!hydrated || text.length < 2 || !this.canStartAction()) return;
    this.lastVoiceTranscript = text;
    this.voiceSource = source;
    const compiled = compileVoiceCommand(
      text,
      hydrated.signal,
      hydrated.hyperliquid,
      hydrated.polymarket,
      hydrated.gramWallet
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
        if (!this.getCurrentSignal()) return;
        this.resetToFeedState();
        this.phase = 'INTENT_WRITE';
        await this.refreshHudContainers(false);
      } else if (itemID === 2) {
        await this.startVoiceCapture();
      } else if (itemID === 3) {
        await this.cycleSignal(1);
      } else if (itemID === 4) {
        const h = this.getCurrentSignal();
        const d = this.getActiveDraft();
        if (h && d) await this.enterSafetyGate(h, d, d.id, 'PRESET');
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
      await this.onSingleTap();
    }
  }

  /* --------------------------------- voice --------------------------------- */

  private canStartAction(): boolean {
    return !['UNDO_COUNTDOWN', 'EXECUTING', 'VOICE_TRANSCRIBING', 'GUARDIAN_ALERT'].includes(this.phase);
  }

  private async startVoiceCapture(): Promise<void> {
    if (!this.pageCreated || this.micActive || !this.canStartAction() || !this.getCurrentSignal()) return;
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
    const hydrated = this.getCurrentSignal();
    if (!hydrated) {
      await this.goFeed();
      return;
    }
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
    await this.refreshHudContainers(false);
    let r: TranscribeOutcome;
    try {
      r = await this.callbacks.onTranscribePcm(this.pcmChunks, hydrated);
    } catch (err) {
      r = { ok: false, error: 'CLIENT_ERROR', message: (err as Error).message };
    }
    if (this.phase !== 'VOICE_TRANSCRIBING') return; // cancelled meanwhile
    if (!r.ok) {
      await this.showToast({ kind: 'VOICE_ERROR', error: r.error, message: r.message });
      return;
    }
    this.phase = 'GLANCE_READ';
    await this.applyVoiceTranscript(r.text, 'STT');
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
      case 'RECEIPT_TOAST':
        if (this.toast?.kind === 'RECEIPT' && this.toast.receipt.status === 'PROTECTION_FAILED') {
          const r = this.toast.receipt;
          await this.runClose({ coin: r.coin, fraction: 1 }, `CLOSE 100% ${r.coin} (unprotected)`);
          return;
        }
        await this.goFeed();
        return;
      case 'DIGEST':
        await this.goFeed();
        return;
      default:
        return; // UNDO_COUNTDOWN / EXECUTING / VOICE_TRANSCRIBING ignore single taps
    }
  }

  private async onDoubleTap(): Promise<void> {
    if (this.phase === 'UNDO_COUNTDOWN') {
      this.clearCountdown();
      this.gateNotice = 'UNDONE - NOTHING WAS SENT';
      this.phase = 'SAFETY_GATE';
      await this.refreshHudContainers(false);
      return;
    }
    if (this.phase === 'EXECUTING') return; // already sent: cannot be undone from here
    if (this.phase === 'GUARDIAN_ALERT') {
      await this.dismissAlert();
      return;
    }
    if (this.micActive) await this.stopMic();
    if (this.phase === 'GLANCE_READ') {
      await this.cycleSignal(1);
      return;
    }
    await this.goFeed();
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
    if (this.phase === 'RECEIPT_TOAST' || this.phase === 'DIGEST') {
      if (this.toast?.kind === 'RECEIPT' && this.toast.receipt.status === 'PROTECTION_FAILED') return;
      await this.goFeed();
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
  }

  private async goFeed(): Promise<void> {
    this.resetToFeedState();
    this.selectedDraftIndex = 0;
    this.phase = 'GLANCE_READ';
    await this.refreshHudContainers(true);
    await this.maybeShowQueuedAlert();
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
    voiceTranscript?: string
  ): Promise<void> {
    this.clearCountdown();
    this.toast = null;
    this.gateNotice = null;
    const pending: PendingAction = {
      seq: ++this.pendingSeq,
      signalKey: signalKeyOf(hydrated),
      hydrated,
      draft,
      draftId,
      voiceTranscript,
      inputSource,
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
    this.countdownRemaining = this.undoSeconds;
    this.phase = 'UNDO_COUNTDOWN';
    await this.refreshHudContainers(false);
    this.scheduleTick(p.seq);
  }

  private scheduleTick(seq: number): void {
    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      void this.onCountdownTick(seq);
    }, this.undoTickMs);
  }

  private async onCountdownTick(seq: number): Promise<void> {
    if (this.phase !== 'UNDO_COUNTDOWN' || this.pending?.seq !== seq) return;
    this.countdownRemaining -= 1;
    if (this.countdownRemaining > 0) {
      await this.refreshHudContainers(false);
      this.scheduleTick(seq);
      return;
    }
    await this.executePending();
  }

  private clearCountdown(): void {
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

  /* -------------------------------- guardian ------------------------------- */

  private async showAlert(alert: HudGuardianAlert): Promise<void> {
    if (this.micActive) await this.stopMic();
    this.alertReturnPhase = ['GLANCE_READ', 'INTENT_WRITE', 'DIGEST'].includes(this.phase) ? this.phase : 'GLANCE_READ';
    if (this.alertReturnPhase === 'GLANCE_READ') this.resetToFeedState();
    this.guardianAlert = alert;
    this.phase = 'GUARDIAN_ALERT';
    await this.refreshHudContainers(false);
  }

  private async maybeShowQueuedAlert(): Promise<void> {
    if (this.guardianAlert || ALERT_DEFER_PHASES.has(this.phase)) return;
    const next = this.alertQueue.shift();
    if (next) await this.showAlert(next);
  }

  private async dismissAlert(): Promise<void> {
    this.guardianAlert = null;
    this.phase = this.alertReturnPhase;
    await this.refreshHudContainers(this.phase === 'GLANCE_READ');
    await this.maybeShowQueuedAlert();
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

  private composeRawFrame(): { header: string; lines: string[]; footer: string } {
    switch (this.phase) {
      case 'GUARDIAN_ALERT':
        if (this.guardianAlert) return this.guardianFrame(this.guardianAlert);
        break;
      case 'RECEIPT_TOAST':
        if (this.toast) return this.toastFrame(this.toast);
        break;
      case 'EXECUTING':
        return {
          header: 'SENDING... (cannot undo now)',
          lines: [this.executingLabel, 'Waiting for the server / exchange response.', 'The result shown next comes from the server.'],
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
      default:
        break;
    }
    const h = this.getCurrentSignal();
    if (!h) return this.idleFrame();
    if (this.phase === 'INTENT_WRITE') return this.intentFrame(h);
    if (this.phase === 'VOICE_CAPTURE') return this.voiceCaptureFrame(h);
    if (this.phase === 'VOICE_TRANSCRIBING') {
      const secs = (this.pcmBytesCaptured / 32_000).toFixed(1);
      return {
        header: 'TRANSCRIBING VOICE...',
        lines: [`Sending ${secs}s of G2 mic audio to speech-to-text`, 'Then the command is checked by the safety gate.'],
        footer: '[2x TAP] Cancel',
      };
    }
    return this.glanceFrame(h);
  }

  private footerSuffix(): string {
    const parts: string[] = [];
    if (this.digest.totalCount > 0) parts.push(`DIGEST ${this.digest.totalCount}`);
    if (this.linkStatus !== 'LIVE') parts.push(this.linkStatus);
    return parts.length ? ` | ${parts.join(' | ')}` : '';
  }

  private idleFrame(): { header: string; lines: string[]; footer: string } {
    return {
      header: 'GLINT | WAITING FOR SIGNALS',
      lines: [
        'No Telegram signals on the HUD yet.',
        `Realtime link: ${this.linkStatus}`,
        'Post a message with a ticker + direction in a followed group.',
        this.digest.totalCount > 0 ? `${this.digest.totalCount} low-signal messages held in the digest.` : 'Digest: empty',
      ],
      footer: `[MENU] Digest${this.footerSuffix()}`,
    };
  }

  private glanceFrame(h: HydratedSignal): { header: string; lines: string[]; footer: string } {
    const { signal, hyperliquid: hl, polymarket: poly } = h;
    const idx = this.signals.indexOf(h) + 1;
    const header = `${sourceTag(h)} ${signal.senderHandle} | ${signal.chatTitle} ${idx}/${this.signals.length}`;

    const track = h.trackRecord?.hudLabel ? `TRACK ${h.trackRecord.hudLabel}` : 'TRACK: no graded calls';
    const trackLine = `${track} | CALL ${signal.detectedDirection}`;

    let hlLine: string;
    if (hl.tradable === false) {
      hlLine = `HL ${hl.coin}: not tradable on testnet (read-only card)`;
    } else if (!hl.liveSource || !(hl.markPx > 0)) {
      hlLine = `HL ${hl.coin}: price N/A${hl.error ? ` (${hl.error})` : ''}`;
    } else {
      const chg = `${hl.change24hPct >= 0 ? '+' : ''}${hl.change24hPct.toFixed(1)}%`;
      const pos = hl.openPosition;
      let posText: string;
      if (hl.positionStatus === 'LIVE') {
        posText =
          pos.side === 'FLAT'
            ? 'POS FLAT'
            : `POS ${pos.side} ${Math.abs(pos.szi)} ${pos.unrealizedPnl >= 0 ? '+' : '-'}$${Math.abs(pos.unrealizedPnl).toFixed(0)}`;
      } else if (hl.positionStatus === 'NOT_CONFIGURED') {
        posText = 'POS n/a (no account)';
      } else {
        posText = `POS ${hl.positionStatus ?? '?'}`;
      }
      hlLine = `HL ${hl.coin} $${fmtPx(hl.markPx)} ${chg} | ${posText}`;
    }

    let polyLine: string;
    if (poly.liveSource && poly.yesPriceCents > 0) {
      const delta = poly.delta1hAvailable === false ? '--' : `${poly.delta1hCents >= 0 ? '+' : ''}${poly.delta1hCents}c`;
      polyLine = `POLY ${poly.yesPriceCents}c (${delta} 1h) ${poly.question}`;
    } else {
      polyLine = `POLY: ODDS N/A (${poly.status ?? 'UNAVAILABLE'})`;
    }

    let extra: string;
    if (h.invoice) {
      extra = h.gramWallet.hudLine ?? `PAY ${h.invoice.amount} ${h.invoice.asset}: ${h.gramWallet.linkStatus ?? 'n/a'}`;
    } else if (h.noise?.reasons?.length) {
      extra = `WHY: ${h.noise.reasons.join(', ')}`;
    } else {
      extra = h.demo ? 'DEMO card: seeded message, live market data' : '';
    }

    return {
      header,
      lines: [`"${signal.distilledText}"`, trackLine, hlLine, polyLine, extra].filter((l) => l.length > 0),
      footer: `[TAP] Drafts [HOLD] Voice [SWIPE] Next${this.footerSuffix()}`,
    };
  }

  private intentFrame(h: HydratedSignal): { header: string; lines: string[]; footer: string } {
    const draftLines = h.smartDrafts.map((d, i) => `${i === this.selectedDraftIndex ? '> ' : '  '}${d.hudLine}`);
    const selected = h.smartDrafts[this.selectedDraftIndex] ?? h.smartDrafts[0];
    const replyNote = h.source === 'LIVE_TELEGRAM' && !h.demo ? '' : ` (no TG reply: ${h.source === 'MANUAL_INJECT' ? 'manual' : 'demo'})`;
    return {
      header: `${sourceTag(h)} ACT ON ${h.signal.senderHandle} | DRAFTS`,
      lines: [...draftLines, `TG REPLY: "${selected?.telegramReplyText ?? ''}"`, replyNote ? `NOTE:${replyNote}` : ''].filter(
        (l) => l.length > 0
      ),
      footer: '[SWIPE] Cycle  |  [TAP] Safety Gate  |  [2x TAP] Back',
    };
  }

  private voiceCaptureFrame(h: HydratedSignal): { header: string; lines: string[]; footer: string } {
    const secs = (this.pcmBytesCaptured / 32_000).toFixed(1);
    return {
      header: 'G2 MIC LIVE | SAY A 3-WORD COMMAND',
      lines: [
        `LISTENING... ${secs}s captured (${this.pcmBytesCaptured} B PCM)`,
        `Examples: "Long ${h.hyperliquid.coin} 250" | "Close half" | "Bet 100 Yes"`,
        'Release (or tap) to transcribe. Max 10 seconds.',
      ],
      footer: '[RELEASE / TAP] Transcribe  |  [2x TAP] Cancel',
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
    return `SERVER: ${pv.preview.safety.hudSummaryLine}`;
  }

  private telegramPlanLine(p: PendingAction): string {
    const pv = p.preview;
    if (pv && pv !== 'PENDING' && pv.ok) {
      return pv.preview.telegramReply.available
        ? `TG: threaded reply to ${p.hydrated.signal.senderHandle} after the action`
        : `TG: no reply (${skippedReasonText(pv.preview.telegramReply.reason ?? null)})`;
    }
    if (p.hydrated.demo || p.hydrated.source !== 'LIVE_TELEGRAM') {
      return `TG: no reply (${p.hydrated.source === 'MANUAL_INJECT' ? 'manual inject' : 'demo signal'})`;
    }
    return `TG: threaded reply to ${p.hydrated.signal.senderHandle} after the action`;
  }

  private inputLine(p: PendingAction): string {
    if (p.inputSource === 'STT') return `VOICE (speech-to-text): "${p.voiceTranscript ?? ''}"`;
    if (p.inputSource === 'TYPED') return `TYPED COMMAND (not speech): "${p.voiceTranscript ?? ''}"`;
    return `PRESET DRAFT #${p.draft.id}`;
  }

  private gateFrame(p: PendingAction): { header: string; lines: string[]; footer: string } {
    const draft = this.displayDraft(p);
    const block = this.blockReason(p);
    const pv = p.preview;
    const checked = pv && pv !== 'PENDING' && pv.ok ? 'SERVER CHECKED' : 'LOCAL PREVIEW';
    const header = this.gateNotice ?? (block ? `SAFETY VETO | ${block}` : `CONFIRM | ${checked}`);
    return {
      header,
      lines: [describeDraft(draft), protectionLine(draft), this.telegramPlanLine(p), this.safetyLine(p), this.inputLine(p)],
      footer: block ? '[2x TAP] Back & adjust' : `[TAP] Execute (${this.undoSeconds}s undo)  |  [2x TAP] Cancel`,
    };
  }

  private countdownFrame(p: PendingAction): { header: string; lines: string[]; footer: string } {
    const draft = this.displayDraft(p);
    return {
      header: undoHeaderLine(this.countdownRemaining),
      lines: [
        describeDraft(draft),
        protectionLine(draft),
        this.telegramPlanLine(p),
        `Nothing is sent until the countdown reaches 0.`,
      ],
      footer: '[2x TAP] UNDO (nothing sent yet)',
    };
  }

  private guardianFrame(a: HudGuardianAlert): { header: string; lines: string[]; footer: string } {
    const s = a.suggestedAction;
    const kind = a.kind === 'LIQ_NEAR' ? 'NEAR LIQUIDATION' : a.kind === 'PNL_STOP' ? 'STOP LEVEL HIT' : 'PROFIT LEVEL HIT';
    return {
      header: `GUARDIAN ${a.severity} | ${s.coin} ${kind}`,
      lines: [
        a.hudLine,
        `Close ${Math.round(s.fraction * 100)}%: reduce-only ${s.isBuy ? 'BUY' : 'SELL'} ${s.size} ${s.coin}`,
        'Tap sends it to Hyperliquid testnet now (no undo).',
        this.alertQueue.length > 0 ? `${this.alertQueue.length} more alert(s) waiting` : '',
      ].filter((l) => l.length > 0),
      footer: '[TAP] CLOSE POSITION  |  [2x TAP] Dismiss',
    };
  }

  private digestFrame(): { header: string; lines: string[]; footer: string } {
    const d = this.digest;
    return {
      header: `DIGEST | ${d.totalCount} held back by noise filter`,
      lines: d.chats.length ? d.chats.slice(0, MAIN_LINES).map((c) => c.hudLine) : ['Nothing held back.'],
      footer: '[TAP / 2x TAP] Back to feed',
    };
  }

  private toastFrame(t: HudToast): { header: string; lines: string[]; footer: string } {
    const back = `[TAP] Back to feed${this.footerSuffix()}`;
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
      return {
        header: `VOICE FAILED: ${t.error}`,
        lines: [...wrapG2Lines(t.message, G2_DISPLAY.CONTENT_WIDTH, 3), hint, 'No command was compiled.'].filter((l) => l.length > 0),
        footer: '[HOLD] Retry  |  [TAP] Back to feed',
      };
    }
    if (t.kind === 'CLOSED') {
      const r = t.result;
      return {
        header: `CLOSED ${Math.round(r.fraction * 100)}% ${r.coin} | oid ${r.oid ?? 'n/a'}`,
        lines: [
          `Fill @ $${fmtPx(r.fillPx)} (reduce-only IOC, HL testnet)`,
          `EXPLORER: ${explorerRef(r.txHash, r.explorerUrl)}`,
          'Resting TP/SL triggers for this coin were cancelled.',
        ],
        footer: back,
      };
    }
    return this.receiptFrame(t.receipt, back);
  }

  private receiptFrame(r: ExecutionReceipt, back: string): { header: string; lines: string[]; footer: string } {
    const tg = telegramStatusLine(r.telegram, r.telegramChatTitle);
    if (r.status === 'PROTECTION_FAILED_CLOSED') {
      return {
        header: `TP/SL FAILED: CLOSED AGAIN | oid ${r.oid ?? 'n/a'}`,
        lines: [
          `${r.sideLabel} ${r.hl?.totalSz ?? '?'} ${r.coin} @ $${fmtPx(r.fillPx)} filled, then closed`,
          `CLOSE oid ${r.protectionClose?.oid ?? '?'} @ $${fmtPx(r.protectionClose?.avgPx ?? null)}`,
          `EXPLORER: ${explorerRef(r.txHash, r.explorerUrl)}`,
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
        lines: [fillLine, `EXPLORER: ${explorerRef(r.txHash, r.explorerUrl)}`, protection, tg, r.warnings[0] ?? ''].filter(
          (l) => l.length > 0
        ),
        footer: r.status === 'PROTECTION_FAILED' ? '[TAP] CLOSE POSITION NOW  |  [2x TAP] Keep open' : back,
      };
    }
    if (r.status === 'PAPER_LOGGED' && r.paper) {
      return {
        header: 'PAPER ONLY | POLYMARKET (no real bet)',
        lines: [`${r.paper.side} $${r.paper.notionalUsd} @ ${r.paper.priceCents}c (live odds)`, r.paper.question, tg, 'Logged only; nothing was sent to Polymarket.'],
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
    if (!this.pageCreated) {
      this.notifyState();
      return;
    }
    const frames = this.composeContainerTexts();
    const changed = {
      hdr: frames.header !== this.currentHeader,
      main: frames.main !== this.currentMain,
      ftr: frames.footer !== this.currentFooter,
    };
    this.currentHeader = frames.header;
    this.currentMain = frames.main;
    this.currentFooter = frames.footer;

    if (changed.hdr) {
      await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: 1, containerName: 'hdr', content: this.currentHeader, textColor: 3 })
      );
    }
    if (changed.main) {
      await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: 2, containerName: 'main', content: this.currentMain, textColor: 4 })
      );
    }
    if (changed.ftr) {
      await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: 3, containerName: 'ftr', content: this.currentFooter, textColor: 2 })
      );
    }
    if (updateSparkline) await this.enqueueSparklineUpdate();
    this.notifyState();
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
