import {
  AudioEvent,
  AudioInputSource,
  AudioSpeakerRole,
  CreateStartUpPageContainer,
  DeviceConnectType,
  DeviceStatus,
  EvenAppBridge,
  EventSourceType,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  MenuItemClickEvent,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  Sys_ItemEvent,
  TextContainerUpgrade,
  Text_ItemEvent,
  validateEvenHubPageContainer,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import type { EvenGlassesBridgeLike } from './glint_hud.ts';
import { BrowserMic } from './browser_mic.ts';

/** Key prefix of the desktop twin's stand-in for the glasses app storage. */
const BROWSER_STORAGE_PREFIX = 'glint.bridge.';

export class InteractiveBrowserBridge implements EvenGlassesBridgeLike {
  readonly isNativeEvenWebView: boolean;
  private nativeBridge: EvenAppBridge | null = null;
  private listeners = new Set<(event: EvenHubEvent) => void>();
  private statusListeners = new Set<(status: DeviceStatus) => void>();
  private storage = new Map<string, string>();
  private audioOpen = false;
  private readonly browserMic = new BrowserMic();
  /** Last browser-twin microphone error (null when fine or not used). */
  micError: string | null = null;

  constructor() {
    const win =
      typeof window !== 'undefined'
        ? (window as unknown as Record<string, unknown>)
        : {};
    this.isNativeEvenWebView = Boolean(win.flutter_inappwebview);
    if (this.isNativeEvenWebView) {
      this.nativeBridge = EvenAppBridge.getInstance();
      this.nativeBridge.onEvenHubEvent((ev) => {
        for (const cb of this.listeners) cb(ev);
      });
      this.nativeBridge.onDeviceStatusChanged((st) => {
        for (const cb of this.statusListeners) cb(st);
      });
    }
  }

  async createStartUpPageContainer(
    container: CreateStartUpPageContainer
  ): Promise<StartUpPageCreateResult> {
    const check = validateEvenHubPageContainer(container);
    if (!check.valid) {
      return StartUpPageCreateResult.invalid;
    }
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.createStartUpPageContainer(container);
      } catch {
        return StartUpPageCreateResult.invalid;
      }
    }
    return StartUpPageCreateResult.success;
  }

  async rebuildPageContainer(container: RebuildPageContainer): Promise<boolean> {
    const check = validateEvenHubPageContainer(container);
    if (!check.valid) {
      return false;
    }
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.rebuildPageContainer(container);
      } catch {
        return false;
      }
    }
    return true;
  }

  async textContainerUpgrade(container: TextContainerUpgrade): Promise<boolean> {
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.textContainerUpgrade(container);
      } catch {
        return false;
      }
    }
    return true;
  }

  async updateImageRawData(
    data: ImageRawDataUpdate
  ): Promise<ImageRawDataUpdateResult> {
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.updateImageRawData(data);
      } catch {
        return ImageRawDataUpdateResult.imageException;
      }
    }
    return ImageRawDataUpdateResult.success;
  }

  /**
   * On the glasses this asks the system to close Glint (exitMode 1 shows its exit confirmation).
   * The desktop twin cannot close anything: it reports the request so the companion can say so.
   */
  async shutDownPageContainer(exitMode = 1): Promise<boolean> {
    if (this.nativeBridge) {
      try {
        return await (this.nativeBridge as unknown as { shutDownPageContainer(m?: number): Promise<boolean> }).shutDownPageContainer(exitMode);
      } catch {
        return false;
      }
    }
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('glint:exit-requested', { detail: { exitMode } }));
    return true;
  }

  async audioControl(
    isOpen: boolean,
    source: AudioInputSource = AudioInputSource.Glasses
  ): Promise<boolean> {
    this.audioOpen = isOpen;
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.audioControl(isOpen, source);
      } catch {
        return false;
      }
    }
    // Desktop browser twin: use the computer's real microphone (no synthetic audio).
    if (!isOpen) {
      await this.browserMic.stop();
      return true;
    }
    const ok = await this.browserMic.start((pcm) => {
      if (!this.audioOpen) return;
      this.dispatch({
        audioEvent: new AudioEvent({
          audioPcm: pcm,
          source: AudioInputSource.Phone,
          direction: null,
          speakerRole: AudioSpeakerRole.Unknown,
        }),
      });
    });
    this.micError = ok ? null : this.browserMic.lastError;
    if (!this.audioOpen) await this.browserMic.stop(); // released before the mic opened
    return ok;
  }

  /** Desktop twin only: the browser's own localStorage, so HUD state (busy mode) survives a reload there too. */
  private browserStorage(): Storage | null {
    try {
      return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined' ? window.localStorage : null;
    } catch {
      return null;
    }
  }

  async setLocalStorage(key: string, value: string): Promise<boolean> {
    this.storage.set(key, value);
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.setLocalStorage(key, value);
      } catch {
        return true;
      }
    }
    try {
      this.browserStorage()?.setItem(`${BROWSER_STORAGE_PREFIX}${key}`, value);
    } catch {
      // memory only (private mode, quota)
    }
    return true;
  }

  async getLocalStorage(key: string): Promise<string> {
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.getLocalStorage(key);
      } catch {
        return this.storage.get(key) ?? '';
      }
    }
    const inMemory = this.storage.get(key);
    if (inMemory !== undefined) return inMemory;
    try {
      return this.browserStorage()?.getItem(`${BROWSER_STORAGE_PREFIX}${key}`) ?? '';
    } catch {
      return '';
    }
  }

  onEvenHubEvent(callback: (event: EvenHubEvent) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  onDeviceStatusChanged(callback: (status: DeviceStatus) => void): () => void {
    this.statusListeners.add(callback);
    // Real device status only comes from the Even Hub WebView. The desktop twin reports nothing,
    // so the UI shows "no glasses" instead of a made-up battery level.
    return () => {
      this.statusListeners.delete(callback);
    };
  }

  emitGesture(
    gesture:
      | 'TAP'
      | 'DOUBLE_TAP'
      | 'SWIPE_UP'
      | 'SWIPE_DOWN'
      | 'HOLD_START'
      | 'HOLD_RELEASE',
    source: EventSourceType = EventSourceType.TOUCH_EVENT_FROM_RING
  ): void {
    if (gesture === 'TAP') {
      // Simulate real G2 wire behavior: CLICK_EVENT (0) omitted on protobuf wire
      this.dispatch({ sysEvent: new Sys_ItemEvent({ eventSource: source }) });
    } else if (gesture === 'DOUBLE_TAP') {
      this.dispatch({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.DOUBLE_CLICK_EVENT,
          eventSource: source,
        }),
      });
    } else if (gesture === 'SWIPE_UP') {
      this.dispatch({
        textEvent: new Text_ItemEvent({
          eventType: OsEventTypeList.SCROLL_TOP_EVENT,
        }),
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.SCROLL_TOP_EVENT,
          eventSource: source,
        }),
      });
    } else if (gesture === 'SWIPE_DOWN') {
      this.dispatch({
        textEvent: new Text_ItemEvent({
          eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT,
        }),
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT,
          eventSource: source,
        }),
      });
    } else if (gesture === 'HOLD_START') {
      this.dispatch({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.LONG_PRESS_EVENT,
          eventSource: source,
        }),
      });
    } else if (gesture === 'HOLD_RELEASE') {
      this.dispatch({
        sysEvent: new Sys_ItemEvent({
          eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT,
          eventSource: source,
        }),
      });
    }
  }

  emitMenuClick(itemID: number): void {
    this.dispatch({
      menuItemClickEvent: new MenuItemClickEvent({ itemID }),
    });
  }

  private dispatch(ev: EvenHubEvent): void {
    for (const cb of this.listeners) {
      cb(ev);
    }
  }
}
