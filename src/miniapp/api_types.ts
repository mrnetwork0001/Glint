/**
 * Wire types for the Glint Telegram Mini App API (`/api/miniapp/*`).
 *
 * Shared by the Mini App client (src/miniapp/main.ts) and the server routes
 * (server/index.ts). No secrets, no Node-only imports: safe for the browser.
 *
 * Every request carries `Authorization: tma <Telegram.WebApp.initData>`, which
 * the server validates with server/telegram/init_data.ts.
 */

/** Absolute safety ceilings. User settings can only be stricter than these. */
export interface RiskCeilings {
  maxNotionalUsd: number;
  maxLeverage: number;
  maxSlippageBps: number;
}

export interface RiskLimits {
  /** Max USD notional per order. 1 .. ceiling (500). */
  maxNotionalUsd: number;
  /** Max leverage, integer. 1 .. ceiling (3). */
  maxLeverage: number;
  /** Max slippage in basis points, integer. 1 .. ceiling (35). */
  maxSlippageBps: number;
}

export interface GuardianSettings {
  enabled: boolean;
  /** Alert when price is within this % of the liquidation price. 1 .. 50. */
  liqDistancePct: number;
  /** Alert when unrealized PnL >= +takeProfitUsd. 0 = off. 0 .. 10000. */
  takeProfitUsd: number;
  /** Alert when unrealized PnL <= -stopLossUsd (positive magnitude). 0 = off. 0 .. 10000. */
  stopLossUsd: number;
}

export interface NoiseFilterSettings {
  /** When on, only messages with a ticker AND a clear direction/urgency reach the glasses. */
  enabled: boolean;
}

export interface SizingSettings {
  /**
   * When on, the one-tap entry size follows the caller's graded record: full default size for a
   * proven caller, half or a quarter for a mixed, weak or unproven one. It can only make an entry
   * smaller than the default. A spoken amount always overrides it.
   */
  byRecord: boolean;
}

export interface AlertSettings {
  /**
   * When on, urgent alerts (near liquidation, stop level, a fired price alert) are also sent as a
   * Telegram direct message to the paired owner, so they arrive as a phone notification when Glint
   * is not the open app on the glasses.
   */
  telegramDm: boolean;
}

export interface MiniAppSettings {
  risk: RiskLimits;
  guardian: GuardianSettings;
  noiseFilter: NoiseFilterSettings;
  sizing: SizingSettings;
  alerts: AlertSettings;
}

export type PairingStatus = 'UNPAIRED' | 'PENDING' | 'PAIRED';

export interface MiniAppPairing {
  status: PairingStatus;
  /** `NNN-NNN` code to type on the glasses companion; only while PENDING. */
  code: string | null;
  /** Epoch ms when `code` expires; only while PENDING. */
  codeExpiresAt: number | null;
  /** Epoch ms when the glasses verified the code; only when PAIRED. */
  pairedAt: number | null;
  /** Optional label of the paired device/session, e.g. "Even G2". */
  deviceLabel: string | null;
}

export type ChatKind = 'private' | 'group' | 'supergroup' | 'channel';

export interface MiniAppChat {
  /** Telegram chat id as a string (ids can exceed 2^53 in the future). */
  chatId: string;
  title: string;
  type: ChatKind;
  followed: boolean;
  /** Epoch ms of the last message the bot saw in this chat, or null. */
  lastMessageAt: number | null;
}

/** Honest integration status: true only when the secret/config is actually present. */
export interface MiniAppIntegrations {
  telegramBot: boolean;
  hyperliquidAgent: boolean;
  /** Always "testnet": Glint refuses mainnet trading. */
  hyperliquidNetwork: 'testnet';
}

export interface MiniAppUser {
  id: number;
  firstName: string;
  username: string | null;
}

export type ExecutionStatus = 'FILLED' | 'RESTING' | 'CANCELED' | 'REJECTED' | 'ERROR';

export interface MiniAppExecution {
  executionId: string;
  /** Epoch ms. */
  timestamp: number;
  coin: string;
  side: 'LONG' | 'SHORT' | 'CLOSE';
  notionalUsd: number;
  /** Average fill price, or null if not (yet) filled. */
  fillPx: number | null;
  status: ExecutionStatus;
  /** Hyperliquid order id (`oid`) from the exchange response, or null. */
  hlOrderId: number | null;
  /**
   * Hyperliquid TESTNET explorer link (tx or address page), or null.
   * The client only renders links under https://app.hyperliquid-testnet.xyz/.
   */
  explorerUrl: string | null;
  /** True only if the Telegram reply was actually delivered by the Bot API. */
  telegramReplied: boolean;
  /** Error text when status is REJECTED/ERROR. */
  error: string | null;
}

// ---------- Endpoint shapes ----------

/** GET /api/miniapp/state */
export interface MiniAppStateResponse {
  ok: true;
  user: MiniAppUser;
  pairing: MiniAppPairing;
  chats: MiniAppChat[];
  settings: MiniAppSettings;
  ceilings: RiskCeilings;
  integrations: MiniAppIntegrations;
  /**
   * False when the server operator turned sizing by record off (GLINT_SIZE_BY_RECORD=0): the
   * `settings.sizing.byRecord` toggle then has no effect and the Mini App says so.
   */
  sizingOperatorEnabled: boolean;
  /**
   * False when the server operator turned alert messages off (GLINT_ALERT_TELEGRAM_DM=0): the
   * `settings.alerts.telegramDm` toggle then has no effect and the Mini App says so. Absent on
   * servers from before the field existed.
   */
  alertDmOperatorEnabled?: boolean;
}

/** POST /api/miniapp/settings — body */
export interface SaveSettingsRequest {
  settings: MiniAppSettings;
}

/** POST /api/miniapp/settings — response */
export interface SaveSettingsResponse {
  ok: true;
  /** The settings as stored (after server-side clamping). */
  settings: MiniAppSettings;
  /** Dotted paths of fields the server adjusted, e.g. ["risk.maxLeverage"]. */
  adjusted: string[];
}

/** POST /api/miniapp/follow — body */
export interface FollowChatRequest {
  chatId: string;
  follow: boolean;
}

/** POST /api/miniapp/follow — response */
export interface FollowChatResponse {
  ok: true;
  chats: MiniAppChat[];
}

/** POST /api/miniapp/pair — body is `{}`; response */
export interface StartPairingResponse {
  ok: true;
  pairing: MiniAppPairing;
}

/** GET /api/miniapp/executions?limit=20 — response */
export interface MiniAppExecutionsResponse {
  ok: true;
  executions: MiniAppExecution[];
}

/** Any non-2xx response. */
export interface MiniAppErrorResponse {
  ok: false;
  /** The error code, as in every other API error. */
  error: string;
  message?: string;
  /** Same code, kept for older clients. */
  code?: string;
}

// ---------- Hyperliquid testnet explorer ----------

export const HL_TESTNET_EXPLORER_ORIGIN = 'https://app.hyperliquid-testnet.xyz';

/** Explorer page for a testnet L1 transaction hash (0x + 64 hex). */
export function hlTestnetTxUrl(txHash: string): string | null {
  return /^0x[0-9a-fA-F]{64}$/.test(txHash)
    ? `${HL_TESTNET_EXPLORER_ORIGIN}/explorer/tx/${txHash}`
    : null;
}

/** Explorer page for a testnet account address (0x + 40 hex). */
export function hlTestnetAddressUrl(address: string): string | null {
  return /^0x[0-9a-fA-F]{40}$/.test(address)
    ? `${HL_TESTNET_EXPLORER_ORIGIN}/explorer/address/${address}`
    : null;
}

/** True only for https links on the Hyperliquid testnet app origin. */
export function isHlTestnetExplorerUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === HL_TESTNET_EXPLORER_ORIGIN && parsed.pathname.startsWith('/explorer/');
  } catch {
    return false;
  }
}
