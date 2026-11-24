# GLINT: act on a Telegram signal from your Even G2 glasses

[![Even Hub SDK](https://img.shields.io/badge/Even_Hub_SDK-v0.0.16-39ff7a?style=flat-square)](https://www.npmjs.com/package/@evenrealities/even_hub_sdk)
[![Pretext Font Engine](https://img.shields.io/badge/%40evenrealities%2Fpretext-v0.1.4-28c95d?style=flat-square)](https://www.npmjs.com/package/@evenrealities/pretext)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat-square)](./LICENSE)

> **Built for the Even Realities x TVM Ventures x Daos Hub "Heads Up" Hackathon**
> - **Track 01, Messaging & News:** Telegram (bot, threaded replies, Mini App)
> - **Track 02, Crypto & DeFi:** Hyperliquid (testnet perps), Polymarket (live odds, paper trades), TON / Gram wallet links
> - **Special prize:** Best Telegram Integration

---

## 1. The problem

The trigger happens in Telegram; the truth and the action live in other apps.

A message lands in your alpha group or OTC desk (*"ETH breaking out, longing now"*, *"Can you settle 180 USDT for the audit?"*). To act on it from a phone you unlock Telegram, read the thread, switch to Hyperliquid or Polymarket to check price, odds and your position, place the order, then switch back to Telegram and reply. That is a minute or more of heads-down context switching, often while walking or sitting in a meeting.

**Glint** is for traders, founders and funds wearing **Even Realities G2** glasses. The target is a loop of a few seconds, eyes up, on the G2's `576 x 288` monochrome display: **read the message with live market context, pick an action, confirm with one tap, and the order and the Telegram reply both go out.**

---

## 2. The loop: 3 frames on a 576 x 288 display

```
 Phone: someone types "ETH breaking out, longing now" in a followed Telegram group
   |
   v
 Glint backend (server/)                      Telegram Bot API (long poll)
   - noise filter: ticker + direction/urgency? else -> digest
   - hydrate: Hyperliquid TESTNET mark, 24h, funding, sparkline, your position
              Polymarket market (Gamma search) + price from the CLOB order book
              sender track record ("@MacroDesk 7/10 green 30d")
   - push to the glasses over Server-Sent Events (/api/stream)
   |
   v
 Even G2 (src/hud/glint_hud.ts, @evenrealities/even_hub_sdk + pretext)
   Frame 1 GLANCE_READ  -> Frame 2 INTENT_WRITE (3 drafts or voice) -> Frame 3 SAFETY_GATE
   tap -> 3 s undo countdown -> POST /api/execute {signalId, draftId, draftFingerprint}
   |
   v
 Glint backend: rebuilds the draft from its OWN data, runs 9 safety checks,
   signs a Hyperliquid testnet order (agent key, TP/SL attached), then sends a
   threaded Telegram reply with the real order id and explorer link.
```

### Frame 1: `GLANCE_READ` (Telegram message + live market data)
One pixel-measured card (every line is measured with `@evenrealities/pretext`):
- the distilled message and sender, with the sender's **track record** (`TRACK @MacroDesk 7/10 green 30d`, or `TRACK: no graded calls`);
- the **Hyperliquid testnet** mark, 24h change, funding, your open position and a sparkline image;
- the **Polymarket** market question and YES price in cents (or `ODDS N/A (NO_MARKET)` when nothing matches; nothing is invented).

### Frame 2: `INTENT_WRITE` (3 drafts, or a 3-word voice command)
- **Silent mode:** tap to see 3 drafts built from the data on the card, swipe to cycle. Examples: `1. HL TESTNET: LONG $250 ETH + TP/SL + Reply`, `2. CLOSE 50% ETH` (only when you hold a position) or `2. POLY PAPER: $100 NO @ 44c` (the paper side is chosen to agree with the signal), `3. TG REPLY` or `3. TON PAY` for an invoice.
- **Voice mode:** hold to talk. The glasses mic PCM (`bridge.audioControl`, `audioEvent.audioPcm`) is sent to the backend, wrapped as WAV and transcribed by **Groq Whisper** (`whisper-large-v3-turbo`; OpenAI `whisper-1` as fallback). The transcript is compiled deterministically: *"Long ETH 250"*, *"Short SOL 200"*, *"Close half"*, *"Bet 100 yes"*, *"Send 180 USDT"*, *"Reply I'm in"*.

### Frame 3: `SAFETY_GATE`, undo, receipt
The gate screen shows the draft the **server** rebuilt and the server's verdict, e.g. `RISK PASS: 9/9 CHECKS | 2.0x <= 2.0x | $250 | SERVER MARK`. Tap starts a **3-second undo window** (`EXECUTING IN 3.. 2x TAP = UNDO`); nothing is sent until it runs out. Then the receipt shows the real Hyperliquid order id, fill price, TP/SL prices and whether the Telegram reply was delivered.

### The safety gate (`src/domain/safety_gate.ts`, run on the server)
`/api/execute` reads only `{signalId, draftId, voiceTranscript?, draftFingerprint}`. Any price, size or draft the client sends is ignored. The server looks the signal up in its own store, fetches the Hyperliquid testnet mark itself, rebuilds the draft, refuses with `409 DRAFT_CHANGED` if the rebuilt draft is not the one the wearer confirmed, and then runs 9 deterministic checks (no LLM):

| # | Check | Rule |
|---|-------|------|
| 1 | `VENUE_TESTNET_OR_PAPER_ONLY` | Hyperliquid **testnet**, Polymarket **paper**, a TON wallet link, or a Telegram reply. Nothing else. |
| 2 | `PAIRING_SESSION_ACTIVE` | The caller holds the session token issued when this device was paired with a 6-digit code. |
| 3 | `MAX_NOTIONAL_CAP` | <= $500 hard ceiling (lower via env / Mini App); >= Hyperliquid's $10 minimum. TON amounts are converted to USD first. |
| 4 | `MAX_LEVERAGE_CAP` | <= 3x hard ceiling, counting the leverage of a position already open in that coin. |
| 5 | `PRICE_SANITY_BAND` | Limit price within 1.5% of the **server-fetched** mark (stale marks are refused). |
| 6 | `SLIPPAGE_GUARD` | <= 35 bps. |
| 7 | `PROTECTIVE_TPSL_ATTACHED` | Every perp entry carries a take-profit and a stop-loss. |
| 8 | `DUPLICATE_REPLAY_GUARD` | The same action on the same signal cannot run twice. |
| 9 | `TELEGRAM_REPLY_SANITY` | Reply is 2 to 280 characters. |

Limits are the minimum of the hard ceilings, the env values and the Mini App settings: settings can only tighten them. The client runs the same function as a preview only.

---

## 3. What is real, what needs your keys, what is paper or demo

| Feature | Status | Without the key |
|---|---|---|
| Hyperliquid testnet market data (mark, 24h, funding, sparkline) | **Real**, public info API, no key | works |
| Polymarket odds (Gamma search, price from the CLOB book: midpoint, or last trade when the spread is wider than 10c) | **Real**, public API, no key | works |
| Hyperliquid testnet orders: signed IOC entry with TP/SL legs, reduce-only closes, real `oid`, explorer link to the fill's tx (or the account page) | **Real**, needs `HL_TESTNET_AGENT_PRIVATE_KEY` + `HL_TESTNET_ACCOUNT_ADDRESS` | `503 HL_NOT_CONFIGURED`, no order, no receipt |
| Your positions on the card, position guardian alerts, one-tap close | **Real**, needs `HL_TESTNET_ACCOUNT_ADDRESS` (+ agent key to close) | card shows `NOT_CONFIGURED`; close returns 503 |
| Telegram listener (long poll), noise filter + digest, `/pair`, `/follow`, threaded replies with the real oid | **Real**, needs `TELEGRAM_BOT_TOKEN` and `GLINT_TELEGRAM_OWNER_IDS` | health shows `telegram.configured=false`; no replies are ever claimed |
| Telegram Mini App (pairing code, followed chats, risk limits, guardian thresholds, execution history) | **Real**, needs the bot token, an HTTPS tunnel and `GLINT_TELEGRAM_OWNER_IDS` | `503 BOT_TOKEN_MISSING` / `403 USER_NOT_ALLOWED` |
| Speech to text | **Real**, needs `GROQ_API_KEY` (or `OPENAI_API_KEY`) | `503 STT_NOT_CONFIGURED`, no canned transcript |
| Sender track record | **Real**: each LONG/SHORT call is graded 4 h later against Hyperliquid **mainnet** public candles (read-only); 30-day window | works (calls are recorded as messages arrive; import a chat export to backfill) |
| Polymarket trades | **Paper only**: logged with the live odds, labelled `PAPER ONLY`; nothing is sent to Polymarket | works |
| TON / Gram payments | **Wallet link**: a `ton://transfer` and Tonkeeper link with the amount filled in, also sent to your Telegram DM. Money moves only when **you** sign in your wallet | needs `GLINT_TON_RECIPIENT_ADDRESS` (or an address in the message), else `409 TON_RECIPIENT_MISSING` |
| Demo cards | **Demo**: 4 cards labelled `DEMO` (chat id `demo`), filled with real market data, shown only when no bot token is set. They never get a Telegram reply | n/a |

Mainnet trading is refused in code: the Hyperliquid transport is hard-wired to `https://api.hyperliquid-testnet.xyz` and checked before every request.

---

## 4. Features

- **Sender track record.** Every directional call from a followed chat is stored (`data/track_record.json`) and graded 4 hours later: green if price moved the caller's way. The card shows `@MacroDesk 7/10 green 30d` so you can answer "should I trust this?" at a glance. Backfill from a Telegram Desktop export with `npm run import:telegram`.
- **Position guardian.** The server polls your testnet positions every 10 s. Near liquidation, or past a PnL stop / take-profit (set in the Mini App), the glasses interrupt with an alert; tap closes the position reduce-only through the same safety gate.
- **TP/SL on every entry, plus a 3-second undo.** Entries carry an automatic take-profit (+3%) and stop-loss (-1.5%) by default. If the exchange accepts the entry but rejects the TP/SL legs, the server closes that new position again right away (`PROTECTION_FAILED_CLOSED`, only when the coin was flat before; otherwise the HUD offers a one-tap close). The undo window runs on the glasses before anything is sent; after that the only "undo" is a close.
- **Telegram Mini App companion** (`miniapp/`): get a pairing code, choose which chats Glint follows, set risk limits (they can only tighten the hard ceilings), guardian thresholds and the noise filter, and see Hyperliquid execution history.
- **Noise filter and digest.** Only messages with a ticker plus a clear direction, urgency or a price level (or a payment request) reach the glasses. Everything else is counted in a per-chat digest you can open from the glasses.
- **TON links.** "Settle 180 USDT" becomes a pre-filled `ton://transfer` / Tonkeeper link. The configured recipient wins over an address typed in the chat; a chat address is only a fallback and is flagged in the receipt.

---

## 5. Setup

### Prerequisites
- Node.js 20.12 or newer (22+ recommended; `process.loadEnvFile` reads `.env`).
- Optional: `npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator`.

### 5.1 Install and verify
```bash
git clone https://github.com/mrnetwork0001/Glint.git
cd Glint
npm install
cp .env.example .env
npm run verify
```
`npm run verify` runs `tsc --noEmit`, `vite build`, the vitest suite (**241 tests in 9 files**: 240 run, 1 opt-in live testnet read is skipped by default; every external call is mocked), `evenhub pack` to build `glint.ehpk`, and `maticsh-urls` to check every URL against the `app.json` whitelist.

### 5.2 Run it with no keys (demo mode)
```bash
npm run dev:server     # backend on 127.0.0.1:8787 (loopback only)
npm run dev:web        # Vite on :5173, proxies /api to the backend
npx @evenrealities/evenhub-simulator http://localhost:5173
```
Open `http://localhost:5173` for the glasses twin and companion console. With no bot token you get the 4 `DEMO` cards with real market data. To pair, enter the **demo code printed in the backend log** (`DEMO pairing (no Telegram bot): enter code NNN-NNN`), or set `GLINT_DEMO_PAIR_CODE`. Without Hyperliquid keys, executing an order returns `HL_NOT_CONFIGURED`; paper and reply drafts on demo cards are refused or logged honestly.

`GET /api/health?probe=1` shows exactly which integrations are live.

### 5.3 Hyperliquid testnet (real orders)
1. Open `https://app.hyperliquid-testnet.xyz` with your wallet and get test USDC from the testnet faucet (Hyperliquid may require the address to have used mainnet before).
2. Open the API page (`https://app.hyperliquid-testnet.xyz/API`), generate an **API wallet** (agent), authorize it with your wallet and copy its private key. An agent key can trade but cannot withdraw.
3. In `.env`:
   ```
   HL_TESTNET_AGENT_PRIVATE_KEY=0x...      # the API wallet's key
   HL_TESTNET_ACCOUNT_ADDRESS=0x...        # your main wallet address (the account it trades for)
   ```
4. Restart the backend. Health shows `hyperliquid.tradingConfigured=true`. Receipts link to `https://app.hyperliquid-testnet.xyz/explorer/tx/<hash>` (or `/explorer/address/<account>` until the fill hash is found).

Orders use isolated margin at the draft leverage (default 2x). If you already hold that coin above the cap (for example 20x cross set in the HL app), the server tries to lower it to the cap and refuses the entry if Hyperliquid will not.

### 5.4 Telegram bot
1. In **@BotFather**: `/newbot`, copy the token into `TELEGRAM_BOT_TOKEN`.
2. `/setprivacy` > your bot > **Disable**, so the bot sees normal group messages (or make the bot an admin). No webhook may be set on the token; Glint uses `getUpdates`.
3. Add the bot to your test group.
4. Start the backend and DM the bot `/pair`. The first time it answers with your Telegram user id: put it in `GLINT_TELEGRAM_OWNER_IDS=<id>` and restart. **Pairing and the Mini App refuse everyone until this is set.**
5. In the group, send `/follow` (or list chat ids in `TELEGRAM_FOLLOW_CHAT_IDS`).
6. DM `/pair` again: you get a 6-digit code (valid 120 s, single use). Enter it in the glasses companion. The device that pairs receives a session token; only that device can execute.

Now type `ETH breaking out, longing now` in the group from your phone: it appears on the glasses within a few seconds, and after you confirm, the bot replies in the thread with the oid and explorer link.

### 5.5 Speech to text
Create a key at `https://console.groq.com` and set `GROQ_API_KEY` (or `OPENAI_API_KEY`). Audio is capped at 10 s. Transcription requires a paired device.

### 5.6 Telegram Mini App (HTTPS tunnel + menu button)
Telegram only opens Mini Apps over HTTPS.
1. `cloudflared tunnel --url http://localhost:5173` (or `ngrok http 5173`). The Vite config already allows `*.trycloudflare.com` and `*.ngrok-free.app` hosts.
2. In @BotFather: **/mybots > your bot > Bot Settings > Menu Button**, set the URL to `https://<your-tunnel-host>/miniapp/`.
3. Open the bot, tap the menu button. Every Mini App request is authenticated with Telegram `initData` (HMAC with your bot token) and must come from a user in `GLINT_TELEGRAM_OWNER_IDS`.

The tunnel makes the dev server reachable from the internet. Read endpoints (signals, health) are visible to anyone with the URL; every action endpoint requires the paired device's session token.

### 5.7 Backfill the track record from a Telegram export
Telegram Desktop > chat > **Export chat history** > JSON, then:
```bash
npm run import:telegram -- path/to/result.json --alias "Macro Desk=@MacroDesk"
```
Exports contain display names, so map them to the `@handle` the bot sees. `--dry-run` prints what would be imported.

### 5.8 Environment variables
See `.env.example` for all of them. The main ones:

| Variable | Purpose |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Bot token from @BotFather |
| `GLINT_TELEGRAM_OWNER_IDS` | **Required with a bot.** Telegram user ids allowed to pair and to use the Mini App |
| `TELEGRAM_FOLLOW_CHAT_IDS` | Chats followed at boot (also `/follow` and the Mini App) |
| `HL_TESTNET_AGENT_PRIVATE_KEY`, `HL_TESTNET_ACCOUNT_ADDRESS` | Hyperliquid testnet API wallet and the account it trades for |
| `GROQ_API_KEY` / `OPENAI_API_KEY` | Whisper speech to text |
| `GLINT_TON_RECIPIENT_ADDRESS` | Wallet that "settle invoice" links pay |
| `GLINT_MAX_NOTIONAL_USD`, `GLINT_MAX_LEVERAGE`, `GLINT_MAX_SLIPPAGE_BPS` | Lower the hard ceilings ($500 / 3x / 35 bps) |
| `GLINT_DEFAULT_NOTIONAL_USD`, `GLINT_DEFAULT_LEVERAGE`, `GLINT_DEFAULT_TP_PCT`, `GLINT_DEFAULT_SL_PCT` | One-tap draft defaults (250 / 2x / +3% / -1.5%) |
| `GLINT_AUTO_CLOSE_UNPROTECTED` | Close an entry whose TP/SL was rejected (default 1) |
| `GLINT_DEMO_SEED`, `GLINT_DEMO_PAIR_CODE` | Demo cards and the demo pairing code (no-bot mode only) |
| `GLINT_HOST`, `PORT`, `GLINT_CORS_ORIGINS` | Bind address (default `127.0.0.1`), port, extra CORS origins (only the local Vite origins by default) |

### 5.9 On real glasses
Enable developer mode in the Even Realities app and run `npm run qr`. The glasses app talks only to its own backend (same origin through the Vite proxy, or `VITE_GLINT_API_BASE`, which must then be added to the `app.json` whitelist). No secret is ever in the client bundle.

---

## 6. Security notes
- Secrets are read only by the server from `process.env`; nothing under `src/` reads them, so they never reach the client bundle.
- The backend listens on `127.0.0.1` by default; the glasses reach it through the Vite proxy.
- Pairing issues a random session token to the device that entered the code; the safety gate's pairing check passes only for that token. Re-pairing, unpairing or a restart invalidates it.
- Only `GLINT_TELEGRAM_OWNER_IDS` can get pairing codes or use the Mini App (deny by default).
- CORS allows only the local Vite origins unless you add more.
- Malformed requests get the documented JSON error (`{ok:false, error, message}`), never a stack trace.
- Known limits: signals, executions, pairing and guardian state are in memory and reset on restart (settings, followed chats and the track record are saved under `data/`). The 3-second undo is client-side; there is no exchange-side cancel of a filled order.

---

## 7. Disclosure: what existed before Nov 23

Per the hackathon rule (*"say in your README what existed before Nov 23"*):
- **All Glint application code** (`src/`, `server/`, `scripts/`, `miniapp/`, `tests/`, `app.json`, `docs/`) was written during the Heads Up build window.
- **Pre-existing open-source libraries:**
  - `@evenrealities/even_hub_sdk` (0.0.16): Even Realities WebView bridge SDK
  - `@evenrealities/pretext` (0.1.4): Even Realities pixel-accurate font measurement
  - `@evenrealities/evenhub-cli` (0.2.0) and `@evenrealities/evenhub-simulator` (0.9.5): packaging and simulator
  - `@maticsh/testing` (0.2.0): `FakeBridge`, `lintManifest`, `scanUrls` test harness for Even G2 apps
  - `@nktkas/hyperliquid` (0.33): Hyperliquid TypeScript SDK (signing and API clients)
  - `viem` (2.x): Ethereum accounts and signing used by the Hyperliquid SDK
  - `express`, `cors`, `ws`, `vite`, `typescript`, `tsx`, `vitest`
- **Public APIs:** Telegram Bot API and Telegram Mini Apps (`telegram-web-app.js`); Hyperliquid testnet info and exchange API (`https://api.hyperliquid-testnet.xyz`); Hyperliquid mainnet info API (read-only candles for the track record); Polymarket Gamma (`https://gamma-api.polymarket.com`) and CLOB (`https://clob.polymarket.com`) read APIs; Groq and OpenAI Whisper transcription APIs; TON `ton://transfer` and Tonkeeper link formats.

---

## 8. Five API feature requests for partner teams

Details in [docs/FEATURE_REQUESTS.md](./docs/FEATURE_REQUESTS.md):

1. **Even Hub SDK:** on-device VAD and Opus framing on `audioEvent`, so voice commands end without a button and use less BLE bandwidth.
2. **G2 firmware font (`@evenrealities/pretext`):** glyphs for `'✓'`, `'✗'`, `'▸'` and `'¢'`; today `getAdvW` returns 0 for them and Glint has to substitute (`src/hud/pretext_layout.ts`).
3. **Telegram Bot API:** a first-party short-lived wearable pairing code scoped to read/reply in chosen chats.
4. **Hyperliquid:** protocol-level max notional, max leverage and allowed coins on agent wallets (`approveAgent`).
5. **Polymarket:** a low-latency ticker-to-best-market lookup returning the top liquid market and its book price in one call.

---

## 9. Repository structure

```text
Glint/
├── app.json                      Even Hub manifest (network whitelist, mic permission)
├── index.html                    Glasses app entry (WebView)
├── miniapp/index.html            Telegram Mini App entry
├── src/
│   ├── main.ts                   Glasses app bootstrap + desktop companion console
│   ├── hud/glint_hud.ts          3-frame HUD state machine, undo countdown, receipts, guardian alerts
│   ├── hud/glint_api.ts          Backend client (session token, SSE, pessimistic error mapping)
│   ├── hud/bridge_adapter.ts     Even bridge + browser bridge
│   ├── hud/browser_mic.ts        Browser mic fallback (16 kHz PCM)
│   ├── hud/pretext_layout.ts     Pixel measurement, glyph sanitizer, sparkline bitmap
│   ├── domain/safety_gate.ts     9-check deterministic safety gate (shared client/server)
│   ├── domain/draft_fingerprint.ts  What-the-wearer-confirmed fingerprint
│   ├── domain/voice_compiler.ts  Smart drafts + voice command compiler
│   ├── domain/signal_parser.ts   Ticker / direction extraction
│   ├── domain/noise_filter.ts    HUD vs digest rule
│   ├── domain/track_record.ts    Call grading (pure)
│   ├── domain/position_guardian.ts  Guardian alert rules (pure)
│   ├── domain/ton_links.ts       ton:// and Tonkeeper links, TON address validation
│   ├── domain/default_signals.ts Demo seeds + hydrated signal builder
│   ├── miniapp/                  Mini App UI, API types, settings clamping
│   └── types/glint.ts            Shared types
├── server/
│   ├── index.ts                  Entry: loads .env, wires real modules, listens on 127.0.0.1
│   ├── app.ts                    Express app: pairing, execute, guardian, Mini App, SSE
│   ├── venues/hyperliquid.ts     Testnet-only orders, TP/SL, closes, explorer links
│   ├── venues/polymarket.ts      Gamma search + CLOB price
│   ├── market_data.ts            Read-only testnet market data and positions
│   ├── telegram/bot.ts           Long-poll bot: /pair, /follow, threaded replies
│   ├── telegram/pairing.ts       6-digit codes (120 s, single use, rate limited)
│   ├── telegram/init_data.ts     Mini App initData validation
│   ├── voice/stt.ts              PCM -> WAV -> Groq / OpenAI Whisper
│   ├── track_record_store.ts     Track record storage and grading
│   └── settings_store.ts         data/settings.json
├── scripts/import_telegram_export.ts   Track record backfill
├── tests/                        vitest suites (all network mocked)
└── docs/
    ├── DEMO_SCRIPT.md            3-minute demo script
    └── FEATURE_REQUESTS.md       Partner feature requests
```

---

## License
[Apache 2.0](./LICENSE)
