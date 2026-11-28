import { describe, expect, it, vi } from 'vitest';
import {
  RECORD_REPLY_COOLDOWN_MS,
  TelegramBot,
  backoffDelayMs,
  normalizeMessage,
  parseCommand,
  type ChatRecordProvider,
  type FetchLike,
  type IncomingTelegramMessage,
  type TgUpdate,
} from '../server/telegram/bot.ts';
import { formatTrackRecordLabel, type ChatRecords, type SenderSummary } from '../src/domain/track_record.ts';
import { PairingManager, normalizePairingCode, type TelegramIdentity } from '../server/telegram/pairing.ts';
import { parseSignal, truncateAtWord } from '../src/domain/signal_parser.ts';
import { appendDigest, scoreMessage, summarizeDigest } from '../src/domain/noise_filter.ts';
import {
  USDT_JETTON_MASTER_MAINNET,
  amountToUnits,
  buildTonTransferLinks,
  detectInvoiceRequest,
  encodeFriendlyAddress,
  validateTonAddress,
} from '../src/domain/ton_links.ts';

const TOKEN = '123456789:AAFakeTokenForUnitTests_abcdefghijkl';
const GROUP = { id: -1002198471020, type: 'supergroup' as const, title: 'Alpha Desk' };
const USER = { id: 42, is_bot: false, first_name: 'Mac', username: 'MacroDesk' };

/* ------------------------------------------------------------------------ */
/* Fake Telegram API                                                        */
/* ------------------------------------------------------------------------ */

interface Call {
  method: string;
  params: Record<string, unknown>;
}

type Responder = (call: Call) => unknown | Promise<unknown>;

/** Builds a fetch mock that routes by Bot API method and records every call. */
function fakeTelegram(responders: Record<string, Responder | Responder[]>) {
  const calls: Call[] = [];
  const counters: Record<string, number> = {};
  const fetchImpl: FetchLike = async (url, init) => {
    expect(url.startsWith(`https://api.telegram.org/bot${TOKEN}/`)).toBe(true);
    const method = url.split('/').pop()!;
    const params = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const call = { method, params };
    calls.push(call);
    const r = responders[method];
    if (!r) return jsonResponse({ ok: false, error_code: 404, description: `no responder for ${method}` }, 404);
    const idx = counters[method] ?? 0;
    counters[method] = idx + 1;
    const fn = Array.isArray(r) ? r[Math.min(idx, r.length - 1)] : r;
    const out = await fn(call);
    if (out instanceof Response) return out;
    if (out instanceof Error) throw out;
    return jsonResponse(out);
  };
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const ok = (result: unknown) => ({ ok: true, result });
const getMeOk = () => ok({ id: 999, is_bot: true, first_name: 'Glint', username: 'GlintHudBot', can_read_all_group_messages: true });

function textUpdate(updateId: number, text: string, extra: Partial<{ messageId: number; chat: typeof GROUP; from: typeof USER }> = {}): TgUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: extra.messageId ?? updateId * 10,
      from: extra.from ?? USER,
      chat: extra.chat ?? GROUP,
      date: 1_764_000_000,
      text,
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Bot                                                                      */
/* ------------------------------------------------------------------------ */

describe('TelegramBot long polling', () => {
  it('advances offset, emits followed-chat messages and stops cleanly', async () => {
    const received: IncomingTelegramMessage[] = [];
    let bot!: TelegramBot;
    const { fetchImpl, calls } = fakeTelegram({
      getMe: getMeOk,
      getUpdates: [
        () => ok([textUpdate(100, 'ETH reclaiming 3,460 - adding 2x long'), textUpdate(101, 'gm frens')]),
        () => ok([textUpdate(105, 'SOL short here')]),
        async () => {
          void bot.stop();
          return ok([]);
        },
      ],
    });
    bot = new TelegramBot({
      token: TOKEN,
      fetchImpl,
      initialFollowedChatIds: [String(GROUP.id)],
      onMessage: (m) => {
        received.push(m);
      },
    });
    bot.start();
    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'getUpdates').length).toBeGreaterThanOrEqual(3));
    await bot.whenStopped();

    const offsets = calls.filter((c) => c.method === 'getUpdates').map((c) => c.params.offset);
    expect(offsets.slice(0, 3)).toEqual([0, 102, 106]);
    expect(calls.find((c) => c.method === 'getUpdates')?.params.timeout).toBe(25);
    expect(received.map((m) => m.text)).toEqual(['ETH reclaiming 3,460 - adding 2x long', 'gm frens', 'SOL short here']);
    expect(received[0]).toMatchObject({
      chatId: '-1002198471020',
      chatTitle: 'Alpha Desk',
      messageId: 1000,
      fromUsername: 'MacroDesk',
      senderHandle: '@MacroDesk',
      date: 1_764_000_000,
    });
    const status = bot.getStatus();
    expect(status.running).toBe(false);
    expect(status.state).toBe('stopped');
    expect(status.offset).toBe(106);
    expect(status.bot?.username).toBe('GlintHudBot');
  });

  it('ignores messages from chats that are not followed', async () => {
    const onMessage = vi.fn();
    const bot = new TelegramBot({ token: TOKEN, fetchImpl: fakeTelegram({}).fetchImpl, onMessage });
    await bot.handleUpdate(textUpdate(1, 'ETH long now'));
    expect(onMessage).not.toHaveBeenCalled();
    bot.follow(GROUP.id);
    await bot.handleUpdate(textUpdate(2, 'ETH long now'));
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  it('backs off exponentially on errors, honours retry_after and keeps going', async () => {
    const sleeps: number[] = [];
    let bot!: TelegramBot;
    const errors: string[] = [];
    const { fetchImpl, calls } = fakeTelegram({
      getMe: getMeOk,
      getUpdates: [
        () => new Error('ECONNRESET'),
        () => jsonResponse({ ok: false, error_code: 502, description: 'Bad Gateway' }, 502),
        () => jsonResponse({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } }, 429),
        () => ok([textUpdate(9, 'BTC breaking out')]),
        async () => {
          void bot.stop();
          return ok([]);
        },
      ],
    });
    bot = new TelegramBot({
      token: TOKEN,
      fetchImpl,
      baseBackoffMs: 1000,
      maxBackoffMs: 30_000,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      onError: (e) => errors.push(e.message),
    });
    bot.start();
    await bot.whenStopped();
    expect(sleeps).toEqual([1000, 2000, 7000]);
    expect(errors).toHaveLength(3);
    expect(errors.join(' ')).not.toContain(TOKEN);
    expect(calls.filter((c) => c.method === 'getUpdates').at(-1)?.params.offset).toBe(10);
    expect(bot.getStatus().consecutiveErrors).toBe(0);
  });

  it('stops polling on 401 instead of hammering the API', async () => {
    const { fetchImpl, calls } = fakeTelegram({
      getMe: () => jsonResponse({ ok: false, error_code: 401, description: 'Unauthorized' }, 401),
    });
    const bot = new TelegramBot({ token: TOKEN, fetchImpl, sleep: async () => {} });
    bot.start();
    await bot.whenStopped();
    expect(calls).toHaveLength(1);
    expect(bot.getStatus().state).toBe('unauthorized');
    expect(bot.getStatus().lastError).toMatch(/401/);
  });

  it('a throwing onMessage handler does not kill the loop or stall the offset', async () => {
    let bot!: TelegramBot;
    const { fetchImpl, calls } = fakeTelegram({
      getMe: getMeOk,
      getUpdates: [
        () => ok([textUpdate(1, 'ETH long')]),
        async () => {
          void bot.stop();
          return ok([]);
        },
      ],
    });
    bot = new TelegramBot({
      token: TOKEN,
      fetchImpl,
      initialFollowedChatIds: [String(GROUP.id)],
      onMessage: () => {
        throw new Error('handler boom');
      },
    });
    bot.start();
    await bot.whenStopped();
    expect(calls.filter((c) => c.method === 'getUpdates')[1].params.offset).toBe(2);
    expect(bot.getStatus().lastError).toBe('handler boom');
  });

  it('stop() aborts an in-flight long poll', async () => {
    const fetchImpl: FetchLike = (url, init) =>
      url.endsWith('/getMe')
        ? Promise.resolve(jsonResponse(getMeOk()))
        : new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
    const bot = new TelegramBot({ token: TOKEN, fetchImpl });
    bot.start();
    await vi.waitFor(() => expect(bot.getStatus().bot).not.toBeNull());
    await bot.stop();
    expect(bot.getStatus()).toMatchObject({ running: false, state: 'stopped', consecutiveErrors: 0 });
  });

  it('skipBacklog confirms past the newest queued update', async () => {
    let bot!: TelegramBot;
    const { fetchImpl, calls } = fakeTelegram({
      getMe: getMeOk,
      getUpdates: [
        () => ok([textUpdate(500, 'old')]),
        async () => {
          void bot.stop();
          return ok([]);
        },
      ],
    });
    bot = new TelegramBot({ token: TOKEN, fetchImpl, skipBacklog: true });
    bot.start();
    await bot.whenStopped();
    const gu = calls.filter((c) => c.method === 'getUpdates');
    expect(gu[0].params.offset).toBe(-1);
    expect(gu[1].params.offset).toBe(501);
  });
});

describe('TelegramBot sendReply / getMe / fromEnv', () => {
  it('threads replies with reply_parameters and returns the sent message_id', async () => {
    const { fetchImpl, calls } = fakeTelegram({
      sendMessage: ({ params }) => ok({ message_id: 777, chat: { id: params.chat_id }, date: 1 }),
    });
    const bot = new TelegramBot({ token: TOKEN, fetchImpl });
    const res = await bot.sendReply('-1002198471020', 'Longed ETH 250 on HL testnet', 1000);
    expect(res).toEqual({ ok: true, messageId: 777, chatId: '-1002198471020', date: 1 });
    expect(calls[0].params).toMatchObject({
      chat_id: '-1002198471020',
      text: 'Longed ETH 250 on HL testnet',
      reply_parameters: { message_id: 1000, allow_sending_without_reply: true },
    });
  });

  it('returns a clear error instead of throwing on Telegram failures', async () => {
    const { fetchImpl } = fakeTelegram({
      sendMessage: () => jsonResponse({ ok: false, error_code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' }, 403),
    });
    const bot = new TelegramBot({ token: TOKEN, fetchImpl });
    const res = await bot.sendReply('-100', 'hi', 5);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errorCode).toBe(403);
      expect(res.error).toMatch(/kicked/);
    }
    expect(await bot.sendReply('-100', '   ', 5)).toMatchObject({ ok: false, error: 'reply text is empty' });
    expect(await bot.sendReply('-100', 'x', -1)).toMatchObject({ ok: false });
  });

  it('getMe reports privacy mode state', async () => {
    const { fetchImpl } = fakeTelegram({
      getMe: () => ok({ id: 1, is_bot: true, first_name: 'G', username: 'GlintHudBot', can_read_all_group_messages: false }),
    });
    const me = await new TelegramBot({ token: TOKEN, fetchImpl }).getMe();
    expect(me).toEqual({ id: 1, username: 'GlintHudBot', firstName: 'G', canReadAllGroupMessages: false });
  });

  it('fromEnv fails honestly without a token and seeds followed chats from env', () => {
    expect(TelegramBot.fromEnv({}, {})).toEqual({
      ok: false,
      error: 'TELEGRAM_BOT_TOKEN is not set; Telegram listener disabled',
    });
    expect(TelegramBot.fromEnv({}, { TELEGRAM_BOT_TOKEN: 'garbage' }).ok).toBe(false);
    const r = TelegramBot.fromEnv({}, { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_DEFAULT_CHAT_ID: '-1', TELEGRAM_FOLLOW_CHAT_IDS: '-2, -3' });
    expect(r.ok && r.bot.getFollowedChatIds()).toEqual(['-1', '-2', '-3']);
  });
});

describe('TelegramBot commands', () => {
  function botWith(pairing = new PairingManager(), onFollowChange?: (ids: string[]) => void) {
    const { fetchImpl, calls } = fakeTelegram({
      sendMessage: ({ params }) =>
        params.chat_id === USER.id
          ? jsonResponse({ ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" }, 403)
          : ok({ message_id: 1, chat: { id: params.chat_id }, date: 1 }),
    });
    const onMessage = vi.fn();
    const bot = new TelegramBot({ token: TOKEN, fetchImpl, pairing, onMessage, onFollowChange });
    return { bot, calls, onMessage };
  }

  it('/pair issues an NNN-NNN code bound to the requesting user and chat, verifiable once', async () => {
    const pairing = new PairingManager();
    const { bot, calls, onMessage } = botWith(pairing);
    const inGroup = botWith(new PairingManager());
    await inGroup.bot.handleUpdate(textUpdate(1, '/pair@GlintHudBot', { messageId: 55 }));
    expect(inGroup.onMessage).not.toHaveBeenCalled();
    // DM attempt (403), then a group reply threaded under the /pair message that holds no code.
    const sends = inGroup.calls.filter((c) => c.method === 'sendMessage');
    expect(sends[0].params.chat_id).toBe(USER.id);
    const groupReply = sends.at(-1)!;
    expect(groupReply.params.reply_parameters).toMatchObject({ message_id: 55 });
    expect(String(groupReply.params.text)).not.toMatch(/\d{3}-\d{3}/);

    // In a direct chat the code comes back in that chat.
    const DM = { id: 42, type: 'private', title: '' } as unknown as typeof GROUP;
    await bot.handleUpdate(textUpdate(2, '/pair', { messageId: 56, chat: DM }));
    expect(onMessage).not.toHaveBeenCalled();
    const dmReply = calls.filter((c) => c.method === 'sendMessage').at(-1)!;
    const code = String(dmReply.params.text).match(/(\d{3}-\d{3})/)![1];
    expect(code).toMatch(/^\d{3}-\d{3}$/);
    expect(String(dmReply.params.text)).toMatch(/Glint app/);

    const v = pairing.verifyCode(code);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.identity).toMatchObject({ userId: 42, username: 'MacroDesk', chatId: '42' });
      expect(pairing.getActiveSession()?.telegramHandle).toBe('@MacroDesk');
    }
    expect(pairing.verifyCode(code)).toMatchObject({ ok: false, reason: 'used' });
  });

  it('/pair only issues codes to GLINT_TELEGRAM_OWNER_IDS (deny by default from env)', async () => {
    const sendOk = () => ok({ message_id: 1, chat: { id: 1 }, date: 1 });
    // No owner configured: nobody gets a code, the caller is told their id.
    const a = fakeTelegram({ sendMessage: sendOk });
    const pairingA = new PairingManager();
    const fromEnvA = TelegramBot.fromEnv({ fetchImpl: a.fetchImpl, pairing: pairingA }, { TELEGRAM_BOT_TOKEN: TOKEN });
    expect(fromEnvA.ok).toBe(true);
    if (!fromEnvA.ok) return;
    await fromEnvA.bot.handleUpdate(textUpdate(1, '/pair'));
    const textA = String(a.calls.filter((c) => c.method === 'sendMessage').at(-1)?.params.text);
    expect(textA).toMatch(/GLINT_TELEGRAM_OWNER_IDS=42/);
    expect(textA).not.toMatch(/\d{3}-\d{3}/);

    // Someone else is the owner: refused.
    const b = fakeTelegram({ sendMessage: sendOk });
    const fromEnvB = TelegramBot.fromEnv({ fetchImpl: b.fetchImpl, pairing: new PairingManager() }, { TELEGRAM_BOT_TOKEN: TOKEN, GLINT_TELEGRAM_OWNER_IDS: '999' });
    if (!fromEnvB.ok) throw new Error('bot');
    await fromEnvB.bot.handleUpdate(textUpdate(1, '/pair'));
    expect(String(b.calls.filter((c) => c.method === 'sendMessage').at(-1)?.params.text)).toMatch(/only pairs with its owner/);

    // The owner gets a code.
    const c = fakeTelegram({ sendMessage: sendOk });
    const fromEnvC = TelegramBot.fromEnv({ fetchImpl: c.fetchImpl, pairing: new PairingManager() }, { TELEGRAM_BOT_TOKEN: TOKEN, GLINT_TELEGRAM_OWNER_IDS: '999, 42' });
    if (!fromEnvC.ok) throw new Error('bot');
    await fromEnvC.bot.handleUpdate(textUpdate(1, '/pair'));
    expect(c.calls.filter((x) => x.method === 'sendMessage').some((x) => /\d{3}-\d{3}/.test(String(x.params.text)))).toBe(true);
  });

  it('/follow and /unfollow toggle the followed list in groups only', async () => {
    const onFollow = vi.fn();
    const { bot: b, calls } = botWith(new PairingManager(), onFollow);
    await b.handleUpdate(textUpdate(1, '/follow'));
    expect(b.isFollowing(GROUP.id)).toBe(true);
    expect(onFollow).toHaveBeenLastCalledWith([String(GROUP.id)]);
    await b.handleUpdate(textUpdate(2, '/unfollow'));
    expect(b.isFollowing(GROUP.id)).toBe(false);
    await b.handleUpdate(textUpdate(3, '/follow', { chat: { id: 42, type: 'private', title: '' } as unknown as typeof GROUP }));
    expect(b.getFollowedChatIds()).toEqual([]);
    expect(String(calls.at(-1)?.params.text)).toMatch(/inside the group/);
  });

  it('ignores commands addressed to another bot', async () => {
    const { fetchImpl, calls } = fakeTelegram({ getMe: getMeOk, sendMessage: () => ok({ message_id: 1, chat: { id: 1 }, date: 1 }) });
    const bot = new TelegramBot({ token: TOKEN, fetchImpl });
    await bot.getMe();
    await bot.handleUpdate(textUpdate(1, '/pair@SomeOtherBot'));
    expect(calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);
  });

  it('parseCommand / normalizeMessage / backoff helpers', () => {
    expect(parseCommand('/pair@GlintHudBot  now')).toEqual({ name: 'pair', target: 'GlintHudBot', args: 'now' });
    expect(parseCommand('not a command')).toBeNull();
    expect(normalizeMessage({ message_id: 1, chat: GROUP, date: 1 })).toBeNull();
    expect(
      normalizeMessage({ message_id: 1, chat: { id: -5, type: 'channel', title: 'Calls' }, sender_chat: { id: -5, type: 'channel', title: 'Calls', username: 'callschan' }, date: 1, caption: 'ETH long' }),
    ).toMatchObject({ senderHandle: '@callschan', text: 'ETH long', fromUserId: null });
    expect([1, 2, 3, 4, 10].map((n) => backoffDelayMs(n, 1000, 30_000))).toEqual([1000, 2000, 4000, 8000, 30_000]);
  });
});

/* ------------------------------------------------------------------------ */
/* /record and /leaderboard                                                 */
/* ------------------------------------------------------------------------ */

describe('TelegramBot caller records (/record, /leaderboard)', () => {
  const OTHER_GROUP = { id: -100777, type: 'supergroup' as const, title: 'Other Desk' };
  const BOB = { id: 43, is_bot: false, first_name: 'Bob', username: 'SolanaFlow' };

  function rec(sender: string, green: number, total: number, over: Partial<SenderSummary> = {}): SenderSummary {
    return {
      sender,
      green,
      red: total - green,
      total,
      pending: 0,
      winRatePct: total === 0 ? null : Math.round((green / total) * 100),
      avgMovePct: total === 0 ? null : 1.4,
      windowDays: 30,
      hudLabel: formatTrackRecordLabel(sender, green, total, 30),
      ...over,
    };
  }

  /** Records per chat id, like the store keeps them. */
  const BY_CHAT: Record<string, SenderSummary[]> = {
    [String(GROUP.id)]: [rec('@MacroDesk', 7, 10, { pending: 2 }), rec('@SolanaFlow', 5, 9, { avgMovePct: 0.3 }), rec('@x', 1, 1), rec('@y', 1, 2)],
    [String(OTHER_GROUP.id)]: [rec('@Secret', 9, 9), rec('@MacroDesk', 0, 5)],
  };

  function setup(opts: { follow?: boolean; provider?: ChatRecordProvider | null } = {}) {
    let clock = 1_000_000;
    const { fetchImpl, calls } = fakeTelegram({ sendMessage: ({ params }) => ok({ message_id: 1, chat: { id: params.chat_id }, date: 1 }) });
    const getChatRecords = vi.fn(
      async (chatId: string): Promise<ChatRecords> => ({ chatId, windowDays: 30, horizonHours: 4, senders: BY_CHAT[chatId] ?? [] }),
    );
    const pairing = new PairingManager();
    const onMessage = vi.fn();
    const bot = new TelegramBot({
      token: TOKEN,
      fetchImpl,
      pairing,
      onMessage,
      recordProvider: opts.provider === undefined ? { getChatRecords } : opts.provider,
      initialFollowedChatIds: opts.follow === false ? [] : [String(GROUP.id), String(OTHER_GROUP.id)],
      now: () => clock,
    });
    const sends = () => calls.filter((c) => c.method === 'sendMessage');
    const lastText = () => String(sends().at(-1)?.params.text);
    return { bot, calls, sends, lastText, getChatRecords, pairing, onMessage, tick: (ms: number) => void (clock += ms) };
  }

  it('/record @handle replies in the chat with that sender record for this chat', async () => {
    const t = setup();
    await t.bot.handleUpdate(textUpdate(1, '/record @macrodesk', { messageId: 70, from: BOB }));
    expect(t.getChatRecords).toHaveBeenCalledWith(String(GROUP.id));
    expect(t.sends()).toHaveLength(1);
    expect(t.sends()[0].params.chat_id).toBe(String(GROUP.id));
    expect(t.sends()[0].params.reply_parameters).toMatchObject({ message_id: 70 });
    expect(t.lastText()).toBe("@MacroDesk: 7 of 10 calls green in 30 days (70%). Average move +1.4% in the call's direction after 4h. 2 calls not graded yet.");
    // Without the "@" too.
    t.tick(RECORD_REPLY_COOLDOWN_MS);
    await t.bot.handleUpdate(textUpdate(2, '/record SolanaFlow'));
    expect(t.lastText()).toBe("@SolanaFlow: 5 of 9 calls green in 30 days (56%). Average move +0.3% in the call's direction after 4h.");
  });

  it('/record as a reply looks up the author of the replied message; /record alone is the sender', async () => {
    const t = setup();
    const reply: TgUpdate = textUpdate(1, '/record', { from: BOB });
    reply.message!.reply_to_message = { message_id: 5, from: USER, chat: GROUP, date: 1, text: 'ETH long' };
    await t.bot.handleUpdate(reply);
    expect(t.lastText()).toMatch(/^@MacroDesk: 7 of 10 calls green/);

    t.tick(RECORD_REPLY_COOLDOWN_MS);
    await t.bot.handleUpdate(textUpdate(2, '/record@GlintHudBot', { from: BOB }));
    expect(t.lastText()).toMatch(/^@SolanaFlow: 5 of 9 calls green/);

    // An explicit handle wins over the replied message.
    t.tick(RECORD_REPLY_COOLDOWN_MS);
    const both: TgUpdate = textUpdate(3, '/record @y', { from: BOB });
    both.message!.reply_to_message = { message_id: 5, from: USER, chat: GROUP, date: 1, text: 'ETH long' };
    await t.bot.handleUpdate(both);
    expect(t.lastText()).toMatch(/^@y: 1 of 2 calls green/);

    // In a forum topic every message "replies" to the topic's opening service message: not a person.
    t.tick(RECORD_REPLY_COOLDOWN_MS);
    const topic: TgUpdate = textUpdate(4, '/record', { from: BOB });
    Object.assign(topic.message!, { is_topic_message: true, message_thread_id: 3, reply_to_message: { message_id: 3, from: USER, chat: GROUP, date: 1, forum_topic_created: { name: 'Calls' } } });
    await t.bot.handleUpdate(topic);
    expect(t.lastText()).toMatch(/^@SolanaFlow: 5 of 9/);
  });

  it('an unknown sender gets "no graded calls yet", never a made-up record', async () => {
    const t = setup();
    await t.bot.handleUpdate(textUpdate(1, '/record @nobody'));
    expect(t.lastText()).toBe('@nobody: no graded calls yet. Glint grades a call 4 hours after it is posted, against Hyperliquid prices.');
    expect(t.lastText()).not.toMatch(/%/);
  });

  it('/leaderboard ranks this chat only: nothing from another chat ever appears', async () => {
    const t = setup();
    await t.bot.handleUpdate(textUpdate(1, '/leaderboard', { messageId: 71 }));
    expect(t.lastText()).toBe(
      [
        'Caller records, last 30 days (graded 4h after each call)',
        '1. @MacroDesk  7/10 green  70%  avg +1.4%',
        '2. @SolanaFlow  5/9 green  56%  avg +0.3%',
        'Not enough graded calls yet: @y (2), @x (1)',
      ].join('\n'),
    );
    expect(t.lastText()).not.toContain('@Secret');
    expect(t.sends()[0].params.reply_parameters).toMatchObject({ message_id: 71 });

    // The other chat has its own cooldown and its own data, including a different @MacroDesk record.
    await t.bot.handleUpdate(textUpdate(2, '/leaderboard', { chat: OTHER_GROUP }));
    expect(t.getChatRecords).toHaveBeenLastCalledWith(String(OTHER_GROUP.id));
    expect(t.sends().at(-1)!.params.chat_id).toBe(String(OTHER_GROUP.id));
    expect(t.lastText()).toBe(
      ['Caller records, last 30 days (graded 4h after each call)', '1. @Secret  9/9 green  100%  avg +1.4%', '2. @MacroDesk  0/5 green  0%  avg +1.4%'].join('\n'),
    );
    expect(t.lastText()).not.toContain('@SolanaFlow');
    // The chat id always comes from the update: a chat id typed as an argument is just a (unknown) name.
    t.tick(RECORD_REPLY_COOLDOWN_MS);
    await t.bot.handleUpdate(textUpdate(3, `/record ${OTHER_GROUP.id}`));
    expect(t.getChatRecords).toHaveBeenLastCalledWith(String(GROUP.id));
    expect(t.lastText()).toMatch(/^-100777: no graded calls yet/);
  });

  it('/leaderboard has an honest empty state', async () => {
    const empty = setup({ provider: { getChatRecords: async (chatId) => ({ chatId, windowDays: 30, horizonHours: 4, senders: [rec('@x', 1, 1)] }) } });
    await empty.bot.handleUpdate(textUpdate(1, '/leaderboard'));
    expect(empty.lastText()).toBe(
      'Caller records, last 30 days (graded 4h after each call)\nNobody has 3 graded calls yet. Glint grades a call 4 hours after it is posted, against Hyperliquid prices.\nNot enough graded calls yet: @x (1)',
    );
  });

  it('a chat that is not followed gets told so, and no record is read', async () => {
    const t = setup({ follow: false });
    await t.bot.handleUpdate(textUpdate(1, '/leaderboard'));
    expect(t.lastText()).toMatch(/not following this chat/);
    expect(t.lastText()).toMatch(/\/follow/);
    expect(t.getChatRecords).not.toHaveBeenCalled();
    t.tick(RECORD_REPLY_COOLDOWN_MS);
    await t.bot.handleUpdate(textUpdate(2, '/record @MacroDesk'));
    expect(t.lastText()).toMatch(/not following this chat/);
    expect(t.getChatRecords).not.toHaveBeenCalled();
    // A direct message to the bot is not a group.
    await t.bot.handleUpdate(textUpdate(3, '/record', { chat: { id: 42, type: 'private', title: '' } as unknown as typeof GROUP }));
    expect(t.lastText()).toMatch(/inside a group that Glint follows/);
  });

  it('answers at most once per chat every 10 seconds', async () => {
    const t = setup();
    await t.bot.handleUpdate(textUpdate(1, '/leaderboard'));
    await t.bot.handleUpdate(textUpdate(2, '/leaderboard'));
    await t.bot.handleUpdate(textUpdate(3, '/record @MacroDesk'));
    t.tick(RECORD_REPLY_COOLDOWN_MS - 1);
    await t.bot.handleUpdate(textUpdate(4, '/record'));
    expect(t.sends()).toHaveLength(1);
    expect(t.getChatRecords).toHaveBeenCalledTimes(1);
    t.tick(1);
    await t.bot.handleUpdate(textUpdate(5, '/record'));
    expect(t.sends()).toHaveLength(2);
  });

  it('is read-only: no pairing code, no follow change, nothing emitted as a signal', async () => {
    const t = setup();
    await t.bot.handleUpdate(textUpdate(1, '/record long ETH now'));
    t.tick(RECORD_REPLY_COOLDOWN_MS);
    await t.bot.handleUpdate(textUpdate(2, '/leaderboard short SOL'));
    expect(t.onMessage).not.toHaveBeenCalled();
    expect(t.pairing.getActiveSession()).toBeNull();
    expect(t.bot.getFollowedChatIds()).toEqual([String(GROUP.id), String(OTHER_GROUP.id)]);
    expect(t.calls.every((c) => c.method === 'sendMessage')).toBe(true);
    for (const c of t.sends()) expect(String(c.params.text)).not.toMatch(/\d{3}-\d{3}/);
  });

  it('says so when records are off or cannot be read', async () => {
    const off = setup({ provider: null });
    await off.bot.handleUpdate(textUpdate(1, '/leaderboard'));
    expect(off.lastText()).toBe('Caller records are turned off on this Glint server.');
    const broken = setup({ provider: { getChatRecords: async () => Promise.reject(new Error('disk')) } });
    await broken.bot.handleUpdate(textUpdate(1, '/record'));
    expect(broken.lastText()).toBe('Could not read the caller records right now. Try again in a minute.');
  });

  it('/help and /start list the new commands in plain words', async () => {
    const t = setup();
    for (const [i, cmd] of ['/help', '/start'].entries()) {
      await t.bot.handleUpdate(textUpdate(i + 1, cmd));
      const text = t.lastText();
      expect(text).toContain('/record - your own graded calls in this group over the last 30 days');
      expect(text).toContain('/record @name - the same for someone else (or reply to their message with /record)');
      expect(text).toContain('/leaderboard - who in this group has the best record');
      expect(text).toContain('/pair');
      expect(text).toMatch(/^[\x20-\x7E\n]+$/);
    }
  });
});

/* ------------------------------------------------------------------------ */
/* Pairing                                                                  */
/* ------------------------------------------------------------------------ */

describe('PairingManager', () => {
  const identity: TelegramIdentity = {
    userId: 7,
    username: 'alice',
    displayName: 'Alice',
    chatId: '-100',
    chatTitle: 'Desk',
    chatType: 'supergroup',
  };

  function clocked() {
    let t = 1_000_000;
    const pm = new PairingManager({ now: () => t, issueCooldownMs: 5_000 });
    return { pm, advance: (ms: number) => (t += ms) };
  }

  it('issues zero-padded NNN-NNN codes from the injected RNG', () => {
    const pm = new PairingManager({ randomInt: () => 4_213 });
    const r = pm.issueCode(identity);
    expect(r.ok && r.issued.code).toBe('004-213');
  });

  it('uses crypto randomness by default and always matches the safety-gate format', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const r = new PairingManager().issueCode({ ...identity, userId: i });
      if (r.ok) codes.add(r.issued.code);
    }
    for (const c of codes) expect(c).toMatch(/^\d{3}-\d{3}$/);
    expect(codes.size).toBeGreaterThan(40);
  });

  it('expires after 120 s', () => {
    const { pm, advance } = clocked();
    const r = pm.issueCode(identity);
    if (!r.ok) throw new Error('issue failed');
    expect(r.issued.expiresAt - r.issued.issuedAt).toBe(120_000);
    advance(120_000);
    expect(pm.verifyCode(r.issued.code)).toEqual({ ok: false, reason: 'expired' });
    expect(pm.getActiveSession()).toBeNull();
  });

  it('is single use and accepts codes without the dash', () => {
    const { pm, advance } = clocked();
    const r = pm.issueCode(identity);
    if (!r.ok) throw new Error('issue failed');
    advance(119_000);
    const v = pm.verifyCode(r.issued.code.replace('-', ''));
    expect(v.ok).toBe(true);
    expect(pm.getActiveSession()).toMatchObject({ code: r.issued.code, telegramHandle: '@alice' });
    expect(pm.verifyCode(r.issued.code)).toEqual({ ok: false, reason: 'used' });
  });

  it('reports unknown / invalid_format and rate-limits brute force per client', () => {
    const { pm, advance } = clocked();
    const r = pm.issueCode(identity);
    if (!r.ok) throw new Error('issue failed');
    const wrong = r.issued.code === '000-000' ? '000-001' : '000-000';
    expect(pm.verifyCode('12-34')).toEqual({ ok: false, reason: 'invalid_format' });
    for (let i = 0; i < 4; i++) expect(pm.verifyCode(wrong, 'ip-1')).toEqual({ ok: false, reason: 'unknown' });
    const limited = pm.verifyCode(wrong, 'ip-1');
    expect(limited.ok).toBe(false);
    // 5th failure was recorded; now even the right code is blocked for ip-1 ...
    const blocked = pm.verifyCode(r.issued.code, 'ip-1');
    expect(blocked).toMatchObject({ ok: false, reason: 'rate_limited' });
    // ... but the window slides.
    advance(60_001);
    expect(pm.verifyCode(r.issued.code, 'ip-1').ok).toBe(true);
  });

  it('rate-limits /pair spam and revokes the previous unused code', () => {
    const { pm, advance } = clocked();
    const a = pm.issueCode(identity);
    expect(pm.issueCode(identity)).toMatchObject({ ok: false, reason: 'rate_limited' });
    advance(5_000);
    const b = pm.issueCode(identity);
    if (!a.ok || !b.ok) throw new Error('issue failed');
    if (a.issued.code !== b.issued.code) expect(pm.verifyCode(a.issued.code)).toMatchObject({ ok: false, reason: 'unknown' });
    expect(pm.verifyCode(b.issued.code).ok).toBe(true);
    expect(normalizePairingCode('123 456')).toBe('123-456');
  });
});

/* ------------------------------------------------------------------------ */
/* Signal parser                                                            */
/* ------------------------------------------------------------------------ */

describe('parseSignal', () => {
  it('extracts ticker, direction, levels and urgency', () => {
    const p = parseSignal('🚨 $ETH reclaiming 3,460 — adding 2x long here, TP 3.6k, stop 3400');
    expect(p.ticker).toBe('ETH');
    expect(p.direction).toBe('LONG');
    expect(p.priceLevels).toEqual([3460, 3600, 3400]);
    expect(p.numbers.find((n) => n.kind === 'LEVERAGE')?.value).toBe(2);
    expect(p.urgencyWords).toContain('!');
  });

  it('handles aliases', () => {
    expect(parseSignal('ether looks heavy, trimming').ticker).toBe('ETH');
    expect(parseSignal('bitcoin to 100k').ticker).toBe('BTC');
    expect(parseSignal('BTCUSDT breakout').ticker).toBe('BTC');
    expect(parseSignal('#SOL solana is ripping').ticker).toBe('SOL');
    expect(parseSignal('toncoin bid').ticker).toBe('TON');
    expect(parseSignal('$TON looks good').ticker).toBe('TON');
    expect(parseSignal('TON mini-app volume up').ticker).toBe('TON');
    expect(parseSignal('there is a ton of noise today').ticker).toBeNull();
    expect(parseSignal('tons of people here').ticker).toBeNull();
    expect(parseSignal('something else entirely').ticker).toBeNull();
  });

  it('picks the most mentioned ticker, ties to first mention', () => {
    const p = parseSignal('SOL vs ETH: ETH stronger, ETH long');
    expect(p.ticker).toBe('ETH');
    expect(p.tickers).toEqual(['SOL', 'ETH']);
    expect(parseSignal('BTC and SOL both').ticker).toBe('BTC');
  });

  it('direction vocabulary and negation', () => {
    expect(parseSignal('hedge your SOL now').direction).toBe('SHORT');
    expect(parseSignal('selling BTC into strength').direction).toBe('SHORT');
    expect(parseSignal('buying the ETH dip').direction).toBe('LONG');
    expect(parseSignal("don't buy ETH here").direction).toBe('NEUTRAL');
    expect(parseSignal('long ETH, short SOL').direction).toBe('NEUTRAL');
    expect(parseSignal('what do we think about ETH?').direction).toBe('NEUTRAL');
  });

  it('classifies numbers and skips timeframes', () => {
    const p = parseSignal('BTC up 5% in 24h, funding 0.01%, entry at 97000, size 250 USDT, 30 days');
    expect(p.numbers.map((n) => n.kind)).toEqual(['PERCENT', 'PERCENT', 'PRICE', 'AMOUNT']);
    expect(p.priceLevels).toEqual([97000]);
    expect(parseSignal('Long ETH 250').priceLevels).toEqual([]);
  });

  it('distills to <= 74 chars at a word boundary', () => {
    const long =
      'ETH surging above 3,460 on institutional flow — adding 2x long on Hyperliquid Testnet before the CPI print https://t.me/x/1';
    const d = parseSignal(long).distilled;
    expect(d.length).toBeLessThanOrEqual(74);
    expect(d.endsWith('...')).toBe(true);
    expect(d).toBe('ETH surging above 3,460 on institutional flow - adding 2x long on...'.replace(' on...', '...'));
    expect(d).not.toMatch(/https?:/);
    expect(parseSignal('  short   and  sweet  ').distilled).toBe('short and sweet');
    expect(truncateAtWord('a'.repeat(100), 74)).toHaveLength(74);
    for (const n of [10, 30, 74]) expect(truncateAtWord('the quick brown fox jumps over the lazy dog '.repeat(5), n).length).toBeLessThanOrEqual(n);
  });
});

/* ------------------------------------------------------------------------ */
/* Noise filter                                                             */
/* ------------------------------------------------------------------------ */

describe('noise filter', () => {
  it.each([
    ['ETH reclaiming 3,460 - adding 2x long', 'HUD'],
    ['SOL short here', 'HUD'],
    ['BTC breaking out right now', 'HUD'],
    ['ETH support at 3400', 'HUD'],
    ['can we settle the 180 USDT audit tranche?', 'HUD'],
    ['send 50 TON for the bounty pls', 'HUD'],
    ['gm frens', 'DIGEST'],
    ['what do we think about ETH?', 'DIGEST'],
    ['long and short of it is we need coffee', 'DIGEST'],
    ['https://example.com new article', 'DIGEST'],
  ])('%s -> %s', (text, expected) => {
    const r = scoreMessage(text);
    expect(r.decision).toBe(expected);
    expect(r.reasons.length).toBeGreaterThan(0);
  });

  it('explains its decision and scores actionable messages higher', () => {
    const hud = scoreMessage('🚨 ETH long now at 3460');
    const meh = scoreMessage('ETH?');
    expect(hud.reasons).toEqual(expect.arrayContaining(['ticker:ETH', 'direction:LONG', 'price:3460']));
    expect(hud.score).toBeGreaterThan(meh.score);
    expect(meh.reasons).toContain('no-direction-urgency-or-level');
    const inv = scoreMessage('settle 180 USDT');
    expect(inv.invoice).toMatchObject({ amount: 180, asset: 'USDT' });
    expect(inv.reasons).toContain('invoice:180 USDT');
  });

  it('summarizes digest per chat with counts and top tickers', () => {
    let buf = appendDigest([], { chatId: 'a', chatTitle: 'Alpha Desk', text: 'ETH?', timestamp: 1 });
    buf = appendDigest(buf, { chatId: 'a', chatTitle: 'Alpha Desk', text: 'ETH and SOL chop', timestamp: 5 });
    buf = appendDigest(buf, { chatId: 'b', chatTitle: 'Gossip', text: 'gm', timestamp: 3 });
    buf = appendDigest(buf, { chatId: 'a', chatTitle: 'Alpha Desk', text: 'nothing', timestamp: 2, ticker: null });
    const s = summarizeDigest(buf);
    expect(s.totalCount).toBe(4);
    expect(s.chats.map((c) => c.chatId)).toEqual(['a', 'b']);
    expect(s.chats[0]).toMatchObject({
      count: 3,
      topTickers: [
        { ticker: 'ETH', count: 2 },
        { ticker: 'SOL', count: 1 },
      ],
      firstAt: 1,
      latestAt: 5,
      hudLine: 'Alpha Desk: 3 msgs | ETH x2, SOL x1',
    });
    expect(s.chats[1].hudLine).toBe('Gossip: 1 msg');
    expect(appendDigest(buf, buf[0], 2)).toHaveLength(2);
    const longTitle = summarizeDigest([{ chatId: 'x', chatTitle: 'X'.repeat(200), text: 'ETH', timestamp: 1 }]);
    expect(longTitle.chats[0].hudLine.length).toBeLessThanOrEqual(74);
  });
});

/* ------------------------------------------------------------------------ */
/* TON links                                                                */
/* ------------------------------------------------------------------------ */

describe('TON links', () => {
  const HASH = '83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8';

  it('validates the real USDT jetton master address (checksum)', () => {
    const v = validateTonAddress(USDT_JETTON_MASTER_MAINNET);
    expect(v).toMatchObject({ valid: true, format: 'friendly', workchain: 0, bounceable: true, testOnly: false });
    // Raw form as reported by tonapi.io for the Tether USD₮ master (verified live 2026-11-24).
    expect(encodeFriendlyAddress(0, 'b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe')).toBe(
      USDT_JETTON_MASTER_MAINNET,
    );
  });

  it('round-trips raw <-> friendly and rejects bad addresses', () => {
    const friendly = encodeFriendlyAddress(0, HASH);
    const nonBounce = encodeFriendlyAddress(0, HASH, { bounceable: false });
    expect(friendly).toHaveLength(48);
    expect(friendly.startsWith('EQ')).toBe(true);
    expect(nonBounce.startsWith('UQ')).toBe(true);
    expect(validateTonAddress(friendly)).toMatchObject({ valid: true, hashHex: HASH });
    expect(validateTonAddress(nonBounce)).toMatchObject({ valid: true, bounceable: false });
    expect(validateTonAddress(`0:${HASH.toUpperCase()}`)).toMatchObject({ valid: true, format: 'raw', friendlyUrlSafe: friendly });
    // Standard base64 (+/) is accepted and normalized to url-safe.
    const std = friendly.replace(/-/g, '+').replace(/_/g, '/');
    expect(validateTonAddress(std)).toMatchObject({ valid: true, friendlyUrlSafe: friendly });

    const flipped = friendly.slice(0, 10) + (friendly[10] === 'A' ? 'B' : 'A') + friendly.slice(11);
    expect(validateTonAddress(flipped)).toMatchObject({ valid: false, reason: 'checksum mismatch' });
    expect(validateTonAddress('EQshort')).toMatchObject({ valid: false });
    expect(validateTonAddress(`5:${HASH}`)).toMatchObject({ valid: false });
    expect(validateTonAddress('0x71C95911E9a5D330f4D621842EC243EE1343292e')).toMatchObject({ valid: false });
  });

  it('builds native TON links in nanotons with url-encoded comment', () => {
    const addr = encodeFriendlyAddress(0, HASH, { bounceable: false });
    const r = buildTonTransferLinks({ address: addr, amount: '1.5', asset: 'TON', comment: 'Glint invoice #12 & tip' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.amountUnits).toBe('1500000000');
    expect(r.tonUri).toBe(`ton://transfer/${addr}?amount=1500000000&text=Glint%20invoice%20%2312%20%26%20tip`);
    expect(r.tonkeeperUrl).toBe(`https://app.tonkeeper.com/transfer/${addr}?amount=1500000000&text=Glint%20invoice%20%2312%20%26%20tip`);
    expect(r.hudLine).toBe(`Pay 1.5 TON to ${addr.slice(0, 4)}...${addr.slice(-4)}`);
  });

  it('builds USDT jetton links with 6-decimal units', () => {
    const addr = encodeFriendlyAddress(0, HASH, { bounceable: false });
    const r = buildTonTransferLinks({ address: addr, amount: 180, asset: 'USDT', comment: 'audit tranche' });
    if (!r.ok) throw new Error(r.error);
    expect(r.amountUnits).toBe('180000000');
    expect(r.tonUri).toBe(`ton://transfer/${addr}?jetton=${USDT_JETTON_MASTER_MAINNET}&amount=180000000&text=audit%20tranche`);
    expect(r.tonkeeperUrl.startsWith(`https://app.tonkeeper.com/transfer/${addr}?jetton=`)).toBe(true);
  });

  it('rejects bad amounts and testnet recipients for mainnet USDT', () => {
    const addr = encodeFriendlyAddress(0, HASH);
    expect(buildTonTransferLinks({ address: addr, amount: 0, asset: 'TON' }).ok).toBe(false);
    expect(buildTonTransferLinks({ address: addr, amount: '1.1234567', asset: 'USDT' }).ok).toBe(false);
    expect(buildTonTransferLinks({ address: addr, amount: '-5', asset: 'TON' }).ok).toBe(false);
    expect(buildTonTransferLinks({ address: 'nope', amount: 5, asset: 'TON' })).toMatchObject({ ok: false, error: expect.stringMatching(/invalid TON address/) });
    const testAddr = encodeFriendlyAddress(0, HASH, { testOnly: true });
    expect(buildTonTransferLinks({ address: testAddr, amount: 5, asset: 'USDT' }).ok).toBe(false);
    const t = buildTonTransferLinks({ address: testAddr, amount: 5, asset: 'TON' });
    expect(t.ok && t.warnings).toEqual(['recipient address is flagged testnet-only']);
    expect(amountToUnits('1,000.25', 6)).toBe(1_000_250_000n);
    expect(amountToUnits(0.1, 9)).toBe(100_000_000n);
  });

  it('detects invoice requests', () => {
    expect(detectInvoiceRequest('settle 180 USDT')).toMatchObject({ amount: 180, asset: 'USDT', matched: 'settle 180 USDT' });
    expect(detectInvoiceRequest('can we settle the 180 USDT audit tranche via Gram Wallet?')).toMatchObject({ amount: 180, asset: 'USDT' });
    expect(detectInvoiceRequest('send 50 TON')).toMatchObject({ amount: 50, asset: 'TON' });
    expect(detectInvoiceRequest('pls pay me 12.5 usdt')).toMatchObject({ amount: 12.5, asset: 'USDT' });
    expect(detectInvoiceRequest('invoice: $1,250 USDT')).toMatchObject({ amount: 1250, asset: 'USDT' });
    expect(detectInvoiceRequest('25 USDT invoice for design')).toMatchObject({ amount: 25, asset: 'USDT' });
    expect(detectInvoiceRequest('tip 3 grams to the dev')).toMatchObject({ amount: 3, asset: 'TON' });
    expect(detectInvoiceRequest('TON volume hit 50 TON per block')).toBeNull();
    expect(detectInvoiceRequest('ETH long 250')).toBeNull();
    expect(detectInvoiceRequest('send it')).toBeNull();
  });
});

/* ------------------------------------------------------------------------ */
/* Release audit regressions: who may follow, where codes go, who a sender is */
/* ------------------------------------------------------------------------ */

describe('audit: /follow authorization, /pair privacy, sender identity', () => {
  const OWNER = { id: 42, is_bot: false, first_name: 'Owner', username: 'owner' };
  const STRANGER = { id: 666, is_bot: false, first_name: 'Eve', username: 'eve' };
  const SPAM = { id: -100111, type: 'supergroup' as const, title: 'Eve spam group' };
  const OWNER_GROUP = { id: -100999, type: 'supergroup' as const, title: 'Owner group' };

  function auditBot(opts: { owners?: number[]; pairing?: PairingManager; dmFails?: boolean; follow?: string[] } = {}) {
    const { fetchImpl, calls } = fakeTelegram({
      sendMessage: ({ params }) =>
        opts.dmFails && params.chat_id === OWNER.id
          ? jsonResponse({ ok: false, error_code: 403, description: 'Forbidden: bot cannot initiate conversation' }, 403)
          : ok({ message_id: 1, chat: { id: params.chat_id }, date: 1 }),
    });
    const onFollowChange = vi.fn();
    const bot = new TelegramBot({
      token: TOKEN,
      fetchImpl,
      pairing: opts.pairing ?? new PairingManager(),
      pairingAllowedUserIds: opts.owners ?? [OWNER.id],
      initialFollowedChatIds: opts.follow ?? [String(OWNER_GROUP.id)],
      onFollowChange,
    });
    const texts = () => calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));
    return { bot, calls, texts, onFollowChange };
  }

  it('a non-owner cannot /follow or /unfollow, even with no session active', async () => {
    const t = auditBot();
    await t.bot.handleUpdate(textUpdate(1, '/follow', { from: STRANGER, chat: SPAM as unknown as typeof GROUP }));
    expect(t.bot.isFollowing(SPAM.id)).toBe(false);
    await t.bot.handleUpdate(textUpdate(2, '/unfollow', { from: STRANGER, chat: OWNER_GROUP as unknown as typeof GROUP }));
    expect(t.bot.isFollowing(OWNER_GROUP.id)).toBe(true);
    expect(t.onFollowChange).not.toHaveBeenCalled();
    expect(t.texts().at(-1)).toMatch(/Only the Glint owner/);
  });

  it('the owner can /follow before pairing (README setup step 3)', async () => {
    const t = auditBot();
    await t.bot.handleUpdate(textUpdate(1, '/follow', { from: OWNER, chat: SPAM as unknown as typeof GROUP }));
    expect(t.bot.isFollowing(SPAM.id)).toBe(true);
  });

  it('a channel post (no from) cannot /follow, even with the owner paired', async () => {
    const pairing = new PairingManager();
    const issued = pairing.issueCode({ userId: OWNER.id, username: 'owner', displayName: 'Owner', chatId: '42', chatTitle: 'dm', chatType: 'private' });
    if (!issued.ok) throw new Error('code');
    pairing.verifyCode(issued.issued.code);
    const t = auditBot({ pairing });
    await t.bot.handleUpdate({ update_id: 3, channel_post: { message_id: 3, chat: { id: -100222, type: 'channel', title: 'Any channel' }, date: 1, text: '/follow' } });
    expect(t.bot.isFollowing(-100222)).toBe(false);
  });

  it('with an empty owner list nobody may follow', async () => {
    const t = auditBot({ owners: [] });
    await t.bot.handleUpdate(textUpdate(1, '/follow', { from: OWNER, chat: SPAM as unknown as typeof GROUP }));
    expect(t.bot.isFollowing(SPAM.id)).toBe(false);
  });

  it('/pair in a group never posts the code in the group when the DM fails', async () => {
    const t = auditBot({ dmFails: true });
    await t.bot.handleUpdate(textUpdate(4, '/pair', { from: OWNER, chat: SPAM as unknown as typeof GROUP }));
    const group = t.calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === String(SPAM.id)).map((c) => String(c.params.text));
    expect(group.some((x) => /\d{3}-\d{3}/.test(x))).toBe(false);
    expect(group.at(-1)).toBe('Open a direct chat with me and send /pair there.');
  });

  it('a sender without a username keeps a plain display name and an id key, never an "@" handle', () => {
    const n = normalizeMessage({ message_id: 1, from: { id: 7, is_bot: false, first_name: 'MacroDesk' }, chat: SPAM, date: 1, text: 'long ETH' });
    expect(n!.senderHandle).toBe('MacroDesk');
    expect(n!.senderId).toBe('id:7');
    const n2 = normalizeMessage({ message_id: 1, from: { id: 8, is_bot: false, first_name: '@MacroDesk' }, chat: SPAM, date: 1, text: 'long ETH' });
    expect(n2!.senderHandle).toBe('MacroDesk');
    expect(n2!.senderId).toBe('id:8');
    const ch = normalizeMessage({ message_id: 1, chat: { id: -5, type: 'channel', title: 'Calls' }, sender_chat: { id: -5, type: 'channel', title: 'Calls' }, date: 1, text: 'ETH long' });
    expect(ch).toMatchObject({ senderHandle: 'Calls', senderId: 'id:-5' });
    const u = normalizeMessage({ message_id: 1, from: OWNER, chat: SPAM, date: 1, text: 'long ETH' });
    expect(u).toMatchObject({ senderHandle: '@owner', senderId: 'id:42' });
  });
});

describe('audit: /record resolves identities', () => {
  it('/record @name finds the sender by current username; a reply finds them by Telegram id', async () => {
    const { fetchImpl, calls } = fakeTelegram({ sendMessage: ({ params }) => ok({ message_id: 1, chat: { id: params.chat_id }, date: 1 }) });
    let clock = 1_000_000;
    const summary = (sender: string, senderId: string, green: number, total: number): SenderSummary => ({
      sender, senderId, green, red: total - green, total, pending: 0, winRatePct: Math.round((green / total) * 100), avgMovePct: 1, windowDays: 30,
      hudLabel: formatTrackRecordLabel(sender, green, total, 30),
    });
    const senders = [summary('@renamed', 'id:42', 3, 4), summary('Macro Desk', 'id:7', 1, 1)];
    const bot = new TelegramBot({
      token: TOKEN, fetchImpl, pairing: new PairingManager(), now: () => clock,
      initialFollowedChatIds: [String(GROUP.id)],
      recordProvider: { getChatRecords: async (chatId) => ({ chatId, windowDays: 30, horizonHours: 4, senders }) },
    });
    const last = () => String(calls.filter((c) => c.method === 'sendMessage').at(-1)?.params.text);
    await bot.handleUpdate(textUpdate(1, '/record @renamed'));
    expect(last()).toMatch(/^@renamed: 3 of 4/);
    clock += RECORD_REPLY_COOLDOWN_MS;
    // The replied author (id 42) has a new username since: still found by id.
    const reply = textUpdate(2, '/record');
    reply.message!.reply_to_message = { message_id: 5, from: { ...USER, username: 'brand_new' }, chat: GROUP, date: 1, text: 'ETH long' };
    await bot.handleUpdate(reply);
    expect(last()).toMatch(/^@renamed: 3 of 4/);
    clock += RECORD_REPLY_COOLDOWN_MS;
    // A display name is not a handle: "/record @MacroDesk" does not find "Macro Desk".
    await bot.handleUpdate(textUpdate(3, '/record @MacroDesk'));
    expect(last()).toMatch(/^@MacroDesk: no graded calls yet/);
  });
});

describe('audit: pairing memory', () => {
  it('forgets failed attempts older than the rate-limit window', () => {
    let t = 1_000_000;
    const p = new PairingManager({ now: () => t });
    for (let i = 0; i < 500; i++) p.verifyCode('000-000', `client-${i}`);
    expect(p.trackedClientCount()).toBe(500);
    t += 24 * 3_600_000;
    p.verifyCode('000-000', 'fresh');
    expect(p.trackedClientCount()).toBe(1);
  });
});

describe('fresh-connection sends', () => {
  it('uses the injected fetch for every method when one is given, and the global fetch path only for getUpdates by default', async () => {
    const { TelegramBot, freshConnectionFetch } = await import('../server/telegram/bot.ts');
    expect(typeof freshConnectionFetch).toBe('function');
    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(String(url).split('/').pop() ?? '');
      return new Response(JSON.stringify({ ok: true, result: { message_id: 5, chat: { id: -1 }, date: 1 } }), { status: 200 });
    };
    const bot = new TelegramBot({ token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ', fetchImpl });
    const r = await bot.sendReply(-1, 'hello', 3);
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['sendMessage']);
  });
});

