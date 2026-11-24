/**
 * Desktop browser twin microphone: captures the computer's mic with getUserMedia and converts it
 * to the same PCM format the G2 glasses send (16 kHz, mono, signed 16-bit little-endian), so the
 * browser twin goes through the exact same speech-to-text path as the glasses.
 *
 * Used only when the app is NOT running inside the Even Hub WebView.
 */

export const G2_PCM_SAMPLE_RATE = 16_000;

/**
 * Downsamples float samples ([-1, 1]) at `inRate` to `outRate` by averaging each bucket, then
 * encodes them as s16le bytes. Pure; exported for tests.
 */
export function floatToPcm16Downsampled(
  input: Float32Array,
  inRate: number,
  outRate: number = G2_PCM_SAMPLE_RATE
): Uint8Array {
  if (!(inRate > 0) || !(outRate > 0) || input.length === 0) return new Uint8Array(0);
  const ratio = inRate / outRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Uint8Array(outLen * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const v = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(i * 2, v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff), true);
  }
  return out;
}

export class BrowserMic {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: ScriptProcessorNode | null = null;
  lastError: string | null = null;

  static isAvailable(): boolean {
    return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof AudioContext !== 'undefined';
  }

  /** Starts capturing. Resolves false (and sets lastError) when the mic is unavailable or denied. */
  async start(onPcm: (pcm: Uint8Array) => void): Promise<boolean> {
    await this.stop();
    if (!BrowserMic.isAvailable()) {
      this.lastError = 'This browser has no microphone API';
      return false;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      this.ctx = new AudioContext();
      this.source = this.ctx.createMediaStreamSource(this.stream);
      // ScriptProcessorNode is deprecated but needs no separate worklet file; fine for a dev twin.
      this.node = this.ctx.createScriptProcessor(4096, 1, 1);
      const inRate = this.ctx.sampleRate;
      this.node.onaudioprocess = (e) => {
        const pcm = floatToPcm16Downsampled(e.inputBuffer.getChannelData(0), inRate);
        if (pcm.length > 0) onPcm(pcm);
      };
      this.source.connect(this.node);
      this.node.connect(this.ctx.destination);
      this.lastError = null;
      return true;
    } catch (err) {
      this.lastError = `Microphone unavailable: ${(err as Error).message || String(err)}`;
      await this.stop();
      return false;
    }
  }

  async stop(): Promise<void> {
    try {
      this.node?.disconnect();
      this.source?.disconnect();
      this.stream?.getTracks().forEach((t) => t.stop());
      if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close();
    } catch {
      // ignore teardown errors
    }
    this.node = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
  }
}
