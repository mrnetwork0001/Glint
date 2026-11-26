# Glint: 3-minute demo script

Target length: about 2:55 (the limit is 3:00). Seven steps in one take.

**Screen.** Split view. Left: the glasses view, either a capture from the G2 or, when no glasses are available, the Even Hub simulator or the browser twin on `http://127.0.0.1:5173` (both run the same HUD code; say on camera which one it is). Right: a phone showing the Telegram test group. Keep a browser tab ready for the Hyperliquid testnet explorer.

**Before anything else: open Glint on the glasses.** The G2 runs one app at a time and an app that is not open cannot draw, so nothing in this script appears until Glint is the open app. Keep it open for the whole take.

**Gestures used here.** Tap, swipe, hold, and double tap in every frame except the feed. On the feed (the first page of the app) the glasses reserve double tap for their own exit dialog, so Glint does not use it there: do not double tap on the feed during the take, or the system dialog will cover the display. A voice recording starts with a hold (or with Voice command in the glasses menu) and ends with a **tap**.

**Honesty rule for the recording.** Show only what happens. Text in `code` below is what the code prints; numbers (prices, order ids, model answers) will differ. If a step runs in demo mode or on the rule-based assistant, the display says so (`[DEMO]`, `RULES (no AI model)`), and the voice-over should not claim otherwise.

## Pre-flight checklist

### Keys per step

| Step | To be real, `.env` needs | With no keys (demo mode) |
|---|---|---|
| 1. Signal card | `TELEGRAM_BOT_TOKEN`, `GLINT_TELEGRAM_OWNER_IDS`, the bot in the group with `/follow`. Market data and odds need no key. The caller rate in the second opinion and full size need a sender with 5 or more graded calls (import a chat export) | 4 `[DEMO]` cards with live market data; `Call LONG \| caller has no graded calls`; `SIZE $60 = 0.25x \| unproven caller (no record)` |
| 2. Gate, undo, receipt | `HL_TESTNET_AGENT_PRIVATE_KEY`, `HL_TESTNET_ACCOUNT_ADDRESS`, test USDC, plus the bot for the threaded reply | The entry stops at the gate: `SAFETY VETO \| HL_NOT_CONFIGURED`. Use draft 2 (Polymarket paper) to show the gate, the countdown and a `PAPER ONLY` receipt |
| 3. Wallet | `HL_TESTNET_ACCOUNT_ADDRESS`; `GLINT_TON_WALLET_ADDRESS` for the TON line | `WALLET \| no Hyperliquid account set` |
| 4. Ask Glint | Voice: `GROQ_API_KEY` (or `OPENAI_API_KEY`). Model answer: `ANTHROPIC_API_KEY`, or `GROQ_API_KEY` alone | Type the question in the companion ("Type a command"). The answer is labelled `RULES (no AI model)` |
| 5. Price alert | Voice key as above. Nothing else: the server checks public testnet mids | Works fully, typed in the companion |
| 6. Busy mode | The bot, to post a second signal from the phone | Works: add a message with the companion's "Add message" form (the card is labelled `[MANUAL]`) |
| 7. Thread summary, picked reply | The bot (chat history and the reply); a model key for a model-written summary | The summary covers the 4 seed messages and is labelled `RULES`; the picked reply stops at `SAFETY VETO \| TELEGRAM_REPLY_UNAVAILABLE` because demo cards are never replied to |

### Before recording
- `npm run dev:server` and `npm run dev:web` are running. `GET /api/health?probe=1` shows telegram, hyperliquid trading, polymarket and stt live, and `assistant.provider` is `CLAUDE` or `GROQ` (not `RULES`).
- Bot privacy mode is disabled in @BotFather, the bot is in the test group, and `/follow` was sent there.
- The glasses (or the simulator) are paired: DM the bot `/pair`, enter the code in the companion.
- The testnet account has test USDC and **no open ETH position**, so draft 1 is a fresh long.
- For the caller rate and a full-size draft: import a chat export so the sender has at least 5 graded calls (`npm run import:telegram -- result.json --alias "Name=@handle"`). Without it the card says `Call LONG | caller has no graded calls` and the draft is a quarter size. Either is fine on camera; say which one it is.
- Optional, for a partly filled liquidation meter in step 3: open one small position at higher leverage in the Hyperliquid testnet app beforehand. At 2x the position from step 2 is far from liquidation and its meter is full. A position within the guardian threshold (10% by default) also triggers one guardian alert: dismiss it with a double tap before you start.
- Note the ETH mark on the card. For step 5 pick a round level a few dollars away from it.
- Send two or three ordinary messages in the group before recording, so the thread summary in step 7 has something to summarize (the bot only knows messages it saw since the server started).

---

## 0:00 to 0:10 · The problem
- **Display:** Glint open on the glasses, the feed idle (`GLINT | WAITING FOR SIGNALS`, `No signals yet.`).
- **Voice-over:** "A trade call lands in Telegram, and acting on it means pulling out your phone and switching between three apps; Glint does it on Even G2 glasses with one tap or one sentence."

## 0:10 to 0:35 · 1. A signal arrives, with a record, a second opinion and a sized draft
- **Do:** on the phone, type in the group: `ETH breaking out, longing now`. When the card appears, **tap** once.
- **Display, card:** header `@you | <group> 1/1`, then four lines: the quoted message, `ETH $<mark> <24h>% | You: flat`, `Odds <cents>c (<1h change> 1h): <question>`, and the second opinion, for example `2nd opinion on LONG: SUPPORTS (caller 70%, odds 62c, 24h +3.4%)`. Footer `TAP drafts  HOLD voice` (with `SWIPE next` between them when there is more than one signal). Without a graded record the caller is not in the second opinion and the card has a fifth line, `Call LONG | caller has no graded calls`.
- **Display, after the tap:** three drafts with `> 1. HL TESTNET: LONG $250 ETH @ $<mark> TP/SL + Reply` selected, then `SIZE $250 = 1x | proven caller 70% (7/10)`.
- **Voice-over:** "The card joins the message with the live testnet price, my position, Polymarket odds and the sender's graded record, checks the call against all of them in one line, and sizes the draft by how often this caller has been right."

## 0:35 to 1:05 · 2. One tap through the safety gate, the undo and the receipt
- **Do:** **tap** (safety gate). **Tap** again (countdown). Let it run out. Then show the phone, and open the explorer link from the bot's reply in the browser tab.
- **Display, gate:** header `CONFIRM | SERVER CHECKED`; `HL TESTNET BUY $250 ETH ~$<limit> 2x ISO`; `AUTO TP +3% (~$<tp>) / SL -1.5% (~$<sl>)`; the `2nd opinion on LONG:` line; `TG: reply to @you in the chat`; `SERVER: RISK PASS: 9/9 CHECKS`. Footer `TAP send (3s undo)  2x TAP cancel`.
- **Display, countdown:** header `SENDING IN 3..`, then 2, then 1, over the same order lines; footer `2x TAP UNDO (nothing sent yet)`.
- **Display, receipt:** `FILLED LONG ETH | oid <id>`; `LONG <size> ETH @ $<fill> (mark $<mark>)`; `Explorer: tx 0x....`; `TP $<tp> / SL $<sl> attached`; `TG: reply sent to <group> (msg <n>)`. Footer `TAP back to feed`.
- **Then:** the bot's threaded reply on the phone with the same order id, and the explorer page its link opens.
- **Voice-over:** "The server ignores any price the glasses send: it rebuilds the order from its own data, runs nine checks, and I get three seconds to undo before a testnet order with a stop-loss and take-profit goes out and the bot replies in the thread."

## 1:05 to 1:25 · 3. Wallet glance with the liquidation meter
- **Do:** **tap** to return to the feed. Then **hold**, say **"Wallet"** and **tap** to end the recording. (Or open the glasses menu and choose **Wallet**, item 2. Do not double tap on the feed: the glasses use it for their exit dialog.)
- **Display:** header `WALLET | HL testnet $<value> | uPnL <pnl>`; one line per position, most dangerous first, for example `ETH LONG 0.15 +$1 LIQ [##########] 48.0%`; then `TON <balance> ($<value>)` or `TON wallet: not set (GLINT_TON_WALLET_ADDRESS)`. A position inside the danger zone shows a shorter meter such as `LIQ [###-------] 8.2%` and a `!!` marker that blinks on that line.
- **Do:** **tap** to go back.
- **Voice-over:** "One word opens my wallet: account value, each position with its PnL, and a ten-cell meter of how far it is from liquidation."

## 1:25 to 1:50 · 4. Ask Glint
- **Do:** **hold**, say **"How is my ETH?"** and **tap** to end the recording. Read the answer, then **hold** again, say **"What did I miss?"** and **tap**.
- **Display:** `ASKING GLINT...` with `VOICE Q: "How is my ETH?"`, then header `ASK | CLAUDE opus-5-5` (or `ASK | GROQ ...`, or `ASK | RULES (no AI model)`) and up to three answer lines. Expect the ETH mark and 24h change, and your position with its PnL and distance to liquidation; the wording is the model's. For the second question expect the newest signals and the digest count.
- **Voice-over:** "I can ask about my own positions and what I missed; the assistant answers in three lines from live data through read-only tools, and it has no way to place a trade."

## 1:50 to 2:10 · 5. A voice price alert, set and firing
- **Do:** **hold** and say **"Tell me when ETH hits <level>"**, with a level a few dollars from the mark (the examples below use 1700 with the mark at 1680). **Tap** to end the recording. Keep filming until it fires, and cut the wait in the edit.
- **Display, set:** `PRICE ALERT SET`; `ETH above $1,700 (now $1,680)`; `The server watches the mark and alerts you here.`; `Expires <time>`.
- **Display, fired:** `PRICE ALERT | ETH`; `ETH crossed above $1,700 | now $1,702`; `Fired at <time> (price at that moment)`; `You asked: "Tell me when ETH hits 1700"`. **Tap** to dismiss.
- **If the market does not move in time:** say "Tell me when ETH is above <a level just under the mark>". The condition is already true, so it fires at the next check (within 10 s) and the line reads `ETH is above $<level> | now $<mark>`. Say that on camera: "this one is already true, so it fires on the next check."
- **Voice-over:** "One sentence sets an alert; the server checks the testnet price every ten seconds and interrupts me when the level is crossed."

## 2:10 to 2:35 · 6. Busy mode and the catch-up frame
- **Do:** **hold**, say **"Busy mode on"** and **tap** to end the recording. On the phone, type in the group: `SOL losing support, shorting here`. Wait for the held count to change. Then **double tap** (the busy frame is not the feed, so double tap is Glint's here).
- **Display, busy:** `BUSY MODE | urgent alerts only`; `Nothing held yet.`, which becomes `Held: 1 signal`; `On until you turn it off.`; `Liquidation and stop alerts still interrupt.` Footer `2x TAP end busy mode  HOLD voice`. The new card does not take the display.
- **Display, after the double tap:** `WHILE YOU WERE BUSY`; `1 signal`; `SOL SHORT @you: <the message>`; footer `TAP back to feed`.
- **Do:** **tap**. The feed opens on the held signal.
- **Voice-over:** "In a meeting I say busy mode on: signals are held, only a liquidation or stop alert would get through, and afterwards one frame tells me what I missed."

## 2:35 to 2:55 · 7. A thread summary and a picked reply
- **Do:** **hold**, say **"Summarize"** and **tap** to end the recording (or choose **Thread summary**, item 3 of the glasses menu). When the replies appear, **swipe** to the second one and **tap**. At the gate, **tap** again and let the countdown run out. Show the phone.
- **Display, thread:** `THREAD | reading the chat...`, then `THREAD <group>, <n> msgs | CLAUDE` (or `GROQ`, or `RULES`), one or two summary lines, and three replies with `>` on the selected one. Footer `SWIPE pick  TAP safety gate  2x TAP back`.
- **Display, gate:** `TELEGRAM REPLY ONLY (no order)`; `REPLY: "<the picked text>"`; `TG: reply to @you in the chat`; `SERVER: RISK PASS: 9/9 CHECKS`; `SUGGESTED REPLY (CLAUDE), picked by you`.
- **Display, receipt:** `TELEGRAM REPLY SENT`; the text; `TG: reply sent to <group> (msg <n>)`. The reply is on the phone, under the SOL message.
- **Voice-over:** "Glint sums up the chat in one line and suggests three replies; the one I pick goes through the same gate and the same undo as a trade, and it is sent as a reply, never as an order."

## 2:55 to 3:00 · Close
- **Display:** the feed.
- **Voice-over:** "Reply, check the wallet, catch up: one tap or one sentence, and the phone stays in the pocket."

---

## If something fails on camera
- No card after typing: check `/follow` in the group and bot privacy mode (`/api/health` shows `canReadAllGroupMessages`).
- `SAFETY VETO | HL_NOT_CONFIGURED`: the Hyperliquid keys are not set, or the placeholder account address is still in `.env`.
- `HL_MIN_NOTIONAL` / `HL_ORDER_REJECTED`: the account needs test USDC.
- `DRAFT_CHANGED`: a position opened or closed since the card was drawn; the glasses refresh the drafts, pick again.
- `PAIRING_SESSION_ACTIVE`, `SESSION_REQUIRED` or `SESSION_INVALID`: this device is not the paired one (or the server restarted); pair again.
- `VOICE FAILED: STT_NOT_CONFIGURED`: no speech-to-text key; type the sentence in the companion instead and say so.
- `ASK | RULES (no AI model)` when you expected a model: no assistant key is set, or the model call failed. The companion shows the reason in the answer's note. The answer on screen is the rule-based one; do not describe it as a model answer.
- `ASK FAILED: ASK_RATE_LIMITED`: a previous question is still running, or more than 20 were asked in a minute.
- `ALERT NOT SET: ALERT_UNPARSEABLE`: the sentence had no price, or no coin and no card on screen. `PRICE_UNAVAILABLE`: say "above" or "below" instead of "hits".
- `NO SIGNAL`: a trade command or "summarize" was spoken with no card on screen.
- `PICK ANOTHER: this one reads like a trade`: the suggested reply would not compile to a plain reply; swipe to a different one.
- A new card did not appear after busy mode: it is in the catch-up frame; tap to return to the feed.
- The glasses show a system exit dialog: a double tap landed on the feed. Dismiss the dialog and carry on; Glint does not use double tap there.
- Nothing appears on the glasses at all: Glint is not the open app. Open it; the feed loads the current signals.
- A recording does not end: tap once (the footer of the listening frame reads `RELEASE or TAP done  2x TAP cancel`).
