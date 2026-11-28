// Reads every figure the film shows back from its source into data/proof.json. Read-only.
//   node scripts/proof.mjs
// Sources: Hyperliquid testnet public info API (userFills, frontendOpenOrders, clearinghouseState,
// orderStatus) and the running Glint backend (http://127.0.0.1:8787: /api/executions,
// /api/track-record, /api/wallet, /api/health, /api/signals). No key, no write.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const HL = "https://api.hyperliquid-testnet.xyz/info";
const USER = "0xcd0a2370f2dc12c1802707b7d9ab3fec891e3c02";
const TX = "0x1b5736c5bb1610c81cd0042f2be0c90104004eab56192f9abf1fe2187a19eab2";
const OID = 66089547578;
const BACKEND = process.env.GLINT_API || "http://127.0.0.1:8787";

const info = async (body) => {
  const r = await fetch(HL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`HL ${body.type} ${r.status}`);
  return r.json();
};
const api = async (p) => {
  const r = await fetch(BACKEND + p);
  if (!r.ok) throw new Error(`backend ${p} ${r.status}`);
  return r.json();
};
const iso = (ms) => new Date(ms).toISOString();

const fills = await info({ type: "userFills", user: USER });
const open = await info({ type: "frontendOpenOrders", user: USER });
const state = await info({ type: "clearinghouseState", user: USER });
const status = await info({ type: "orderStatus", user: USER, oid: OID });

// The explorer backend's own record of the tx (block number), from the account's tx list.
const ex = await (await fetch("https://rpc.hyperliquid-testnet.xyz/explorer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "userDetails", user: USER }) })).json();
const exTx = ex.txs?.find((t) => t.hash === TX) ?? null;
const entry = fills.filter((f) => f.hash === TX || f.oid === OID);
if (!entry.length) throw new Error("entry fill not found in userFills");
const sz = entry.reduce((n, f) => n + +f.sz, 0);
const px = entry.reduce((n, f) => n + +f.px * +f.sz, 0) / sz;
const tpsl = open.filter((o) => o.coin === "ETH" && o.reduceOnly);
const tp = tpsl.find((o) => /take profit/i.test(o.orderType));
const sl = tpsl.find((o) => /stop/i.test(o.orderType));
const pos = state.assetPositions.find((p) => p.position.coin === "ETH")?.position ?? null;

const [executions, track, wallet, health, signals] = await Promise.all(
  ["/api/executions", "/api/track-record", "/api/wallet", "/api/health", "/api/signals"].map(api),
);
const exe = executions.executions.find((e) => e.oid === String(OID));
const card = signals.signals.find((s) => s.signalId === exe?.signalId) ?? null;
const call = card?.signal ?? null;
const trust = wallet.wallet.trust;

const proof = {
  readAtISO: new Date().toISOString(),
  sources: { hyperliquid: HL, backend: BACKEND, explorerApi: "https://rpc.hyperliquid-testnet.xyz/explorer (userDetails)", explorer: `https://app.hyperliquid-testnet.xyz/explorer/tx/${TX}`, explorerAccount: `https://app.hyperliquid-testnet.xyz/explorer/address/${USER}` },
  network: "Hyperliquid testnet",
  order: {
    tx: TX,
    oid: OID,
    account: USER,
    agent: health.integrations.hyperliquid.agentAddress,
    coin: "ETH",
    side: entry[0].side === "B" ? "LONG" : "SHORT",
    filledSz: +sz.toFixed(6),
    avgPx: +px.toFixed(2),
    fillTimeISO: iso(Math.min(...entry.map((f) => f.time))),
    fee: entry.reduce((n, f) => n + +f.fee, 0),
    block: exTx?.block ?? null,
    explorerTimeISO: exTx ? iso(exTx.time) : null,
    grouping: exTx?.action?.grouping ?? null,
    orderStatus: status.status === "order" ? status.order.status : status.status,
    leverage: pos ? pos.leverage : null,
    takeProfit: tp ? { oid: tp.oid, triggerPx: +tp.triggerPx, orderType: tp.orderType, reduceOnly: tp.reduceOnly, sz: +tp.sz } : null,
    stopLoss: sl ? { oid: sl.oid, triggerPx: +sl.triggerPx, orderType: sl.orderType, reduceOnly: sl.reduceOnly, sz: +sl.sz } : null,
  },
  position: pos && {
    szi: +pos.szi, entryPx: +pos.entryPx, positionValue: +pos.positionValue, unrealizedPnl: +pos.unrealizedPnl,
    liquidationPx: pos.liquidationPx ? +pos.liquidationPx : null, leverage: pos.leverage, marginUsed: +pos.marginUsed,
  },
  accountValue: +state.marginSummary.accountValue,
  glint: exe && {
    executionId: exe.executionId,
    timeISO: iso(exe.timestamp),
    serverMarkPx: exe.serverMarkPx,
    notionalUsd: exe.notionalUsd,
    safetySummary: exe.safetySummary,
    checks: exe.safety.checks.map((c) => ({ id: c.id, passed: c.passed, detail: c.detail })),
    telegram: { delivered: exe.telegramDeliveredLive, chat: exe.telegramChatTitle, messageId: exe.telegram.messageId, replyTo: exe.telegram.replyToMessageId, text: exe.telegramReplySent },
    call: call && { text: call.rawText, sender: call.senderHandle, chat: call.chatTitle, timeISO: iso(call.timestamp) },
  },
  // The ETH call's card as the backend hydrates it now (prices move; read at readAtISO).
  card: card && {
    verdictHud: card.secondOpinion?.hudLine, verdict: card.secondOpinion?.verdict,
    factors: card.secondOpinion?.factors?.map((x) => ({ id: x.id, stance: x.stance, short: x.short, detail: x.detail })),
    sizing: card.sizing && { tier: card.sizing.tier, multiplier: card.sizing.multiplier, notionalUsd: card.sizing.notionalUsd, hudLine: card.sizing.hudLine },
    polymarket: card.polymarket && { question: card.polymarket.question, yesPriceCents: card.polymarket.yesPriceCents },
    markPx: card.hyperliquid?.markPx, change24hPct: card.hyperliquid?.change24hPct,
  },
  otherExecutions: executions.executions.filter((e) => e !== exe).map((e) => ({ timeISO: iso(e.timestamp), actionType: e.actionType, status: e.status, text: e.telegramReplySent ?? null })),
  trackRecord: track.senders,
  wallet: {
    trust: trust && {
      status: trust.status,
      chains: trust.chains.map((c) => ({ chain: c.label, status: c.status, blockNumber: c.blockNumber, usd: +c.holdings.reduce((n, h) => n + (h.usdValue || 0), 0).toFixed(2) })),
    },
  },
  health: {
    telegram: health.integrations.telegram.state,
    bot: health.integrations.telegram.botUsername,
    assistant: health.assistant,
    limits: health.limits,
    polymarket: health.integrations.polymarket.mode,
  },
};
writeFileSync(join(ROOT, "data/proof.json"), JSON.stringify(proof, null, 1));
console.log(JSON.stringify({ order: proof.order, position: proof.position, accountValue: proof.accountValue, call: proof.glint?.call }, null, 1));
