# GLINT: 3-minute demo script (one take of the real loop)

> **Target length:** about 2:45 (the limit is 3:00).
> **Screen:** split view. Left: the Even Hub simulator (or the G2 glasses capture) on `http://localhost:5173`. Right: a phone showing the Telegram test group. Keep a browser tab ready on the Hyperliquid testnet explorer.
> **Everything shown is live:** real Telegram bot, real Hyperliquid testnet order, real Polymarket odds, real Groq transcription. No demo cards (a bot token is set, so they are off).

## Before recording (checklist)
- `.env` has `TELEGRAM_BOT_TOKEN`, `GLINT_TELEGRAM_OWNER_IDS`, `HL_TESTNET_AGENT_PRIVATE_KEY`, `HL_TESTNET_ACCOUNT_ADDRESS`, `GROQ_API_KEY`.
- Bot privacy mode is disabled in @BotFather, the bot is in the test group, and `/follow` was sent there.
- The testnet account has test USDC and **no open ETH position** (so draft 1 is a fresh long and draft 2 is the Polymarket paper bet).
- `npm run dev:server` and `npm run dev:web` are running; `GET /api/health?probe=1` shows telegram, hyperliquid trading, polymarket and stt all live.
- The glasses are paired: DM the bot `/pair`, enter the code in the companion. Pairing status shows `PAIRED @you`.
- Optional, for the track record line: import a chat export (`npm run import:telegram -- result.json --alias "Name=@handle"`) so the sender has graded calls.

---

## 0:00 - 0:20 · The problem
- **Visual:** the glasses idle on the feed.
- **Voiceover:**
  > "The trigger happens in Telegram. The truth and the action live somewhere else. On a phone you read the message, switch to Hyperliquid and Polymarket to check price, odds and your position, place the trade, then switch back to reply. Glint does that loop on Even G2 glasses, eyes up."

## 0:20 - 0:50 · Read: a message typed on a phone shows up on the glasses
- **Visual:** on the phone, type in the group: `ETH breaking out, longing now`. Within a few seconds the glasses show the card.
- **Point at:** the sender line with the **track record** (`TRACK @MacroDesk 7/10 green 30d`), the Hyperliquid testnet mark and 24h change, the sparkline, and the Polymarket question with its YES price in cents.
- **Voiceover:**
  > "Glint's bot is listening in the group. The noise filter only lets through messages with a ticker and a clear direction; chatter goes to a digest. The card fuses the message with the live Hyperliquid testnet price, my position, live Polymarket odds from the order book, and the sender's track record: seven of their last ten calls went the right way."
- **Optional cut-away:** open polymarket.com on the same market to show the price matches.

## 0:50 - 1:30 · Write: three drafts, or say it out loud
- **Visual:** tap once: three drafts appear. Swipe through them (`1. LONG $250 ETH + TP/SL + Reply`, `2. POLY PAPER ...`, `3. TG REPLY`). Then hold to talk and say **"Long ETH 250"**.
- **Voiceover:**
  > "In a meeting I can pick one of three drafts silently with the ring. Walking, I just hold and say three words. The audio goes to Groq Whisper and comes back as text in well under a second, then a deterministic compiler, not an LLM, turns it into an order."

## 1:30 - 2:05 · The safety gate and the 3-second undo
- **Visual:** the gate screen: `SERVER: RISK PASS: 9/9 CHECKS | 2.0x <= 2.0x | $250 | SERVER MARK`, with the TP and SL prices. Tap: `EXECUTING IN 3.. 2x TAP = UNDO`. (Optionally show one undo first: double tap, "nothing sent yet", then go again.)
- **Voiceover:**
  > "The server ignores any price the glasses send. It rebuilds the order from its own data, fetches the mark itself and runs nine checks: testnet only, paired device, a $250 cap, leverage cap, a price band, slippage, a stop-loss and take-profit on every entry, and no replays. Then I get three seconds to change my mind."

## 2:05 - 2:35 · The order on Hyperliquid's explorer, the reply in Telegram
- **Visual:** the receipt on the glasses: `FILLED LONG ETH | oid ...`, fill price, `TP $... / SL $... attached`, `TG reply delivered`. Switch to the explorer tab and open the link from the receipt (`app.hyperliquid-testnet.xyz/explorer/tx/...`). Then show the phone: the bot's threaded reply under the original message with the oid and the same link.
- **Voiceover:**
  > "Here's the order on Hyperliquid's testnet explorer, signed by an agent key that can trade but never withdraw. And in Telegram, the bot replied in the thread with the real order id. One tap, both writes."

## 2:35 - 2:50 · It warns you, too
- **Visual:** (if time) a guardian alert on the glasses, e.g. `ETH 4.1% from liquidation`, and the one-tap close. Or show the Mini App: pairing, followed chats, risk limits.
- **Voiceover:**
  > "Glint also works the other way: it warns me when a position gets close to liquidation, and one tap closes it. Thanks for watching."

---

### If something fails on camera
- No card after typing: check `/follow` in the group and bot privacy mode (`/api/health` shows `canReadAllGroupMessages`).
- `HL_MIN_NOTIONAL` / `HL_ORDER_REJECTED`: the account needs test USDC.
- `DRAFT_CHANGED`: a position opened or closed since the card was drawn; the glasses refresh the drafts, pick again.
- `PAIRING_SESSION_ACTIVE`: this device is not the paired one (or the server restarted); pair again.
