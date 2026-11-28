/**
 * Telegram <-> Glint glasses pairing.
 *
 * Flow:
 *  1. A Telegram user sends /pair to the bot (DM or group).
 *  2. The bot calls `issueCode()` and replies with a code like "482-913".
 *  3. The wearer types the code into the Glint app; the app POSTs it to the
 *     server, which calls `verifyCode()`.
 *  4. On success the code is burned and an active session bound to that
 *     Telegram user + chat is stored (`getActiveSession()`).
 *
 * Codes: 6 random digits from `crypto.randomInt` (CSPRNG), formatted NNN-NNN
 * (the format the safety gate checks), 120 s TTL, single use. Verification
 * attempts are rate-limited per client key to stop brute-forcing the 10^6 space.
 */

import { randomInt } from 'node:crypto';

export const PAIRING_CODE_RE = /^\d{3}-\d{3}$/;

export interface TelegramIdentity {
  userId: number;
  /** Username without "@", or null if the user has none. */
  username: string | null;
  /** First + last name, for display when there is no username. */
  displayName: string;
  chatId: string;
  chatTitle: string;
  chatType: 'private' | 'group' | 'supergroup' | 'channel';
}

export interface IssuedPairingCode {
  code: string;
  /** Unix ms. */
  issuedAt: number;
  expiresAt: number;
  identity: TelegramIdentity;
}

export interface ActivePairingSession {
  code: string;
  identity: TelegramIdentity;
  /** "@username" or display name. */
  telegramHandle: string;
  pairedAt: number;
}

export type VerifyFailureReason = 'invalid_format' | 'unknown' | 'expired' | 'used' | 'rate_limited';

export type VerifyResult =
  | { ok: true; identity: TelegramIdentity; session: ActivePairingSession }
  | { ok: false; reason: VerifyFailureReason; retryAfterMs?: number };

export type IssueResult =
  | { ok: true; issued: IssuedPairingCode }
  | { ok: false; reason: 'rate_limited'; retryAfterMs: number };

export interface PairingManagerOptions {
  /** Code lifetime. Default 120_000 ms. */
  ttlMs?: number;
  /** Failed verify attempts allowed per client key per window. Default 5. */
  maxFailedAttempts?: number;
  /** Rate-limit window. Default 60_000 ms. */
  attemptWindowMs?: number;
  /** Min gap between two /pair requests from the same Telegram user. Default 5_000 ms. */
  issueCooldownMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Injectable RNG returning an integer in [0, max). Defaults to crypto.randomInt. */
  randomInt?: (max: number) => number;
}

interface CodeRecord extends IssuedPairingCode {
  used: boolean;
}

export function formatPairingCode(n: number): string {
  const s = String(n).padStart(6, '0');
  return `${s.slice(0, 3)}-${s.slice(3)}`;
}

/** Accepts "482913", "482-913" or "482 913"; returns "482-913" or null. */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? formatPairingCode(Number(digits)) : null;
}

export function telegramHandleOf(identity: Pick<TelegramIdentity, 'username' | 'displayName'>): string {
  return identity.username ? `@${identity.username}` : identity.displayName || 'unknown';
}

export class PairingManager {
  private readonly ttlMs: number;
  private readonly maxFailedAttempts: number;
  private readonly attemptWindowMs: number;
  private readonly issueCooldownMs: number;
  private readonly now: () => number;
  private readonly rand: (max: number) => number;

  /** Live codes, plus expired/used ones kept for one extra TTL so verify can say "expired"/"used". */
  private readonly codes = new Map<string, CodeRecord>();
  /** Failed verify timestamps per client key (sliding window). */
  private readonly failedAttempts = new Map<string, number[]>();
  private readonly lastIssueByUser = new Map<number, number>();
  private session: ActivePairingSession | null = null;

  constructor(opts: PairingManagerOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 120_000;
    this.maxFailedAttempts = opts.maxFailedAttempts ?? 5;
    this.attemptWindowMs = opts.attemptWindowMs ?? 60_000;
    this.issueCooldownMs = opts.issueCooldownMs ?? 5_000;
    this.now = opts.now ?? Date.now;
    this.rand = opts.randomInt ?? ((max) => randomInt(max));
  }

  /**
   * Issues a fresh code bound to `identity`. Any earlier unused code for the
   * same user is revoked so only one code per user is live at a time.
   */
  issueCode(identity: TelegramIdentity): IssueResult {
    const now = this.now();
    this.prune(now);
    const last = this.lastIssueByUser.get(identity.userId);
    if (last !== undefined && now - last < this.issueCooldownMs) {
      return { ok: false, reason: 'rate_limited', retryAfterMs: this.issueCooldownMs - (now - last) };
    }

    for (const [code, rec] of this.codes) {
      if (rec.identity.userId === identity.userId && !rec.used) this.codes.delete(code);
    }

    let code = '';
    for (let i = 0; i < 20; i++) {
      code = formatPairingCode(this.rand(1_000_000));
      if (!this.codes.has(code)) break;
    }
    const issued: CodeRecord = { code, issuedAt: now, expiresAt: now + this.ttlMs, identity, used: false };
    this.codes.set(code, issued);
    this.lastIssueByUser.set(identity.userId, now);
    const { used: _used, ...pub } = issued;
    return { ok: true, issued: pub };
  }

  /**
   * Verifies a code typed on the glasses. `clientKey` identifies the caller for
   * rate limiting (e.g. request IP); defaults to a single global bucket.
   */
  verifyCode(input: unknown, clientKey = 'global'): VerifyResult {
    const now = this.now();
    this.prune(now);

    const attempts = (this.failedAttempts.get(clientKey) ?? []).filter((t) => now - t < this.attemptWindowMs);
    if (attempts.length > 0) this.failedAttempts.set(clientKey, attempts);
    else this.failedAttempts.delete(clientKey);
    if (attempts.length >= this.maxFailedAttempts) {
      return { ok: false, reason: 'rate_limited', retryAfterMs: this.attemptWindowMs - (now - attempts[0]) };
    }

    const fail = (reason: VerifyFailureReason): VerifyResult => {
      attempts.push(now);
      this.failedAttempts.set(clientKey, attempts);
      return { ok: false, reason };
    };

    const code = normalizePairingCode(input);
    if (!code) return fail('invalid_format');
    const rec = this.codes.get(code);
    if (!rec) return fail('unknown');
    if (rec.used) return fail('used');
    if (now >= rec.expiresAt) return fail('expired');

    rec.used = true;
    this.failedAttempts.delete(clientKey);
    this.session = {
      code,
      identity: rec.identity,
      telegramHandle: telegramHandleOf(rec.identity),
      pairedAt: now,
    };
    return { ok: true, identity: rec.identity, session: this.session };
  }

  getActiveSession(): ActivePairingSession | null {
    return this.session;
  }

  /** Drops the active session (e.g. /unpair or user logout). */
  clearSession(): void {
    this.session = null;
  }

  /** Number of codes that are still verifiable (for health/debug). */
  pendingCodeCount(): number {
    const now = this.now();
    return [...this.codes.values()].filter((r) => !r.used && now < r.expiresAt).length;
  }

  /**
   * Forgets codes well past expiry. Records are kept for one extra TTL after
   * expiry/use so verify can report "expired"/"used" rather than "unknown".
   */
  private prune(now: number): void {
    for (const [code, rec] of this.codes) {
      if (now >= rec.expiresAt + this.ttlMs) this.codes.delete(code);
    }
    for (const [user, at] of this.lastIssueByUser) {
      if (now - at >= this.issueCooldownMs) this.lastIssueByUser.delete(user);
    }
    // One entry per client that ever failed would grow without bound: drop the ones whose last
    // failure is outside the rate-limit window.
    for (const [client, times] of this.failedAttempts) {
      if (times.length === 0 || now - times[times.length - 1] >= this.attemptWindowMs) this.failedAttempts.delete(client);
    }
  }

  /** Clients with failed attempts still inside the rate-limit window (for tests and health). */
  trackedClientCount(): number {
    return this.failedAttempts.size;
  }
}
