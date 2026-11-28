/**
 * Read-only data the assistant may look at. The server (server/app.ts) implements this port from
 * its own stores; the assistant never gets a way to place, change or cancel anything. Trades only
 * ever go through /api/execute and the safety gate.
 */
import type { GlintCoin, SenderTrackRecord } from '../../src/types/glint.ts';
import type { PriceAlert, WalletView } from '../../src/types/glint_plus.ts';

export interface AssistantSignalRow {
  signalId: string;
  sender: string;
  chatTitle: string;
  /** Distilled message text (untrusted: written by a third party in Telegram). */
  text: string;
  coin: GlintCoin;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  ageMinutes: number;
  demo: boolean;
  /** e.g. "@MacroDesk 7/10 green 30d", or null when there is no record. */
  callerRecord: string | null;
  /** SecondOpinion.hudLine, or null. */
  secondOpinion: string | null;
  markPx: number | null;
  change24hPct: number | null;
}

export interface AssistantMarketRow {
  coin: GlintCoin;
  markPx: number;
  change24hPct: number;
  /** Hourly funding in basis points (positive = longs pay shorts). */
  fundingRateBp: number;
  network: 'HYPERLIQUID_TESTNET';
}

export interface AssistantOddsRow {
  question: string;
  yesPriceCents: number;
  delta1hCents: number | null;
  url: string | null;
}

export interface AssistantExecutionRow {
  at: number;
  coin: string;
  side: string;
  notionalUsd: number;
  status: string;
  fillPx: number | null;
}

export interface AssistantChatMessage {
  sender: string;
  /** Untrusted third-party text. */
  text: string;
  at: number;
}

/** Counts over every card on the glasses (live = from Telegram, demo = sample cards). */
export interface AssistantSignalCounts {
  total: number;
  live: number;
  demo: number;
}

export interface AssistantDigest {
  totalCount: number;
  chats: Array<{ chatTitle: string; count: number; hudLine: string }>;
}

export interface AssistantDataPort {
  getWallet(): Promise<WalletView>;
  getSignals(limit: number): Promise<AssistantSignalRow[]>;
  /** Counts over all cards, not only the rows getSignals returns. Read by the get_signals tool. */
  getSignalCounts(): Promise<AssistantSignalCounts>;
  getSenderRecord(handle: string): Promise<SenderTrackRecord | null>;
  getMarket(coin: GlintCoin): Promise<AssistantMarketRow | null>;
  getPolymarket(query: string): Promise<AssistantOddsRow | null>;
  getDigest(): Promise<AssistantDigest>;
  getPriceAlerts(): Promise<PriceAlert[]>;
  getExecutions(limit: number): Promise<AssistantExecutionRow[]>;
  /** Most recent messages of one chat, oldest first. */
  getChatMessages(chatId: string, limit: number): Promise<AssistantChatMessage[]>;
}
