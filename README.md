# 🟢 GLINT — Telegram-to-Market Context & 1-Tap Execution HUD for Even G2 Smart Glasses

[![Even Hub SDK](https://img.shields.io/badge/Even_Hub_SDK-v0.0.16-39ff7a?style=flat-square)](https://www.npmjs.com/package/@evenrealities/even_hub_sdk)
[![Pretext Font Engine](https://img.shields.io/badge/%40evenrealities%2Fpretext-v0.1.4-28c95d?style=flat-square)](https://www.npmjs.com/package/@evenrealities/pretext)
[![EHPK Package](https://img.shields.io/badge/Package-glint.ehpk_Verified-1b8f42?style=flat-square)](./app.json)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat-square)](./LICENSE)

> **Built for the Even Realities × TVM Ventures × Daos Hub "Heads Up" Hackathon**  
> **Entered Tracks:**  
> - **Track 01 · Messaging & News:** Telegram (Accounts, Bots, Channels, Mini Apps)  
> - **Track 02 · Crypto & DeFi:** Hyperliquid (Testnet Perps) · Polymarket (Live CLOB Odds) · Gram Wallet (TON/Telegram Settlement Deep-Links)  
> - **Special Prize:** Best Telegram Integration  

---

## 📌 1. The Problem & Who Glint Is For

When you are walking, commuting, or sitting in a meeting, **the trigger happens in Telegram, while the truth and the action live in another app**.

When an urgent message drops in a pinned Telegram alpha group, founder war-room, or OTC desk (e.g., *"ETH breaking 3,450 on ETF inflow surge — adding 2x long"* or *"Can we settle the 180 USDT invoice via Gram?"*), acting on your phone takes **90 seconds of heads-down context switching**:
1. Pull out your phone, unlock Telegram, and read the thread.
2. Switch apps to **Hyperliquid** or **Polymarket** to verify the real price, live event odds, and your open position PnL.
3. Place or adjust your order.
4. Switch back to **Telegram** to reply to your team with the execution confirmation.

**Glint** is built for crypto founders, active traders, and VCs wearing **Even Realities G2 smart glasses**. It compresses that 90-second multi-app phone workflow into an **8-second, eyes-up "Read & Write" loop** on G2's `576 × 288` monochrome green display.

---

## ⚡ 2. How the 8-Second "Read & Write" Loop Works on G2

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    EVEN G2 SMART GLASSES (BLE 5.2)                      │
│   Display: 576×288 Monochrome Green (16-level) │ Input: Mic, Touch, R1  │
└───────────────────▲─────────────────────────────────┬───────────────────┘
                    │ 4 Containers (hdr, main, ftr,   │ Raw PCM Mic +
                    │ spk) + @evenrealities/pretext   │ Temple / R1 Gestures
┌───────────────────┴─────────────────────────────────▼───────────────────┐
│              GLINT WEBVIEW APP (Inside Even Realities App)              │
│   • 3-State HUD State Machine (Read → Draft/Voice → 1-Tap Safety Gate)  │
│   • 6-Digit Telegram Pairing Companion Screen (No broken WebView OAuth) │
└───────────────────▲─────────────────────────────────┬───────────────────┘
                    │ HTTPS / Proxy (Whitelisted in   │
                    │ app.json, Zero Client Secrets)  │
┌───────────────────┴─────────────────────────────────▼───────────────────┐
│                      GLINT BACKEND PROXY & ENGINE                       │
│   1. Telegram Signal Watcher & Entity Extractor (Bots / Channels)       │
│   2. Market Context Hydrator (Hyperliquid Testnet + Polymarket CLOB)    │
│   3. Raw PCM Whisper STT + 3 Silent R1 Ring Smart Drafts                │
│   4. 8-Check Deterministic Zero-Custody Safety Gate & Dual-Write Router │
└───────┬───────────────────┬─────────────────────┬───────────────┬───────┘
        ▼                   ▼                     ▼               ▼
┌───────────────┐   ┌───────────────┐     ┌───────────────┐ ┌─────────────┐
│ Telegram API  │   │  Hyperliquid  │     │  Polymarket   │ │ Gram Wallet │
│ (Read/Reply + │   │ Testnet Perps │     │ Live CLOB API │ │ Deep-Link   │
│  6-Digit Pair)│   │ (Agent Key)   │     │ (Live Odds)   │ │ Settlement  │
└───────────────┘   └───────────────┘     └───────────────┘ └─────────────┘
```

### Frame 1 — `GLANCE_READ` (Fused Telegram + Live Market Truth)
Instead of dumping raw chat walls onto the glasses, Glint extracts the mentioned asset/event and renders **one pixel-measured `576 × 288` card** combining:
- The distilled 1-line **Telegram** message + sender handle (`hdr` & `main` containers)
- Live **Hyperliquid Testnet** mark price, 24h change, your open position unrealized PnL, and a **live 120×36 monochrome sparkline bitmap** (`spk` image container via `updateImageRawData`)
- Live **Polymarket** probability odds (`yesPriceCents` + 1h delta)
- **Gram Wallet** TON/USDT instant settlement readiness

### Frame 2 — `INTENT_WRITE` (Silent R1 Ring AI Drafts OR 3-Word Voice Command)
Glint gives the wearer two fast ways to act depending on their environment:
1. **Silent R1 Ring Mode (0 words spoken — for quiet meetings):** Tap once to view **3 pre-computed, context-aware action drafts** (e.g., `1. HL TESTNET: LONG $250 ETH @ $3,452.40 + Reply`, `2. HL TESTNET: Close 50% ETH (+$156) + Reply`, `3. TG REPLY: "Watching ETH @ $3,452 key level"`). Swipe with the R1 ring or temple to cycle drafts silently.
2. **3-Word Voice Mode (Hold Temple/Ring 1.5s — for walking hands-free):** Opens the G2 microphone via `bridge.audioControl(true, AudioInputSource.Glasses)`, streams raw PCM audio chunks from `event.audioEvent.audioPcm` (`speakerRole === AudioSpeakerRole.Self`), and compiles 3-word phrases (*"Long ETH 250"*, *"Close half"*, *"Bet 100 Yes"*, *"Send 180 Gram"*) into a structured action payload.

### Frame 3 — `SAFETY_GATE` & `RECEIPT_TOAST` (Deterministic 1-Tap Dual Write)
Before any execution occurs, Glint runs an **8-check, zero-LLM deterministic safety gate** (`src/domain/safety_gate.ts`) in `<10µs`:
1. `VENUE_TESTNET_OR_PAPER_ONLY` (strictly blocks any mainnet custody endpoint)
2. `PAIRING_SESSION_ACTIVE` (verifies the 6-digit Telegram WebView pairing code)
3. `MAX_NOTIONAL_CAP` (`<= $500` testnet order limit)
4. `MAX_LEVERAGE_CAP` (`<= 3.0x` max leverage)
5. `PRICE_SANITY_BAND` (order limit price within `±1.5%` of live Hyperliquid mark price)
6. `SLIPPAGE_GUARD` (`<= 35 bps` estimated slippage)
7. `DUPLICATE_REPLAY_GUARD` (idempotent `(messageId, draftId)` replay block)
8. `TELEGRAM_REPLY_SANITY` (`2–280` character reply validation)

**One tap on the R1 Ring / Temple** executes **both writes atomically**:
- Places the order on **Hyperliquid Testnet** via an isolated Agent Sub-Key (incapable of withdrawals; zero custody of user funds) or prepares the **Polymarket** paper hedge / **Gram Wallet** TON deep-link.
- Posts the reply with the verifiable testnet order hash (`[tx:0xhl7e57...]`) directly back to the **Telegram** chat.

---

## 🚀 3. Quick Start & Setup Instructions (Under 2 Minutes)

### Prerequisites
- **Node.js:** `v20.17+` or `v22+`
- Optional global Even Realities tools:
  ```bash
  npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator
  ```

### Step 1: Install Dependencies
```bash
git clone https://github.com/mrnetwork0001/Glint.git
cd Glint
npm install
cp .env.example .env
```

### Step 2: Run the Full Verification Suite (Typecheck + Build + 12 Unit/API Tests + `.ehpk` Pack + Store Review Scan)
```bash
npm run verify
```
This single command executes:
1. `tsc --noEmit` (strict TypeScript check across HUD, domain, backend, and tests)
2. `vite build` (compiles the production WebView bundle into `dist/`)
3. `vitest run` (runs 12 tests including `@maticsh/testing` `FakeBridge.assertNoViolations()`, `lintManifest`, `scanUrls`, `@evenrealities/pretext` pixel width & firmware glyph checks, and Backend Proxy API tests)
4. `evenhub pack app.json dist -o glint.ehpk` (packages the official `glint.ehpk` distributable stamped for Even App `2.2.10+` / SDK `0.0.16`)
5. `maticsh-urls .` (verifies that every URL in `dist/` and `src/` matches `app.json`'s network whitelist with zero warnings)

### Step 3: Launch Glint Locally + Open in Even Hub Simulator
In Terminal 1 (start Backend Proxy on `:8787` + Vite WebView Server on `:5173`):
```bash
npm run dev:server &
npm run dev:web
```
In Terminal 2 (launch the official Even G2 Simulator pointed at `:5173`):
```bash
npx @evenrealities/evenhub-simulator http://localhost:5173
```
*(You can also open `http://localhost:5173` directly in any desktop browser to use the built-in 1:1 `576 × 288` G2 Optical Waveguide Twin, R1 Ring Gesture Console, and Live Telegram Signal Injector!)*

### Step 4: Preview on Physical Even G2 Glasses (Optional)
Enable Developer Mode in the Even Realities mobile app and run:
```bash
npm run qr
```

---

## 📜 4. Disclosure of Pre-Existing Open-Source Libraries & APIs (Pre-Nov 23 Rule)

Per the hackathon rule (*"Build during the hackathon. Open-source libraries and existing APIs are allowed; say in your README what existed before Nov 23"*):
- **All Glint application code** (`src/`, `server/`, `tests/`, `app.json`, `docs/`) was written from scratch during the official Heads Up hackathon build window.
- **Pre-existing open-source libraries & public APIs used:**
  - `@evenrealities/even_hub_sdk` (`v0.0.16`) — Official Even Realities WebView App Bridge SDK
  - `@evenrealities/pretext` (`v0.1.4`) — Official Even Realities LVGL pixel-accurate font measurement library
  - `@evenrealities/evenhub-cli` (`v0.2.0`) & `@evenrealities/evenhub-simulator` (`v0.9.5`) — Official packaging & simulation tools
  - `@maticsh/testing` (`v0.2.0`) — Open-source `FakeBridge`, `lintManifest`, and `scanUrls` test harness for Even G2 apps
  - Standard web toolchain: `vite`, `typescript`, `vitest`, `express`, `cors`, `ws`
  - Public APIs: Telegram Bot API, Hyperliquid Testnet Info/Exchange API (`https://api.hyperliquid-testnet.xyz`), Polymarket CLOB API (`https://clob.polymarket.com`), and Whisper STT API.

---

## 🛠️ 5. Five API Feature Requests for Partner Engineering Teams

Full technical details are also documented in [docs/FEATURE_REQUESTS.md](./docs/FEATURE_REQUESTS.md):

1. **Even Hub SDK (`@evenrealities/even_hub_sdk`) — On-Device VAD & Opus Framing on `audioEvent`:** Add optional `vadAutoStopMs` and `OsEventTypeList.VAD_SPEECH_END_EVENT` to `bridge.audioControl(true, AudioInputSource.Glasses)` leveraging the existing host algorithm that computes `audioEvent.speakerRole === AudioSpeakerRole.Self`, enabling button-free voice command termination.
2. **Even G2 Firmware Font Chain (`@evenrealities/pretext`) — Native Glyphs for `'✓'`, `'✗'`, `'▸'`, and `'¢'` in `evenroster`:** Currently `getAdvW(cp)` returns `0` for `'✓'`, `'✗'`, `'▸'`, and `'¢'` (causing silent drops unless sanitized to `'●'`, `'○'`, `'>'`, `'c'` as Glint does in `src/hud/pretext_layout.ts`). Adding these 4 glyphs to `evenroster` will help all financial and messaging HUD apps.
3. **Telegram Bot & Mini App API — Native Wearable 6-Digit Pairing Token (`createWearablePairingCode`):** A first-party Bot API endpoint issuing a 120-second 6-digit numeric pairing code scoped to read/reply permissions for specific chats, eliminating OAuth popup issues inside wearable WebViews.
4. **Hyperliquid Exchange API — On-Chain Max-Notional & Leverage Bounds for Agent Sub-Keys (`approveAgent`):** Allow delegated Agent Wallets (`approveAgent`) to enforce protocol-level `maxOrderNotionalUsd`, `maxLeverage`, and `allowedCoins` parameters directly on Hyperliquid L1.
5. **Polymarket CLOB API — Low-Latency Ticker-to-Best-Market Lookup (`GET /resolve-ticker?symbol=ETH`):** A single `<50ms` endpoint returning the highest-liquidity active binary market `condition_id`, question, `yesPriceCents`, and `delta1hCents` for instant wearable HUD hydration.

---

## 📂 6. Repository Structure

```text
Glint/
├── app.json                       # Official Even Hub manifest (edition 202601, SDK 0.0.16)
├── glint.ehpk                     # Packaged Even Hub distributable bundle
├── index.html                     # WebView entrypoint
├── package.json                   # Build, test, simulator, and .ehpk packaging scripts
├── src/
│   ├── main.ts                    # WebView bootstrap + 576x288 G2 Waveguide Twin & Companion UI
│   ├── styles.css                 # Monochrome green micro-LED HUD & companion styling
│   ├── types/glint.ts             # Shared TypeScript interfaces
│   ├── hud/
│   │   ├── glint_hud.ts           # 3-State Even G2 HUD Controller (@evenrealities/even_hub_sdk)
│   │   ├── pretext_layout.ts      # Pixel-accurate @evenrealities/pretext layout, glyph sanitizer & sparkline
│   │   └── bridge_adapter.ts      # EvenAppBridge + InteractiveBrowserBridge adapter
│   └── domain/
│       ├── safety_gate.ts         # 8-Check zero-LLM deterministic testnet safety gate
│       ├── voice_compiler.ts      # 3-Word Whisper STT intent compiler & 3 Silent R1 Smart Drafts
│       └── default_signals.ts     # Live-hydratable Telegram + Hyperliquid + Polymarket + Gram feeds
├── server/
│   └── index.ts                   # Backend proxy (Hyperliquid Testnet, Polymarket, Telegram, STT, Safety Gate)
├── tests/
│   ├── glint.test.ts              # FakeBridge.assertNoViolations(), lintManifest, scanUrls, Pretext tests
│   └── server.test.ts             # End-to-end backend proxy & safety gate API tests
└── docs/
    ├── FEATURE_REQUESTS.md        # 5 technical API/SDK feature requests for partner teams
    └── DEMO_SCRIPT.md             # 3-minute Demo Video & Daos Hub Dubai Finale pitch script
```

---

## 📄 License
Licensed under the [Apache 2.0 License](./LICENSE).
