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
} from './pretext_layout.ts';
import { evaluateSafetyGate } from '../domain/safety_gate.ts';
import { compileVoiceCommand } from '../domain/voice_compiler.ts';
import type {
  DualExecutionReceipt,
  HudPhase,
  HydratedSignal,
  PairingSession,
  SafetyGateEvaluation,
  SmartDraft,
} from '../types/glint.ts';

/**
 * Minimal bridge interface compatible with both `@evenrealities/even_hub_sdk` EvenAppBridge
 * and `@maticsh/testing` FakeBridge.
 */
export interface EvenGlassesBridgeLike {
  createStartUpPageContainer(
    container: CreateStartUpPageContainer
  ): Promise<StartUpPageCreateResult>;
  rebuildPageContainer(
    container: RebuildPageContainer
  ): Promise<boolean>;
  textContainerUpgrade(container: TextContainerUpgrade): Promise<boolean>;
  updateImageRawData(data: ImageRawDataUpdate): Promise<ImageRawDataUpdateResult>;
  audioControl(isOpen: boolean, source?: AudioInputSource): Promise<boolean>;
  setLocalStorage(key: string, value: string): Promise<boolean>;
  getLocalStorage(key: string): Promise<string>;
  onEvenHubEvent(callback: (event: EvenHubEvent) => void): () => void;
  onDeviceStatusChanged?(callback: (status: DeviceStatus) => void): () => void;
}

export interface HudSnapshot {
  phase: HudPhase;
  headerText: string;
  mainText: string;
  footerText: string;
  sparklinePoints: number[];
  activeSignalIndex: number;
  selectedDraftIndex: number;
  activeDraft: SmartDraft;
  safetyEvaluation: SafetyGateEvaluation | null;
  lastReceipt: DualExecutionReceipt | null;
  micActive: boolean;
  pcmBytesCaptured: number;
  lastVoiceTranscript: string;
  lastInputSourceLabel: string;
  batteryLevel: number;
  connected: boolean;
}

export interface GlintHudCallbacks {
  onStateChange?: (snapshot: HudSnapshot) => void;
  onExecuteDualWrite?: (params: {
    hydrated: HydratedSignal;
    draft: SmartDraft;
    safety: SafetyGateEvaluation;
  }) => Promise<DualExecutionReceipt>;
  onTranscribePcm?: (pcmChunks: Uint8Array[], hydrated: HydratedSignal) => Promise<string>;
}

/**
 * GLINT 3-State Even G2 HUD Engine (576 x 288 Monochrome Green).
 * Built on `@evenrealities/even_hub_sdk` (v0.0.16) and `@evenrealities/pretext` (v0.1.4).
 */
export class GlintHudController {
  private bridge: EvenGlassesBridgeLike;
  private signals: HydratedSignal[];
  private pairing: PairingSession;
  private callbacks: GlintHudCallbacks;

  private phase: HudPhase = 'GLANCE_READ';
  private activeSignalIndex = 0;
  private selectedDraftIndex = 0;
  private activeVoiceDraft: SmartDraft | null = null;
  private safetyEvaluation: SafetyGateEvaluation | null = null;
  private lastReceipt: DualExecutionReceipt | null = null;
  private recentExecutionKeys = new Set<string>();

  private pageCreated = false;
  private micActive = false;
  private pcmChunks: Uint8Array[] = [];
  private pcmBytesCaptured = 0;
  private lastVoiceTranscript = '';
  private lastInputSourceLabel = 'R1 RING';
  private batteryLevel = 94;
  private connected = true;

  private imageSendChain: Promise<void> = Promise.resolve();
  private unsubEvents: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;

  private currentHeader = '';
  private currentMain = '';
  private currentFooter = '';

  constructor(params: {
    bridge: EvenGlassesBridgeLike;
    signals: HydratedSignal[];
    pairing: PairingSession;
    callbacks?: GlintHudCallbacks;
  }) {
    this.bridge = params.bridge;
    this.signals = params.signals;
    this.pairing = params.pairing;
    this.callbacks = params.callbacks ?? {};
  }

  /**
   * Initializes the G2 startup containers (`hdr`, `main`, `ftr`, `spk`) and subscribes to
   * Temple Touchpad, R1 Ring, Contextual Menu, and Glasses Microphone events.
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
        ],
      }),
    };

    const createRes = await this.bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer(pageSpec)
    );
    if (createRes !== StartUpPageCreateResult.success) {
      // If WebView reloaded while glasses held a page from before, rebuild cleanly
      await this.bridge.rebuildPageContainer(new RebuildPageContainer(pageSpec));
    }
    this.pageCreated = true;

    // Push initial sparkline bitmap serialized on single-flight queue
    await this.enqueueSparklineUpdate();

    // Persist last active signal ID in Even App local storage
    const current = this.getCurrentSignal();
    await this.bridge.setLocalStorage('glint_active_msg', String(current.signal.messageId));

    // Subscribe to hardware gestures, contextual menu, and raw PCM audio events
    this.unsubEvents = this.bridge.onEvenHubEvent((event) => {
      void this.handleBridgeEvent(event);
    });

    if (this.bridge.onDeviceStatusChanged) {
      this.unsubStatus = this.bridge.onDeviceStatusChanged((status) => {
        this.connected = status.connectType === DeviceConnectType.Connected;
        if (typeof status.batteryLevel === 'number') {
          this.batteryLevel = status.batteryLevel;
        }
        this.notifyState();
      });
    }

    this.notifyState();
  }

  destroy(): void {
    this.unsubEvents?.();
    this.unsubStatus?.();
  }

  getCurrentSignal(): HydratedSignal {
    return this.signals[this.activeSignalIndex] ?? this.signals[0];
  }

  getActiveDraft(): SmartDraft {
    if (this.activeVoiceDraft) return this.activeVoiceDraft;
    const hydrated = this.getCurrentSignal();
    return (
      hydrated.smartDrafts[this.selectedDraftIndex] ??
      hydrated.smartDrafts[0]
    );
  }

  getSnapshot(): HudSnapshot {
    const hydrated = this.getCurrentSignal();
    return {
      phase: this.phase,
      headerText: this.currentHeader,
      mainText: this.currentMain,
      footerText: this.currentFooter,
      sparklinePoints: hydrated.hyperliquid.sparklinePts,
      activeSignalIndex: this.activeSignalIndex,
      selectedDraftIndex: this.selectedDraftIndex,
      activeDraft: this.getActiveDraft(),
      safetyEvaluation: this.safetyEvaluation,
      lastReceipt: this.lastReceipt,
      micActive: this.micActive,
      pcmBytesCaptured: this.pcmBytesCaptured,
      lastVoiceTranscript: this.lastVoiceTranscript,
      lastInputSourceLabel: this.lastInputSourceLabel,
      batteryLevel: this.batteryLevel,
      connected: this.connected,
    };
  }

  /**
   * Injects a new live hydrated Telegram signal at the top of the queue and switches the HUD to GLANCE_READ.
   */
  async pushSignal(hydrated: HydratedSignal): Promise<void> {
    const existingIdx = this.signals.findIndex(
      (s) => s.signal.messageId === hydrated.signal.messageId
    );
    if (existingIdx >= 0) {
      this.signals[existingIdx] = hydrated;
      this.activeSignalIndex = existingIdx;
    } else {
      this.signals.unshift(hydrated);
      this.activeSignalIndex = 0;
    }
    this.selectedDraftIndex = 0;
    this.activeVoiceDraft = null;
    this.safetyEvaluation = null;
    this.phase = 'GLANCE_READ';
    await this.refreshHudContainers(true);
  }

  async updatePairing(pairing: PairingSession): Promise<void> {
    this.pairing = pairing;
    if (this.phase === 'SAFETY_GATE') {
      this.safetyEvaluation = evaluateSafetyGate({
        hydrated: this.getCurrentSignal(),
        draft: this.getActiveDraft(),
        pairing: this.pairing,
        recentExecutionKeys: this.recentExecutionKeys,
      });
    }
    await this.refreshHudContainers(false);
  }

  /**
   * Processes a voice command transcript directly (from Whisper STT or Companion quick-test).
   */
  async applyVoiceTranscript(transcript: string): Promise<void> {
    this.lastVoiceTranscript = transcript.trim();
    const hydrated = this.getCurrentSignal();
    const compiled = compileVoiceCommand(
      this.lastVoiceTranscript,
      hydrated.signal,
      hydrated.hyperliquid,
      hydrated.polymarket,
      hydrated.gramWallet
    );
    this.activeVoiceDraft = compiled;
    this.safetyEvaluation = evaluateSafetyGate({
      hydrated,
      draft: compiled,
      pairing: this.pairing,
      recentExecutionKeys: this.recentExecutionKeys,
    });
    this.phase = 'SAFETY_GATE';
    await this.refreshHudContainers(false);
  }

  /**
   * Handles incoming `@evenrealities/even_hub_sdk` events from Temple Touchpad, R1 Ring, Mic, and OS Menu.
   */
  async handleBridgeEvent(event: EvenHubEvent): Promise<void> {
    // 1. Raw PCM Audio frame from G2 glasses microphone
    if (event.audioEvent) {
      const pcm = event.audioEvent.audioPcm;
      if (pcm && pcm.length > 0) {
        this.pcmChunks.push(pcm);
        this.pcmBytesCaptured += pcm.length;
        if (event.audioEvent.speakerRole === AudioSpeakerRole.Self) {
          this.lastInputSourceLabel = 'G2 MIC (SELF)';
        }
        this.notifyState();
      }
      return;
    }

    // 2. First-level OS Contextual Menu item click
    if (event.menuItemClickEvent?.itemID) {
      const itemID = event.menuItemClickEvent.itemID;
      this.lastInputSourceLabel = 'G2 OS MENU';
      if (itemID === 1) {
        this.phase = 'INTENT_WRITE';
        this.activeVoiceDraft = null;
        await this.refreshHudContainers(false);
      } else if (itemID === 2) {
        await this.startVoiceCapture();
      } else if (itemID === 3) {
        await this.cycleSignal(1);
      } else if (itemID === 4) {
        this.enterSafetyGate();
        await this.refreshHudContainers(false);
      }
      return;
    }

    // 3. Extract source (`RING`, `GLASSES_R`, `GLASSES_L`) and normalized eventType.
    // Remember: Protobuf omits 0 on the wire, so a tap (CLICK_EVENT = 0) arrives with eventType === undefined!
    const sys = event.sysEvent;
    const txt = event.textEvent;
    if (!sys && !txt) return;

    const srcCode = sys?.eventSource;
    if (srcCode === EventSourceType.TOUCH_EVENT_FROM_RING) {
      this.lastInputSourceLabel = 'R1 RING';
    } else if (srcCode === EventSourceType.TOUCH_EVENT_FROM_GLASSES_R) {
      this.lastInputSourceLabel = 'TEMPLE R';
    } else if (srcCode === EventSourceType.TOUCH_EVENT_FROM_GLASSES_L) {
      this.lastInputSourceLabel = 'TEMPLE L';
    }

    const sysType = sys ? (sys.eventType ?? OsEventTypeList.CLICK_EVENT) : null;
    const txtType = txt ? (txt.eventType ?? OsEventTypeList.CLICK_EVENT) : null;
    const matches = (target: OsEventTypeList) => sysType === target || txtType === target;

    // Lifecycle foreground/exit events
    if (
      sysType === OsEventTypeList.FOREGROUND_ENTER_EVENT ||
      sysType === OsEventTypeList.FOREGROUND_EXIT_EVENT ||
      sysType === OsEventTypeList.SYSTEM_EXIT_EVENT ||
      sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT ||
      sysType === OsEventTypeList.IMU_DATA_REPORT
    ) {
      return;
    }

    // Long press start -> open G2 microphone for 3-word voice command
    if (sysType === OsEventTypeList.LONG_PRESS_EVENT) {
      await this.startVoiceCapture();
      return;
    }

    // Long press release -> close G2 microphone & transcribe voice intent into Safety Gate
    if (sysType === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) {
      await this.stopVoiceCaptureAndCompile();
      return;
    }

    // Double Tap
    if (matches(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
      await this.onDoubleTap();
      return;
    }

    // Scroll / Swipe Up
    if (matches(OsEventTypeList.SCROLL_TOP_EVENT)) {
      await this.onScroll(-1);
      return;
    }

    // Scroll / Swipe Down
    if (matches(OsEventTypeList.SCROLL_BOTTOM_EVENT)) {
      await this.onScroll(1);
      return;
    }

    // Single Tap (CLICK_EVENT = 0)
    if (matches(OsEventTypeList.CLICK_EVENT)) {
      await this.onSingleTap();
    }
  }

  private async startVoiceCapture(): Promise<void> {
    if (!this.pageCreated) return;
    this.pcmChunks = [];
    this.pcmBytesCaptured = 0;
    this.micActive = true;
    this.phase = 'VOICE_CAPTURE';
    await this.bridge.audioControl(true, AudioInputSource.Glasses);
    await this.refreshHudContainers(false);
  }

  private async stopVoiceCaptureAndCompile(): Promise<void> {
    if (this.micActive) {
      this.micActive = false;
      await this.bridge.audioControl(false, AudioInputSource.Glasses);
    }

    const hydrated = this.getCurrentSignal();
    let transcript = `Long ${hydrated.hyperliquid.coin} 250`;
    if (this.callbacks.onTranscribePcm) {
      transcript = await this.callbacks.onTranscribePcm(this.pcmChunks, hydrated);
    }
    await this.applyVoiceTranscript(transcript);
  }

  private async onSingleTap(): Promise<void> {
    if (this.phase === 'GLANCE_READ') {
      // Move from Frame 1 (Read) -> Frame 2 (Silent R1 Ring Smart Drafts)
      this.activeVoiceDraft = null;
      this.phase = 'INTENT_WRITE';
      await this.refreshHudContainers(false);
      return;
    }

    if (this.phase === 'INTENT_WRITE') {
      // Lock selected Smart Draft and enter Frame 3 (Deterministic Safety Gate)
      this.enterSafetyGate();
      await this.refreshHudContainers(false);
      return;
    }

    if (this.phase === 'VOICE_CAPTURE') {
      await this.stopVoiceCaptureAndCompile();
      return;
    }

    if (this.phase === 'SAFETY_GATE') {
      await this.confirmAndExecuteDualWrite();
      return;
    }

    if (this.phase === 'RECEIPT_TOAST') {
      this.phase = 'GLANCE_READ';
      await this.refreshHudContainers(false);
    }
  }

  private async onDoubleTap(): Promise<void> {
    if (this.micActive) {
      this.micActive = false;
      await this.bridge.audioControl(false, AudioInputSource.Glasses);
    }

    if (this.phase === 'GLANCE_READ') {
      await this.cycleSignal(1);
      return;
    }

    // Cancel / Back to Frame 1 (GLANCE_READ) from any deeper state
    this.activeVoiceDraft = null;
    this.safetyEvaluation = null;
    this.phase = 'GLANCE_READ';
    await this.refreshHudContainers(false);
  }

  private async onScroll(delta: -1 | 1): Promise<void> {
    if (this.phase === 'GLANCE_READ') {
      await this.cycleSignal(delta);
      return;
    }

    if (this.phase === 'INTENT_WRITE') {
      const hydrated = this.getCurrentSignal();
      const total = hydrated.smartDrafts.length;
      this.selectedDraftIndex = (this.selectedDraftIndex + delta + total) % total;
      this.activeVoiceDraft = null;
      await this.refreshHudContainers(false);
      return;
    }

    if (this.phase === 'RECEIPT_TOAST') {
      this.phase = 'GLANCE_READ';
      await this.refreshHudContainers(false);
    }
  }

  private async cycleSignal(delta: -1 | 1): Promise<void> {
    const total = this.signals.length;
    this.activeSignalIndex = (this.activeSignalIndex + delta + total) % total;
    this.selectedDraftIndex = 0;
    this.activeVoiceDraft = null;
    this.safetyEvaluation = null;
    this.phase = 'GLANCE_READ';
    await this.bridge.setLocalStorage(
      'glint_active_msg',
      String(this.getCurrentSignal().signal.messageId)
    );
    await this.refreshHudContainers(true);
  }

  private enterSafetyGate(): void {
    const hydrated = this.getCurrentSignal();
    const draft = this.getActiveDraft();
    this.safetyEvaluation = evaluateSafetyGate({
      hydrated,
      draft,
      pairing: this.pairing,
      recentExecutionKeys: this.recentExecutionKeys,
    });
    this.phase = 'SAFETY_GATE';
  }

  private async confirmAndExecuteDualWrite(): Promise<void> {
    const hydrated = this.getCurrentSignal();
    const draft = this.getActiveDraft();
    const safety =
      this.safetyEvaluation ??
      evaluateSafetyGate({
        hydrated,
        draft,
        pairing: this.pairing,
        recentExecutionKeys: this.recentExecutionKeys,
      });
    this.safetyEvaluation = safety;

    if (!safety.passed) {
      await this.refreshHudContainers(false);
      return;
    }

    const replayKey = `${hydrated.signal.messageId}:${draft.id}:${draft.label}`;
    this.recentExecutionKeys.add(replayKey);

    let receipt: DualExecutionReceipt;
    if (this.callbacks.onExecuteDualWrite) {
      receipt = await this.callbacks.onExecuteDualWrite({ hydrated, draft, safety });
    } else {
      const order = draft.orderSpec;
      const hashSuffix = Math.abs(hydrated.signal.messageId * 997 + draft.id * 131)
        .toString(16)
        .slice(0, 6);
      receipt = {
        executionId: `glint-${hydrated.signal.messageId}-${draft.id}`,
        timestamp: Date.now(),
        signalMessageId: hydrated.signal.messageId,
        draftId: draft.id,
        venue: order?.venue ?? 'TELEGRAM_ONLY',
        coin: order?.coin ?? hydrated.hyperliquid.coin,
        sideLabel: order ? (order.isBuy ? 'LONG' : 'SHORT') : 'REPLY',
        notionalUsd: order?.notionalUsd ?? 0,
        fillPx: order?.limitPx ?? hydrated.hyperliquid.markPx,
        orderHash: `0xhl7e57${hashSuffix}`,
        telegramChatTitle: hydrated.signal.chatTitle,
        telegramSenderHandle: hydrated.signal.senderHandle,
        telegramReplySent: `${draft.telegramReplyText} [tx:0xhl7e57${hashSuffix}]`,
        telegramDeliveredLive: false,
        hlExecutedLiveTestnet: false,
        gramDeepLink:
          order?.venue === 'GRAM_WALLET_TON' ? hydrated.gramWallet.deepLink : undefined,
        safetySummary: safety.hudSummaryLine,
      };
    }

    this.lastReceipt = receipt;
    this.phase = 'RECEIPT_TOAST';
    await this.refreshHudContainers(false);
  }

  /**
   * Composes pixel-measured text for all 3 G2 text containers (`hdr`, `main`, `ftr`)
   * using `@evenrealities/pretext` so zero characters clip or drop on the 576x288 HUD.
   */
  private composeContainerTexts(): {
    header: string;
    main: string;
    footer: string;
  } {
    const hydrated = this.getCurrentSignal();
    const { signal, hyperliquid: hl, polymarket: poly } = hydrated;
    const posSign = hl.openPosition.unrealizedPnl >= 0 ? '+' : '-';
    const posPnlAbs = Math.abs(Math.round(hl.openPosition.unrealizedPnl));
    const chgSign = hl.change24hPct >= 0 ? '+' : '';

    if (this.phase === 'GLANCE_READ') {
      const header = fitG2Line(
        `TG ${signal.senderHandle} | ${signal.chatTitle} [${this.activeSignalIndex + 1}/${this.signals.length}]`,
        G2_DISPLAY.HEADER_WIDTH
      );
      const mainBlock = fitG2Block(
        [
          `"${signal.distilledText}"`,
          `HL PERP: ${hl.coin} $${hl.markPx.toFixed(2)} (${chgSign}${hl.change24hPct.toFixed(1)}%) | POS: ${posSign}$${posPnlAbs} (${hl.openPosition.leverage}x ${hl.openPosition.side})`,
          `POLYMARKET: "${poly.question}" -> ${poly.yesPriceCents}c (${poly.delta1hCents >= 0 ? '+' : ''}${poly.delta1hCents}c 1h)`,
          `GRAM TON: ${hydrated.gramWallet.recipientHandle} (${hydrated.gramWallet.suggestedUsdt} USDT ready)`,
        ],
        G2_DISPLAY.CONTENT_WIDTH,
        4
      );
      const footer = fitG2Line(
        `[TAP] Smart Drafts  |  [HOLD] 3-Word Voice  |  [SWIPE] Next Signal`,
        G2_DISPLAY.CONTENT_WIDTH
      );
      return { header, main: mainBlock.content, footer };
    }

    if (this.phase === 'INTENT_WRITE') {
      const header = fitG2Line(
        `ACT ON ${signal.senderHandle} | R1 SILENT DRAFTS`,
        G2_DISPLAY.HEADER_WIDTH
      );
      const draftLines = hydrated.smartDrafts.map((d, idx) => {
        const prefix = idx === this.selectedDraftIndex ? '> ' : '  ';
        return `${prefix}${d.hudLine}`;
      });
      const selected = hydrated.smartDrafts[this.selectedDraftIndex] ?? hydrated.smartDrafts[0];
      const mainBlock = fitG2Block(
        [
          ...draftLines,
          `TG REPLY: "${selected.telegramReplyText}"`,
        ],
        G2_DISPLAY.CONTENT_WIDTH,
        4
      );
      const footer = fitG2Line(
        `[SWIPE] Cycle Draft  |  [TAP] Safety Gate  |  [2x TAP] Back`,
        G2_DISPLAY.CONTENT_WIDTH
      );
      return { header, main: mainBlock.content, footer };
    }

    if (this.phase === 'VOICE_CAPTURE') {
      const header = fitG2Line(
        `G2 MIC LIVE | SPEAK 3-WORD COMMAND`,
        G2_DISPLAY.HEADER_WIDTH
      );
      const mainBlock = fitG2Block(
        [
          `LISTENING ON EVEN G2 MICROPHONE (${this.pcmBytesCaptured} B PCM)...`,
          `Examples: "Long ${hl.coin} 250" | "Close half" | "Bet 100 Yes"`,
          `Context: ${hl.coin} @ $${hl.markPx.toFixed(2)} | Polymarket ${poly.yesPriceCents}c`,
          `Release temple/ring button or tap to compile intent.`,
        ],
        G2_DISPLAY.CONTENT_WIDTH,
        4
      );
      const footer = fitG2Line(
        `[RELEASE / TAP] Compile Voice  |  [2x TAP] Cancel`,
        G2_DISPLAY.CONTENT_WIDTH
      );
      return { header, main: mainBlock.content, footer };
    }

    if (this.phase === 'SAFETY_GATE') {
      const draft = this.getActiveDraft();
      const order = draft.orderSpec;
      const safety =
        this.safetyEvaluation ??
        evaluateSafetyGate({
          hydrated,
          draft,
          pairing: this.pairing,
          recentExecutionKeys: this.recentExecutionKeys,
        });
      const header = fitG2Line(
        safety.passed
          ? `CONFIRM DUAL WRITE | TESTNET SAFE GATE`
          : `SAFETY GATE VETO | ${safety.rejectCode}`,
        G2_DISPLAY.HEADER_WIDTH
      );
      const leg1 = order
        ? `1. ${order.venue}: ${order.isBuy ? 'BUY' : 'SELL'} $${order.notionalUsd} ${order.coin} @ ~$${order.limitPx.toFixed(2)} (${order.leverage.toFixed(1)}x)`
        : `1. VENUE: TELEGRAM DIRECT REPLY ONLY (NO ORDER LEG)`;
      const leg2 = `2. TELEGRAM: Reply ${signal.senderHandle} "${draft.telegramReplyText}"`;
      const leg3 = `3. ${safety.hudSummaryLine}`;
      const leg4 =
        draft.source === 'VOICE_STT'
          ? `4. VOICE STT: "${this.lastVoiceTranscript}" (${safety.evaluatedAtUs}us gate)`
          : `4. MODE: R1 Ring Silent Preset #${draft.id} (${safety.evaluatedAtUs}us gate)`;

      const mainBlock = fitG2Block([leg1, leg2, leg3, leg4], G2_DISPLAY.CONTENT_WIDTH, 4);
      const footer = fitG2Line(
        safety.passed
          ? `[SINGLE TAP] EXECUTE BOTH NOW  |  [DOUBLE TAP] CANCEL`
          : `[DOUBLE TAP] RETURN & ADJUST PARAMETERS`,
        G2_DISPLAY.CONTENT_WIDTH
      );
      return { header, main: mainBlock.content, footer };
    }

    // RECEIPT_TOAST
    const r = this.lastReceipt;
    const header = fitG2Line(
      `● DUAL WRITE EXECUTED | ${r?.orderHash ?? '0xhl7e57'}`,
      G2_DISPLAY.HEADER_WIDTH
    );
    const mainBlock = fitG2Block(
      [
        `1. ${r?.venue ?? 'HYPERLIQUID_TESTNET'}: ${r?.sideLabel ?? 'LONG'} $${r?.notionalUsd ?? 250} ${r?.coin ?? hl.coin} FILLED @ $${(r?.fillPx ?? hl.markPx).toFixed(2)}`,
        `2. TELEGRAM SENT -> ${r?.telegramChatTitle ?? signal.chatTitle} (${r?.telegramSenderHandle ?? signal.senderHandle})`,
        `3. RECEIPT: "${r?.telegramReplySent ?? ''}"`,
        `4. ${r?.safetySummary ?? 'Zero-Custody Testnet Safety Gate Verified'}`,
      ],
      G2_DISPLAY.CONTENT_WIDTH,
      4
    );
    const footer = fitG2Line(
      `[TAP / SWIPE] Return to Live Telegram Feed`,
      G2_DISPLAY.CONTENT_WIDTH
    );
    return { header, main: mainBlock.content, footer };
  }

  private async refreshHudContainers(updateSparkline: boolean): Promise<void> {
    if (!this.pageCreated) return;
    const frames = this.composeContainerTexts();
    this.currentHeader = frames.header;
    this.currentMain = frames.main;
    this.currentFooter = frames.footer;

    await this.bridge.textContainerUpgrade(
      new TextContainerUpgrade({
        containerID: 1,
        containerName: 'hdr',
        content: this.currentHeader,
        textColor: 3,
      })
    );
    await this.bridge.textContainerUpgrade(
      new TextContainerUpgrade({
        containerID: 2,
        containerName: 'main',
        content: this.currentMain,
        textColor: 4,
      })
    );
    await this.bridge.textContainerUpgrade(
      new TextContainerUpgrade({
        containerID: 3,
        containerName: 'ftr',
        content: this.currentFooter,
        textColor: 2,
      })
    );

    if (updateSparkline) {
      await this.enqueueSparklineUpdate();
    }

    this.notifyState();
  }

  private enqueueSparklineUpdate(): Promise<void> {
    const pts = this.getCurrentSignal().hyperliquid.sparklinePts;
    const rawBytes = generateSparklineRawData(pts);
    const next = this.imageSendChain.then(async () => {
      await this.bridge.updateImageRawData(
        new ImageRawDataUpdate({
          containerID: 4,
          containerName: 'spk',
          imageData: rawBytes,
        })
      );
    });
    this.imageSendChain = next.catch(() => undefined);
    return next;
  }

  private notifyState(): void {
    this.callbacks.onStateChange?.(this.getSnapshot());
  }
}
