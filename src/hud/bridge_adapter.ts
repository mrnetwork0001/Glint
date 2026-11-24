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

export class InteractiveBrowserBridge implements EvenGlassesBridgeLike {
  readonly isNativeEvenWebView: boolean;
  private nativeBridge: EvenAppBridge | null = null;
  private listeners = new Set<(event: EvenHubEvent) => void>();
  private statusListeners = new Set<(status: DeviceStatus) => void>();
  private storage = new Map<string, string>();
  private audioOpen = false;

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
        return StartUpPageCreateResult.success;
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
        return true;
      }
    }
    return true;
  }

  async textContainerUpgrade(container: TextContainerUpgrade): Promise<boolean> {
    if (this.nativeBridge) {
      try {
        return await this.nativeBridge.textContainerUpgrade(container);
      } catch {
        return true;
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
        return ImageRawDataUpdateResult.success;
      }
    }
    return ImageRawDataUpdateResult.success;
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
        return true;
      }
    }
    return true;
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
    return this.storage.get(key) ?? '';
  }

  onEvenHubEvent(callback: (event: EvenHubEvent) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  onDeviceStatusChanged(callback: (status: DeviceStatus) => void): () => void {
    this.statusListeners.add(callback);
    const initial = new DeviceStatus({
      sn: 'G2-DUBAI-01',
      connectType: DeviceConnectType.Connected,
      isWearing: true,
      batteryLevel: 94,
      isCharging: false,
      isInCase: false,
    });
    callback(initial);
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
      if (this.audioOpen) {
        const samplePcm = new Uint8Array(640);
        for (let i = 0; i < samplePcm.length; i++) {
          samplePcm[i] = (i * 17 + 43) & 0xff;
        }
        this.dispatch({
          audioEvent: new AudioEvent({
            audioPcm: samplePcm,
            source: AudioInputSource.Glasses,
            direction: 0,
            speakerRole: AudioSpeakerRole.Self,
          }),
        });
      }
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
