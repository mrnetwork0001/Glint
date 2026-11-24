# 🟢 GLINT — Telegram-to-Market Context & 1-Tap Execution HUD for Even G2 Smart Glasses

> **Even Realities × TVM Ventures × Daos Hub "Heads Up" Hackathon Master Blueprint ($10,000 USDT + 10 Pairs of Even G2)**  
> **Organizers:** Even Realities · TVM Ventures · Daos Hub Dubai  
> **Build Window:** November 23 – November 29, 2026 @ 23:59 GMT+4 (Dubai)  
> **Demo Day Finale:** December 3, 2026 @ 14:00–18:00 GMT+4 · Daos Hub, Dubai Internet City  
> **Entered Tracks (2-Track Cross-Flow Rule + Special Prize):**  
> - **Track 01 · Messaging & News:** Telegram (Accounts, Bots, Channels, Mini Apps)  
> - **Track 02 · Crypto & DeFi:** Hyperliquid (Testnet) · Polymarket · Gram Wallet  
> - **Special Prize:** Best Telegram Integration ($1,000 USDT)  
> - **Overall Target:** Grand Prize ($2,000 USDT + 2 pairs of Even G2 + Fast-Track VC Pitch to TVM Ventures)  
> **Core Tech Stack:** `@evenrealities/even_hub_sdk` (`v0.0.16`) · `@evenrealities/pretext` (`v0.1.4`) · `@evenrealities/evenhub-cli` (`v0.2.0`) · `@evenrealities/evenhub-simulator` (`v0.9.5`) · `@maticsh/testing` (`v0.2.0`) · TypeScript · Vite · Node.js Express backend (`server/`) · Telegram Bot API (long polling) + Mini App · Hyperliquid Testnet API · Polymarket CLOB API · OpenAI / Groq Whisper STT  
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
