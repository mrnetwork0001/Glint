# Glint: demo video shooting script

Target length: 2:40 to 2:50. Judges watch the video first and may watch it more than once, so every beat shows one thing working and says one sentence about it. Keep each beat under 20 seconds.

**Honesty rule.** Show only what happens. Text in `code` is what the code prints; prices, odds, order ids and model answers will differ on the day, so read what is on screen. If a frame says `[DEMO]`, `RULES (no AI model)` or `PAPER ONLY`, the voice-over says so too. Never say "filled" unless the receipt says `FILLED`.

**Three screens.** Name them on camera once, at the first cut to each.

| Name in this script | What it is |
| --- | --- |
| **Glasses** | The official Even Hub simulator (`npm run sim`), showing the 576 x 288 G2 display. Say "this is the Even Hub simulator running the same code the glasses run". |
| **Console** | The browser on `http://127.0.0.1:5173`: the sidebar views, the copy of the display, the ring buttons and the "Type a command or a question" box. |
| **Phone** | Telegram on the phone, open on the test group (and later the bot's DM chat). |

**Gestures.** Tap, swipe, hold, double tap. In the simulator or the console use the ring buttons under the display. Do not double tap on the feed: the glasses keep that gesture for their own exit dialog. A voice recording starts with a hold and ends with a tap.

---

## Pre-flight checklist

### Accounts and pairing (do this first)
- [ ] `npm run dev:server` and `npm run dev:web` are running. `http://127.0.0.1:8787/api/health?probe=1` shows Telegram polling live, Polymarket `LIVE` or `IDLE`, speech to text configured, `assistant.provider` `ZEROG` (0G Compute), and the Trust Wallet reader `LIVE`.
- [ ] Bot privacy mode is disabled in @BotFather and the bot is a member of the test group.
- [ ] The test group is followed: send `/follow` in the group from the owner account. The bot confirms.
- [ ] Pair through Telegram, not the demo code: DM the bot `/pair`, enter the 6-digit code in the console's **Pairing** view within 120 s. Alert DMs only go to a Telegram pairing.
- [ ] Hyperliquid testnet: if the account is funded, check that it has test USDC and **no open ETH position**, so draft 1 is a fresh long. If it is not funded, use the fallback in beat 3c.
- [ ] Note the ETH mark on the card. Pick a round price-alert level a few dollars from it for beat 4b, and a level just under the mark for the fallback in beat 7.

### Messages to post in the group before recording
Post these from the owner's phone 5 to 10 minutes before the take, so the chat history and the record have something in them:
1. `morning all, watching the majors today`
2. `BTC holding 60k so far`

Post these **during** the take (exact text):
- Beat 1: `ETH breaking out, longing now`
- Beat 7: `SOL losing support, shorting here`

### Screen and tab layout
- [ ] Close every other browser tab and app window. Turn on Do Not Disturb on the computer and the phone, but leave Telegram notifications from the bot allowed on the phone for beat 7.
- [ ] Browser tab 1: the console on `http://127.0.0.1:5173/#/signals`. Tab 2: `http://127.0.0.1:5173/#/wallet`. Tab 3: the Hyperliquid testnet explorer (`https://app.hyperliquid-testnet.xyz/explorer`), only if the account is funded.
- [ ] Start the simulator with `npm run sim`. Make its window as large as the screen allows and put it on the left half. Put the console on the right half.
- [ ] Mirror the phone (QuickTime, or film it next to the screen) so it can be shown side by side with the glasses for beats 1, 3b, 6 and 7.
- [ ] Browser zoom at 110 to 125% so console text reads on a laptop screen. Hide the bookmarks bar.
- [ ] Test the microphone once: hold, say "wallet", tap. The wallet frame should open. Tap to go back.

---

## The script

Timestamps are cumulative. "Say" means speak to the glasses (hold first, tap to finish). "Type" means the console box or the phone keyboard, as named.

### 0:00 to 0:10 · Hook: the problem
- **On screen:** Phone, the test group. Then cut to the glasses, feed idle.
- **Action:** none. Scroll the group once with a thumb.
- **Voice-over:** "Someone in your trading group posts a call. You do not know if they are any good, and checking means getting your phone out. Glint answers that on your glasses, in one line, before you act."

### 0:10 to 0:25 · 1. The call arrives on the glasses with the evidence line
- **On screen:** Phone and glasses side by side.
- **Action:** on the phone, type in the group and send: `ETH breaking out, longing now`. Wait for the card (a few seconds).
- **Expect on the glasses:** a header with the sender and the group, then three lines: the evidence line (one of `EVIDENCE FOR`, `LEANS FOR`, `MIXED`, `EVIDENCE AGAINST`, `NO DATA`, with up to two reasons), the quoted message, and `ETH $<mark> <24h>% | You: <position>`. Footer `TAP drafts  HOLD voice`.
- **Voice-over:** "A real message from my test group. Line one is the evidence on this call, line two is the message, line three is the live price and my position."

### 0:25 to 0:43 · 2. Why the evidence says what it says
- **On screen:** Console, Signals view (`#/signals`), the card's factor table, with the glasses still visible.
- **Action:** on the ETH card in the Signals view, click the verdict and size line to open its disclosure, so the factor table shows: caller, funding, odds, momentum, position, and the sizing reason.
- **Expect:** each factor marked for, against, neutral or n/a. The caller row reads the sender's graded record (`caller has no graded calls` or `caller <green>/<total> green 30d`). The size line reads, for a sender with fewer than 5 graded calls, `SIZE $60 = 0.25x | unproven caller`.
- **Voice-over:** "Every call in the group is graded four hours later against Hyperliquid prices, so each sender has a record. The line weighs that record with funding, Polymarket odds and the day's move, using fixed rules. A sender without five graded calls is unproven, never reads evidence for, and gets a quarter of the default size."

### 0:43 to 1:00 · 3a. One tap: drafts and the safety check
- **On screen:** Glasses, large.
- **Action:** **tap** (three drafts appear). Leave draft 1 selected. **Tap** again (safety gate).
- **Expect, drafts:** `1. HL TESTNET: LONG $<size> ETH ... TP/SL + Reply`, `2. POLY PAPER: $100 NO @ <odds>c + Reply`, `3. TG REPLY: "..."`, and the `SIZE` line.
- **Expect, gate:** header `CONFIRM | SERVER CHECKED`, the order the server rebuilt, `AUTO TP +3% (~$...) / SL -1.5% (~$...)`, the evidence line, the caller record and the odds, and `SERVER: RISK PASS: 9/9 CHECKS` (or, with an unfunded account, the server's reason; see 3c).
- **Action:** **double tap** to go back to the drafts.
- **Voice-over:** "One tap gives three drafts with sensible defaults: a testnet order with take-profit and stop-loss, a paper bet, a reply. The next tap is the safety check. The server rebuilds the draft itself and runs nine checks before anything can go out."

### 1:00 to 1:18 · 3b. One sentence: a reply, the undo, the threaded reply in Telegram
- **On screen:** Glasses and phone side by side. This is the most important shot of the video: both screens must be readable.
- **Action:** **hold**, say "**Reply watching this one**", **tap** to finish (or type `reply watching this one` in the console box). At the gate (`TELEGRAM REPLY ONLY (no order)`, `SERVER: RISK PASS: 9/9 CHECKS`), **tap**. The countdown `SENDING IN 3..` runs; let it reach zero.
- **Expect:** receipt `TELEGRAM REPLY SENT` with the text. On the phone, the bot's reply appears threaded under the ETH message.
- **Optional, 3 s:** on a second try, double tap during the countdown to show `UNDONE`, nothing sent. Only include it if time allows.
- **Voice-over:** "Or one sentence. A reply is never an order. It passes the same check, and I get three seconds to undo before the bot posts it, threaded under the call."

### 1:18 to 1:35 · 3c. A paper trade, and the testnet order
- **On screen:** Glasses.
- **Action:** **tap** back to the feed, **tap** the ETH card, **swipe** to draft 2, **tap** for the gate, **tap** to send, let the countdown run out.
- **Expect:** `PAPER ONLY | POLYMARKET (no real bet)`, `NO $100 @ <odds>c (live odds)`, the question (on the day it was filmed: "Will Ethereum dip to $1,250 by December 31, 2026?"), `Logged only; nothing was sent to Polymarket.`
- **Then, if the Hyperliquid testnet account is funded:** **tap** back, **tap** the card, keep draft 1, **tap** for the gate, **tap** to send. Expect `FILLED LONG ETH | oid <id>`, the fill price, `TP $... / SL $... attached`, and the bot's threaded reply with the order id. Cut to the explorer tab for one second. Voice-over for this case: "And this is a real order on Hyperliquid testnet, with its stop-loss and take-profit attached, signed by an agent key that cannot withdraw."
- **If it is not funded, or the order does not fill:** show the gate for draft 1 only, with the server's reason on screen, and do not tap send. Voice-over for this case: "Orders are wired to Hyperliquid testnet behind the same gate. The test account was still being funded when we filmed, so I am not showing a fill."
- **Voice-over (paper trade):** "The paper bet is logged at the live Polymarket odds. Nothing is sent to Polymarket."

### 1:35 to 1:52 · 4a. Voice: ask a question
- **On screen:** Glasses.
- **Action:** **tap** back to the feed. **Hold**, say "**How much do I have in my Trust Wallet?**", **tap**. (Use the same wording that worked in rehearsal.)
- **Expect:** `ASKING GLINT...`, then a header `ASK | 0G ...` and up to three short lines from the live wallet read (on the day it was filmed: $6.84 across Base and BNB Chain).
- **Voice-over:** "I can ask in plain words. A model on 0G Compute answers in three lines from my real data, through read-only tools. It has no way to trade."

### 1:52 to 2:03 · 4b. Voice: set a price alert
- **On screen:** Glasses.
- **Action:** **hold**, say "**Tell me when ETH hits <level>**" with the level picked in pre-flight, **tap**.
- **Expect:** `PRICE ALERT SET`, `ETH above $<level> (now $<mark>)`, `The server watches the mark and alerts you here.`, an expiry time.
- **Voice-over:** "One sentence sets an alert. The server checks the price every ten seconds, whether or not I am looking."

### 2:03 to 2:15 · 5. Wallet at a glance
- **On screen:** Glasses, then the console Wallet view (`#/wallet`) for two seconds.
- **Action:** **tap** to dismiss. **Hold**, say "**Wallet**", **tap**.
- **Expect:** the wallet frame with the Hyperliquid testnet line (or `WALLET | no Hyperliquid account set` while unfunded) and the Trust line, for example `Trust $7: ... base, ... bsc`. The console view lists all four chains (Ethereum, Arbitrum, Base, BNB Chain) with their status.
- **Voice-over:** "One word opens my wallet. Trust Wallet is read on four chains from my public address only. Glint never holds a key to it."

### 2:15 to 2:28 · 6. The group angle: /leaderboard and /record
- **On screen:** Phone, the test group, full screen.
- **Action:** type and send `/leaderboard`. Wait for the answer. Then type and send `/record`.
- **Expect:** `Caller records, last 30 days (graded 4h after each call)`, then ranked rows (a sender needs 3 graded calls to rank) or `Not enough graded calls yet: @<name> (<n>)`. `/record` answers with the sender's graded calls, for example `@<name>: <green> of <total> calls green in 30 days ...` or `no graded calls yet`.
- **Voice-over:** "The whole group sees the same records. Anyone can type slash leaderboard or slash record, so a caller's history is out in the open."

### 2:28 to 2:42 · 7. Busy mode, and the alert DM
- **On screen:** Glasses and phone side by side.
- **Action:** **hold**, say "**Busy mode on**", **tap**. On the phone, send `SOL losing support, shorting here`. The busy frame changes to `Held: 1 signal`; no card takes the display. Cut to the phone's DM chat with the bot when the ETH price alert fires: `Glint: ETH crossed above $<level>, now $<mark>.` Then **double tap** on the glasses to end busy mode.
- **Expect:** `BUSY MODE | urgent alerts only`, then `WHILE YOU WERE BUSY` with what was held.
- **If the market has not crossed the level:** before saying busy mode on, type `Tell me when ETH is above <level just under the mark>` in the console box. It is already true, so it fires at the next check, within 10 s. Say so in the voice-over: "this one is already true, so it fires on the next check."
- **Voice-over:** "In a meeting I say busy mode on. Signals wait, only liquidation and stop alerts interrupt, and urgent alerts also come as a Telegram message from the bot, so they reach me even when Glint is not the open app."

### 2:42 to 2:50 · Close
- **On screen:** Glasses, the feed.
- **Voice-over:** "Everything here runs on Hyperliquid testnet or paper, and none of it is financial advice. Glint tells you whether the person behind a trade call has been any good, in one line, before you tap."

---

## Shot list (screen recordings to capture)

Record each as its own clip, so a failed take costs one beat, not the whole video.

1. Phone: scrolling the test group (hook, 5 s).
2. Phone and simulator side by side: sending `ETH breaking out, longing now` and the card appearing.
3. Console Signals view: the factor table and the size line for that card.
4. Simulator: tap to drafts, tap to the gate with `SERVER: RISK PASS: 9/9 CHECKS`, double tap back.
5. Simulator and phone side by side: the spoken reply, the countdown, `TELEGRAM REPLY SENT`, and the threaded reply on the phone.
6. Simulator: draft 2, the countdown and the `PAPER ONLY | POLYMARKET` receipt.
7. Simulator: draft 1 on Hyperliquid testnet, either the `FILLED` receipt plus the explorer page, or the gate alone (fallback).
8. Simulator: the spoken Trust Wallet question and the three-line 0G answer.
9. Simulator: the spoken price alert and `PRICE ALERT SET`.
10. Simulator, then console Wallet view: the wallet frame and the four chains.
11. Phone: `/leaderboard` and `/record` with their answers.
12. Simulator and phone: busy mode, the held SOL signal, the alert DM on the phone, the catch-up frame.
13. Simulator: the idle feed for the close (5 s).
14. Spare: a 3 s clip of a double tap during the countdown showing `UNDONE`.

## Tips

- **Make the glasses display large.** The 576 x 288 display is the product. In the edit, scale the simulator to at least half the frame width, and crop away desktop chrome.
- **Side by side for the reply.** Shot 5 is the proof that the read and write loop is real. Keep the glasses and the phone both in frame, the phone on the right, and hold the threaded reply on screen for a full second.
- **Under 20 seconds a beat.** Cut waiting time (the card arriving, the model answering, the alert firing) in the edit, and show a small "cut" marker or a quick fade so nobody thinks a wait was hidden to fake speed.
- **Voice-over recorded separately.** Record the voice-over after the screen clips, read at a calm pace. The lines above run about 2:40 at 150 words a minute.
- **Captions.** Burn in short captions for the spoken commands ("Reply watching this one", "Tell me when ETH hits 1700"), because the simulator does not show the microphone.
- **Read the screen, not the script.** If the evidence line or the odds differ from the expected text, say what the screen says.
- **Do not double tap on the feed.** If the exit dialog appears, dismiss it and redo the clip.

## If something fails on camera

- No card after posting: check `/follow` in the group and bot privacy mode (`/api/health` shows `canReadAllGroupMessages`).
- `SAFETY VETO | HL_NOT_CONFIGURED`, `HL_MIN_NOTIONAL` or `HL_ORDER_REJECTED`: the Hyperliquid account is not set or has no test USDC. Use the 3c fallback.
- `DRAFT_CHANGED`: a position or the record changed since the card was drawn. The drafts refresh; pick again.
- `DUPLICATE_REPLAY_GUARD`: that action already ran on this card. Post a fresh message and use the new card.
- `PAIRING_SESSION_ACTIVE`, `SESSION_REQUIRED` or `SESSION_INVALID`: pair again (`/pair` to the bot). A server restart voids the session.
- `VOICE FAILED: STT_NOT_CONFIGURED`: type the sentence in the console box and say on camera that it was typed.
- `ASK | RULES (no AI model)`: the model call failed or no key is set. Do not call it a model answer; retry once or say it is the rule-based fallback.
- `ALERT NOT SET`: say "above" or "below" with a number, for example "Tell me when ETH is above 1700".
- No alert DM: the pairing must be a Telegram pairing (not the demo code), and the Mini App's alert DM switch must be on.
- Nothing appears on the glasses: Glint is not the open app, or the simulator lost the page. Reload it.
