# Glint architecture

This document describes the code as it is on 2026-11-28. File paths point to where each piece lives. The diagrams are in the [README](README.md#architecture).

## 1. Processes

| Process | Started by | What it does |
| --- | --- | --- |
| Backend | `npm run dev:server` (`tsx server/index.ts`) | Loads `.env` with `process.loadEnvFile` (real environment variables win), builds the real integrations and calls `createGlintServer` in `server/app.ts`. Listens on `127.0.0.1:8787` by default. |
| Web app | `npm run dev:web` (Vite on `127.0.0.1:5173`; `GLINT_WEB_HOST=0.0.0.0` in the shell opens it to the LAN) | Serves the glasses app and console (`index.html`), the Mini App (`miniapp/index.html`) and the landing page (`landing/index.html`). Proxies `/api` to the backend with `X-Forwarded-For`, so the pairing rate limit is per device. |
| Glasses | The Even Realities app's WebView, or `npm run sim` / `npm run qr` | Runs the same `index.html`. Inside the WebView the HUD drives the G2 through the SDK bridge; in a desktop browser it draws into the console's 576 x 288 copy. |

`server/app.ts` takes every external dependency as a port (`GlintDeps`), so the tests inject mocks for Telegram, Hyperliquid, Polymarket, speech to text, the assistant, the wallets and the clock.

**Timers** (started in `start()`):

| Timer | Interval | Runs when |
| --- | --- | --- |
| Position guardian (`runGuardianOnce`) | `GLINT_GUARDIAN_POLL_MS`, default 10 s, minimum 3 s | A Hyperliquid account address is set |
| Price alerts (`runPriceAlertsOnce`) | Same interval | Always (public testnet mids) |
| Trust Wallet watch (`runWalletWatchOnce`) | Same interval | A Trust Wallet address is set |
| Grading, then call results (`resolvePending`, `runCallOutcomesOnce`) | 5 minutes | The track record is on |
| SSE keep-alive ping | 20 s | Always |

## 2. Signal pipeline

**Files:** `server/telegram/bot.ts`, `src/domain/signal_parser.ts`, `src/domain/noise_filter.ts`, `server/app.ts` (`ingestTelegramMessage`, `hydrate`)

1. **Read.** The bot long-polls `getUpdates` (no webhook). `GLINT_TG_SKIP_BACKLOG` (default on) drops updates queued while the server was down. Every chat the bot sees is remembered by id and title for the Mini App; only followed chats go further.
2. **Remember.** Every message of a followed chat is kept for the thread summary (`CHAT_HISTORY_LIMIT` = 40 per chat) and saved to `data/signals.json`.
3. **Parse.** `parseSignal` finds one of the four coins (ETH, SOL, BTC, TON), a direction (LONG, SHORT or NEUTRAL) and a distilled text of at most 74 characters. `isNonCall` makes exits and closes ("closing my long", "took profit", "stopped out", but not "daily close above 3400"), questions, squeeze and liquidation talk and warnings ("too early to short") NEUTRAL. A payment request is NEUTRAL too.
4. **Filter.** `scoreMessage` sends a message to the HUD when it is a payment request (TON, or an EVM one for Trust Wallet), or when it names a coin and has a clear direction, urgency words or a price level. Everything else goes to the digest. The score is only for ranking and display.
5. **Record.** A message that reaches the HUD with a coin and a LONG or SHORT direction is written to the track record at once, keyed by the sender's Telegram user id (`id:<user id>`, or the sending chat's id for a channel post). Digest messages are not recorded, so the record grades exactly what the wearer was shown.
6. **Hydrate.** `hydrate` adds the Hyperliquid testnet context (mark, 24h change, funding, sparkline, your position and liquidation price), the Polymarket market (Gamma search, price from the CLOB midpoint or last trade when the spread is wider than 10 cents, 2.5 s timeout, 30 s cache), the sender's summary, the record-based size, the second opinion and three drafts. A card keeps the market it was first shown with (`preferConditionId`) across refreshes, preview and execute while that market is active and priced, so the question and its YES / NO side never change under it.
7. **Push.** The hydrated signal is stored (at most 60) and sent as an SSE `signal` event. Live Telegram cards are saved to `data/signals.json` (`server/signal_store.ts`, about a second after a change) without market data, and hydrated again with fresh data on start. Demo and manual cards are not saved.

### Second opinion, verdict and size

**Files:** `src/domain/second_opinion.ts`, `src/domain/call_verdict.ts`, `src/domain/record_sizing.ts`

| Factor | FOR | AGAINST | Otherwise |
| --- | --- | --- | --- |
| CALLER | 5 or more graded calls and 60% or more green | below 45% green | `NA` (unproven) below 5 graded calls |
| FUNDING | this side receives 0.5 bp per hour or more | this side pays 0.5 bp per hour or more (4x Hyperliquid's 0.125 bp baseline, about 43.8% a year) | NEUTRAL |
| ODDS | the outcome that favours the direction is at 60% or more | at 40% or less | NEUTRAL inside the 10-point band, `NA` with no market |
| MOMENTUM | 24h move of 3% or more with the direction | 3% or more against it | NEUTRAL |
| POSITION | never | you hold the other side, so the order would reduce or flip it | NEUTRAL when it adds to your side, `NA` when flat or unknown |

The verdict word comes from `CALL_VERDICT_RULES`, by the opinion's verdict and the caller's standing:

| Opinion | Caller standing | Word |
| --- | --- | --- |
| NO_DATA | any | `NO DATA` |
| AGAINST | any | `EVIDENCE AGAINST` |
| SUPPORTS | PROVEN | `EVIDENCE FOR` |
| SUPPORTS | MIXED, WEAK, UNPROVEN | `LEANS FOR` |
| MIXED | PROVEN, MIXED, UNPROVEN | `MIXED` |
| MIXED | WEAK | `EVIDENCE AGAINST` |

The line names at most two reasons, what argues against first, and is at most 50 ASCII characters. Trading against the caller reads the record the other way: against a caller who is usually right is WEAK, against one who is usually wrong is only MIXED, so it never reads `EVIDENCE FOR`. A test checks that no word is an instruction (`FOLLOW`, `SKIP`, `BUY`, `SELL`, `TAKE`, `AVOID`).

Sizing (`SIZING_RULES`): PROVEN 1x, MIXED (45% or more) 0.5x, WEAK and UNPROVEN 0.25x of the default ($250), rounded down to $5, never below $10. Demo and manual cards have no record, so they size as unproven: `SIZE $60 = 0.25x | unproven caller (no record)`.

## 3. Track record and call results

**Files:** `src/domain/track_record.ts` (pure), `server/track_record_store.ts`, `server/acted_calls_store.ts`, `scripts/import_telegram_export.ts`

- **Grading.** Entry is the close of the candle that contains the post, exit the close of the candle that contains post + 4 hours, both from the Hyperliquid **mainnet** `candleSnapshot` (read only, no key). GREEN when the direction-adjusted move is above 0, else RED. The interval is chosen by age (15m up to 50 days, 1h up to 200, 4h up to 800); older calls are `UNRESOLVABLE`.
- **Identity.** Calls are keyed by Telegram user id; the stored `@username` or display name is only the label, and a display name never starts with `@`. A legacy call stored by `@handle` without an id counts for whoever last posted under that handle with an id; a display name never borrows a handle.
- **Summaries.** Per sender over 30 days: green, red, pending, win rate, average move, and the HUD label (`@MacroDesk 7/10 green 30d`).
- **In the group.** `/record`, `/record @name` (or a reply with `/record`) and `/leaderboard` read only that chat's calls. The leaderboard needs 3 graded calls and shows at most 8 rows. The bot answers at most once every 10 s per chat and waits at most 2.5 s for fresh grading before it replies. A typed name resolves by the label each sender has now; a reply or your own `/record` resolves by Telegram id.
- **No stalls.** Each `candleSnapshot` request gives up after 5 s (`CANDLE_FETCH_TIMEOUT_MS`). Recording a call and reading a summary for a card (`resolveFirst: false`) do not wait behind a grading pass, and writes are serialized on their own queue.
- **Call results.** `rememberActedCall` stores an execution when it was a real Telegram call with a direction and something was taken: a filled or resting testnet entry on that coin that was not closed again, or a paper trade. After grading, `runCallOutcomesOnce` emits one `call_outcome` event per execution and sends a DM through the alert gate. The text is the market move after the call (`Your ETH long from @x moved +2.1% in 4h`), never the wearer's PnL. Waiting entries are dropped after 48 hours; the last 20 results are served by `GET /api/outcomes`.
- **Backfill.** `npm run import:telegram -- <result.json> --alias "Name=@handle"` imports a Telegram Desktop export as `TELEGRAM_EXPORT` calls, keyed by the export's `from_id` user id like live calls; `--alias` sets the label.

## 4. The HUD

**Files:** `src/hud/glint_hud.ts`, `src/hud/pretext_layout.ts`, `src/hud/bridge_adapter.ts`, `src/hud/glint_api.ts`

Every frame is a header, at most 5 body lines and a footer. Every line is measured with `@evenrealities/pretext` before it is drawn. The safety line, the undo countdown, what a tap will send and every "not sent", "demo" or "no data" statement are never dropped to save room.

**Signal card** (`GLANCE_READ`), the first demo card as the backend served it with no keys on 2026-11-28, before the pixel fit:

```
[DEMO] @MacroDesk | DEMO Macro Desk 1/4
EVIDENCE AGAINST: funding against you, 24h -4.6%
"ETH breaking resistance on ETF inflow surge - adding 2x long now"
ETH $1676.6 -4.6% | You: no account set
TAP drafts  SWIPE next  HOLD voice
```

The header always shows the index (`1/4`): `cardHeader` shortens the chat title first, then the handle. A message with no direction has no verdict: its first line says why it was shown, or gives the caller's record. A payment request leads with its payment line. A live Telegram card has no tag; `[DEMO]` and `[MANUAL]` mark the ones that are not.

**Drafts** (`INTENT_WRITE`):

```
[DEMO] DRAFTS | @MacroDesk
> 1. HL TESTNET: LONG $60 ETH @ $1632 TP/SL + Reply
  2. POLY PAPER: $100 NO @ 66.7c + Reply
  3. TG REPLY: "Watching ETH @ $1632 key level"
SIZE $60 = 0.25x | unproven caller (no record)
Reply (not sent, demo): "Glint: going LONG $60 ETH-PERP on Hyperliquid testnet (2x, TP +3% / SL -1.5%)"
SWIPE pick  TAP safety gate  2x TAP back
```

Draft 2 becomes `Close 50%` when you hold that coin. The paper side is chosen to agree with the call (NO on a bearish question for a long). Draft 3 becomes `TON PAY` on a payment request.

**Safety gate**, on an unpaired simulator (`docs/simulator/08-verdict-gate.png`):

```
SAFETY VETO | PAIRING_SESSION_ACTIVE
HL TESTNET BUY $60 ETH ~$1681.4 2x ISO
AUTO TP +3% (~$1727.5) / SL -1.5% (~$1652.0)
EVIDENCE AGAINST: funding against you, 24h -4.6%
caller has no graded calls | Odds 20.5c (+0c 1h): Will Ethereum dip to $1,250 by December 31, 2026?
LOCAL BLOCK: PAIRING_SESSION_ACTIVE (8/9)
2x TAP back
```

On a pass the gate reads `SERVER: RISK PASS: 9/9 CHECKS`; on a block, the server's whole reason. A YES price is read against the question: 20.5c YES on "dip to $1,250" gives the long side 79.5%. When there is no matching market the gate says `Odds: n/a (no market)`. For a spoken command the header shows what was heard (`CONFIRM | VOICE "long eth 100"`). A tap starts the countdown (`SENDING IN 3..`, footer `2x TAP UNDO (nothing sent yet)`). The countdown runs on one timer chain with a generation number, so an undo, a re-arm or `destroy()` during a slow display write never shortens the window or resumes it: the wearer always gets the full 3 s.

**Alerts.** Guardian alerts, price alerts, call results and payment notices queue (guardian first) while the drafts, the safety gate, a thread, the countdown, a send, voice capture or another alert is on screen. The drafts, gate and thread footers add `N alert(s) waiting` when it fits. Any frame that does not hold alerts back releases the next one. Taps and double taps are ignored for 700 ms after an alert appears (`INTERRUPT_TAP_GUARD_MS`). The `PROTECTION_FAILED` receipt (filled, TP/SL rejected) cannot be replaced by an alert, hold, the menu or a companion click: only its tap (close now) or double tap (keep it) leaves it.

**Realtime.** `connectRealtime` (`src/hud/glint_api.ts`) polls the cards and guardian alerts while the stream is down. When the browser gives up on the stream (`EventSource` closed, for example a 500 from the proxy during a backend restart), a new one is opened after 2 s, doubling to 30 s, and back to 2 s after a `hello`. On every `hello` the console reloads cards, guardian alerts, price alerts and call results; the HUD drops the ones it already showed.

**Other frames.** Wallet: `WALLET | HL testnet $1,234.56 | uPnL +$34`, then one line per position, most dangerous first (`ETH LONG 0.5 +$26 LIQ [###-------] 8.2%`), with a `!!` marker blinking once per second inside the guardian's danger zone. Ask: header `ASK | CLAUDE opus-5-5`, `ASK | GROQ gpt-oss-120b` or `ASK | RULES (no AI model)`. Thread: `THREAD <chat>, <n> msgs | <source>`, the summary and 3 replies. Price alert: `PRICE ALERT | ETH` with `ETH crossed above $1,700 | now $1,702`. Busy: `BUSY MODE | urgent alerts only`. Catch-up: `WHILE YOU WERE BUSY` with `3 signals | 1 alert | 1 price alert`.

**Display writes.** Even's guidance is about 4 to 5 display updates per second over Bluetooth. `flushText` keeps a budget: one container write is earned back every 250 ms and at most 4 are kept. A frame is up to three writes. When frames come faster than the budget the waiting frame is not queued: when its turn comes, the frame that is current then is written, so the last frame is always delivered and the ones in between are skipped.

## 5. Voice

**Files:** `src/hud/glint_hud.ts`, `src/hud/browser_mic.ts`, `server/voice/stt.ts`, `src/domain/voice_intent.ts`, `src/domain/voice_compiler.ts`

The glasses microphone sends 16 kHz, 16-bit mono PCM (`bridge.audioControl`, `audioEvent.audioPcm`, 100 ms per event). The backend caps it at 10 s, wraps it as WAV and sends it to Groq Whisper (`whisper-large-v3-turbo`), with OpenAI `whisper-1` as fallback. Transcription needs a session. `classifyVoiceIntent` routes the transcript by fixed rules: a question to Ask Glint, an alert request to the alert store, "wallet" to the wallet, "busy mode" to busy mode, "summarize" to the thread summary, and the rest to `compileVoiceCommand`, which builds a draft that goes to the gate like any other. A spoken amount of any length is kept (`long eth 250000` reaches the gate as $250,000 and is blocked by the notional cap, never shrunk to the default).

## 6. Execute

**Files:** `server/app.ts` (`prepare`, `execute`, `closeViaGate`), `src/domain/safety_gate.ts`, `src/domain/draft_fingerprint.ts`, `server/venues/hyperliquid.ts`

`prepare` is shared by `/api/execute/preview` and `/api/execute`:
1. Find the signal in the server's store (`404` if not).
2. Rebuild the context with fresh data: testnet market and position, odds, the sender's record and the size it implies.
3. For a perpetual draft, fetch the mark price (`502 HL_MARK_UNAVAILABLE` if missing on execute), rebuild the draft from it, and refuse with `409 DRAFT_CHANGED` if the action type changed or `409 HL_COIN_NOT_TRADABLE`.
4. On execute, compare `draftFingerprint` (action, venue, coin, side, size, leverage) with the one the wearer confirmed. Missing: `400 DRAFT_FINGERPRINT_REQUIRED`. Different: `409 DRAFT_CHANGED`.
5. Convert TON, ETH and BNB payments to USD at the server's testnet mark, and read the Trust Wallet balance for check 10. A delisted market's mark counts as no price, so while TON is delisted on Hyperliquid testnet a TON-denominated payment returns `502 TON_PRICE_UNAVAILABLE`; USDT payments and Trust Wallet payments are not affected.
6. Run `evaluateSafetyGate` with `requireServerMark: true` (a mark older than 15 s fails the price band).

`execute` then refuses a second action on the same signal while one runs (`409 EXECUTION_IN_PROGRESS`), checks the replay key again (the gate checked it before `prepare`'s awaits, so a twin request may have run since: `409 DUPLICATE_REPLAY_GUARD`), and refuses a Hyperliquid entry or close on a coin that already has one in flight (`409 EXECUTION_IN_PROGRESS`, shared with `/api/positions/close` and `/api/guardian/close`). Then:
- **Hyperliquid entry:** one `order` action with the IOC entry and the TP and SL triggers in grouping `normalTpsl`, signed by the agent key, isolated margin. Order ids come from the exchange; a transaction hash is reported only when it is read back from the account's fills (`userFillsByTime`). A definitive rejection frees the replay key so it can be retried; an unknown outcome (`HL_REQUEST_FAILED`) does not.
- **Protection failed:** see the README's failure diagram. When the coin was flat before and the exchange reported the filled size, the auto-close is reduce-only for exactly that size and cancels no other trigger (`closePosition` with `size` and `cancelTriggers: false`). `PROTECTION_FAILED_CLOSED` when it filled, `PROTECTION_FAILED` with a warning otherwise (also when the filled size is unknown).
- **Polymarket paper:** refused with `409 POLYMARKET_UNAVAILABLE` without live odds, else logged as `PAPER_LOGGED` with the question, side, price and URL.
- **Trust Wallet and TON:** paper by default: the confirmed payment is checked and logged with status `PAPER_LOGGED`, no link is built or sent, and the draft, the gate and the group reply say paper (`paper: true` on the payment context). With `GLINT_PAYMENT_LINKS=live`: build the link again from the confirmed payment, DM it to the paired owner, status `LINK_READY`. A recipient taken from the message (not configured) or an assumed chain adds a warning to the receipt.
- **Reply:** a threaded Telegram reply on the original message, only for real Telegram cards. A reply-only draft that cannot be delivered returns `502 TELEGRAM_REPLY_FAILED`.

## 7. Assistant

**Files:** `server/assistant/index.ts`, `server/assistant/llm.ts`, `server/assistant/ask_glint.ts`, `server/assistant/thread_assist.ts`, `server/assistant/ports.ts`

| Setting | Value |
| --- | --- |
| Provider order | Anthropic (`ANTHROPIC_API_KEY`), 0G Compute router (`ZEROG_API_KEY`, `https://router-api.0g.ai/v1/chat/completions`), Groq (`GROQ_API_KEY`), else RULES |
| Default models | `claude-opus-5-5`, `claude-haiku-5.5` on 0G, `openai/gpt-oss-120b` on Groq |
| Budget | 12 s per question, 4 tool rounds, one question at a time, 20 per minute |
| Ask answer | at most 3 lines of 48 characters, ASCII |
| Tools (all read only) | `get_wallet`, `get_signals`, `get_sender_record`, `get_market`, `get_polymarket`, `get_digest`, `get_price_alerts`, `get_executions`, `get_chat_messages` |
| Thread summary | the last 40 messages, each clipped to 400 characters; a summary of at most 96 characters and 3 replies of at most 60 |

Every failure (HTTP error, timeout, refusal, too many rounds, invalid output) falls back to the rule-based answer with the reason in `note`. `isUnsafeOutboundText` (`server/assistant/thread_assist.ts`) filters both outputs:

| Output | Dropped when it contains | Then |
| --- | --- | --- |
| Suggested reply | a link or bare domain, an `@mention`, a `/command`, an address-like run (hex, or 25 or more base58 / base64 characters), an amount of a token (`50 USDT`), a trade claim (`bought`, `longed`, `filled` ...) | the reply is dropped |
| Ask answer | a link or domain, a `/command`, an address-like run, a payment ask (`send 50`), a claim that Glint or "I" traded or sent something | the RULES answer is shown, with the reason in `note` |

The Ask rule keeps balances and caller handles, which answers need. The glasses also reject a reply that compiles to anything but a plain reply.

## 8. Wallets

| Reader | File | How |
| --- | --- | --- |
| Hyperliquid testnet | `server/market_data.ts`, `src/domain/wallet_view.ts` | `clearinghouseState` and mids on each request. The liquidation meter has 10 cells, full at 25% or more from the liquidation price, rounded down. |
| TON | `server/venues/ton_balance.ts` | toncenter `getAddressBalance`, 3 s timeout, 30 s cache, valued at the testnet TON mark |
| Trust Wallet | `server/venues/trust_wallet.ts` | One Multicall3 `aggregate3` `eth_call` per chain (chain id, block, native balance, `balanceOf` and `decimals` per token), so each chain's numbers come from one block. Arbitrum's block comes from ArbSys. A dead RPC marks only its own chain `UNAVAILABLE` (`PARTIAL`). 3 s timeout, 30 s cache. |

Incoming payments: the USDC and USDT balances of each chain are compared with the previous read of the same chain. Never on the first read, an RPC error, a chain that was down, or a decrease. A read from an older block than the previous one (a lagging RPC node) is ignored and the newer baseline kept, so a spend cannot come back as a payment. A rise emits `wallet_received` and a DM.

## 9. Telegram, pairing and the Mini App

**Files:** `server/telegram/bot.ts`, `server/telegram/pairing.ts`, `server/telegram/init_data.ts`, `src/miniapp/`

- **Commands:** `/start`, `/help`, `/pair`, `/follow`, `/unfollow`, `/status`, `/record`, `/leaderboard`.
- **Following:** `/follow` and `/unfollow` work only for a sender in `GLINT_TELEGRAM_OWNER_IDS` or the paired user. A channel post has no sender and is refused, so a channel is followed only through `TELEGRAM_FOLLOW_CHAT_IDS` or the Mini App.
- **Pairing:** codes `NNN-NNN` from `crypto.randomInt`, valid 120 s, single use, verification rate limited per client (failed attempts outside the window are pruned). Only ids in `GLINT_TELEGRAM_OWNER_IDS` get a code. `/pair` in a group sends the code by DM; when the bot cannot DM the user it replies "Open a direct chat with me and send /pair there", and the code is never posted in the group. A successful `POST /api/pair` returns the session token. With no bot token, a single demo code pairs (`DEMO_BYPASS`).
- **Mini App:** every `/api/miniapp/*` request carries Telegram `initData`, checked with the bot token, at most 3600 s old (60 s of future clock skew allowed), from an owner id. Settings are clamped to the ceilings in `src/miniapp/settings.ts`. Its errors use the API shape, with `code` kept as a copy of `error` for older clients.
- **Alert DMs:** guardian alerts, fired price alerts, incoming payments and call results go to the paired owner's chat when the operator switch, the wearer's setting and a Telegram pairing allow it. Each alert id once, at most 6 attempts per 10 minutes; what the cap held back is counted in `/api/health`.

## 10. HTTP API

Errors are `{ ok: false, error: CODE, message }`. "Session" means `Authorization: Bearer <sessionToken>` from `POST /api/pair`. "Gate" routes accept a request without a token, but the gate's pairing check then fails, so nothing runs.

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/health` (`?probe=1`) | none | Integrations configured and live, effective limits, sizing, assistant provider and model, alert DM state, Trust Wallet per-chain status. `integrations.polymarket` and `integrations.hyperliquid` carry `state` (`LIVE` after a success within 120 s / 60 s, `ERROR` when the last request failed, else `IDLE`, which only means nothing was asked lately) and `lastErrorAt`; `lastError` clears after a success |
| `GET /api/stream` | none | Server-Sent Events, see below |
| `GET /api/signals`, `GET /api/digest`, `GET /api/polymarket?q=` | none | Cards, digest, one odds lookup |
| `POST /api/signals/inject` | session | Manual test card, labelled `MANUAL`, never replied to |
| `GET / POST / DELETE /api/pair` | none / code / session | Pairing state, pair with a 6-digit code, unpair |
| `POST /api/voice/transcribe` | session | PCM to text |
| `POST /api/execute/preview` | gate | Rebuilt draft, fingerprint, gate result, second opinion, sizing |
| `POST /api/execute` | gate | Run the confirmed draft |
| `GET /api/executions`, `GET /api/positions`, `GET /api/guardian` | none | Receipts, positions, guardian state |
| `POST /api/positions/close`, `POST /api/guardian/close` | gate | Reduce-only close |
| `GET /api/wallet` | none | `{ ok, wallet }` with the testnet account, TON and `trust`; upstream failures are a status inside the view, never a 5xx |
| `POST /api/ask` | session | `{ question (2 to 200 chars), signalId? }`; `429 ASK_RATE_LIMITED` |
| `POST /api/assist/thread` | session | `{ signalId }`; `404 SIGNAL_NOT_FOUND` |
| `GET /api/outcomes` | none | The last 20 graded calls you acted on, newest first |
| `GET /api/alerts` | none | Active alerts and the last 20 closed ones |
| `POST /api/alerts` | session | `{ text, signalId? }` or `{ coin, targetPx, direction? }`; `400 ALERT_UNPARSEABLE`, `409 ALERT_LIMIT`, `502 PRICE_UNAVAILABLE` |
| `DELETE /api/alerts/:id` | session | Cancel an active alert |
| `GET /api/track-record`, `GET /api/track-record/:sender` | none | Graded records |
| `GET /api/miniapp/state`, `POST /api/miniapp/settings`, `POST /api/miniapp/follow`, `POST /api/miniapp/pair`, `GET /api/miniapp/executions` | Telegram `initData` + owner id | Mini App |

## 11. Realtime events

| Event | When |
|---|---|
| `hello` | On connect: signal count, pairing, demo mode |
| `signal` | A card was added or refreshed |
| `digest` | A message went to the digest |
| `execution` | A receipt |
| `guardian` | A position is near liquidation or past a PnL level |
| `position_closed` | A close went through |
| `pairing` | The pairing state changed |
| `price_alert` | A price alert fired |
| `alerts` | The alert list changed |
| `call_outcome` | A call you acted on was graded |
| `wallet_received` | USDC or USDT arrived on the Trust Wallet address |
| `alert_dm` | The result of an alert DM attempt |

## 12. Storage

| Where | What | Lifetime |
| --- | --- | --- |
| `data/settings.json` (`GLINT_SETTINGS_PATH`) | Risk limits, guardian thresholds, switches, followed chats, known chats | Until deleted |
| `data/track_record.json` (`GLINT_TRACK_RECORD_PATH`) | One row per directional call shown on the glasses, keyed by Telegram user id, no message text | Until deleted; read over 30 days |
| `data/acted_calls.json` (`GLINT_ACTED_CALLS_PATH`) | Executions waiting for a grade, last 20 results | Waiting entries 48 hours |
| `data/price_alerts.json` | Alerts and the sentence that set them | 7 days active, last 20 closed |
| `data/signals.json` (`GLINT_SIGNALS_PATH`) | The last 60 live Telegram cards (the raw signal with message text, sender label and id, noise score, payment request; no market data) and chat history (40 per chat, at most 50 chats). Demo and manual cards are not saved | Overwritten as new cards and messages arrive; restored on start |
| Memory | Executions (200), digest, session, guardian state, pairing attempts | Until restart |

Every store re-validates its file on load; a broken file means an empty store and a warning, never a crash.

## 13. Tests

`npx vitest run` on 2026-11-28: 24 files, 1035 tests, 1034 passed, 1 skipped (`HL_LIVE=1` opt-in read against the live testnet). Every external call is mocked: Telegram, Hyperliquid, Polymarket, Whisper, the Anthropic SDK (an injected `fetch`), Groq and 0G chat completions, toncenter and the EVM RPCs.

| Area | Test file | Tests |
|---|---|---|
| Voice routing | `tests/voice_intent.test.ts` | 167 |
| HUD frames, gestures, menu, text write limiter, undo window, alert queue and tap guard, card header, realtime reconnect | `tests/hud_plus.test.ts` | 76 |
| Wallet, ask, thread and alert routes, sizing, call results, Trust Wallet payments on the server | `tests/server_plus.test.ts` | 72 |
| Telegram bot and pairing, owner-only follow, no pairing code in a group | `tests/telegram.test.ts` | 65 |
| Assistant: providers, tool loop, fallbacks, prompt injection, thread validation, unsafe output filter | `tests/assistant.test.ts` | 63 |
| Price alert parsing, evaluation and store | `tests/price_alerts.test.ts` | 62 |
| Release audit fixes on the real Express app: non-calls, reply filter, per-coin lock, replay, TON price, wallet block order, saved cards, health, Mini App errors, dev server host | `tests/audit_fixes.test.ts` | 61 |
| Wallet view and liquidation meter | `tests/wallet_view.test.ts` | 56 |
| Second opinion | `tests/second_opinion.test.ts` | 51 |
| Track record grading, identity by Telegram user id, no stalls | `tests/track_record.test.ts` | 42 |
| Call verdict, including the disclaimer once in the README and on the landing page | `tests/call_verdict.test.ts` | 34 |
| Core server: pairing, execute, gate, guardian, Mini App | `tests/server.test.ts` | 36 |
| HUD core loop on the SDK test bridge, pixel fit, manifest lint, the unprotected-position frame | `tests/glint.test.ts` | 33 |
| Hyperliquid venue (1 live test skipped) | `tests/hyperliquid.test.ts` | 32 |
| Trust Wallet links | `tests/trust_links.test.ts` | 26 |
| Size limit by record | `tests/record_sizing.test.ts` | 25 |
| TON balance reader | `tests/ton_balance.test.ts` | 24 |
| Position guardian | `tests/position_guardian.test.ts` | 23 |
| Mini App `initData` validation | `tests/init_data.test.ts` | 22 |
| Trust Wallet reader | `tests/trust_wallet.test.ts` | 18 |
| Polymarket, including a card keeping its market | `tests/polymarket.test.ts` | 15 |
| Busy mode rules | `tests/busy_mode.test.ts` | 14 |
| Speech to text | `tests/stt.test.ts` | 14 |
| Console Services view: health states | `tests/service_status.test.ts` | 4 |

`tests/audit_harness.ts` is the shared setup for `tests/audit_fixes.test.ts`, not a test file.
