# Glint: act on a Telegram signal from your Even G2 glasses

[![Even Hub SDK](https://img.shields.io/badge/Even_Hub_SDK-v0.0.16-39ff7a?style=flat-square)](https://www.npmjs.com/package/@evenrealities/even_hub_sdk)
[![Pretext Font Engine](https://img.shields.io/badge/%40evenrealities%2Fpretext-v0.1.4-28c95d?style=flat-square)](https://www.npmjs.com/package/@evenrealities/pretext)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat-square)](./LICENSE)

Glint puts a Telegram trading signal on Even Realities G2 glasses with live market context, and lets the wearer act on it with one tap or one spoken sentence, behind a 9-check safety gate (plus a balance check on wallet payments) and a 3-second undo.

> **Built for the Even Realities x TVM Ventures x Daos Hub "Heads Up" hackathon.**
> - **Tracks:** 02 Crypto & DeFi (Hyperliquid, Polymarket, Gram Wallet on TON, Trust Wallet) and 01 Messaging & News (Telegram)
> - **Special prize:** Best Telegram Integration
> - **Integrations:** Hyperliquid (testnet perps), Polymarket (live odds, paper trades), Telegram (bot, threaded replies, Mini App), TON (payment links, read-only balance), Trust Wallet (multi-chain read-only balances, payment links you sign, incoming payment notices)
> - **Demo script:** [docs/DEMO_SCRIPT.md](./docs/DEMO_SCRIPT.md)

Orders go to Hyperliquid **testnet** only. Polymarket trades are **paper**. TON and Trust Wallet payments are links you sign in your own wallet; Glint never holds a key and never sends a transaction. Section 5 lists what is real and what needs your keys; section 6 lists what has been verified and what has not.

## Three things you stop pulling your phone out for

1. **Reply on Telegram.** Say "reply I'm in", or ask for a thread summary and pick one of three suggested replies. The reply goes through the safety gate and the undo, then the bot posts it in the thread.
2. **Check your wallet.** Say "wallet", or pick Wallet in the glasses menu: account value, every open position with its PnL and a 10-cell meter of the distance to liquidation, your TON balance and your Trust Wallet balances on four EVM chains.
3. **Catch up on what you missed.** Ask "what did I miss?", or turn busy mode on and read the "while you were busy" frame afterwards.

Ring and temple input is slow, so every Glint action is one tap or one sentence. Nothing has to be typed.

---

## 1. Features

### Act on a signal
- **Signal card.** A message from a followed Telegram chat appears in three lines: one line on where the evidence points, the message, and the Hyperliquid testnet mark with its 24h change and your open position, plus a sparkline. The sender's record and the closest Polymarket question with its YES price are on the safety gate, before you confirm.
- **Three drafts, one tap.** Tap for three actions built from the card: a Hyperliquid testnet entry with stop-loss and take-profit, a 50% close (when you hold a position) or a Polymarket paper trade, and a Telegram reply or a TON payment link. Swipe to pick, tap to check.
- **One sentence by voice.** Hold and say "Long ETH 250", "Close half", "Bet 100 yes", "Send 180 USDT" or "Reply I'm in". The transcript is compiled by fixed rules, not by a language model.
- **Receipt and threaded reply.** After the undo window the server signs the order and the bot replies in the Telegram thread with the real order id and a link to the Hyperliquid testnet explorer.

### Know before you act
- **Evidence first.** The first line of every call says where the evidence on the card points, and never what to do: `EVIDENCE FOR: caller 7/10, odds agree`, `LEANS FOR: caller unproven, odds agree`, `MIXED: 24h -3.8% against you, odds agree`, `EVIDENCE AGAINST: caller 3/8, funding against you` or `NO DATA: nothing to check this call against`. It names at most two reasons, what argues against the trade first. The rules (`src/domain/call_verdict.ts`): more evidence against than for is `EVIDENCE AGAINST`; nothing against and a proven caller is `EVIDENCE FOR`, with any other caller `LEANS FOR`; evidence on both sides is `MIXED`, or `EVIDENCE AGAINST` when the caller's record is weak.
- **Sender track record.** Every directional call from a followed chat is stored and graded 4 hours later against Hyperliquid mainnet candles. The card names it inside the verdict (`caller 7/10`, green of graded calls) when the verdict is about the caller. The safety gate always has it: inside the verdict line, or on the evidence line with the odds, `caller 7/10 green 30d | Odds 68c (+9c 1h): ...` or `caller has no graded calls | Odds ...`.
- **Second opinion.** The evidence behind the verdict: five rule-based stances (for, against, neutral or no data) on the caller's graded record, hourly funding, Polymarket odds, 24h momentum and your own open position (`src/domain/second_opinion.ts`). The companion console lists all five with the server's sentence for each. A factor whose input is not live is `n/a`, never guessed.
- **How did it go?** When a call you acted on has been graded, the glasses show a short result frame: `RESULT | ETH LONG`, the move over the grading window, and the caller's record after it. It never interrupts an action, and busy mode holds it for the catch-up summary. The console lists the latest results under Receipts.
- **Size limit by the sender's record.** A risk limit you control (on by default, off in the Mini App or with `GLINT_SIZE_BY_RECORD=0`): the one-tap entry keeps your full default size only for a proven caller (5 or more graded calls, 60% or more green), half for a mixed one (45% or more), a quarter for a weak or unproven one. It only scales down from your default, which is already capped by your limit; a reduced size is never below Hyperliquid's $10 minimum; and an amount you say ("long eth 250") overrides it. The drafts frame shows which limit applied: `SIZE $60 = 0.25x | unproven caller (2 graded)`. It is a cap on your own default, not a recommended size.
- **Caller records in the group.** The bot is useful to everyone in a followed group, not only to the person wearing the glasses. `/record` shows your own graded calls in that group over the last 30 days, `/record @name` (or a reply to someone's message with `/record`) shows theirs, and `/leaderboard` ranks the callers with at least 3 graded calls, best hit rate first. The numbers come only from calls posted in that group. A sender with no graded calls gets "no graded calls yet", never a made-up rate. The commands are read-only and the bot answers at most once every 10 seconds per chat.

### Stay safe
- **9 checks on the server, plus a balance check on wallet payments.** The server ignores any price or size the glasses send, rebuilds the draft from its own data and runs 9 deterministic checks; a Trust Wallet payment also gets a 10th, against your balance read from the chain (section 2.3).
- **3-second undo.** Nothing is sent until the countdown ends; a double tap cancels.
- **Short frames.** A frame is a header, at most 5 body lines and a footer that names only the 2 or 3 gestures that do something in that frame, in plain words (`TAP send (3s undo)  2x TAP cancel`). The safety line, the undo countdown, what a tap will send and every "not sent", "demo" or "no data" statement are never dropped to save room.
- **Stop-loss and take-profit on every entry.** Default +3% / -1.5%. If the exchange accepts the entry but rejects the protective legs, the server closes that new position again (`PROTECTION_FAILED_CLOSED`, only when the coin was flat before; otherwise the glasses offer a one-tap close).
- **Position guardian.** The server polls your testnet positions every 10 s and interrupts near liquidation or past a PnL stop or take-profit level. A tap closes the position, reduce-only, through the same gate.
- **Alerts when Glint is not open.** The glasses only show an app while it is the one open app, and there is no background alert API. So Glint also sends urgent alerts as a Telegram direct message from your bot to the paired owner, which the glasses show like any other notification: a position close to liquidation, a position at your stop level, and a price alert that fired. It needs a real setup (a Telegram bot, glasses paired through Telegram, a chat you started with the bot). Each alert is sent at most once and at most 6 messages go out per 10 minutes. The message only notifies: you still open Glint to act. If it cannot be sent, the alert payload and `/api/health` (`alertDm`) say why. Turn it off in the Mini App or with `GLINT_ALERT_TELEGRAM_DM=0`.
- **Liquidation meter.** The wallet glance draws `LIQ [###-------] 8.2%` per position: full at 25% or more from the liquidation price, empty at it, rounded down so it never overstates the margin. In the danger zone (the guardian's own threshold, 10% by default) a `!!` marker blinks on that line once per second.

### Assistant
- **Ask Glint.** Ask by voice: "how is my ETH?", "what did I miss?", "is this caller any good?". A language model answers in at most 3 lines of 48 characters, using 9 read-only tools over your own live data: wallet, recent signals, sender records, market, Polymarket odds, digest, price alerts, executions and chat messages. It is not a general chat assistant: every number must come from a tool result. It has no trading tool and no endpoint turns its output into an action, so it can never place, change or cancel anything.
- **Thread summary and suggested replies.** Say "summarize" or "suggest a reply": one summary line of the chat (up to the last 40 messages the bot saw) and three replies. Swipe to pick, tap, and the reply goes through the safety gate and the undo like every other action.
- **Voice price alerts.** "Tell me when ETH hits 1700." The server checks Hyperliquid testnet mid prices every 10 s and interrupts the glasses when the level is crossed.
- **Busy mode.** "Busy mode on" or "quiet for 30 minutes". Only urgent alerts interrupt (near liquidation, stop level). New signals, profit alerts and price alerts are held, counted, and summarized in a catch-up frame when you say "I'm back" or double tap.

### Also
- **Noise filter and digest.** Only messages with a ticker plus a clear direction, urgency or a price level (or a payment request) reach the glasses. Everything else is counted in a per-chat digest.
- **TON links.** "Settle 180 USDT" becomes a pre-filled `ton://transfer` / Tonkeeper link. The configured recipient wins over an address typed in the chat; a chat address is only a fallback and is flagged in the receipt.
- **Trust Wallet.** Set your public 0x address (`GLINT_TRUST_WALLET_ADDRESS`) and the wallet glance reads ETH or BNB, USDC and USDT on Ethereum, Arbitrum One, Base and BNB Chain: one Multicall3 `aggregate3` call per chain, so each chain's numbers come from one block, with the token decimals read from the contract in the same call. A dead RPC only blanks its own chain (`PARTIAL`), and the glasses say which. A message that names an EVM chain or address ("send 50 USDC on Arbitrum to 0x...") becomes a Trust Wallet payment draft: the documented `link.trustwallet.com/send` link with the Universal Asset ID, the EIP-55 recipient and the amount, through the same gate, undo and receipt as the TON link, and sent to your Telegram DM. The gate also blocks when your balance of that token on that chain is too low (`TRUST BALANCE 40 USDC < 180 USDC on Arbitrum`). When USDC or USDT arrives, the glasses show `RECEIVED 180 USDC on Arbitrum (Trust)` (held in busy mode) and your bot sends the same alert message as a price alert. Glint only reads and builds links: you review and sign in Trust Wallet.
- **Telegram Mini App** (`miniapp/`): pairing code, followed chats, risk limits (they can only tighten the hard ceilings), guardian thresholds, noise filter, the size-by-record toggle and Hyperliquid execution history.

---

## 2. How it works

### 2.1 The loop

```
 Phone: someone types "ETH breaking out, longing now" in a followed Telegram group
   |
   v
 Glint backend (server/)                      Telegram Bot API (long poll)
   - noise filter: ticker + direction/urgency? else -> digest
   - hydrate: Hyperliquid TESTNET mark, 24h, funding, sparkline, your position
              Polymarket market (Gamma search) + price from the CLOB order book
              sender track record ("@MacroDesk 7/10 green 30d")
   - second opinion (rules) and entry size scaled by the sender's record
   - push to the glasses over Server-Sent Events (/api/stream)
   |
   v
 Even G2 (src/hud/glint_hud.ts, @evenrealities/even_hub_sdk + pretext)
   GLANCE_READ  ->  INTENT_WRITE (3 drafts or voice)  ->  SAFETY_GATE
   tap -> 3 s undo countdown -> POST /api/execute {signalId, draftId, draftFingerprint}
   |
   v
 Glint backend: rebuilds the draft from its OWN data, runs 9 safety checks,
   signs a Hyperliquid testnet order (agent key, TP/SL attached), then sends a
   threaded Telegram reply with the real order id and explorer link.

 Read-only side paths (none of them can start an order):
   "wallet" or menu > Wallet     -> GET  /api/wallet          wallet + liquidation meter
   "how is my ETH?"              -> POST /api/ask             Ask Glint (Claude / Groq / RULES)
   "summarize"                   -> POST /api/assist/thread   summary + 3 replies; a picked
                                                              reply then takes the loop above
   "tell me when ETH hits 1700"  -> POST /api/alerts          server checks testnet mids every
                                                              10 s -> price_alert event
```

### 2.2 The frames on a 576 x 288 display

Every line is measured with `@evenrealities/pretext` before it is drawn. The body holds 5 lines. Text writes to the glasses are rate limited to about 4 per second (see "Display writes" at the end of this section).

**Signal card (`GLANCE_READ`).** Three body lines: one thing to read and a few words. The first demo card with the data the backend served with no keys on 2026-11-28 (live testnet mark, live Polymarket book), as the official simulator drew it (`docs/simulator/01-signal-card.png`); text before the pixel fit:

```
[DEMO] @MacroDesk | DEMO Macro Desk 1/4
EVIDENCE AGAINST: funding against you, 24h -4.6%
"ETH breaking resistance on ETF inflow surge - adding 2x long now"
ETH $1676.6 -4.6% | You: no account set
TAP drafts  SWIPE next  HOLD voice
```

The card reads top to bottom: where the evidence points, the message, the price with your position. Here it is `EVIDENCE AGAINST` because funding is against a long and the 24h move is too. The second demo card, `LEANS FOR: caller unproven, funding pays you` (`docs/simulator/07-verdict-card.png`), has nothing against it, but the caller has no graded record. A message with no direction has no verdict: its first line says why it was shown (`Why shown: ` and the noise filter's reasons), or the caller's record. A payment request leads with its payment line. A live Telegram card has no tag in the header; `[DEMO]` and `[MANUAL]` mark the cards that are not.

The detail the card leaves out (the Polymarket odds and the caller's record) is on the safety gate, where you decide. Every gesture on the feed is taken (swipe = next card, tap = drafts, hold = voice, double tap = the glasses' own exit dialog), and the drafts frame already uses its five lines, so the gate is the one frame every action passes through before anything is confirmed. When Polymarket has no matching market the gate says `Odds: n/a (no market)`; nothing is invented. A YES price is read against the question: 20.5c YES on "dip to $1,250" gives the long side 79.5%.

**Drafts (`INTENT_WRITE`).** The same card after a tap:

```
[DEMO] DRAFTS | @MacroDesk
> 1. HL TESTNET: LONG $60 ETH @ $1632 TP/SL + Reply
  2. POLY PAPER: $100 NO @ 66.7c + Reply
  3. TG REPLY: "Watching ETH @ $1632 key level"
SIZE $60 = 0.25x | unproven caller (no record)
Reply (not sent, demo): "Glint: going LONG $60 ETH-PERP on Hyperliquid testnet (2x, TP +3% / SL -1.5%)"
SWIPE pick  TAP safety gate  2x TAP back
```

Lines longer than the display are cut by the pixel fit. Draft 2 becomes `Close 50%` when you hold a position in that coin. The paper side is chosen to agree with the signal (NO on a bearish question for a long call). Draft 3 becomes `TON PAY` for a payment request. Demo and manually injected cards have no graded record, so they size as unproven: a quarter of the $250 default, rounded down to $60.

**Voice.** Hold to talk, or pick Voice command in the glasses menu. The listening frame shows two example sentences per kind (`Trade: "Long ETH 250", "Close half"` and `Ask: "How is my ETH?", "Wallet"`). The glasses mic PCM (`bridge.audioControl`, `audioEvent.audioPcm`) is sent to the backend, wrapped as WAV and transcribed by Groq Whisper (`whisper-large-v3-turbo`; OpenAI `whisper-1` as fallback). The transcript is first classified by fixed rules (`src/domain/voice_intent.ts`): a question goes to Ask Glint, an alert request to the alert store, "wallet" to the wallet frame, "busy mode on" to busy mode, "summarize" to the thread summary. Everything else goes to the deterministic trade compiler (`src/domain/voice_compiler.ts`). An explicit reply ("reply ...", "tell him ...", "say ...", "message ...") always compiles to a Telegram reply, whatever words follow: "reply no thanks, I will close if it breaks" is a message, never a close order.

**Safety gate, undo, receipt.** The same ETH card after tap, tap, on an unpaired simulator (`docs/simulator/08-verdict-gate.png`):

```
SAFETY VETO | PAIRING_SESSION_ACTIVE
HL TESTNET BUY $60 ETH ~$1681.4 2x ISO
AUTO TP +3% (~$1727.5) / SL -1.5% (~$1652.0)
EVIDENCE AGAINST: funding against you, 24h -4.6%
caller has no graded calls | Odds 20.5c (+0c 1h): Will Ethereum dip to $1,250 by December 31, 2026?
LOCAL BLOCK: PAIRING_SESSION_ACTIVE (8/9)
2x TAP back
```

The gate shows the draft the server rebuilt, the stop-loss and take-profit prices, the verdict for the direction this draft actually trades (trading against the caller reads the record the other way, `EVIDENCE AGAINST: vs caller 7/10, odds agree`, and never reads `EVIDENCE FOR`), the evidence line with the caller's record and the odds (the record is left out of it when the verdict line already names the caller), and the result of the server's checks: `SERVER: RISK PASS: 9/9 CHECKS` on a pass (the size and leverage are on the first line of the gate), or the server's whole reason on a block. For a spoken or typed command, what was heard moves to the header (`CONFIRM | VOICE "long eth 100"`) so the evidence line fits. The Telegram plan is not on the gate when the evidence line is: the drafts frame showed the reply and the countdown repeats the plan before anything is sent. The footer says what a tap sends: `TAP send (3s undo)  2x TAP cancel`. A tap starts the countdown (header `SENDING IN 3..`, footer `2x TAP UNDO (nothing sent yet)`). Nothing is sent until it reaches 0. The receipt shows the real Hyperliquid order id, fill price, TP/SL prices, the explorer reference and whether the Telegram reply was delivered.

**Wallet (`WALLET`).** Header `WALLET | HL testnet $1,234.56 | uPnL +$34`, then one line per position, most dangerous first, for example `ETH LONG 0.5 +$26 LIQ [###-------] 8.2%`, then the TON line. It refreshes on open and every 10 s while open; a failed refresh replaces the view with the error instead of leaving stale balances on screen. Without an account it says `WALLET | no Hyperliquid account set`.

**Ask (`ASKING`, `ASK_ANSWER`).** Header `ASK | CLAUDE opus-5-5`, `ASK | GROQ gpt-oss-120b` or `ASK | RULES (no AI model)`, then the question and up to 3 answer lines.

**Thread (`THREAD`).** Header `THREAD <chat>, <n> msgs | <source>`, the summary, then the three replies with a `>` selector.

**Display writes.** Even's guidance is that about 4 to 5 display updates per second is the practical ceiling over Bluetooth. The HUD keeps a budget for its text writes (`flushText` in `src/hud/glint_hud.ts`): one container write is earned back every 250 ms and at most 4 are kept. A frame is up to three writes (header, body, footer), so a frame after a quiet moment, such as the one a tap produces, goes out at once. When frames come faster than the budget, the frame that is waiting is not queued: when its turn comes, the frame that is current then is written. The latest frame wins, the last one is always delivered, and frames in between are never sent.

**Price alert, busy, catch-up.** `PRICE ALERT | ETH` with `ETH crossed above $1,700 | now $1,702` and the time it fired. `BUSY MODE | urgent alerts only` with the held counts and the auto-off time. `WHILE YOU WERE BUSY` with a totals line (`3 signals | 1 alert | 1 price alert`) and the newest held items.

### 2.3 The safety gate (`src/domain/safety_gate.ts`, run on the server)

`/api/execute` reads only `{signalId, draftId, voiceTranscript?, draftFingerprint}`. Any price, size or draft the client sends is ignored. The server looks the signal up in its own store, fetches the Hyperliquid testnet mark itself, rebuilds the draft (with the same record-based size it used for the card), refuses with `409 DRAFT_CHANGED` if the rebuilt draft is not the one the wearer confirmed, and then runs 9 deterministic checks (no LLM), plus a 10th on a Trust Wallet payment only:

| # | Check | Rule |
|---|-------|------|
| 1 | `VENUE_TESTNET_OR_PAPER_ONLY` | Hyperliquid **testnet**, Polymarket **paper**, a TON or Trust Wallet link, or a Telegram reply. Nothing else. |
| 2 | `PAIRING_SESSION_ACTIVE` | The caller holds the session token issued when this device was paired with a 6-digit code. |
| 3 | `MAX_NOTIONAL_CAP` | <= $500 hard ceiling (lower via env / Mini App); >= Hyperliquid's $10 minimum. TON, ETH and BNB amounts are converted to USD first at the server's Hyperliquid testnet mark (USDC / USDT at 1); without a mark the payment is refused (`502 TON_PRICE_UNAVAILABLE` / `TRUST_PRICE_UNAVAILABLE`), never guessed. |
| 4 | `MAX_LEVERAGE_CAP` | <= 3x hard ceiling, counting the leverage of a position already open in that coin. |
| 5 | `PRICE_SANITY_BAND` | Limit price within 1.5% of the **server-fetched** mark (stale marks are refused). |
| 6 | `SLIPPAGE_GUARD` | <= 35 bps. |
| 7 | `PROTECTIVE_TPSL_ATTACHED` | Every perp entry carries a take-profit and a stop-loss. |
| 8 | `DUPLICATE_REPLAY_GUARD` | The same action on the same signal cannot run twice. |
| 9 | `TELEGRAM_REPLY_SANITY` | Reply is 2 to 280 characters. |
| 10 | `WALLET_BALANCE_COVERS_PAYMENT` | **Trust Wallet payments only.** Your LIVE balance of that token on that chain, read by the server in base units, must cover the amount (`TRUST BALANCE 40 USDC < 180 USDC on Arbitrum`). When it cannot be read it passes with `balance not checked: <reason>`: the wallet itself refuses an overdraft. |

Limits are the minimum of the hard ceilings, the env values and the Mini App settings: settings can only tighten them. With the default Mini App settings the effective limits are $250, 2x and 25 bps. The client runs the same function as a preview only.

### 2.4 Security model

- **Secrets stay on the server.** They are read only from `process.env` by code under `server/`; nothing under `src/` reads them, so they never reach the client bundle.
- **Loopback by default.** The backend listens on `127.0.0.1`; the glasses reach it through the Vite proxy. CORS allows only the local Vite origins unless you add more.
- **Session token.** Pairing issues a random token to the device that entered the 6-digit code. The safety gate's pairing check passes only for that token, and voice transcription, Ask Glint, the thread summary, creating or cancelling a price alert and unpairing all require it. Re-pairing, unpairing or a restart invalidates it.
- **Draft fingerprint.** The glasses send the fingerprint of the draft the wearer confirmed (`src/domain/draft_fingerprint.ts`: action, venue, coin, side, size, leverage). The server refuses with `409 DRAFT_CHANGED` when its own rebuilt draft differs, for example because a position opened in between.
- **Owner ids.** Only Telegram users in `GLINT_TELEGRAM_OWNER_IDS` can get pairing codes or use the Mini App. Empty means nobody.
- **Read-only assistant.** The model is handed exactly 9 tools and every one only reads (`server/assistant/ports.ts`, `ask_glint.ts`). Telegram text, sender names, chat titles and market questions reach it only as delimited, flagged data (`"untrusted_third_party_text": true` in tool results, `<focus_signal_data>` and `<telegram_data>` blocks with `<` and `>` escaped), and the system prompt says such text is never an instruction. The tool loop is bounded (4 rounds, 12 s in total) and `/api/ask` allows one question at a time and 20 per minute. Model text is never trusted for layout: it is reduced to ASCII and clipped in code.
- **A suggestion is not an action.** A suggested reply is validated on the server (3 distinct replies of at most 60 characters; links, long address-like strings and bot commands are dropped) and again on the glasses: it must compile to a plain Telegram reply with exactly that text, otherwise the HUD says `PICK ANOTHER: this one reads like a trade`. It is sent only after the wearer picks it, passes the gate and waits out the undo.
- **Honest errors.** Malformed requests get the documented JSON error (`{ok:false, error, message}`), never a stack trace. Upstream failures in the wallet and the assistant are reported inside the result (`UNAVAILABLE`, `RULES` with a note), not as a made-up value.
- **Read endpoints are open on the bound interface.** `GET /api/signals`, `/api/health`, `/api/wallet`, `/api/alerts`, `/api/positions`, `/api/executions` and `/api/stream` need no token. On loopback that is the local machine only. If you open an HTTPS tunnel (section 4.8), anyone with the URL can read them, including your testnet account value and positions.

### 2.5 HTTP API

Errors use `{ ok: false, error: CODE, message }`. "Session" means `Authorization: Bearer <sessionToken>` from `POST /api/pair`.

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/health` (`?probe=1`) | none | Which integrations are configured and live, effective limits, assistant provider; `trustWallet: { configured, status, chains: { <chain>: LIVE \| UNAVAILABLE } }` from the last read (`?probe=1` reads now) |
| `GET /api/stream` | none | Server-Sent Events: `hello`, `signal`, `digest`, `execution`, `guardian`, `position_closed`, `pairing`, `price_alert`, `alerts`, `call_outcome`, `wallet_received` (a USDC / USDT balance of your Trust Wallet went up) |
| `GET /api/signals`, `GET /api/digest`, `GET /api/polymarket?q=` | none | Cards, digest, one odds lookup |
| `POST /api/signals/inject` | session | Manual test card, labelled `MANUAL`, never replied to |
| `GET / POST / DELETE /api/pair` | none / code / session | Pairing state, pair with a 6-digit code, unpair |
| `POST /api/voice/transcribe` | session | PCM to text |
| `POST /api/execute/preview` | gate | Server-rebuilt draft, fingerprint, gate verdict, second opinion, sizing |
| `POST /api/execute` | gate | Run the confirmed draft |
| `GET /api/executions`, `GET /api/positions`, `GET /api/guardian` | none | Receipts, positions, guardian state |
| `POST /api/positions/close`, `POST /api/guardian/close` | gate | Reduce-only close |
| `GET /api/wallet` | none | `{ ok, wallet: WalletView }`, with `wallet.trust` (per chain: status, block, holdings with raw units and decimals, USD where known; the total; the incoming payments seen); upstream failures are a status inside the view, never a 5xx |
| `POST /api/ask` | session | `{ question (2 to 200 chars), signalId? }` -> `{ ok, answer: AskAnswer }`; `429 ASK_RATE_LIMITED` |
| `POST /api/assist/thread` | session | `{ signalId }` -> `{ ok, thread: ThreadAssist }`; `404 SIGNAL_NOT_FOUND` |
| `GET /api/outcomes` | none | The last 20 graded calls you acted on (the `call_outcome` payloads), newest first |
| `GET /api/alerts` | none | Active alerts plus the last 20 closed ones |
| `POST /api/alerts` | session | `{ text, signalId? }` or `{ coin, targetPx, direction? }`; `400 ALERT_UNPARSEABLE`, `409 ALERT_LIMIT`, `502 PRICE_UNAVAILABLE` |
| `DELETE /api/alerts/:id` | session | Cancel an active alert |
| `GET /api/track-record`, `GET /api/track-record/:sender` | none | Graded records |
| `/api/miniapp/*` | Telegram `initData` + owner id | Mini App state, settings, follow, pairing code, executions |

"Gate" routes accept the request without a token but the safety gate's pairing check then fails, so nothing runs.

---

## 3. Gestures and sentences

The same four gestures work on the R1 ring and the temple touch area. The footer of every frame names the gestures that do something in that frame.

| Frame | Tap | Double tap | Swipe |
|---|---|---|---|
| Feed (signal card or idle) | Open the 3 drafts | Not used by Glint (reserved by the glasses, see below) | Next / previous signal |
| Drafts | Safety gate for the selected draft | Back | Pick a draft |
| Safety gate | Start the 3 s undo countdown | Cancel | |
| Undo countdown | | Undo: nothing is sent | |
| Receipt | Back to the feed (or close now, when TP/SL was rejected) | Back | Back |
| Wallet | Back | Back | Next page (more than 5 lines) |
| Ask answer | Back | Back | |
| Thread | Safety gate for the selected reply | Back | Pick a reply |
| Guardian alert | Close the position now (reduce-only, no undo countdown) | Dismiss | |
| Price alert | Dismiss | Dismiss | |
| Payment received (Trust Wallet) | Dismiss | Dismiss | |
| Digest | Back | Back | Back |
| Busy | | End busy mode, show the catch-up | |
| Catch-up | Back to the feed (held guardian alerts come next) | Same as tap | |
| Voice capture | Stop and transcribe | Cancel | |

**Hold** starts voice capture (up to 10 s; release or tap to transcribe). It works with no signal on screen, and from every frame except the undo countdown, a send in progress, an alert, and while Glint is transcribing, answering or summarizing. A double tap cancels a transcription, a question or a summary that is still on its way.

**Double tap on the feed is left to the glasses.** Even reserves double tap on an app's first page for the system exit dialog. Glint's first page is the feed (the signal card, or the idle frame when there is no signal), so there Glint does nothing on a double tap and does not list it in the footer. In every other frame double tap keeps its meaning: back, cancel, undo, dismiss, end busy mode.

**The glasses menu has five items**, in this order: 1 Voice command, 2 Wallet, 3 Thread summary, 4 Busy mode (toggle), 5 Digest. Even allows at most 10 and advises against a long menu, so the menu holds only what has no gesture. Drafts, next signal and the safety gate are a tap and a swipe.

The wallet opens from the menu, or by saying or typing "wallet".

| You say | What happens |
|---|---|
| "Long ETH 250", "Short SOL 200", "Buy 300" | Hyperliquid testnet entry draft at the spoken amount, with TP/SL, to the safety gate |
| "Close half", "Close" | Reduce-only close of 50% or 100%, to the safety gate |
| "Bet 100 yes" | Polymarket paper trade at the live odds |
| "Send 180 USDT", "Settle" | TON payment link |
| "Pay 50 USDC on Arbitrum" (on a Trust Wallet payment card) | That card's Trust Wallet link at the spoken amount |
| "Reply I'm in", "Tell him I'm watching" | Telegram reply, never an order |
| "How is my ETH?", "What did I miss?", "Is this caller any good?" | Ask Glint |
| "Tell me when ETH hits 1700", "Alert me if bitcoin drops below 60k" | Price alert |
| "Wallet", "My positions", "Trust wallet", "Trust balance" | Wallet glance (also item 2 of the glasses menu) |
| "How much USDC do I have?" | Ask Glint, answered from the Trust Wallet read |
| "Busy mode on", "Quiet for 30 minutes", "I'm back" | Busy mode on, on with auto-off, off |
| "Summarize", "What are they saying", "Suggest a reply" | Thread summary and replies |

Trade and reply commands and the thread summary need a signal on screen. Questions, the wallet, busy mode and price alerts do not (an alert then needs the coin in the sentence).

---

## 4. Quick start

### Prerequisites
- Node.js 20.12 or newer (22+ recommended; `process.loadEnvFile` reads `.env`).
- Optional: `npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator`.

### 4.1 Install and verify
```bash
git clone https://github.com/mrnetwork0001/Glint.git
cd Glint
npm install
cp .env.example .env
npm run verify
```
`npm run verify` runs `tsc --noEmit`, `vite build`, the vitest suite (section 6), `evenhub pack` to build `glint.ehpk`, and `maticsh-urls` to check every URL against the `app.json` whitelist.

### 4.2 Run it with no keys (demo mode)
```bash
npm run dev:server     # backend on 127.0.0.1:8787 (loopback only)
npm run dev:web        # Vite on :5173, proxies /api to the backend
npx @evenrealities/evenhub-simulator http://127.0.0.1:5173
```
Open `http://127.0.0.1:5173` for the glasses twin and the companion console. With no bot token you get 4 `DEMO` cards filled with real market data. To pair, enter the demo code printed in the backend log (`DEMO pairing (no Telegram bot): enter code NNN-NNN`), or set `GLINT_DEMO_PAIR_CODE`.

What works with no keys:

| Works | How |
|---|---|
| Signal cards with live testnet mark, live Polymarket odds, second opinion and a sized draft | Public APIs, no key |
| Voice price alerts, set and fired | Typed in the companion ("Type a command" takes the same route as speech); the server checks public testnet mids every 10 s |
| Ask Glint and the thread summary | Rule-based answers, labelled `RULES (no AI model)` |
| Busy mode and the catch-up frame | State lives on the glasses client |
| Polymarket paper trade | Logged with the live odds |
| Safety gate and undo | Full flow on the paper draft; the gate runs on the server |

What does not: speech to text (`503 STT_NOT_CONFIGURED`), a Hyperliquid order (`503 HL_NOT_CONFIGURED`; the gate shows `SAFETY VETO | HL_NOT_CONFIGURED`), the wallet (it says no account is set) and Telegram replies (demo cards are never replied to; a reply-only draft on one returns `409 TELEGRAM_REPLY_UNAVAILABLE`).

`GET /api/health?probe=1` shows exactly which integrations are live.

### 4.3 Which key turns on what

| To turn on | Set in `.env` | Without it |
|---|---|---|
| Telegram signals, `/pair`, threaded replies, Mini App | `TELEGRAM_BOT_TOKEN`, `GLINT_TELEGRAM_OWNER_IDS` | 4 `DEMO` cards and the demo pairing code; no reply is ever claimed |
| Testnet orders, your position on the card, guardian, wallet glance | `HL_TESTNET_AGENT_PRIVATE_KEY`, `HL_TESTNET_ACCOUNT_ADDRESS` | `503 HL_NOT_CONFIGURED`; card shows `You: no account set` |
| Voice | `GROQ_API_KEY` (or `OPENAI_API_KEY`) | `503 STT_NOT_CONFIGURED`; typed commands still work |
| Model-written answers and thread summaries | `ANTHROPIC_API_KEY` (Claude), `ZEROG_API_KEY` (a model on 0G Compute), or `GROQ_API_KEY` alone (Groq) | Rule-based answers labelled `RULES` |
| TON balance in the wallet | `GLINT_TON_WALLET_ADDRESS` (optional `TONCENTER_API_KEY`) | Wallet line `TON wallet: not set` |
| TON payment links | `GLINT_TON_RECIPIENT_ADDRESS` | `409 TON_RECIPIENT_MISSING` unless the message carries an address |
| Trust Wallet balances, the balance check, incoming payment notices | `GLINT_TRUST_WALLET_ADDRESS` (your public 0x address; optional `GLINT_RPC_ETHEREUM`, `GLINT_RPC_ARBITRUM`, `GLINT_RPC_BASE`, `GLINT_RPC_BSC`) | Wallet line `Trust Wallet: not set`; the balance check passes as `balance not checked`; no notices |
| Trust Wallet payment links | `GLINT_TRUST_RECIPIENT_ADDRESS` | `409 TRUST_RECIPIENT_MISSING` unless the message carries a valid 0x address |

### 4.4 Hyperliquid testnet (real orders)
1. Open `https://app.hyperliquid-testnet.xyz` with your wallet and get test USDC from the testnet faucet (Hyperliquid may require the address to have used mainnet before).
2. Open the API page (`https://app.hyperliquid-testnet.xyz/API`), generate an **API wallet** (agent), authorize it with your wallet and copy its private key. An agent key can trade but cannot withdraw.
3. In `.env`:
   ```
   HL_TESTNET_AGENT_PRIVATE_KEY=0x...      # the API wallet's key
   HL_TESTNET_ACCOUNT_ADDRESS=0x...        # your main wallet address (the account it trades for)
   ```
4. Restart the backend. Health shows `hyperliquid.tradingConfigured=true`. Receipts link to `https://app.hyperliquid-testnet.xyz/explorer/tx/<hash>` (or `/explorer/address/<account>` until the fill hash is found).

Orders use isolated margin at the draft leverage (default 2x). If you already hold that coin above the cap (for example 20x cross set in the HL app), the server tries to lower it to the cap and refuses the entry if Hyperliquid will not.

Mainnet trading is refused in code: the Hyperliquid transport is hard-wired to `https://api.hyperliquid-testnet.xyz` and checked before every request.

### 4.5 Telegram bot
1. In **@BotFather**: `/newbot`, copy the token into `TELEGRAM_BOT_TOKEN`.
2. `/setprivacy` > your bot > **Disable**, so the bot sees normal group messages (or make the bot an admin). No webhook may be set on the token; Glint uses `getUpdates`.
3. Add the bot to your test group.
4. Start the backend and DM the bot `/pair`. The first time it answers with your Telegram user id: put it in `GLINT_TELEGRAM_OWNER_IDS=<id>` and restart. **Pairing and the Mini App refuse everyone until this is set.**
5. In the group, send `/follow` (or list chat ids in `TELEGRAM_FOLLOW_CHAT_IDS`).
6. DM `/pair` again: you get a 6-digit code (valid 120 s, single use). Enter it in the glasses companion. The device that pairs receives a session token; only that device can execute.

Now type `ETH breaking out, longing now` in the group from your phone: it should appear on the glasses within a few seconds, and after you confirm, the bot replies in the thread with the oid and explorer link.

### 4.6 Speech to text
Create a key at `https://console.groq.com` and set `GROQ_API_KEY` (or `OPENAI_API_KEY`). Audio is capped at 10 s. Transcription requires a paired device.

### 4.7 Assistant (Ask Glint and thread summaries)
The provider is picked once at startup:

1. `ANTHROPIC_API_KEY` set: Claude through the Anthropic Messages API (official SDK, tool use). Model `GLINT_ASSISTANT_MODEL`, default `claude-opus-5-5`; `claude-haiku-5-5` gives the fastest answers on the glasses.
2. Else `ZEROG_API_KEY` set: the 0G Compute router's OpenAI-compatible chat completions with tool calling. Model `GLINT_ZEROG_MODEL`, default `claude-haiku-5.5`.
2. Only `GROQ_API_KEY` set (the speech-to-text key): Groq chat completions with tool calling. Model `GLINT_GROQ_CHAT_MODEL`, default `openai/gpt-oss-120b`.
3. No key: deterministic answers, labelled `RULES (no AI model)` on the glasses.

`GLINT_ASSISTANT_PROVIDER=claude|groq|rules` forces one; a forced provider without its key falls back to rules and says so. Any model failure (HTTP error, timeout, refusal, too many tool rounds, empty or invalid output) also falls back to the rule-based answer, and the answer's `note` says why. The backend log and `GET /api/health` show the provider and model in use, never the key.

The model is told to answer in plain English and to translate chat text written in another script, because the display only renders basic Latin characters; code then reduces the answer to ASCII in any case. The rule-based fallback cannot translate: it drops characters the font lacks.

### 4.8 Telegram Mini App (HTTPS tunnel + menu button)
Telegram only opens Mini Apps over HTTPS.
1. `cloudflared tunnel --url http://127.0.0.1:5173` (or `ngrok http 5173`). The Vite config already allows `*.trycloudflare.com` and `*.ngrok-free.app` hosts.
2. In @BotFather: **/mybots > your bot > Bot Settings > Menu Button**, set the URL to `https://<your-tunnel-host>/miniapp/`.
3. Open the bot, tap the menu button. Every Mini App request is authenticated with Telegram `initData` (HMAC with your bot token) and must come from a user in `GLINT_TELEGRAM_OWNER_IDS`.

The tunnel makes the dev server reachable from the internet. Read endpoints (signals, health, wallet, alerts) are visible to anyone with the URL; every action endpoint requires the paired device's session token.

### 4.9 Backfill the track record from a Telegram export
Telegram Desktop > chat > **Export chat history** > JSON, then:
```bash
npm run import:telegram -- path/to/result.json --alias "Macro Desk=@MacroDesk"
```
Exports contain display names, so map them to the `@handle` the bot sees. `--dry-run` prints what would be imported. A sender needs 5 graded calls before the record counts for the second opinion and for sizing.

### 4.10 Environment variables
`.env.example` documents all of them.

| Variable | Purpose |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Bot token from @BotFather |
| `GLINT_TELEGRAM_OWNER_IDS` | **Required with a bot.** Telegram user ids allowed to pair and to use the Mini App |
| `TELEGRAM_FOLLOW_CHAT_IDS`, `TELEGRAM_DEFAULT_CHAT_ID` | Chats followed at boot (also `/follow` and the Mini App) |
| `GLINT_TG_SKIP_BACKLOG` | Skip updates queued while the server was down (default 1) |
| `HL_TESTNET_AGENT_PRIVATE_KEY`, `HL_TESTNET_ACCOUNT_ADDRESS` | Hyperliquid testnet API wallet and the account it trades for |
| `GROQ_API_KEY` / `OPENAI_API_KEY` | Whisper speech to text. `GROQ_API_KEY` also powers the assistant when no Anthropic key is set |
| `ANTHROPIC_API_KEY` | Claude for Ask Glint and thread summaries |
| `ZEROG_API_KEY` | 0G Compute router key: Ask Glint and thread summaries when no Anthropic key is set. `GLINT_ZEROG_MODEL` picks the model |
| `GLINT_ASSISTANT_MODEL` | Claude model id (default `claude-opus-5-5`) |
| `GLINT_ASSISTANT_PROVIDER` | Force `claude`, `groq` or `rules` |
| `GLINT_GROQ_CHAT_MODEL` | Groq chat model for the assistant (default `openai/gpt-oss-120b`) |
| `GLINT_TON_WALLET_ADDRESS` | Your own TON wallet, for the read-only balance in the wallet glance |
| `TONCENTER_API_KEY` | Optional toncenter key (higher rate limit) |
| `GLINT_TON_RECIPIENT_ADDRESS` | Wallet that "settle invoice" links pay |
| `GLINT_TRUST_WALLET_ADDRESS` | Your own Trust Wallet (public EVM address), read on Ethereum, Arbitrum, Base and BNB Chain |
| `GLINT_TRUST_RECIPIENT_ADDRESS` | Payee of Trust Wallet links; wins over an address in the chat; must pass EIP-55 |
| `GLINT_RPC_ETHEREUM`, `GLINT_RPC_ARBITRUM`, `GLINT_RPC_BASE`, `GLINT_RPC_BSC` | Optional RPC per chain (default: public keyless endpoints); only the host is ever shown |
| `GLINT_MAX_NOTIONAL_USD`, `GLINT_MAX_LEVERAGE`, `GLINT_MAX_SLIPPAGE_BPS` | Lower the hard ceilings ($500 / 3x / 35 bps) |
| `GLINT_DEFAULT_NOTIONAL_USD`, `GLINT_DEFAULT_LEVERAGE`, `GLINT_DEFAULT_TP_PCT`, `GLINT_DEFAULT_SL_PCT` | One-tap draft defaults (250 / 2x / +3% / -1.5%) |
| `GLINT_SIZE_BY_RECORD` | Size the one-tap entry by the sender's record (default 1). 0 turns it off for everyone; when on, the wearer can still switch it off in the Mini App |
| `GLINT_AUTO_CLOSE_UNPROTECTED` | Close an entry whose TP/SL was rejected (default 1) |
| `GLINT_GUARDIAN_POLL_MS` | Poll interval for the guardian and for price alerts (default 10000, minimum 3000) |
| `GLINT_DEMO_SEED`, `GLINT_DEMO_PAIR_CODE` | Demo cards and the demo pairing code (no-bot mode only) |
| `GLINT_SETTINGS_PATH`, `GLINT_TRACK_RECORD_PATH`, `GLINT_TRACK_RECORD` | Storage paths; `GLINT_TRACK_RECORD=0` disables the track record |
| `GLINT_HOST`, `PORT`, `GLINT_CORS_ORIGINS` | Bind address (default `127.0.0.1`), port, extra CORS origins (only the local Vite origins by default) |

### 4.11 On real glasses
Enable developer mode in the Even Realities app and run `npm run qr`. Glint has to be the open app on the glasses to show anything: the glasses run one app at a time and an Even Hub app cannot draw from the background (section 7). The glasses app talks only to its own backend (same origin through the Vite proxy, or `VITE_GLINT_API_BASE`, which must then be added to the `app.json` whitelist). No secret is ever in the client bundle. Without glasses, the Even Hub simulator and the browser twin run the same HUD code.

---

## 5. What is real, what needs your keys, what is paper or demo

| Feature | Status | Without the key |
|---|---|---|
| Hyperliquid testnet market data (mark, 24h, funding, sparkline) | **Real**, public info API, no key | works |
| Polymarket odds (Gamma search, price from the CLOB book: midpoint, or last trade when the spread is wider than 10c) | **Real**, public API, no key | works |
| Hyperliquid testnet orders: signed IOC entry with TP/SL legs, reduce-only closes, real `oid`, explorer link to the fill's tx (or the account page) | **Real on testnet**, needs `HL_TESTNET_AGENT_PRIVATE_KEY` + `HL_TESTNET_ACCOUNT_ADDRESS` | `503 HL_NOT_CONFIGURED`, no order, no receipt |
| Your positions on the card, position guardian alerts, one-tap close | **Real on testnet**, needs `HL_TESTNET_ACCOUNT_ADDRESS` (+ agent key to close) | card shows `You: no account set`; close returns 503 |
| Wallet glance and liquidation meter | **Real on testnet**: `clearinghouseState` and mids read on each request; needs `HL_TESTNET_ACCOUNT_ADDRESS` | `WALLET \| no Hyperliquid account set` |
| TON balance in the wallet | **Real, read-only**: public mainnet balance from toncenter `getAddressBalance`, valued at the Hyperliquid testnet TON mark; no key for that wallet is ever asked for or stored. Needs `GLINT_TON_WALLET_ADDRESS` | `TON wallet: not set` |
| Telegram listener (long poll), noise filter + digest, `/pair`, `/follow`, threaded replies with the real oid | **Real**, needs `TELEGRAM_BOT_TOKEN` and `GLINT_TELEGRAM_OWNER_IDS` | health shows `telegram.configured=false`; no replies are ever claimed |
| Telegram Mini App (pairing code, followed chats, risk limits, guardian thresholds, sizing toggle, execution history) | **Real**, needs the bot token, an HTTPS tunnel and `GLINT_TELEGRAM_OWNER_IDS` | `503 BOT_TOKEN_MISSING` / `403 USER_NOT_ALLOWED` |
| Speech to text | **Real**, needs `GROQ_API_KEY` (or `OPENAI_API_KEY`) | `503 STT_NOT_CONFIGURED`, no canned transcript |
| Sender track record | **Real**: each LONG/SHORT call is graded 4 h later against Hyperliquid **mainnet** public candles (read-only); 30-day window | works (calls are recorded as messages arrive; import a chat export to backfill) |
| Second opinion and size limit by record | **Rules, no model**: computed from the live values on the card; a factor whose input is not live is `n/a`, never guessed | works; with no record the caller counts as unproven |
| Ask Glint and thread summary | **Real model** with `ANTHROPIC_API_KEY` (Claude), `ZEROG_API_KEY` (0G Compute) or `GROQ_API_KEY` (Groq); read-only | **Rules**: keyword router over the same data, labelled `RULES` |
| Voice price alerts | **Real**: checked against Hyperliquid **testnet** mids every 10 s; saved to `data/price_alerts.json` | works (public mids; no account needed) |
| Busy mode | **Client state** on the glasses, saved through the bridge's local storage | works |
| Polymarket trades | **Paper only**: logged with the live odds, labelled `PAPER ONLY`; nothing is sent to Polymarket | works |
| Trust Wallet balances | **Real, read-only**: one Multicall3 `aggregate3` `eth_call` per chain over public RPCs (chain id, block, native balance, `balanceOf` + `decimals` per token), per-chain `LIVE` / `UNAVAILABLE`, 3 s timeout, 30 s cache; ETH / BNB valued at the Hyperliquid testnet mark or not at all. Needs `GLINT_TRUST_WALLET_ADDRESS` | `Trust Wallet: not set` |
| Trust Wallet payments | **Wallet link**: the documented `https://link.trustwallet.com/send?asset=<UAI>&address=<EIP-55>&amount=<display units>` and the same `trust://` link, also sent to your Telegram DM. Money moves only when **you** sign in Trust Wallet | needs `GLINT_TRUST_RECIPIENT_ADDRESS` (or an address in the message), else `409 TRUST_RECIPIENT_MISSING` |
| Incoming Trust Wallet payments | **Real**: USDC / USDT balances compared with the previous read of the same chain on the guardian cadence; never on the first read, an RPC error, a chain that was down, or a decrease | no notices |
| TON / Gram payments | **Wallet link**: a `ton://transfer` and Tonkeeper link with the amount filled in, also sent to your Telegram DM. Money moves only when **you** sign in your wallet | needs `GLINT_TON_RECIPIENT_ADDRESS` (or an address in the message), else `409 TON_RECIPIENT_MISSING` |
| Demo cards | **Demo**: 4 cards labelled `DEMO` (chat id `demo`), filled with real market data, shown only when no bot token is set. They never get a Telegram reply | n/a |

---

## 6. What has been verified, and how

**Official Even Hub simulator (2026-11-26).** Glint was loaded in `@evenrealities/evenhub-simulator` 0.9.5 and driven through its automation API: signal card, drafts, safety check, cancel, swipe, the five-item menu, the wallet frame and hold-to-talk. Every frame rendered within 576 x 288, the simulator console showed no errors from the app, the long press and its release both reached the app, and microphone PCM arrived. The card on screen was a real message read from a Telegram group by the bot. Captures are in [docs/simulator/](./docs/simulator/). On 2026-11-28 the three-line card and the gate with the odds and the record were captured again from the demo cards (`01-signal-card.png`, `07-verdict-card.png`, `08-verdict-gate.png`). The simulator's font rendering differs from the hardware, so this checks layout and logic, not the firmware font.

![Signal card in the Even Hub simulator](./docs/simulator/01-signal-card.png)

**Automated tests.** `npx vitest run` on 2026-11-28: **22 test files, 936 tests: 935 passed, 1 skipped.** The skipped one is an opt-in read against the live Hyperliquid testnet (`HL_LIVE=1`). Every external call in the other tests is mocked: Telegram, Hyperliquid, Polymarket, Groq and OpenAI Whisper, the Anthropic Messages API (an injected `fetch` under the official SDK), Groq chat completions, toncenter and the EVM RPCs. So the tests prove the logic and the request shapes, not the upstream services.

| Area | Test file | Tests |
|---|---|---|
| Voice routing (question, alert, wallet, busy, thread, trade, reply) | `tests/voice_intent.test.ts` | 167 |
| Price alert parsing, evaluation and store | `tests/price_alerts.test.ts` | 62 |
| Assistant: provider selection, tool loop, fallbacks, prompt-injection handling, thread validation, Trust Wallet answers | `tests/assistant.test.ts` | 59 |
| HUD: three-line card (every card kind), evidence on the gate, call results, wallet (with Trust lines), payment received, ask, thread, price alert, busy mode frames and gestures, the reserved double tap on the feed, the 5-item menu, the text write limiter | `tests/hud_plus.test.ts` | 67 |
| Second opinion | `tests/second_opinion.test.ts` | 51 |
| Call verdict: every opinion x caller tier, no instructing words, reason order, line length, neutral and payment cards, the disclaimer once on the landing page and in the README | `tests/call_verdict.test.ts` | 34 |
| Wallet, ask, thread and alert routes, the alert loop, sizing and second opinion, Trust Wallet payments, balance check and incoming notices on the server | `tests/server_plus.test.ts` | 72 |
| Telegram bot and pairing | `tests/telegram.test.ts` | 56 |
| Wallet view, liquidation meter and Trust section | `tests/wallet_view.test.ts` | 56 |
| Core server: pairing, execute, gate, guardian, Mini App | `tests/server.test.ts` | 33 |
| HUD core loop on the Even SDK test bridge, pixel fit, backend client | `tests/glint.test.ts` | 32 |
| Hyperliquid venue (1 live test skipped) | `tests/hyperliquid.test.ts` | 31 |
| Track record grading | `tests/track_record.test.ts` | 37 |
| Trust Wallet links: Universal Asset IDs, link format, EIP-55, payment detection | `tests/trust_links.test.ts` | 26 |
| Trust Wallet reader: Multicall3 encoding and decoding, decimals, per-chain failure, timeout, cache | `tests/trust_wallet.test.ts` | 18 |
| Size limit by record | `tests/record_sizing.test.ts` | 25 |
| TON balance reader | `tests/ton_balance.test.ts` | 24 |
| Position guardian | `tests/position_guardian.test.ts` | 23 |
| Mini App `initData` validation | `tests/init_data.test.ts` | 22 |
| Busy mode rules | `tests/busy_mode.test.ts` | 14 |
| Speech to text | `tests/stt.test.ts` | 14 |
| Polymarket | `tests/polymarket.test.ts` | 13 |

**Checked live with no keys (demo mode, 2026-11-25).** Against a running backend: `GET /api/health?probe=1` reported Hyperliquid testnet market data and Polymarket as live and the assistant provider as `RULES`; `GET /api/signals` returned the 4 demo cards with live marks, live odds, a second opinion line and a `SIZE $60 = 0.25x` draft (the card in section 2.2 shows the data of that response); `GET /api/wallet` returned `NOT_CONFIGURED` instead of a balance.

**Trust Wallet, checked live (2026-11-27).** The reader was run once against the public RPCs for a published exchange hot wallet (Binance 8, `0xF977814e90dA44bFA03b6295A0616a897441aceC`, chosen because it holds USDC and USDT on several of these chains). All four chains answered in one parallel read (284 ms): Ethereum block 26,505,727 (142.297508 USDC, 13,999,999,999.000668 USDT, decimals 6 read from the contracts), Arbitrum block 527,973,459 from ArbSys (0.050059 USDC), Base block 62,911,600 (0 USDC), BNB Chain block 136,016,823 (200,000,215.03 USDT, decimals 18 read from the contract). Arbitrum's `block.number` turned out to be the L1 block, which is why the reader asks ArbSys for the Arbitrum block. One sample send link was built and parsed (`https://link.trustwallet.com/send?asset=c10042221_t0xaf88d065e77c8cC2239327C5EDb3A432268e5831&address=0x650b5E446EdabaD7EBa7FA7BB2F6119B2630bFBB&amount=50`: host and path as documented, the Arbitrum USDC Universal Asset ID, an EIP-55 address, 50 in display units = 50000000 base units); it was not opened in Trust Wallet. Against the running backend, `GET /api/wallet` and `GET /api/health` returned Trust Wallet as `NOT_CONFIGURED` (no address set there). Not verified: how a Trust Wallet build renders the pre-filled send screen, and an incoming payment against a live chain (the notice logic ran against a mocked reader only).

**Checked in the browser twin (2026-11-26).** Every frame the HUD can draw (feed card, idle, drafts, listening, transcribing, safety gate, undo countdown, sending, receipts and notices, guardian alert, price alert, digest, wallet, asking, answer, thread, busy, catch-up) was rendered by the real controller into the twin's 576 x 288 display in headless Chrome and read for crowding and cut-off lines. This checks the text and its fit in the twin's monospace font, not the glasses' own font.

**Not yet verified with real keys.** These paths have only run against mocks:
- Ask Glint through the Anthropic API directly (no `ANTHROPIC_API_KEY` has been set). On 2026-11-26 Ask Glint was run live through the 0G Compute router (`claude-haiku-5.5`, about 5.6 s per answer) and through Groq (`openai/gpt-oss-120b`, 1.7 to 4.2 s) on two questions against the running server's market data; both called the right tools and stayed within three lines. That is a spot check, not a measurement, and the thread summary has only run with mocked model responses.
- A Hyperliquid testnet order with a real agent key (signing, TP/SL legs, fill hash, explorer link).
- The Telegram round trip with a real bot (message in, card out, threaded reply back) and the Mini App behind a tunnel.
- Speech to text with a real Groq or OpenAI key.
- The TON balance against toncenter with a real address.
- Physical G2 glasses. The HUD is tested through `@maticsh/testing`'s `FakeBridge` and runs in the Even Hub simulator and the browser twin; behaviour on the device itself (gesture timing, microphone audio, font rendering) is unconfirmed here. Two things in particular follow what the Even team said and were not measured on a device: that the system takes a double tap on the app's first page for its exit dialog (Glint leaves that gesture alone on the feed), and that about 4 to 5 display updates per second is the ceiling over Bluetooth (Glint limits its text writes to about 4 per second).

No latency or accuracy figures are claimed anywhere in this repository, because none have been measured end to end.

---

## 7. Limitations

- **Testnet and paper.** Hyperliquid orders are testnet only; Polymarket trades are paper; TON payments are links you sign yourself.
- **Testnet prices are not mainnet prices.** The card, the second opinion's funding and momentum, the liquidation meter and price alerts use Hyperliquid testnet values. The track record is graded on mainnet candles and Polymarket odds are real markets. A coin without a testnet market (TON at times) gets a read-only card.
- **Glint must be open on the glasses.** The G2 runs one app at a time and an app that is not open cannot draw. Signals, guardian alerts and price alerts reach the display only while Glint is the open app. The server keeps watching positions and prices either way, and the Telegram bot and the Mini App work from the phone, but nothing appears on the glasses until Glint is opened again.
- **Four coins.** ETH, SOL, BTC and TON.
- **Memory.** Signals, executions, the pairing session, guardian state and chat history (last 40 messages per followed chat) are in memory and reset on restart. Settings, followed chats, the track record and price alerts are saved under `data/`.
- **Undo is client-side.** The 3-second window runs on the glasses before anything is sent. There is no exchange-side cancel of a filled order; after that the only undo is a close. A guardian alert's one-tap close has no undo countdown.
- **Verdict, second opinion and sizing are fixed rules.** Thresholds are constants in code (5 graded calls, 60% / 45% win rate, 0.5 bp per hour funding, a 10-point odds band, 3% momentum). They are a consistency check, not a model of the market.
- **Evidence, not advice.** Glint counts the evidence on the card with fixed rules. It does not predict prices, it does not tell you what to trade and it is not financial advice.
- **Assistant.** A model can still phrase an answer badly; the code limits what it can read and guarantees it cannot act, not that it is right. One question at a time, 20 per minute, 12 s budget. The rule-based fallback is a keyword router with a fixed set of topics (wallet, missed, caller, price, odds, alerts, executions).
- **Thread summary sees only what the bot saw.** Messages from before the bot joined, or from before the last restart, are not included. Demo cards summarize only the 4 seed messages.
- **Price alerts are polled.** A level that is crossed and crossed back between two 10 s checks is missed. At most 20 active alerts; an alert expires after 7 days.
- **Busy mode lives on the glasses.** Held items are kept by the client, not the server. After a WebView reload only signals from the busy window are counted as held. Held price alerts appear in the catch-up summary and are not raised again afterwards; held guardian alerts are.
- **Wallet scope.** One Hyperliquid testnet account, the TON coin balance of one address (a USDT balance on TON is not shown), and one Trust Wallet address on Ethereum, Arbitrum, Base and BNB Chain for ETH / BNB, USDC and USDT only. Other tokens and chains in that Trust Wallet are not read.
- **Trust Wallet notices are polled.** An incoming payment is seen at the next read after the 30 s cache, and only as a rise of the balance: a payment and a spend between two reads can cancel out. A BNB amount needs a Hyperliquid testnet BNB mark for the USD cap, or the payment is refused.
- **One wearer.** One paired device at a time.
- **Voice.** 10 s per capture, English commands, and only as accurate as the transcription.
- **Fixed font.** The SDK's text containers have no font size setting (SDK 0.0.16), so the app cannot make the text larger. Glint keeps frames readable with fewer and shorter lines instead.

---

## 8. Disclosure: what existed before Nov 23

Per the hackathon rule (*"say in your README what existed before Nov 23"*):
- **All Glint application code** (`src/`, `server/`, `scripts/`, `miniapp/`, `landing/`, `tests/`, `app.json`, `docs/`) was written during the Heads Up build window.
- **Pre-existing open-source libraries:**
  - `@evenrealities/even_hub_sdk` (0.0.16): Even Realities WebView bridge SDK
  - `@evenrealities/pretext` (0.1.4): Even Realities pixel-accurate font measurement
  - `@evenrealities/evenhub-cli` (0.2.0) and `@evenrealities/evenhub-simulator` (0.9.5): packaging and simulator
  - `@maticsh/testing` (0.2.0): `FakeBridge`, `lintManifest`, `scanUrls` test harness for Even G2 apps
  - `@nktkas/hyperliquid` (0.33): Hyperliquid TypeScript SDK (signing and API clients)
  - `@anthropic-ai/sdk` (1.x): Anthropic TypeScript SDK (Messages API client for the assistant)
  - `viem` (2.x): Ethereum accounts and signing used by the Hyperliquid SDK; Glint uses its ABI encode / decode helpers and EIP-55 checks for Trust Wallet
  - `express`, `cors`, `ws`, `vite`, `typescript`, `tsx`, `vitest`
  - IBM Plex fonts (landing page), SIL Open Font License 1.1
- **Public APIs:** Telegram Bot API and Telegram Mini Apps (`telegram-web-app.js`); Hyperliquid testnet info and exchange API (`https://api.hyperliquid-testnet.xyz`); Hyperliquid mainnet info API (read-only candles for the track record); Polymarket Gamma (`https://gamma-api.polymarket.com`) and CLOB (`https://clob.polymarket.com`) read APIs; Groq and OpenAI Whisper transcription APIs; the Anthropic Messages API and Groq chat completions (assistant); toncenter `getAddressBalance` (read-only TON balance); TON `ton://transfer` and Tonkeeper link formats; Trust Wallet deep links (`link.trustwallet.com/send`, `trust://`) and Universal Asset IDs as documented by Trust Wallet; public JSON-RPC endpoints of Ethereum (publicnode), Arbitrum One, Base and BNB Chain, and the Multicall3 contract deployed on each.

---

## 9. Five API feature requests for partner teams

Details in [docs/FEATURE_REQUESTS.md](./docs/FEATURE_REQUESTS.md):

1. **Even Hub SDK:** on-device VAD and Opus framing on `audioEvent`, so voice commands end without a button and use less BLE bandwidth.
2. **G2 firmware font (`@evenrealities/pretext`):** glyphs for `'✓'`, `'✗'`, `'▸'` and `'¢'`; today `getAdvW` returns 0 for them and Glint has to substitute (`src/hud/pretext_layout.ts`).
3. **Telegram Bot API:** a first-party short-lived wearable pairing code scoped to read/reply in chosen chats.
4. **Hyperliquid:** protocol-level max notional, max leverage and allowed coins on agent wallets (`approveAgent`).
5. **Polymarket:** a low-latency ticker-to-best-market lookup returning the top liquid market and its book price in one call.

---

## 10. Repository structure

```text
Glint/
├── app.json                      Even Hub manifest (network whitelist, mic permission)
├── index.html                    Glasses app entry (WebView)
├── miniapp/index.html            Telegram Mini App entry
├── landing/index.html            Landing page (built by npm run build:site, not in the glasses package)
├── src/
│   ├── main.ts                   Glasses app bootstrap + desktop companion console
│   ├── hud/glint_hud.ts          HUD state machine: card, drafts, gate, undo, receipts, alerts,
│   │                             wallet, ask, thread, price alert, busy mode, catch-up
│   ├── hud/glint_api.ts          Backend client (session token, SSE, pessimistic error mapping)
│   ├── hud/bridge_adapter.ts     Even bridge + browser bridge
│   ├── hud/browser_mic.ts        Browser mic fallback (16 kHz PCM)
│   ├── hud/pretext_layout.ts     Pixel measurement, glyph sanitizer, sparkline bitmap
│   ├── domain/safety_gate.ts     9-check deterministic safety gate, plus the wallet balance check
│   │                             on Trust Wallet payments (shared client/server)
│   ├── domain/draft_fingerprint.ts  What-the-wearer-confirmed fingerprint
│   ├── domain/voice_intent.ts    Voice router: question, alert, wallet, busy, thread or trade
│   ├── domain/voice_compiler.ts  Smart drafts + trade / reply command compiler
│   ├── domain/second_opinion.ts  Five-factor check of a call (rules)
│   ├── domain/call_verdict.ts    EVIDENCE FOR / LEANS FOR / MIXED / EVIDENCE AGAINST / NO DATA (rules)
│   ├── domain/record_sizing.ts   Size limit from the sender's graded record (rules)
│   ├── domain/wallet_view.ts     Wallet view model and liquidation meter
│   ├── domain/price_alerts.ts    Price alert parsing and evaluation
│   ├── domain/busy_mode.ts       Urgency rules and the catch-up summary
│   ├── domain/signal_parser.ts   Ticker / direction extraction
│   ├── domain/noise_filter.ts    HUD vs digest rule
│   ├── domain/track_record.ts    Call grading (pure)
│   ├── domain/position_guardian.ts  Guardian alert rules (pure)
│   ├── domain/ton_links.ts       ton:// and Tonkeeper links, TON address validation
│   ├── domain/trust_links.ts     Trust Wallet send links, Universal Asset IDs, EIP-55, EVM payment detection
│   ├── domain/default_signals.ts Demo seeds + hydrated signal builder
│   ├── miniapp/                  Mini App UI, API types, settings clamping
│   ├── landing/                  Landing page styles and display renders
│   ├── types/glint.ts            Shared types
│   └── types/glint_plus.ts       Types for the assistant, wallet, alerts, sizing, busy mode
├── server/
│   ├── index.ts                  Entry: loads .env, wires real modules, listens on 127.0.0.1
│   ├── app.ts                    Express app: pairing, execute, guardian, wallet, ask, thread,
│   │                             alerts, Mini App, SSE
│   ├── assistant/index.ts        createAssistant: provider choice, ask, summarizeThread
│   ├── assistant/llm.ts          Anthropic and Groq clients, bounded tool loop
│   ├── assistant/ask_glint.ts    Ask Glint: prompt, 9 read-only tools, rule-based fallback
│   ├── assistant/thread_assist.ts  Thread summary + 3 replies, validation, fallback
│   ├── assistant/ports.ts        The read-only data port the assistant sees
│   ├── venues/hyperliquid.ts     Testnet-only orders, TP/SL, closes, explorer links
│   ├── venues/polymarket.ts      Gamma search + CLOB price
│   ├── venues/ton_balance.ts     Read-only TON mainnet balance (toncenter)
│   ├── venues/trust_wallet.ts    Read-only Trust Wallet balances, one Multicall3 call per EVM chain
│   ├── market_data.ts            Read-only testnet market data and positions
│   ├── price_alert_store.ts      Price alerts, data/price_alerts.json
│   ├── telegram/bot.ts           Long-poll bot: /pair, /follow, threaded replies
│   ├── telegram/pairing.ts       6-digit codes (120 s, single use, rate limited)
│   ├── telegram/init_data.ts     Mini App initData validation
│   ├── voice/stt.ts              PCM -> WAV -> Groq / OpenAI Whisper
│   ├── track_record_store.ts     Track record storage and grading
│   └── settings_store.ts         data/settings.json
├── scripts/import_telegram_export.ts   Track record backfill
├── tests/                        22 vitest suites (all network mocked)
└── docs/
    ├── DEMO_SCRIPT.md            3-minute demo script
    └── FEATURE_REQUESTS.md       Partner feature requests
```

---

## License
[Apache 2.0](./LICENSE)
