/**
 * Telegram Mini App `initData` validation (server side only).
 *
 * Implements Telegram's official algorithm from
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 *
 *   data_check_string = every received field except `hash`, as `key=value`
 *                       (URL-decoded), sorted alphabetically by key, joined by "\n"
 *   secret_key        = HMAC_SHA256(key = "WebAppData", data = bot_token)
 *   expected_hash     = hex(HMAC_SHA256(key = secret_key, data = data_check_string))
 *
 * The received `hash` is compared to `expected_hash` in constant time, and
 * `auth_date` must be no older than `maxAgeSec`.
 *
 * Note: newer Telegram clients also send a `signature` field (Ed25519, for
 * third-party validation). Per the spec it is NOT excluded from the
 * data-check-string — only `hash` is — so it is kept as a normal field here.
 *
 * The bot token never leaves the server: callers pass it in from process.env.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Telegram `WebAppUser` as delivered inside initData (`user` field, JSON). */
export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  is_bot?: boolean;
  allows_write_to_pm?: boolean;
  photo_url?: string;
}

/** The validated, parsed contents of an initData string. */
export interface TelegramInitData {
  /** The Telegram user who opened the Mini App. */
  user: TelegramWebAppUser;
  /** Unix seconds at which Telegram signed the data. */
  authDate: number;
  queryId?: string;
  chatType?: string;
  chatInstance?: string;
  startParam?: string;
  /** Every field (URL-decoded) exactly as received, including `hash`. */
  fields: Readonly<Record<string, string>>;
}

export type InitDataFailureReason =
  | 'BOT_TOKEN_MISSING'
  | 'INIT_DATA_MISSING'
  | 'MALFORMED'
  | 'HASH_MISSING'
  | 'HASH_MISMATCH'
  | 'AUTH_DATE_MISSING'
  | 'EXPIRED'
  | 'AUTH_DATE_IN_FUTURE'
  | 'USER_MISSING';

export type InitDataValidationResult =
  | { ok: true; data: TelegramInitData }
  | { ok: false; reason: InitDataFailureReason; message: string };

/** Clock skew tolerated for an `auth_date` slightly in the future (seconds). */
export const AUTH_DATE_FUTURE_SKEW_SEC = 60;

/** Default max age of initData, matching the spec's suggested 1 hour. */
export const DEFAULT_INIT_DATA_MAX_AGE_SEC = 3600;

const HEX_SHA256 = /^[0-9a-f]{64}$/;

function fail(reason: InitDataFailureReason, message: string): InitDataValidationResult {
  return { ok: false, reason, message };
}

/**
 * Parses an initData query string into a key -> decoded value map.
 * Returns null when a key is repeated (ambiguous input is rejected).
 */
export function parseInitDataFields(initData: string): Record<string, string> | null {
  const params = new URLSearchParams(initData);
  const out: Record<string, string> = {};
  for (const [key, value] of params) {
    if (Object.prototype.hasOwnProperty.call(out, key)) return null;
    out[key] = value;
  }
  return out;
}

/** Builds the data-check-string: all fields except `hash`, sorted, `k=v` joined by "\n". */
export function buildDataCheckString(fields: Readonly<Record<string, string>>): string {
  return Object.keys(fields)
    .filter((key) => key !== 'hash')
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
}

/** secret_key = HMAC_SHA256(key = "WebAppData", data = bot_token). */
export function deriveWebAppSecretKey(botToken: string): Buffer {
  return crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
}

/** hex(HMAC_SHA256(key = secret_key, data = data_check_string)). */
export function computeInitDataHash(dataCheckString: string, botToken: string): string {
  return crypto
    .createHmac('sha256', deriveWebAppSecretKey(botToken))
    .update(dataCheckString)
    .digest('hex');
}

/** Constant-time comparison of two lowercase hex SHA-256 digests. */
function hashesEqual(receivedHex: string, expectedHex: string): boolean {
  if (!HEX_SHA256.test(receivedHex) || !HEX_SHA256.test(expectedHex)) return false;
  const a = Buffer.from(receivedHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseUser(raw: string | undefined): TelegramWebAppUser | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const user = parsed as Partial<TelegramWebAppUser>;
    if (typeof user.id !== 'number' || !Number.isSafeInteger(user.id)) return null;
    if (typeof user.first_name !== 'string') return null;
    return user as TelegramWebAppUser;
  } catch {
    return null;
  }
}

/**
 * Validates a Telegram Mini App initData string.
 *
 * @param initData   Raw `Telegram.WebApp.initData` (URL-encoded query string).
 * @param botToken   The bot token from BotFather (server-side secret).
 * @param maxAgeSec  Reject data whose `auth_date` is older than this (default 3600).
 * @param nowSec     Current unix time in seconds (injectable for tests).
 */
export function validateInitData(
  initData: string,
  botToken: string,
  maxAgeSec: number = DEFAULT_INIT_DATA_MAX_AGE_SEC,
  nowSec: number = Math.floor(Date.now() / 1000),
): InitDataValidationResult {
  if (!botToken) {
    return fail('BOT_TOKEN_MISSING', 'TELEGRAM_BOT_TOKEN is not configured on the server.');
  }
  if (typeof initData !== 'string' || initData.trim() === '') {
    return fail('INIT_DATA_MISSING', 'No Telegram initData was provided.');
  }

  const fields = parseInitDataFields(initData);
  if (!fields) return fail('MALFORMED', 'initData contains duplicate keys.');

  const receivedHash = fields.hash;
  if (!receivedHash) return fail('HASH_MISSING', 'initData has no hash field.');

  const expectedHash = computeInitDataHash(buildDataCheckString(fields), botToken);
  if (!hashesEqual(receivedHash.toLowerCase(), expectedHash)) {
    return fail('HASH_MISMATCH', 'initData signature does not match this bot.');
  }

  // Only trust field contents after the signature has been verified.
  const authDateRaw = fields.auth_date;
  if (!authDateRaw || !/^\d+$/.test(authDateRaw)) {
    return fail('AUTH_DATE_MISSING', 'initData has no valid auth_date.');
  }
  const authDate = Number(authDateRaw);
  if (authDate > nowSec + AUTH_DATE_FUTURE_SKEW_SEC) {
    return fail('AUTH_DATE_IN_FUTURE', 'initData auth_date is in the future.');
  }
  if (nowSec - authDate > maxAgeSec) {
    return fail('EXPIRED', `initData is older than ${maxAgeSec}s; reopen the Mini App.`);
  }

  const user = parseUser(fields.user);
  if (!user) return fail('USER_MISSING', 'initData has no valid user.');

  return {
    ok: true,
    data: {
      user,
      authDate,
      queryId: fields.query_id,
      chatType: fields.chat_type,
      chatInstance: fields.chat_instance,
      startParam: fields.start_param,
      fields: Object.freeze({ ...fields }),
    },
  };
}

/**
 * Extracts initData from an `Authorization: tma <initData>` header value.
 * Returns null when the header is absent or uses another scheme.
 */
export function extractTmaAuthorization(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^tma\s+(.+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/** Parses a comma-separated list of Telegram user ids (e.g. from an env var). */
export function parseAllowedUserIds(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^\d+$/.test(part))
    .map(Number)
    .filter(Number.isSafeInteger);
}

export interface RequireTelegramInitDataOptions {
  /** Max initData age in seconds (default 3600). */
  maxAgeSec?: number;
  /**
   * If non-empty, only these Telegram user ids may use the API (403 otherwise).
   * Strongly recommended: anyone can open a bot's Mini App.
   */
  allowedUserIds?: readonly number[];
  /**
   * When true and `allowedUserIds` is empty, every user is refused (403 USER_NOT_ALLOWED) and the
   * error tells the caller their own user id so the operator can add it. Default false.
   */
  denyWhenEmpty?: boolean;
}

/** Error body returned by the middleware. */
export interface TelegramAuthErrorBody {
  ok: false;
  /** The code, as in every other API error. */
  error: InitDataFailureReason | 'USER_NOT_ALLOWED';
  message: string;
  /** Same as `error`, kept for older Mini App clients. */
  code: InitDataFailureReason | 'USER_NOT_ALLOWED';
}

function authError(code: TelegramAuthErrorBody['code'], message: string): TelegramAuthErrorBody {
  return { ok: false, error: code, message, code };
}

const STATUS_BY_REASON: Record<InitDataFailureReason, number> = {
  BOT_TOKEN_MISSING: 503,
  INIT_DATA_MISSING: 401,
  MALFORMED: 401,
  HASH_MISSING: 401,
  HASH_MISMATCH: 401,
  AUTH_DATE_MISSING: 401,
  EXPIRED: 401,
  AUTH_DATE_IN_FUTURE: 401,
  USER_MISSING: 401,
};

/**
 * Express middleware factory. Validates `Authorization: tma <initData>` and, on
 * success, stores the parsed data in `res.locals.telegram` (see
 * {@link getTelegramInitData}). On failure responds with JSON
 * `{ ok: false, error: CODE, message, code: CODE }` and status 401 / 403 / 503.
 *
 * @param botToken The bot token, or a getter so it is read lazily from env.
 */
export function requireTelegramInitData(
  botToken: string | undefined | (() => string | undefined),
  options: RequireTelegramInitDataOptions = {},
): RequestHandler {
  const maxAgeSec = options.maxAgeSec ?? DEFAULT_INIT_DATA_MAX_AGE_SEC;
  const allowed = options.allowedUserIds ?? [];

  return (req: Request, res: Response, next: NextFunction): void => {
    const token = (typeof botToken === 'function' ? botToken() : botToken) ?? '';
    const initData = extractTmaAuthorization(req.get('authorization')) ?? '';
    const result = validateInitData(initData, token, maxAgeSec);

    if (!result.ok) {
      const body = authError(result.reason, result.message);
      res.status(STATUS_BY_REASON[result.reason]).json(body);
      return;
    }
    if (allowed.length === 0 && options.denyWhenEmpty) {
      const body = authError(
        'USER_NOT_ALLOWED',
        `No owner is configured on this Glint server. If this is your server, set GLINT_TELEGRAM_OWNER_IDS=${result.data.user.id} in its .env and restart it.`,
      );
      res.status(403).json(body);
      return;
    }
    if (allowed.length > 0 && !allowed.includes(result.data.user.id)) {
      const body = authError('USER_NOT_ALLOWED', 'This Telegram account is not allowed to configure this Glint server.');
      res.status(403).json(body);
      return;
    }

    res.locals.telegram = result.data;
    next();
  };
}

/** Reads the initData stored by {@link requireTelegramInitData}. Throws if absent. */
export function getTelegramInitData(res: Response): TelegramInitData {
  const data = res.locals.telegram as TelegramInitData | undefined;
  if (!data) throw new Error('requireTelegramInitData middleware did not run for this route.');
  return data;
}
