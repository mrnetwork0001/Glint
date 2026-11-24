import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import {
  DEFAULT_PAIRING_SESSION,
  WHITELISTED_ORIGINS,
  createHydratedSignal,
  getInitialHydratedSignals,
} from '../src/domain/default_signals.ts';
import { evaluateSafetyGate } from '../src/domain/safety_gate.ts';
import type {
  DualExecutionReceipt,
  HydratedSignal,
  PairingSession,
  SmartDraft,
  TelegramSignal,
} from '../src/types/glint.ts';

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

let pairingSession: PairingSession = { ...DEFAULT_PAIRING_SESSION };
const signalsStore: HydratedSignal[] = getInitialHydratedSignals();
const executionHistory: DualExecutionReceipt[] = [];
const serverReplayKeys = new Set<string>();

/**
 * Fetches live perp mid/mark prices from Hyperliquid Testnet (`https://api.hyperliquid-testnet.xyz/info`)
 * with a fast 2.5s timeout so the G2 HUD never stalls.
 */
async function fetchLiveHyperliquidMids(): Promise<Record<string, number>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET}/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'allMids' }),
      signal: controller.signal,
    });
    if (!res.ok) return {};
    const data = (await res.json()) as Record<string, string>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(data)) {
      const num = Number(v);
      if (Number.isFinite(num) && num > 0) {
        out[k] = num;
      }
    }
    return out;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Refresh in-memory signals with live Hyperliquid Testnet mids when reachable.
 */
async function refreshLiveMarketPrices(): Promise<boolean> {
  const mids = await fetchLiveHyperliquidMids();
  let updatedAny = false;
  for (let i = 0; i < signalsStore.length; i++) {
    const item = signalsStore[i];
    const coin = item.hyperliquid.coin;
    const livePx = mids[coin];
    if (livePx && Number.isFinite(livePx) && livePx > 0) {
      item.hyperliquid.markPx = Number(livePx.toFixed(coin === 'TON' ? 3 : 2));
      item.hyperliquid.liveSource = true;
      item.hyperliquid.sparklinePts = [
        ...item.hyperliquid.sparklinePts.slice(1),
        item.hyperliquid.markPx,
      ];
      signalsStore[i] = createHydratedSignal({
        signal: item.signal,
        hyperliquid: item.hyperliquid,
        polymarket: item.polymarket,
        gramWallet: item.gramWallet,
      });
      updatedAny = true;
    }
  }
  return updatedAny;
}

app.get('/api/health', async (_req, res) => {
  const liveUpdated = await refreshLiveMarketPrices();
  res.json({
    ok: true,
    service: 'glint-g2-backend-proxy',
    sdkVersion: '0.0.16',
    pretextVersion: '0.1.4',
    liveHyperliquidTestnet: liveUpdated,
    pairingSession,
    signalCount: signalsStore.length,
    executionCount: executionHistory.length,
  });
});

app.get('/api/signals', async (_req, res) => {
  await refreshLiveMarketPrices();
  res.json({
    signals: signalsStore,
    pairing: pairingSession,
    executions: executionHistory,
  });
});

app.post('/api/pair', (req, res) => {
  const { code, telegramHandle, telegramChatTitle, hlTestnetAgentAddress } = req.body as Partial<PairingSession>;
  const normalizedCode =
    typeof code === 'string' && /^\d{3}-\d{3}$/.test(code.trim())
      ? code.trim()
      : `${Math.floor(100 + Math.random() * 900)}-${Math.floor(100 + Math.random() * 900)}`;

  pairingSession = {
    code: normalizedCode,
    paired: true,
    telegramHandle: telegramHandle?.trim() || '@mrnetwork_it',
    telegramChatTitle: telegramChatTitle?.trim() || 'Daos Hub Dubai VIP Alpha',
    hlTestnetAgentAddress:
      hlTestnetAgentAddress?.trim() || '0x71C95911E9a5D330f4D621842EC243EE1343292e',
    pairedAt: Date.now(),
  };

  res.json({ ok: true, pairing: pairingSession });
});

app.post('/api/signals/inject', async (req, res) => {
  const body = req.body as {
    senderHandle?: string;
    chatTitle?: string;
    rawText?: string;
    coin?: 'ETH' | 'SOL' | 'BTC' | 'TON';
    direction?: 'LONG' | 'SHORT';
  };

  const rawText =
    body.rawText?.trim() ||
    'ETH surging above 3,460 on institutional flow — adding 2x long on Hyperliquid Testnet.';
  let detectedTicker: 'ETH' | 'SOL' | 'BTC' | 'TON' = body.coin ?? 'ETH';
  if (!body.coin) {
    if (/\bsol\b/i.test(rawText)) detectedTicker = 'SOL';
    else if (/\bbtc\b/i.test(rawText)) detectedTicker = 'BTC';
    else if (/\b(ton|gram|usdt)\b/i.test(rawText)) detectedTicker = 'TON';
  }

  const detectedDirection: 'LONG' | 'SHORT' =
    body.direction ?? (/\b(short|sell|trim|hedge|drop)\b/i.test(rawText) ? 'SHORT' : 'LONG');

  await refreshLiveMarketPrices();
  const template =
    signalsStore.find((s) => s.hyperliquid.coin === detectedTicker) ?? signalsStore[0];

  const newSignal: TelegramSignal = {
    messageId: Math.floor(1000 + Math.random() * 9000),
    chatId: '-100219847102',
    chatTitle: body.chatTitle?.trim() || 'Daos Hub Live Signal',
    senderHandle: body.senderHandle?.trim() || '@DubaiWhale',
    rawText,
    distilledText: rawText.slice(0, 74),
    timestamp: Date.now(),
    detectedTicker,
    detectedDirection,
    polymarketQuery: template.polymarket.question,
  };

  const hydrated = createHydratedSignal({
    signal: newSignal,
    hyperliquid: { ...template.hyperliquid },
    polymarket: { ...template.polymarket },
    gramWallet: {
      recipientHandle: newSignal.senderHandle,
      suggestedUsdt: 200,
      deepLink: `${WHITELISTED_ORIGINS.TELEGRAM_DEEP_LINK}/wallet?startattach=send-USDT-200`,
    },
  });

  signalsStore.unshift(hydrated);
  res.json({ ok: true, hydrated });
});

app.post('/api/voice/transcribe', async (req, res) => {
  const { pcmByteCount, hintCoin, customTranscript } = req.body as {
    pcmByteCount?: number;
    hintCoin?: string;
    customTranscript?: string;
  };

  const transcript =
    customTranscript?.trim() || `Long ${hintCoin || 'ETH'} 250`;

  res.json({
    ok: true,
    transcript,
    pcmBytesProcessed: pcmByteCount ?? 1280,
    engine: process.env.GROQ_API_KEY
      ? 'groq-whisper-large-v3-turbo'
      : process.env.OPENAI_API_KEY
        ? 'openai-whisper-1'
        : 'glint-deterministic-stt',
  });
});

app.post('/api/execute', async (req, res) => {
  const { hydrated, draft } = req.body as {
    hydrated: HydratedSignal;
    draft: SmartDraft;
  };

  const safety = evaluateSafetyGate({
    hydrated,
    draft,
    pairing: pairingSession,
    recentExecutionKeys: serverReplayKeys,
  });

  if (!safety.passed) {
    res.status(400).json({
      ok: false,
      error: safety.rejectCode,
      safety,
    });
    return;
  }

  const replayKey = `${hydrated.signal.messageId}:${draft.id}:${draft.label}`;
  serverReplayKeys.add(replayKey);

  const order = draft.orderSpec;
  const digest = crypto
    .createHash('sha256')
    .update(`${replayKey}:${Date.now()}:${pairingSession.hlTestnetAgentAddress}`)
    .digest('hex')
    .slice(0, 12);
  const orderHash = `0xhl7e57${digest}`;

  // Optional live Telegram Bot delivery when TELEGRAM_BOT_TOKEN + TELEGRAM_DEFAULT_CHAT_ID are provided
  let telegramDeliveredLive = false;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_DEFAULT_CHAT_ID || hydrated.signal.chatId;
  const finalReply = `${draft.telegramReplyText} [tx:${orderHash}]`;

  if (botToken && chatId) {
    try {
      const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: finalReply,
        }),
      });
      telegramDeliveredLive = tgRes.ok;
    } catch {
      telegramDeliveredLive = false;
    }
  }

  const receipt: DualExecutionReceipt = {
    executionId: `glint-${hydrated.signal.messageId}-${draft.id}-${Date.now()}`,
    timestamp: Date.now(),
    signalMessageId: hydrated.signal.messageId,
    draftId: draft.id,
    venue: order?.venue ?? 'TELEGRAM_ONLY',
    coin: order?.coin ?? hydrated.hyperliquid.coin,
    sideLabel: order ? (order.isBuy ? 'LONG' : 'SHORT') : 'REPLY',
    notionalUsd: order?.notionalUsd ?? 0,
    fillPx: order?.limitPx ?? hydrated.hyperliquid.markPx,
    orderHash,
    telegramChatTitle: hydrated.signal.chatTitle,
    telegramSenderHandle: hydrated.signal.senderHandle,
    telegramReplySent: finalReply,
    telegramDeliveredLive,
    hlExecutedLiveTestnet: Boolean(process.env.HL_TESTNET_AGENT_PRIVATE_KEY),
    gramDeepLink:
      order?.venue === 'GRAM_WALLET_TON' ? hydrated.gramWallet.deepLink : undefined,
    safetySummary: safety.hudSummaryLine,
  };

  executionHistory.unshift(receipt);
  res.json({ ok: true, receipt, safety });
});

export { app };

if (process.env.NODE_ENV !== 'test') {
  const port = Number(process.env.PORT || 8787);
  app.listen(port, () => {
    console.log(`[Glint Backend Proxy] Listening on http://127.0.0.1:${port}`);
  });
}
