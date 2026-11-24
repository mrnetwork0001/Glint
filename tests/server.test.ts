import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../server/index.ts';
import type {
  DualExecutionReceipt,
  HydratedSignal,
  PairingSession,
} from '../src/types/glint.ts';

describe('Glint Backend Proxy API — Telegram, Hyperliquid Testnet & Safety Gate Endpoints', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('serves health & initial hydrated Telegram signals via /api/health and /api/signals', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.ok).toBe(true);
    const health = (await healthRes.json()) as {
      ok: boolean;
      sdkVersion: string;
      pretextVersion: string;
      signalCount: number;
    };
    expect(health.ok).toBe(true);
    expect(health.sdkVersion).toBe('0.0.16');
    expect(health.pretextVersion).toBe('0.1.4');
    expect(health.signalCount).toBeGreaterThanOrEqual(4);

    const sigRes = await fetch(`${baseUrl}/api/signals`);
    expect(sigRes.ok).toBe(true);
    const sigData = (await sigRes.json()) as {
      signals: HydratedSignal[];
      pairing: PairingSession;
    };
    expect(sigData.signals.length).toBeGreaterThanOrEqual(4);
    expect(sigData.pairing.paired).toBe(true);
  });

  it('pairs a 6-digit Telegram WebView session code via POST /api/pair', async () => {
    const res = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: '774-209',
        telegramHandle: '@dubai_finalist',
        telegramChatTitle: 'Daos Hub Finale VIP',
      }),
    });
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { ok: boolean; pairing: PairingSession };
    expect(body.ok).toBe(true);
    expect(body.pairing.code).toBe('774-209');
    expect(body.pairing.telegramHandle).toBe('@dubai_finalist');
  });

  it('injects and hydrates a live Telegram signal via POST /api/signals/inject', async () => {
    const res = await fetch(`${baseUrl}/api/signals/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderHandle: '@TVMAlpha',
        chatTitle: 'TVM Ventures Deal Room',
        rawText: 'SOL breaking 218 on volume — opening 2x Hyperliquid Testnet long',
        coin: 'SOL',
        direction: 'LONG',
      }),
    });
    expect(res.ok).toBe(true);
    const data = (await res.json()) as { ok: boolean; hydrated: HydratedSignal };
    expect(data.ok).toBe(true);
    expect(data.hydrated.hyperliquid.coin).toBe('SOL');
    expect(data.hydrated.smartDrafts.length).toBe(3);
  });

  it('executes a valid dual-write order and vetoes a duplicate replay via POST /api/execute', async () => {
    const sigRes = await fetch(`${baseUrl}/api/signals`);
    const { signals } = (await sigRes.json()) as { signals: HydratedSignal[] };
    const target = signals[0];
    const draft = target.smartDrafts[0];

    // First execution passes all 8 safety gate checks
    const execRes = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hydrated: target, draft }),
    });
    expect(execRes.ok).toBe(true);
    const execData = (await execRes.json()) as {
      ok: boolean;
      receipt: DualExecutionReceipt;
    };
    expect(execData.ok).toBe(true);
    expect(execData.receipt.orderHash).toMatch(/^0xhl7e57/);
    expect(execData.receipt.telegramReplySent).toContain(execData.receipt.orderHash);

    // Immediate duplicate replay is deterministically blocked by DUPLICATE_REPLAY_GUARD
    const dupRes = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hydrated: target, draft }),
    });
    expect(dupRes.status).toBe(400);
    const dupData = (await dupRes.json()) as { ok: boolean; error: string };
    expect(dupData.ok).toBe(false);
    expect(dupData.error).toBe('DUPLICATE_REPLAY_GUARD');
  });
});
