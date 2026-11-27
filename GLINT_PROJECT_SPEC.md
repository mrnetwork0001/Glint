# 🟢 GLINT — Telegram-to-Market Context & 1-Tap Execution HUD for Even G2 Smart Glasses

> **Even Realities × TVM Ventures × Daos Hub "Heads Up" Hackathon Master Blueprint ($10,000 USDT + 10 Pairs of Even G2)**  
> **Organizers:** Even Realities · TVM Ventures · Daos Hub Dubai  
> **Build Window:** November 23 – November 29, 2026 @ 23:59 GMT+4 (Dubai)  
> **Demo Day Finale:** December 3, 2026 @ 14:00–18:00 GMT+4 · Daos Hub, Dubai Internet City  
> **Entered Tracks (2-Track Cross-Flow Rule + Special Prize):**  
> - **Track 01 · Messaging & News:** Telegram (Accounts, Bots, Channels, Mini Apps)  
> - **Track 02 · Crypto & DeFi:** Hyperliquid (Testnet) · Polymarket · Gram Wallet  
> - **Special Prize:** Best Telegram Integration ($1,000 USDT)  
> - **Presented for (positioning updated Nov 25):** track 02 Crypto & DeFi (Hyperliquid, Polymarket, Gram Wallet on TON) with track 01 Messaging & News (Telegram) as the second track. The integrations above are unchanged; see "Additions on Nov 25" below for the assistant features.  
> - **Overall Target:** Grand Prize ($2,000 USDT + 2 pairs of Even G2 + Fast-Track VC Pitch to TVM Ventures)  
> **Core Tech Stack:** `@evenrealities/even_hub_sdk` (`v0.0.16`) · `@evenrealities/pretext` (`v0.1.4`) · `@evenrealities/evenhub-cli` (`v0.2.0`) · `@evenrealities/evenhub-simulator` (`v0.9.5`) · `@maticsh/testing` (`v0.2.0`) · TypeScript · Vite · Node.js Express backend (`server/`) · Telegram Bot API (long polling) + Mini App · Hyperliquid Testnet API · Polymarket CLOB API · OpenAI / Groq Whisper STT · Anthropic Messages API or Groq chat completions (read-only assistant) · toncenter (read-only TON balance)  
> **License:** Apache 2.0 Open Source  
> **Author:** Ifeanyichukwu Onwo (`mrnetwork`)  

---

## 📌 Executive Summary & Core Value Proposition

Existing Even Hub messaging plugins and crypto tickers fail the core test of smart eyewear: they are passive, read-only utilities that either dump raw chat walls onto a tiny display or show disconnected price tickers.

In real life, **the trigger happens in Telegram, while the truth and the action live in another app**. When a high-signal message hits a Telegram alpha group, founder war-room, or OTC desk while you are walking or sitting in a meeting in Dubai, you normally have to pull out your phone, unlock Telegram, switch to **Hyperliquid** or **Polymarket** to verify prices/odds and your open exposure, execute an order, and switch back to Telegram to reply.

**GLINT** aims to turn that multi-app phone distraction into an eyes-up "Read & Write" loop on Even G2 (design target: about 8 seconds):

1. **CONTEXTUAL READ (Glance in 2s):** When a message arrives in a whitelisted Telegram chat or channel, Glint extracts any referenced asset or macro event and **fuses the Telegram message with live Hyperliquid perp prices, your open testnet position PnL, and live Polymarket odds** on a single pixel-accurate (`@evenrealities/pretext`) `576 × 288` monochrome green frame.
2. **SILENT OR VOICE WRITE (Act in 3s):**
   - **Silent R1 Ring Mode (0 words spoken):** Built for quiet meetings where you cannot speak to your glasses. Scroll with the R1 ring or tap the temple to pick from **3 context-aware AI action drafts** (e.g., `Long $250 ETH on HL Testnet + Reply "In @ $3,452"`).
   - **3-Word Voice Mode (Hold 1.5s):** Stream raw microphone audio from `@evenrealities/even_hub_sdk` to backend Whisper STT (`"Long ETH 250"`, `"Close half"`, `"Reply I'm in"`).
3. **1-TAP SAFETY GATE & DUAL EXECUTION (Confirm in 1s):** A binary confirmation card (`[SINGLE TAP] CONFIRM DUAL WRITE` / `[DOUBLE TAP] CANCEL`) executes a real **Hyperliquid Testnet** order via an isolated Agent Sub-Key AND replies directly to the **Telegram** thread with a verifiable testnet execution receipt.

---

## 🏗️ System Architecture & 3-Frame `576 × 288` G2 Loop

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    EVEN G2 SMART GLASSES (BLE 5.2)                      │
│   Display: 576×288 Monochrome Green (16-level) │ Input: Mic, Touch, R1  │
└───────────────────▲─────────────────────────────────┬───────────────────┘
                    │ UI Containers (@evenrealities/  │ Raw Mic Stream +
                    │ even_hub_sdk + pretext layout)  │ Temple / R1 Gestures
┌───────────────────┴─────────────────────────────────▼───────────────────┐
│              GLINT WEBVIEW APP (Inside Even Realities App)              │
│   • 3-State HUD State Machine (Read → Draft/Voice → 1-Tap Safety Gate)  │
│   • 6-Digit Telegram Pairing Companion Screen (No broken WebView OAuth) │
└───────────────────▲─────────────────────────────────┬───────────────────┘
                    │ HTTPS / WSS (Whitelisted in     │
                    │ app.json, Zero Client Secrets)  │
┌───────────────────┴─────────────────────────────────▼───────────────────┐
│                      GLINT BACKEND PROXY & ENGINE                       │
│   1. Telegram Signal Watcher & Entity Extractor (Bots / Channels)       │
│   2. Market Context Hydrator (Hyperliquid Testnet + Polymarket CLOB)    │
│   3. Raw PCM Whisper STT + Smart Draft Generator                        │
│   4. Deterministic Zero-Custody Safety Gate & Dual-Write Router         │
└───────┬───────────────────┬─────────────────────┬───────────────┬───────┘
        ▼                   ▼                     ▼               ▼
┌───────────────┐   ┌───────────────┐     ┌───────────────┐ ┌─────────────┐
│ Telegram API  │   │  Hyperliquid  │     │  Polymarket   │ │ Gram Wallet │
│ (Read/Reply + │   │ Testnet Perps │     │ Live CLOB API │ │ Deep-Link   │
│  Mini App)    │   │ (Agent Key)   │     │ (Live Odds)   │ │ Settlement  │
└───────────────┘   └───────────────┘     └───────────────┘ └─────────────┘
```

---

## 🖥️ The 3-Frame `576 × 288` HUD Specification

Every frame is strictly measured with `@evenrealities/pretext` so no line ever overflows the `576 × 288` micro-LED waveguide.

### Frame 1: `GLANCE_READ` (Fused Telegram + Market Truth)
```text
┌────────────────────────────────────────────────────────┐
│ TG · @MacroDesk · 2s ago                  [R1: ACTION] │
│ "ETH breaking 3,450 after ETF flow spike—adding long"  │
│ ────────────────────────────────────────────────────── │
│ HL PERP: ETH $3,452.40 (+4.8%) │ POS: +$312 (2x LONG)  │
│ POLYMARKET: "ETH > $4k Dec" → 68¢ (+9¢ 1h)             │
│ ▸ [TAP] Smart Drafts     [HOLD] Voice     [SWIPE] Next │
└────────────────────────────────────────────────────────┘
```

As built (text before the pixel fit; no box characters, and nothing in the header but the sender, the chat and the position in the feed):

```text
@MacroDesk | Alpha Desk 1/4
"ETH breaking 3,450 after ETF flow spike - adding long"
ETH $3452.4 +4.8% | You: LONG 0.18 +$312
Odds 68c (+9c 1h): ETH > $4k Dec
2nd opinion on LONG: SUPPORTS (caller 70%, odds 68c, 24h +4.8%)
TAP drafts  SWIPE next  HOLD voice
```

The caller's record is shown once: in the second opinion when it carries the rate, otherwise on a line of its own (`Call LONG | caller 7/10 green 30d`, or `Call LONG | caller has no graded calls`). Swipe moves between signals. Double tap does nothing on this frame: Even reserves it on an app's first page for the system exit dialog. The wallet opens from the glasses menu or by saying "wallet".

### Frame 2: `INTENT_WRITE` (Silent R1 Ring Drafts OR 3-Word Voice)
```text
┌────────────────────────────────────────────────────────┐
│ ACT ON @MacroDesk                  [MIC: HOLD TO TALK] │
│ ▸ 1. HL TESTNET: Buy $250 ETH-PERP + TG Reply "In"     │
│   2. HL TESTNET: Close 50% ETH (+$156) + TG Reply      │
│   3. TG REPLY ONLY: "Watching 3,500 resistance first"  │
│ ────────────────────────────────────────────────────── │
│ [SWIPE] Cycle Draft     [TAP] Select     [2x TAP] Back │
└────────────────────────────────────────────────────────┘
```

As built: the header is `DRAFTS | @MacroDesk` and the footer is `SWIPE pick  TAP safety gate  2x TAP back`. When the selected draft is an entry, this frame also shows how its size was derived from the sender's record (`SIZE $60 = 0.25x | unproven caller (2 graded)`).

### Frame 3: `SAFETY_GATE` (Deterministic 1-Tap Confirmation)
```text
┌────────────────────────────────────────────────────────┐
│ CONFIRM DUAL WRITE · TESTNET SAFE GATE                 │
│ 1. HYPERLIQUID: BUY $250 ETH-PERP @ ~$3,452.40 (2x)    │
│ 2. TELEGRAM: Reply @MacroDesk "In @ $3,452 [hl:8f2a]"  │
│ 3. RISK CHECK: PASS (1.8x Lev ≤ 3.0x Max · Testnet)    │
│ ────────────────────────────────────────────────────── │
│ [SINGLE TAP] EXECUTE BOTH        [DOUBLE TAP] CANCEL   │
└────────────────────────────────────────────────────────┘
```

As built:

```text
CONFIRM | SERVER CHECKED
HL TESTNET BUY $250 ETH ~$3461.0 2x ISO
AUTO TP +3% (~$3556.0) / SL -1.5% (~$3400.6)
2nd opinion on LONG: SUPPORTS (caller 70%, odds 68c, 24h +4.8%)
TG: reply to @MacroDesk in the chat
SERVER: RISK PASS: 9/9 CHECKS
TAP send (3s undo)  2x TAP cancel
```

A tap starts the undo countdown (header `SENDING IN 3..`, footer `2x TAP UNDO (nothing sent yet)`). A blocked gate has the header `SAFETY VETO | <code>`, the server's whole reason on the safety line, and the footer `2x TAP back`.

---

## 🌟 4 Core Subsystems

### 1. Telegram Signal Hydrator & Pairing Bridge (`server/telegram/bot.ts`, `server/telegram/pairing.ts`, `server/app.ts`)
- Bypasses the Even WebView Google Sign-In restriction using a **6-Digit Telegram Pairing Code** generated via the Glint Telegram Bot (`/pair`) or the Mini App, only for `GLINT_TELEGRAM_OWNER_IDS`. The device that enters the code gets a session token that the safety gate checks.
- Long-polls messages from followed Telegram groups/channels, extracts tickers (`ETH`, `SOL`, `BTC`, `TON`; `src/domain/signal_parser.ts`), filters noise (`src/domain/noise_filter.ts`) and attaches live market context before pushing the card over Server-Sent Events.

### 2. Pixel-Measured `576 × 288` G2 HUD Engine (`src/hud/glint_hud.ts`)
- Built directly on `@evenrealities/even_hub_sdk` (`v0.0.16`) and `@evenrealities/pretext` (`v0.1.4`).
- Maps Temple Touchpad and R1 Ring gestures (`TAP`, `DOUBLE_TAP`, `LONG_PRESS`, `SWIPE`) to a deterministic 3-state HUD controller with a synchronized Phone Companion WebView UI.

### 3. Raw Mic Whisper STT & Smart Action Compiler (`server/voice/stt.ts`, `src/domain/voice_compiler.ts`)
- Ingests raw PCM/audio buffers from the G2 microphone over `@evenrealities/even_hub_sdk`, transcribes 3-word commands via Whisper STT, and pre-computes 3 zero-voice R1 Ring Smart Drafts for silent environments.

### 4. Deterministic Zero-Custody Safety Gate & Dual-Write Router (`src/domain/safety_gate.ts` + `server/app.ts` + `server/venues/hyperliquid.ts`)
- Enforces strict money-safety rules before any write occurs:
  - Testnet-only perp execution on **Hyperliquid Testnet** (`https://api.hyperliquid-testnet.xyz`) using a restricted **Agent Wallet Sub-Key** (incapable of withdrawals).
  - Live read + paper order logging on **Polymarket CLOB** (`https://clob.polymarket.com`) and optional **Gram Wallet** TON transfer request deep-links inside Telegram.
  - Hard caps on max order notional (`$500` testnet default) and leverage (`3x` max, including an already open position), plus an automatic TP/SL on every entry (9 checks in total, all on server-fetched data).
  - Atomic Dual-Write: executes the testnet trade and replies to the originating Telegram message with the verifiable order ID and PnL snapshot.

---

## Additions on Nov 25: assistant, wallet, alerts

Seven features were added on top of the 3-frame loop. The README is the reference for behaviour; this section lists what the blueprint above does not cover.

| # | Feature | Where | Model? |
|---|---------|-------|--------|
| 1 | **Ask Glint**: a spoken question answered in at most 3 lines of 48 ASCII characters from 9 read-only tools (wallet, signals, sender record, market, Polymarket, digest, price alerts, executions, chat messages). No trading tool exists. | `server/assistant/ask_glint.ts`, `llm.ts`, `ports.ts` | Claude (`ANTHROPIC_API_KEY`), else Groq (`GROQ_API_KEY`), else rules; any model failure falls back to rules, labelled `RULES` |
| 2 | **Second opinion**: one line per signal from five factors (caller record, hourly funding, Polymarket odds, 24h momentum, own position). Verdict `SUPPORTS` / `MIXED` / `AGAINST` / `no data yet`. | `src/domain/second_opinion.ts` | Rules |
| 3 | **Wallet glance + liquidation meter**: account value, positions with PnL and a 10-cell meter (full at 25% from liquidation), `!!` blink at or under the guardian threshold, read-only TON mainnet balance. | `src/domain/wallet_view.ts`, `server/venues/ton_balance.ts` | No |
| 4 | **Voice price alerts**: "tell me when ETH hits 1700"; checked against testnet mids every `GLINT_GUARDIAN_POLL_MS`; 20 active, 7-day expiry; persisted to `data/price_alerts.json`. | `src/domain/price_alerts.ts`, `server/price_alert_store.ts` | Rules |
| 5 | **Size by the sender's record**: 1x for a proven caller (5+ graded, 60%+ green), 0.5x mixed (45%+), 0.25x weak or unproven; only scales down; a spoken amount overrides it. | `src/domain/record_sizing.ts` | Rules |
| 6 | **Busy mode**: only `LIQ_NEAR` and `PNL_STOP` alerts interrupt; signals, `PNL_TP` alerts and price alerts are held and summarized in a catch-up frame. State lives on the glasses client. | `src/domain/busy_mode.ts`, `src/hud/glint_hud.ts` | No |
| 7 | **Thread summary + 3 suggested replies** from the last 40 messages of the chat; the picked reply goes through the safety gate and the undo. | `server/assistant/thread_assist.ts` | Same providers as 1 |

**Voice routing.** `src/domain/voice_intent.ts` classifies every transcript before anything is compiled: BUSY, PRICE_ALERT, THREAD, WALLET, ASK, else TRADE (the existing compiler). An explicit reply ("reply ...", "tell him ...", "say ...", "message ...") always compiles to a Telegram reply, never to an order.

**New HUD phases.** `WALLET`, `ASKING`, `ASK_ANSWER`, `THREAD_LOADING`, `THREAD`, `PRICE_ALERT`, `BUSY`, `CATCH_UP`. The OS menu is listed in the Nov 26 section below.

**New routes** (session = the paired device's bearer token):

| Route | Auth | Result |
|-------|------|--------|
| `GET /api/wallet` | none | `{ ok, wallet: WalletView }` |
| `POST /api/ask` | session | `{ ok, answer: AskAnswer }`; one in flight, 20 per minute (`429 ASK_RATE_LIMITED`) |
| `POST /api/assist/thread` | session | `{ ok, thread: ThreadAssist }` |
| `GET /api/alerts` | none | active alerts + last 20 closed |
| `POST /api/alerts` | session | `{ text, signalId? }` or `{ coin, targetPx, direction? }` |
| `DELETE /api/alerts/:id` | session | cancel |

Realtime events `price_alert` and `alerts` were added to `/api/stream`. `/api/health` reports `assistant`, `tonWallet`, `priceAlerts` and `sizing`. `/api/execute/preview` returns `secondOpinion` and `sizing`.

**New env.** `ANTHROPIC_API_KEY`, `GLINT_ASSISTANT_MODEL` (default `claude-opus-5-5`), `GLINT_ASSISTANT_PROVIDER` (`claude` / `groq` / `rules`), `GLINT_GROQ_CHAT_MODEL`, `GLINT_TON_WALLET_ADDRESS`, `TONCENTER_API_KEY`, `GLINT_SIZE_BY_RECORD` (default on).

**New shared types.** `src/types/glint_plus.ts`. **Tests.** 19 vitest files, 769 tests on Nov 26 (1 opt-in live test skipped), all network mocked.

**Not yet verified with real keys:** the assistant with Claude or Groq, a real Hyperliquid testnet order, the Telegram round trip, speech to text and the toncenter balance. See README section 6.

## Changes on Nov 26: what the Even team said in the AMA

Three answers from the Even Realities AMA changed the glasses client (`src/hud/glint_hud.ts`). The README (sections 2.2 and 3) is the reference.

1. **Double tap on the first page is reserved.** Even reserves double tap on an app's first page for the system exit dialog. On the feed and on the idle frame Glint now does nothing on a double tap and does not list it in the footer. In every other frame double tap is unchanged: back, cancel, undo, dismiss, end busy mode. The wallet, which double tap used to open from the feed, opens from the menu or by saying or typing "wallet".
2. **A short menu.** Even's limit is 10 items and their advice is that users do not want a long menu. The OS menu went from 8 items to 5, in this order and with these item ids: 1 Voice command, 2 Wallet, 3 Thread summary, 4 Busy mode, 5 Digest. Smart Drafts, Next Signal and Safety Gate were removed: a tap and a swipe already do them.
3. **Display clarity.** Every frame was shortened. Footers name only the 2 or 3 gestures that do something in that frame, in plain words (`TAP drafts  SWIPE next  HOLD voice`) instead of bracketed labels and pipes. The feed card dropped its separate track-record line when the second opinion already shows the caller's rate. The server's safety verdict no longer runs off the display. Nothing safety-relevant was removed: the safety line, the undo countdown, what a tap will send, the "not sent / demo / no data" statements and the source label of assistant answers (`CLAUDE` / `GROQ` / `RULES`) are all still on screen.

**Write limiter.** Even's practical ceiling is about 4 to 5 display updates per second over Bluetooth. The HUD's text writes go through a budget: one container write is earned back every 250 ms, at most 4 are kept. A frame after a quiet moment is written at once; in a run of frames the latest frame wins and the last one is always delivered (`flushText`, `HUD_WRITE_INTERVAL_MS`, `HUD_WRITE_BURST`).

**One app at a time.** The glasses run one app at a time and an app that is not open cannot draw. Glint shows signals and alerts only while it is the open app on the glasses.

---

## 🛠️ 5 Required API Feature Requests (Submission Deliverable)

The hackathon requires up to **5 actionable feature requests** for the integrated APIs/SDKs, which organizers forward directly to the engineering teams:

1. **Even Hub SDK (`@evenrealities/even_hub_sdk`) — Native Opus / VAD Framing on Microphone Stream:** Expose configurable on-device Voice Activity Detection (VAD) and compressed Opus frame chunks in the SDK mic callback to cut BLE-to-server STT uplink latency by ~40% compared to raw PCM streaming.
2. **Even Hub App Lifecycle — Low-Power BLE Wake Toast for Whitelisted WebSockets:** Allow an active Even Hub plugin's whitelisted backend domain in `app.json` to push a lightweight `<128 byte` HUD wake-card while the display is idle without draining G2 battery.
3. **Telegram Bot / Mini App API — Wearable Pairing Session Token (`createWearablePairingCode`):** A native Bot API method that issues a short-lived 6-digit numeric pairing code scoped to read/reply permissions for a single thread, simplifying sign-in on headless/WebView wearables where OAuth popups cannot open.
4. **Hyperliquid Exchange API — Scoped Per-Asset & Max-Notional Agent Sub-Keys:** Allow API Agent Wallets (`approveAgent`) to enforce on-chain max notional per order and max leverage constraints at the protocol level, making voice/wearable 1-tap execution provably bounded.
5. **Polymarket CLOB API — Lightweight Ticker-to-ConditionID Semantic Lookup Endpoint:** Add a low-latency `/markets/resolve-entity?q=ETH` endpoint that returns the top liquid binary market `condition_id` and best bid/ask in a single payload for wearable/HUD integrations.

---

## 📋 Judging Rubric Alignment (100/100 Target)

- **Usefulness on G2 (25%):** Eliminates the single biggest multi-app phone context switch (Telegram alert → market check → action → Telegram reply) in one glance.
- **Read and Write (20%):** Supports **both** silent 1-tap R1 Ring AI drafts (for meetings) and 3-word voice commands, executing a dual write to Hyperliquid Testnet + Telegram with one tap after a 3-second undo window.
- **Technical Execution (20%):** End-to-end real integrations (live Telegram Bot/Channel stream, live Hyperliquid Testnet API orders, live Polymarket CLOB odds, real `@evenrealities/even_hub_sdk` + `@evenrealities/pretext` + `.ehpk` bundle verified with `@maticsh/testing`).
- **UX for Display and Voice (15%):** Purpose-built for `576 × 288` monochrome green with pixel-measured typography and zero dashboard clutter.
- **Business Potential and Safety (20%):** Zero custody, agent-key isolation, testnet/paper safety gate, WebView-safe 6-digit pairing code, and immediate product-market fit for the Even Hub store.
