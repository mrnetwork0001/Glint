# 🛠️ GLINT — 5 API & SDK Feature Requests (Even Realities × TVM Ventures × Daos Hub Submission)

Per the **Heads Up** hackathon submission requirements (*"Feature requests: up to 5 things the APIs you used were missing. We pass them to the teams behind those apps"*), below are the 5 specific engineering requests we identified while building **Glint** across `@evenrealities/even_hub_sdk`, `@evenrealities/pretext`, the **Telegram Bot & Mini App API**, **Hyperliquid Exchange API**, and **Polymarket CLOB API**.

---

## 1. Even Hub SDK (`@evenrealities/even_hub_sdk`) — On-Device VAD & Compressed Opus Framing on `audioEvent`
- **API / Package:** `@evenrealities/even_hub_sdk` (`v0.0.16`) — `bridge.audioControl(true, AudioInputSource.Glasses)` & `event.audioEvent`
- **What we hit:** Currently, `event.audioEvent.audioPcm` streams raw uncompressed `Uint8Array` PCM frames over BLE → WebView, and developers must implement manual endpoint detection or require the user to hold-and-release (`LONG_PRESS_EVENT` / `LONG_PRESS_RELEASE_EVENT`) before uploading a WAV buffer to an external Whisper STT server.
- **Requested Feature:**
  1. Add an optional `vadAutoStopMs?: number` option to `bridge.audioControl(true, AudioInputSource.Glasses, { vadAutoStopMs: 900, codec: 'opus' | 'pcm16' })` utilizing the existing host audio pipeline that already computes `audioEvent.speakerRole === AudioSpeakerRole.Self`.
  2. Emit an explicit `OsEventTypeList.VAD_SPEECH_END_EVENT` when the wearer stops speaking so hands-free 3-word voice commands can finalize without holding a physical button.

---

## 2. Even Hub Firmware & Font Table (`@evenrealities/pretext`) — Include Status Checkmark & Financial Symbols in `evenroster`
- **API / Package:** `@evenrealities/pretext` (`v0.1.4`) & G2 Firmware Font Chain (`evenroster -> evenroster_crylgrek -> cn -> evenemoji`)
- **What we hit:** While validating our HUD strings with `getAdvW(cp)` from `@evenrealities/pretext`, we discovered that common HUD confirmation/status glyphs such as `'✓'` (`U+2713`), `'✗'` (`U+2717`), `'▸'` (`U+25B8`), and `'¢'` (`U+00A2`, used heavily for Polymarket cent odds) return `getAdvW(cp) === 0` and are silently dropped on the G2 waveguide display. We built a compile-time/runtime glyph sanitizer (`src/hud/pretext_layout.ts`) that substitutes `'●'`, `'○'`, `'>'`, and `'c'`.
- **Requested Feature:** Add 1-bit/4-bit glyphs for `'✓'`, `'✗'`, `'▸'`, `'¢'`, `'↑'`, and `'↓'` directly into the primary `evenroster` firmware font table so financial, messaging, and checklist apps on G2 can render compact directional and confirmation markers natively.

---

## 3. Telegram Bot & Mini App API — Native Wearable Pairing Code (`createWearablePairingSession`)
- **API / Service:** Telegram Bot API & Telegram WebApp / Mini App Auth
- **What we hit:** As noted in the Even Realities documentation, standard OAuth / Google Sign-In popups and Telegram Login Widget third-party cookie redirects fail inside embedded mobile WebViews (`flutter_inappwebview`). We built a custom 6-digit numeric pairing flow (`482-910`) via `/api/pair`.
- **Requested Feature:** Introduce an official Telegram Bot API method (`createWearablePairingCode`) that generates a short-lived (120-second), 6-digit numeric code scoped to read/reply permissions for user-selected chats/channels, returning a scoped session token when entered on a companion wearable WebView.

---

## 4. Hyperliquid Exchange API — Protocol-Enforced Max-Notional & Per-Asset Caps on Agent Sub-Keys (`approveAgent`)
- **API / Service:** Hyperliquid L1 Exchange API (`https://api.hyperliquid-testnet.xyz/exchange` — `approveAgent`)
- **What we hit:** Hyperliquid's delegated Agent Wallets (`approveAgent`) are awesome for smart glasses because an Agent Sub-Key cannot withdraw funds. However, an Agent Sub-Key currently inherits full trading notional and leverage authority across the account, requiring us to enforce our `$500` max notional cap and `3.0x` max leverage cap in our backend deterministic safety gate (`src/domain/safety_gate.ts`).
- **Requested Feature:** Extend the `approveAgent` L1 action payload to accept optional on-chain risk parameters (`maxOrderNotionalUsd`, `maxLeverage`, `allowedCoins: ['ETH', 'SOL', 'BTC']`) enforced directly by the Hyperliquid L1 clearinghouse for wearable and AI agent sub-keys.

---

## 5. Polymarket CLOB & Gamma API — Single-Call Entity-to-Best-Odds Lookup (`/markets/resolve-ticker`)
- **API / Service:** Polymarket CLOB API (`https://clob.polymarket.com`)
- **What we hit:** When a Telegram message mentions an asset or macro event (e.g., `"ETH breaking 3,450 on ETF flow"`), resolving that entity into the highest-liquidity active binary market `condition_id` plus its current `YES` mid-price and 1-hour delta requires chaining metadata search with orderbook midpoint queries.
- **Requested Feature:** Provide a low-latency `<50ms` endpoint (`GET https://clob.polymarket.com/resolve-ticker?symbol=ETH`) returning the top active market question, `condition_id`, `yesPriceCents`, `delta1hCents`, and 24h volume in a single compact JSON payload ideal for smart-glasses context hydration.
