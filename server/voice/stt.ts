/**
 * Real speech-to-text for Glint voice commands ("Long ETH 250", "Close half").
 *
 * Pipeline: G2 mic PCM frames (base64 JSON from the client) -> RIFF/WAV ->
 * Groq Whisper (whisper-large-v3-turbo), falling back to OpenAI Whisper (whisper-1).
 *
 * Audio format: the Even Hub SDK README/types do not state the PCM format of
 * `audioEvent.audioPcm`. The Even Hub simulator README ("Audio" section) does:
 * 16000 Hz, signed 16-bit little-endian PCM, mono, 100 ms (3200 bytes) per event.
 * Those are the defaults below.
 *
 * Secrets: GROQ_API_KEY / OPENAI_API_KEY are read from the server environment
 * at call time. With neither set the result is `{ ok: false, error: 'STT_NOT_CONFIGURED' }`
 * — never a made-up transcript.
 */

export const G2_PCM_FORMAT = { sampleRate: 16_000, channels: 1, bitsPerSample: 16 } as const;

export const GROQ_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const OPENAI_TRANSCRIPTIONS_URL = 'https://api.openai.com/v1/audio/transcriptions';
export const GROQ_STT_MODEL = 'whisper-large-v3-turbo';
export const OPENAI_STT_MODEL = 'whisper-1';

export const DEFAULT_STT_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_AUDIO_SECONDS = 10;
export const DEFAULT_MIN_AUDIO_SECONDS = 0.25;
/** Peak |sample| at or below this (16-bit) is treated as silence; Whisper hallucinates on silence. */
export const DEFAULT_SILENCE_PEAK = 64;

/** Vocabulary hint so Whisper spells trading words and tickers the way the voice compiler expects. */
export const TRADING_VOCAB_PROMPT =
  'Short trading voice command. Vocabulary: long, short, close, half, ETH, SOL, BTC, TON, bet, yes, no, send, gram. ' +
  'Examples: Long ETH 250. Short SOL 100. Close half. Bet yes 50. Send gram 20.';

export interface PcmFormat {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

export type SttEngine = 'groq-whisper-large-v3-turbo' | 'openai-whisper-1';

export type SttErrorCode =
  | 'STT_NOT_CONFIGURED'
  | 'AUDIO_INVALID'
  | 'AUDIO_EMPTY'
  | 'AUDIO_TOO_SHORT'
  | 'AUDIO_TOO_LONG'
  | 'AUDIO_SILENT'
  | 'STT_TIMEOUT'
  | 'STT_HTTP_ERROR'
  | 'STT_NETWORK_ERROR'
  | 'STT_EMPTY_TRANSCRIPT';

export interface SttAttempt {
  engine: SttEngine;
  ok: boolean;
  ms: number;
  error?: SttErrorCode;
  status?: number;
  detail?: string;
}

export type SttResult =
  | { ok: true; text: string; engine: SttEngine; ms: number; attempts: SttAttempt[] }
  | { ok: false; error: SttErrorCode; message: string; ms: number; attempts: SttAttempt[] };

export interface SttEnv {
  GROQ_API_KEY?: string;
  OPENAI_API_KEY?: string;
}

export interface TranscribeOptions {
  /** Defaults to process.env. */
  env?: SttEnv;
  fetchImpl?: typeof fetch;
  /** Per-engine timeout. Default 8 s. */
  timeoutMs?: number;
  prompt?: string;
  /** ISO-639-1 language hint. Default 'en'. */
  language?: string;
  now?: () => number;
}

// ---------------------------------------------------------------------------
// WAV encoding (pure)
// ---------------------------------------------------------------------------

export function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function blockAlign(format: PcmFormat): number {
  return format.channels * (format.bitsPerSample / 8);
}

export function bytesPerSecond(format: PcmFormat): number {
  return format.sampleRate * blockAlign(format);
}

export function pcmDurationSeconds(byteLength: number, format: PcmFormat = G2_PCM_FORMAT): number {
  return byteLength / bytesPerSecond(format);
}

function assertFormat(format: PcmFormat): void {
  const { sampleRate, channels, bitsPerSample } = format;
  if (!Number.isInteger(sampleRate) || sampleRate < 1000 || sampleRate > 192_000) {
    throw new RangeError(`Unsupported sampleRate ${sampleRate}`);
  }
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) {
    throw new RangeError(`Unsupported channels ${channels}`);
  }
  if (![8, 16, 24, 32].includes(bitsPerSample)) {
    throw new RangeError(`Unsupported bitsPerSample ${bitsPerSample}`);
  }
}

/**
 * Wraps raw little-endian PCM chunks in a canonical 44-byte RIFF/WAVE header
 * (PCM format tag 1). A trailing partial sample frame is dropped so the data
 * chunk is always a whole number of frames.
 */
export function pcmToWav(chunks: Uint8Array[], format: PcmFormat = G2_PCM_FORMAT): Uint8Array {
  assertFormat(format);
  const pcm = concatChunks(chunks);
  const align = blockAlign(format);
  const dataLength = pcm.byteLength - (pcm.byteLength % align);
  const wav = new Uint8Array(44 + dataLength);
  const view = new DataView(wav.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, format.channels, true);
  view.setUint32(24, format.sampleRate, true);
  view.setUint32(28, bytesPerSecond(format), true);
  view.setUint16(32, align, true);
  view.setUint16(34, format.bitsPerSample, true);
  ascii(36, 'data');
  view.setUint32(40, dataLength, true);
  wav.set(pcm.subarray(0, dataLength), 44);
  return wav;
}

/** Peak absolute sample value of 16-bit LE PCM (0 for empty input). */
export function peakAbs16(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength - (pcm.byteLength % 2));
  let peak = 0;
  for (let i = 0; i < view.byteLength; i += 2) {
    const v = Math.abs(view.getInt16(i, true));
    if (v > peak) peak = v;
  }
  return peak;
}

// ---------------------------------------------------------------------------
// Input decoding (client posts PCM as base64 JSON)
// ---------------------------------------------------------------------------

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decodes one base64 (or base64url, or data: URL) string. Throws on malformed input. */
export function decodeBase64(input: string): Uint8Array {
  let s = input.trim();
  const comma = s.startsWith('data:') ? s.indexOf(',') : -1;
  if (comma !== -1) s = s.slice(comma + 1);
  s = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (s.length % 4 === 1 || !BASE64_RE.test(s)) throw new TypeError('Invalid base64 audio');
  return new Uint8Array(Buffer.from(s, 'base64'));
}

/**
 * Accepts the shapes the client may send for PCM:
 *  - a base64 string (whole recording)
 *  - an array of base64 strings (one per audioEvent frame)
 *  - an array of byte numbers (the SDK notes hosts may pass Uint8List as number[])
 */
export function decodePcmPayload(
  payload: unknown,
): { ok: true; pcm: Uint8Array } | { ok: false; error: 'AUDIO_INVALID' | 'AUDIO_EMPTY'; message: string } {
  try {
    let pcm: Uint8Array;
    if (typeof payload === 'string') {
      pcm = decodeBase64(payload);
    } else if (Array.isArray(payload) && payload.every((x) => typeof x === 'string')) {
      pcm = concatChunks((payload as string[]).map(decodeBase64));
    } else if (
      Array.isArray(payload) &&
      payload.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 255)
    ) {
      pcm = Uint8Array.from(payload as number[]);
    } else {
      return { ok: false, error: 'AUDIO_INVALID', message: 'Audio must be base64 string(s) or a byte array.' };
    }
    if (pcm.byteLength === 0) return { ok: false, error: 'AUDIO_EMPTY', message: 'No audio received.' };
    return { ok: true, pcm };
  } catch (err) {
    return { ok: false, error: 'AUDIO_INVALID', message: (err as Error).message };
  }
}

export interface AudioGuardOptions {
  format?: PcmFormat;
  maxSeconds?: number;
  minSeconds?: number;
  /** Set to 0 to disable the silence check. Only applied to 16-bit audio. */
  silencePeak?: number;
}

/** Length and silence checks before spending an API call. Returns null when the audio is acceptable. */
export function checkPcm(
  pcm: Uint8Array,
  options: AudioGuardOptions = {},
): { error: SttErrorCode; message: string } | null {
  const format = options.format ?? G2_PCM_FORMAT;
  const maxSeconds = options.maxSeconds ?? DEFAULT_MAX_AUDIO_SECONDS;
  const minSeconds = options.minSeconds ?? DEFAULT_MIN_AUDIO_SECONDS;
  const silencePeak = options.silencePeak ?? DEFAULT_SILENCE_PEAK;
  if (pcm.byteLength === 0) return { error: 'AUDIO_EMPTY', message: 'No audio received.' };
  const seconds = pcmDurationSeconds(pcm.byteLength, format);
  if (seconds > maxSeconds) {
    return { error: 'AUDIO_TOO_LONG', message: `Audio is ${seconds.toFixed(1)} s; limit is ${maxSeconds} s.` };
  }
  if (seconds < minSeconds) {
    return { error: 'AUDIO_TOO_SHORT', message: `Audio is ${seconds.toFixed(2)} s; need at least ${minSeconds} s.` };
  }
  if (silencePeak > 0 && format.bitsPerSample === 16 && peakAbs16(pcm) <= silencePeak) {
    return { error: 'AUDIO_SILENT', message: 'Audio is silent; nothing to transcribe.' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Transcription
// ---------------------------------------------------------------------------

interface EngineSpec {
  engine: SttEngine;
  url: string;
  model: string;
  apiKey: string;
}

/** Engines to try, in order, given the environment. Groq first (fast, cheap), OpenAI as fallback. */
export function configuredEngines(env: SttEnv = process.env): EngineSpec[] {
  const engines: EngineSpec[] = [];
  const groq = env.GROQ_API_KEY?.trim();
  const openai = env.OPENAI_API_KEY?.trim();
  if (groq) engines.push({ engine: 'groq-whisper-large-v3-turbo', url: GROQ_TRANSCRIPTIONS_URL, model: GROQ_STT_MODEL, apiKey: groq });
  if (openai) engines.push({ engine: 'openai-whisper-1', url: OPENAI_TRANSCRIPTIONS_URL, model: OPENAI_STT_MODEL, apiKey: openai });
  return engines;
}

export function isSttConfigured(env: SttEnv = process.env): boolean {
  return configuredEngines(env).length > 0;
}

/** Builds the OpenAI-compatible multipart body (shared by Groq and OpenAI). */
export function buildTranscriptionForm(
  wav: Uint8Array,
  model: string,
  prompt: string = TRADING_VOCAB_PROMPT,
  language = 'en',
): FormData {
  const form = new FormData();
  form.append('file', new Blob([wav as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), 'command.wav');
  form.append('model', model);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('language', language);
  if (prompt) form.append('prompt', prompt);
  return form;
}

async function callEngine(
  spec: EngineSpec,
  wav: Uint8Array,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  prompt: string,
  language: string,
): Promise<{ ok: true; text: string } | { ok: false; error: SttErrorCode; status?: number; detail: string }> {
  let res: Response;
  try {
    res = await fetchImpl(spec.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${spec.apiKey}`, accept: 'application/json' },
      body: buildTranscriptionForm(wav, spec.model, prompt, language),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { ok: false, error: 'STT_TIMEOUT', detail: `timed out after ${timeoutMs} ms` };
    }
    return { ok: false, error: 'STT_NETWORK_ERROR', detail: (err as Error)?.message ?? String(err) };
  }
  if (!res.ok) {
    // OpenAI echoes a masked key in 401 bodies; strip the raw key defensively and keep it short.
    const body = (await res.text().catch(() => ''))
      .split(spec.apiKey)
      .join('[redacted]')
      .replace(/\s+/g, ' ')
      .slice(0, 200);
    return { ok: false, error: 'STT_HTTP_ERROR', status: res.status, detail: `HTTP ${res.status} ${body}`.trim() };
  }
  let data: { text?: unknown };
  try {
    data = (await res.json()) as { text?: unknown };
  } catch {
    return { ok: false, error: 'STT_HTTP_ERROR', status: res.status, detail: 'invalid JSON response' };
  }
  const text = typeof data.text === 'string' ? data.text.trim() : '';
  if (!text) return { ok: false, error: 'STT_EMPTY_TRANSCRIPT', detail: 'engine returned no text' };
  return { ok: true, text };
}

/**
 * Sends a WAV file to Groq Whisper, falling back to OpenAI Whisper when Groq
 * is not configured or fails. Returns the first successful transcript.
 */
export async function transcribe(wav: Uint8Array, options: TranscribeOptions = {}): Promise<SttResult> {
  const now = options.now ?? (() => performance.now());
  const started = now();
  const engines = configuredEngines(options.env ?? process.env);
  if (engines.length === 0) {
    return {
      ok: false,
      error: 'STT_NOT_CONFIGURED',
      message: 'Set GROQ_API_KEY (or OPENAI_API_KEY) on the server to enable voice commands.',
      ms: 0,
      attempts: [],
    };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_STT_TIMEOUT_MS;
  const prompt = options.prompt ?? TRADING_VOCAB_PROMPT;
  const language = options.language ?? 'en';
  const attempts: SttAttempt[] = [];

  for (const spec of engines) {
    const t0 = now();
    const r = await callEngine(spec, wav, fetchImpl, timeoutMs, prompt, language);
    const ms = Math.round(now() - t0);
    if (r.ok) {
      attempts.push({ engine: spec.engine, ok: true, ms });
      return { ok: true, text: r.text, engine: spec.engine, ms: Math.round(now() - started), attempts };
    }
    attempts.push({ engine: spec.engine, ok: false, ms, error: r.error, status: r.status, detail: r.detail });
  }

  const last = attempts[attempts.length - 1];
  return {
    ok: false,
    error: last?.error ?? 'STT_HTTP_ERROR',
    message: attempts.map((a) => `${a.engine}: ${a.detail ?? a.error}`).join('; '),
    ms: Math.round(now() - started),
    attempts,
  };
}

export interface TranscribePcmRequest extends AudioGuardOptions, TranscribeOptions {
  /** base64 string, base64 string[] (one per frame) or number[] of bytes. */
  audio: unknown;
}

export type TranscribePcmResult =
  | (Extract<SttResult, { ok: true }> & { audioSeconds: number; pcmBytes: number })
  | (Extract<SttResult, { ok: false }> & { audioSeconds: number; pcmBytes: number });

/**
 * One-call helper for the HTTP route: decode client PCM -> guard -> WAV -> transcribe.
 */
export async function transcribePcm(req: TranscribePcmRequest): Promise<TranscribePcmResult> {
  const format = req.format ?? G2_PCM_FORMAT;
  const decoded = decodePcmPayload(req.audio);
  if (!decoded.ok) {
    return { ok: false, error: decoded.error, message: decoded.message, ms: 0, attempts: [], audioSeconds: 0, pcmBytes: 0 };
  }
  const pcmBytes = decoded.pcm.byteLength;
  const audioSeconds = Math.round(pcmDurationSeconds(pcmBytes, format) * 100) / 100;
  // Check configuration before the audio guards so a missing key is reported clearly.
  if (!isSttConfigured(req.env ?? process.env)) {
    const r = await transcribe(new Uint8Array(0), req);
    return { ...(r as Extract<SttResult, { ok: false }>), audioSeconds, pcmBytes };
  }
  const guard = checkPcm(decoded.pcm, req);
  if (guard) return { ok: false, ...guard, ms: 0, attempts: [], audioSeconds, pcmBytes };
  const wav = pcmToWav([decoded.pcm], format);
  const r = await transcribe(wav, req);
  return { ...r, audioSeconds, pcmBytes };
}
