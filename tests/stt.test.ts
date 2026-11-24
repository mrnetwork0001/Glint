import { describe, expect, it, vi } from 'vitest';
import {
  G2_PCM_FORMAT,
  GROQ_TRANSCRIPTIONS_URL,
  OPENAI_TRANSCRIPTIONS_URL,
  TRADING_VOCAB_PROMPT,
  checkPcm,
  decodeBase64,
  decodePcmPayload,
  pcmToWav,
  peakAbs16,
  transcribe,
  transcribePcm,
} from '../server/voice/stt.ts';

/** 16 kHz mono s16le sine wave, `seconds` long. */
function tone(seconds: number, amplitude = 8000): Uint8Array {
  const samples = Math.round(G2_PCM_FORMAT.sampleRate * seconds);
  const buf = new Uint8Array(samples * 2);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 16000)), true);
  }
  return buf;
}

const ascii = (b: Uint8Array, start: number, len: number) => String.fromCharCode(...b.subarray(start, start + len));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('pcmToWav', () => {
  it('writes a canonical 44-byte RIFF/WAVE PCM header for 16 kHz mono 16-bit', () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([5, 6]);
    const wav = pcmToWav([a, b], { sampleRate: 16000, channels: 1, bitsPerSample: 16 });
    const v = new DataView(wav.buffer);
    expect(wav.byteLength).toBe(44 + 6);
    expect(ascii(wav, 0, 4)).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(36 + 6);
    expect(ascii(wav, 8, 4)).toBe('WAVE');
    expect(ascii(wav, 12, 4)).toBe('fmt ');
    expect(v.getUint32(16, true)).toBe(16);
    expect(v.getUint16(20, true)).toBe(1); // PCM
    expect(v.getUint16(22, true)).toBe(1); // mono
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(28, true)).toBe(32000); // byte rate
    expect(v.getUint16(32, true)).toBe(2); // block align
    expect(v.getUint16(34, true)).toBe(16);
    expect(ascii(wav, 36, 4)).toBe('data');
    expect(v.getUint32(40, true)).toBe(6);
    expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('exact header bytes match a known-good encoder', () => {
    const wav = pcmToWav([new Uint8Array([0xff, 0x7f])]);
    expect([...wav.subarray(0, 44)]).toEqual([
      0x52, 0x49, 0x46, 0x46, 0x26, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, // RIFF, 38, WAVE
      0x66, 0x6d, 0x74, 0x20, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, // fmt , 16, PCM, 1ch
      0x80, 0x3e, 0x00, 0x00, 0x00, 0x7d, 0x00, 0x00, 0x02, 0x00, 0x10, 0x00, // 16000, 32000, 2, 16
      0x64, 0x61, 0x74, 0x61, 0x02, 0x00, 0x00, 0x00, // data, 2
    ]);
  });

  it('drops a trailing partial frame and supports stereo', () => {
    const wav = pcmToWav([new Uint8Array(7)], { sampleRate: 48000, channels: 2, bitsPerSample: 16 });
    const v = new DataView(wav.buffer);
    expect(v.getUint32(40, true)).toBe(4);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(28, true)).toBe(192000);
    expect(v.getUint16(32, true)).toBe(4);
  });

  it('rejects unsupported formats', () => {
    expect(() => pcmToWav([], { sampleRate: 16000, channels: 1, bitsPerSample: 12 })).toThrow(RangeError);
  });
});

describe('PCM payload decoding and guards', () => {
  it('decodes base64, base64 frames, data URLs and byte arrays', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252]);
    const b64 = Buffer.from(bytes).toString('base64');
    expect([...decodeBase64(b64)]).toEqual([...bytes]);
    expect([...decodeBase64(`data:audio/L16;base64,${b64}`)]).toEqual([...bytes]);
    const frames = decodePcmPayload([Buffer.from([1, 2]).toString('base64'), Buffer.from([3, 4]).toString('base64')]);
    expect(frames.ok && [...frames.pcm]).toEqual([1, 2, 3, 4]);
    const arr = decodePcmPayload([9, 8, 7]);
    expect(arr.ok && [...arr.pcm]).toEqual([9, 8, 7]);
  });

  it('rejects malformed and empty payloads', () => {
    expect(decodePcmPayload('not base64!!')).toMatchObject({ ok: false, error: 'AUDIO_INVALID' });
    expect(decodePcmPayload({ foo: 1 })).toMatchObject({ ok: false, error: 'AUDIO_INVALID' });
    expect(decodePcmPayload([300])).toMatchObject({ ok: false, error: 'AUDIO_INVALID' });
    expect(decodePcmPayload('')).toMatchObject({ ok: false, error: 'AUDIO_EMPTY' });
  });

  it('enforces max length, min length and silence', () => {
    expect(checkPcm(tone(1.5))).toBeNull();
    expect(checkPcm(tone(10.5))).toMatchObject({ error: 'AUDIO_TOO_LONG' });
    expect(checkPcm(tone(0.1))).toMatchObject({ error: 'AUDIO_TOO_SHORT' });
    expect(checkPcm(new Uint8Array(32000))).toMatchObject({ error: 'AUDIO_SILENT' });
    expect(checkPcm(new Uint8Array(32000), { silencePeak: 0 })).toBeNull();
    expect(peakAbs16(tone(0.1, 1234))).toBeGreaterThan(1200);
  });
});

describe('transcribe', () => {
  const wav = pcmToWav([tone(1)]);

  it('returns STT_NOT_CONFIGURED without calling the network when no key is set', async () => {
    const fetchImpl = vi.fn();
    const r = await transcribe(wav, { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: false, error: 'STT_NOT_CONFIGURED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('POSTs an OpenAI-compatible multipart request to Groq whisper-large-v3-turbo', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ text: ' Long ETH 250. ' }),
    );
    const r = await transcribe(wav, { env: { GROQ_API_KEY: 'gsk_test' }, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: true, text: 'Long ETH 250.', engine: 'groq-whisper-large-v3-turbo' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(GROQ_TRANSCRIPTIONS_URL);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer gsk_test');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const form = init?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(form.get('response_format')).toBe('json');
    expect(form.get('language')).toBe('en');
    expect(form.get('temperature')).toBe('0');
    expect(form.get('prompt')).toBe(TRADING_VOCAB_PROMPT);
    for (const word of ['long', 'short', 'close', 'half', 'ETH', 'SOL', 'BTC', 'TON', 'bet', 'yes', 'no', 'send', 'gram']) {
      expect(TRADING_VOCAB_PROMPT).toContain(word);
    }
    const file = form.get('file') as File;
    expect(file.name).toBe('command.wav');
    expect(file.type).toBe('audio/wav');
    const sent = new Uint8Array(await file.arrayBuffer());
    expect(sent.byteLength).toBe(wav.byteLength);
    expect(ascii(sent, 0, 4)).toBe('RIFF');
  });

  it('falls back to OpenAI whisper-1 when Groq fails', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url) === GROQ_TRANSCRIPTIONS_URL
        ? new Response('{"error":{"message":"rate limited"}}', { status: 429 })
        : jsonResponse({ text: 'Close half' }),
    );
    const r = await transcribe(wav, {
      env: { GROQ_API_KEY: 'g', OPENAI_API_KEY: 'o' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ ok: true, text: 'Close half', engine: 'openai-whisper-1' });
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([GROQ_TRANSCRIPTIONS_URL, OPENAI_TRANSCRIPTIONS_URL]);
    const form = (fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body as FormData;
    expect(form.get('model')).toBe('whisper-1');
    expect(r.attempts[0]).toMatchObject({ engine: 'groq-whisper-large-v3-turbo', ok: false, error: 'STT_HTTP_ERROR', status: 429 });
  });

  it('uses OpenAI alone when only OPENAI_API_KEY is set', async () => {
    const fetchImpl = vi.fn(async (_u: unknown, _init?: RequestInit) => jsonResponse({ text: "Short SOL 100" }));
    const r = await transcribe(wav, { env: { OPENAI_API_KEY: 'o' }, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: true, engine: 'openai-whisper-1' });
    expect(fetchImpl.mock.calls[0]![0]).toBe(OPENAI_TRANSCRIPTIONS_URL);
  });

  it('reports timeouts and empty transcripts honestly', async () => {
    const timeoutFetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
      return jsonResponse({});
    });
    const t = await transcribe(wav, { env: { GROQ_API_KEY: 'g' }, fetchImpl: timeoutFetch as unknown as typeof fetch, timeoutMs: 20 });
    expect(t).toMatchObject({ ok: false, error: 'STT_TIMEOUT' });

    const empty = await transcribe(wav, {
      env: { GROQ_API_KEY: 'g' },
      fetchImpl: (async () => jsonResponse({ text: '   ' })) as unknown as typeof fetch,
    });
    expect(empty).toMatchObject({ ok: false, error: 'STT_EMPTY_TRANSCRIPT' });
  });
});

describe('transcribePcm (route helper)', () => {
  it('decodes base64 PCM, wraps it as WAV and transcribes', async () => {
    const fetchImpl = vi.fn(async (_u: unknown, _init?: RequestInit) => jsonResponse({ text: 'Long ETH 250' }));
    const pcm = tone(1.2);
    const r = await transcribePcm({
      audio: Buffer.from(pcm).toString('base64'),
      env: { GROQ_API_KEY: 'g' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ ok: true, text: 'Long ETH 250', pcmBytes: pcm.byteLength, audioSeconds: 1.2 });
    const file = (fetchImpl.mock.calls[0]![1]!.body as FormData).get('file') as File;
    expect(file.size).toBe(44 + pcm.byteLength);
  });

  it('reports STT_NOT_CONFIGURED before audio guards, and guards before network', async () => {
    const fetchImpl = vi.fn();
    const nc = await transcribePcm({ audio: Buffer.from(tone(1)).toString('base64'), env: {} });
    expect(nc).toMatchObject({ ok: false, error: 'STT_NOT_CONFIGURED', audioSeconds: 1 });
    const long = await transcribePcm({
      audio: Buffer.from(tone(11)).toString('base64'),
      env: { GROQ_API_KEY: 'g' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(long).toMatchObject({ ok: false, error: 'AUDIO_TOO_LONG' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
