/**
 * Pure helpers for non-custodial TON payments ("settle invoice" flow).
 *
 * Glint never holds keys or moves funds: it only builds a standard transfer
 * deep link with the recipient, amount and comment pre-filled. The wearer's own
 * wallet (Tonkeeper, Telegram Wallet, MyTonWallet, ...) opens it and the user
 * signs there.
 *
 * Link formats (TON deeplink standard + Tonkeeper jetton extension):
 *   native TON : ton://transfer/<address>?amount=<nanotons>&text=<urlencoded>
 *   USDT jetton: ton://transfer/<address>?jetton=<USDT master>&amount=<units, 6 dp>&text=<urlencoded>
 *   https      : https://app.tonkeeper.com/transfer/<address>?<same query>
 *
 * Browser- and Node-safe: no Buffer, no network.
 */

export type TonAsset = 'TON' | 'USDT';

/** Tether USD₮ jetton master on TON mainnet (6 decimals). */
export const USDT_JETTON_MASTER_MAINNET = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';

export const ASSET_DECIMALS: Record<TonAsset, number> = { TON: 9, USDT: 6 };

/** Max comment length we put in a link (wallets accept more; HUD/QR stay readable). */
export const MAX_COMMENT_CHARS = 120;

/* ------------------------------------------------------------------------ */
/* Address validation                                                       */
/* ------------------------------------------------------------------------ */

export interface TonAddressInfo {
  valid: true;
  format: 'friendly' | 'raw';
  workchain: number;
  /** 64-char lower-case hex account id. */
  hashHex: string;
  /** Only meaningful for friendly addresses. */
  bounceable: boolean;
  testOnly: boolean;
  /** URL-safe user-friendly form, suitable for a deep link path segment. */
  friendlyUrlSafe: string;
}

export interface TonAddressError {
  valid: false;
  reason: string;
}

export type TonAddressResult = TonAddressInfo | TonAddressError;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64ToBytes(input: string): Uint8Array | null {
  const std = input.replace(/-/g, '+').replace(/_/g, '/');
  if (std.length % 4 !== 0) return null;
  const clean = std.replace(/=+$/, '');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B64_ALPHABET.indexOf(ch);
    if (v < 0) return null;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64_ALPHABET[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[n & 63] : '=';
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_');
}

/** CRC16-XMODEM (poly 0x1021, init 0), as used by TON user-friendly addresses. */
export function crc16Xmodem(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Encodes a workchain + account hash into the 48-char URL-safe friendly form. */
export function encodeFriendlyAddress(
  workchain: number,
  hashHex: string,
  opts: { bounceable?: boolean; testOnly?: boolean } = {},
): string {
  if (!/^[0-9a-fA-F]{64}$/.test(hashHex)) throw new Error('hashHex must be 64 hex chars');
  if (workchain !== 0 && workchain !== -1) throw new Error('workchain must be 0 or -1');
  const bytes = new Uint8Array(36);
  let tag = opts.bounceable === false ? 0x51 : 0x11;
  if (opts.testOnly) tag |= 0x80;
  bytes[0] = tag;
  bytes[1] = workchain & 0xff;
  bytes.set(hexToBytes(hashHex), 2);
  const crc = crc16Xmodem(bytes.subarray(0, 34));
  bytes[34] = (crc >> 8) & 0xff;
  bytes[35] = crc & 0xff;
  return bytesToBase64Url(bytes);
}

/**
 * Validates a TON address. Accepts:
 *  - user-friendly: 48 chars base64 or base64url, 36 bytes, valid tag + CRC16
 *  - raw: "<workchain>:<64 hex>" with workchain 0 or -1
 * Raw addresses are converted to a bounceable friendly form for links.
 */
export function validateTonAddress(input: string): TonAddressResult {
  const addr = typeof input === 'string' ? input.trim() : '';
  if (!addr) return { valid: false, reason: 'empty address' };

  const raw = addr.match(/^(-?\d+):([0-9a-fA-F]{64})$/);
  if (raw) {
    const workchain = Number(raw[1]);
    if (workchain !== 0 && workchain !== -1) {
      return { valid: false, reason: `unsupported workchain ${workchain}` };
    }
    const hashHex = raw[2].toLowerCase();
    return {
      valid: true,
      format: 'raw',
      workchain,
      hashHex,
      bounceable: true,
      testOnly: false,
      friendlyUrlSafe: encodeFriendlyAddress(workchain, hashHex),
    };
  }

  if (addr.length !== 48) return { valid: false, reason: `expected 48 chars, got ${addr.length}` };
  if (!/^[A-Za-z0-9+/_-]{48}$/.test(addr)) return { valid: false, reason: 'invalid base64 characters' };
  const bytes = base64ToBytes(addr);
  if (!bytes || bytes.length !== 36) return { valid: false, reason: 'does not decode to 36 bytes' };

  const tag = bytes[0];
  const testOnly = (tag & 0x80) !== 0;
  const baseTag = tag & 0x7f;
  if (baseTag !== 0x11 && baseTag !== 0x51) {
    return { valid: false, reason: `unknown address tag 0x${tag.toString(16)}` };
  }
  const workchain = bytes[1] === 0xff ? -1 : bytes[1];
  if (workchain !== 0 && workchain !== -1) {
    return { valid: false, reason: `unsupported workchain ${workchain}` };
  }
  const expected = crc16Xmodem(bytes.subarray(0, 34));
  const actual = (bytes[34] << 8) | bytes[35];
  if (expected !== actual) return { valid: false, reason: 'checksum mismatch' };

  return {
    valid: true,
    format: 'friendly',
    workchain,
    hashHex: toHex(bytes.subarray(2, 34)),
    bounceable: baseTag === 0x11,
    testOnly,
    friendlyUrlSafe: addr.replace(/\+/g, '-').replace(/\//g, '_'),
  };
}

/* ------------------------------------------------------------------------ */
/* Amounts                                                                  */
/* ------------------------------------------------------------------------ */

/**
 * Converts a human decimal amount to integer base units without floating-point
 * error: amountToUnits("180.5", 6) === 180500000n. Throws on invalid input,
 * non-positive values or more fractional digits than `decimals`.
 */
export function amountToUnits(amount: string | number, decimals: number): bigint {
  const str = typeof amount === 'number' ? numberToPlainString(amount) : amount.trim().replace(/,/g, '');
  const m = str.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) throw new Error(`invalid amount "${amount}"`);
  const whole = m[1];
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > decimals) throw new Error(`amount "${amount}" has more than ${decimals} decimals`);
  const units = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac || '0').padEnd(decimals, '0'));
  if (units <= 0n) throw new Error('amount must be positive');
  return units;
}

function numberToPlainString(n: number): string {
  if (!Number.isFinite(n)) throw new Error('amount must be finite');
  // toFixed(9) avoids exponent notation for small values; trailing zeros are trimmed later.
  return n.toFixed(9);
}

/* ------------------------------------------------------------------------ */
/* Link builder                                                             */
/* ------------------------------------------------------------------------ */

export interface TonTransferParams {
  /** Recipient wallet address (friendly or raw). */
  address: string;
  /** Human amount, e.g. 180 or "180.5". */
  amount: string | number;
  asset: TonAsset;
  /** Optional comment shown in the wallet; truncated to MAX_COMMENT_CHARS. */
  comment?: string;
}

export interface TonTransferLinks {
  ok: true;
  asset: TonAsset;
  /** Base units as a decimal string (nanotons for TON, 1e-6 for USDT). */
  amountUnits: string;
  address: string;
  /** ton://transfer/... deep link (opens any installed TON wallet). */
  tonUri: string;
  /** https://app.tonkeeper.com/transfer/... universal link. */
  tonkeeperUrl: string;
  /** Human summary for the HUD, e.g. "Pay 180 USDT to UQAb...xyz". */
  hudLine: string;
  warnings: string[];
}

export interface TonTransferError {
  ok: false;
  error: string;
}

function shortAddress(a: string): string {
  return `${a.slice(0, 4)}...${a.slice(-4)}`;
}

/** Builds ton:// and Tonkeeper https links for a native TON or USDT transfer. */
export function buildTonTransferLinks(params: TonTransferParams): TonTransferLinks | TonTransferError {
  const addr = validateTonAddress(params.address);
  if (!addr.valid) return { ok: false, error: `invalid TON address: ${addr.reason}` };
  if (params.asset !== 'TON' && params.asset !== 'USDT') {
    return { ok: false, error: `unsupported asset ${String(params.asset)}` };
  }

  let units: bigint;
  try {
    units = amountToUnits(params.amount, ASSET_DECIMALS[params.asset]);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }

  const warnings: string[] = [];
  if (addr.testOnly) warnings.push('recipient address is flagged testnet-only');
  if (params.asset === 'USDT' && addr.testOnly) {
    return { ok: false, error: 'USDT jetton link targets mainnet; recipient address is testnet-only' };
  }

  const query: string[] = [];
  if (params.asset === 'USDT') query.push(`jetton=${USDT_JETTON_MASTER_MAINNET}`);
  query.push(`amount=${units.toString()}`);
  const comment = (params.comment ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_COMMENT_CHARS);
  if (comment) query.push(`text=${encodeURIComponent(comment)}`);

  const path = `${addr.friendlyUrlSafe}?${query.join('&')}`;
  const humanAmount = formatUnits(units, ASSET_DECIMALS[params.asset]);
  return {
    ok: true,
    asset: params.asset,
    amountUnits: units.toString(),
    address: addr.friendlyUrlSafe,
    tonUri: `ton://transfer/${path}`,
    tonkeeperUrl: `https://app.tonkeeper.com/transfer/${path}`,
    hudLine: `Pay ${humanAmount} ${params.asset} to ${shortAddress(addr.friendlyUrlSafe)}`,
    warnings,
  };
}

/** Formats base units back to a trimmed decimal string: (180500000n, 6) -> "180.5". */
export function formatUnits(units: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/* ------------------------------------------------------------------------ */
/* Invoice detection                                                        */
/* ------------------------------------------------------------------------ */

export interface InvoiceRequest {
  amount: number;
  /** Original amount text without thousands separators, e.g. "180" or "12.5". */
  amountText: string;
  asset: TonAsset;
  /** The matched phrase, e.g. "settle 180 USDT". */
  matched: string;
}

export const PAY_VERBS = '(?:settle|send|pay|transfer|tip|invoice|owe|request|requesting|wire|reimburse|split)';
export const AMOUNT = '\\$?(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';
const ASSET = '(usdt|usd₮|usdt0|ton|toncoin|grams?)';

/** "settle 180 USDT", "send me 50 TON", "pay the 180 usdt tranche", "invoice: 25 USDT". */
const VERB_FIRST_RE = new RegExp(
  `\\b${PAY_VERBS}\\b[^\\d\\n.?!]{0,30}?${AMOUNT}\\s?${ASSET}(?![a-z0-9])`,
  'i',
);
/** "180 USDT invoice", "50 TON owed", "25 usdt due". */
const AMOUNT_FIRST_RE = new RegExp(
  `${AMOUNT}\\s?${ASSET}(?![a-z0-9])[^\\n.?!]{0,20}?\\b(?:invoice|owed|due|payable|to settle|outstanding)\\b`,
  'i',
);

function normalizeAsset(raw: string): TonAsset {
  return /^usd/i.test(raw) ? 'USDT' : 'TON';
}

/**
 * Detects a payment/invoice request in free text. Returns null if the message
 * does not clearly ask for a payment (an amount + asset alone is not enough,
 * e.g. "TON volume hit 50 TON/s" is not an invoice).
 * "Gram" is treated as the TON native coin (its original name).
 */
export function detectInvoiceRequest(text: string): InvoiceRequest | null {
  if (typeof text !== 'string' || !text) return null;
  const m = text.match(VERB_FIRST_RE) ?? text.match(AMOUNT_FIRST_RE);
  if (!m) return null;
  const amountText = m[1].replace(/,/g, '');
  const amount = Number(amountText);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return { amount, amountText, asset: normalizeAsset(m[2]), matched: m[0].trim() };
}
