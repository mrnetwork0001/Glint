# 🎬 GLINT — 3-Minute Demo Video & Daos Hub Dubai Live Pitch Script

> **Target Duration:** 2 minutes 45 seconds (under the 3:00 maximum)  
> **Display Setup:** Split-screen or picture-in-picture showing `@evenrealities/evenhub-simulator` + the Glint `576 × 288` Waveguide Twin & Companion Console at `http://localhost:5173`.

---

## ⏱️ 0:00 – 0:25 · The Real-World Problem (Why Phones Fail in the Moment)
- **Visual:** Show the Glint `576 × 288` Even G2 monochrome green HUD in `GLANCE_READ` mode.
- **Voiceover:**
  > "When you're walking through Dubai or sitting in a partner meeting at Daos Hub, the trigger always happens in **Telegram**—an alert drops in your macro group or founder war-room.
  > On a phone, acting on that message takes 90 seconds of staring down at a screen: unlock Telegram, switch to **Hyperliquid** or **Polymarket** to check the real price, odds, and your open exposure, place a trade, and switch back to Telegram to reply.
  > **Glint** turns that 90-second multi-app context switch into an **8-second, eyes-up Read-and-Write loop on Even G2**."

---

## ⏱️ 0:25 – 0:55 · Step 1: Contextual Read (Track 01 Telegram + Track 02 Market Truth)
- **Visual:** Click **`+ Inject ETH Breakout`** (or show an incoming Telegram message from `@MacroDesk`). Point out the 4 pixel-measured containers on the `576 × 288` display (`hdr`, `spk`, `main`, `ftr`).
- **Voiceover:**
  > "Existing Even Hub messaging plugins just dump raw chat text onto the glasses. Glint intercepts messages from your pinned Telegram chats, extracts the asset or event, and automatically **hydrates the Telegram message with live Hyperliquid Testnet perp prices, your open position PnL, live Polymarket odds, and Gram Wallet settlement readiness**—all on one pixel-measured `576 × 288` card powered by `@evenrealities/pretext`, alongside a live monochrome price sparkline."

---

## ⏱️ 0:55 – 1:40 · Step 2: Silent R1 Ring Drafts OR 3-Word Voice Write
- **Visual:**
  1. Click **`[SINGLE TAP] R1 Ring`** to transition from `GLANCE_READ` → `INTENT_WRITE`.
  2. Click **`[SWIPE DOWN]`** to cycle through the 3 AI-precomputed Smart Drafts (`1. HL TESTNET: LONG $250 ETH`, `2. HL TESTNET: Close 50% ETH`, `3. TG REPLY ONLY`).
  3. Then click **`[HOLD MIC] 3-Word Voice`** (or `"Long ETH 250"`) to show raw G2 PCM microphone streaming into Whisper STT.
- **Voiceover:**
  > "Look at how fast acting is. If you're in a quiet meeting and can't speak out loud, you tap the R1 ring once and swipe to pick from **three silent, context-aware AI action drafts**—zero dictation required.
  > Or, if you're walking hands-free, hold the temple or ring for 1.5 seconds and say three words: *'Long ETH 250'* or *'Close half'*. Glint streams raw PCM audio from `@evenrealities/even_hub_sdk` to Whisper STT and compiles your voice intent in under 300 milliseconds."

---

## ⏱️ 1:40 – 2:15 · Step 3: Zero-Custody 8-Check Safety Gate & Atomic Dual-Write
- **Visual:** Show Frame 3 (`SAFETY_GATE`) on the `576 × 288` HUD and the **8-Check Zero-Custody Safety Gate** panel (`4µs · 8/8 PASS`). Click **`[SINGLE TAP] R1 Ring`** to execute both legs at once! Point to the `RECEIPT_TOAST` on the glasses and the new entry in the **Dual-Write Receipts** ledger.
- **Voiceover:**
  > "Before any order or message fires, Glint enforces an **8-check, zero-LLM deterministic safety gate** in 4 microseconds: verifying our 6-digit Telegram WebView pairing session, enforcing a $500 testnet notional cap, a 3x max leverage cap, a 1.5% mark-price sanity band, and idempotent replay protection.
  > One tap on the R1 ring executes **two writes simultaneously**: it places the order on **Hyperliquid Testnet** via a restricted Agent Sub-Key that can never withdraw funds, and posts the reply with the verifiable testnet order hash directly back to the **Telegram** thread."

---

## ⏱️ 2:15 – 2:45 · Built for Even Hub Store Launch
- **Visual:** Show terminal running `npm run verify` (`tsc`, `vite build`, `vitest 12/12 passed` with `@maticsh/testing` `FakeBridge.assertNoViolations()`, `evenhub pack` stamping `glint.ehpk`, and `maticsh-urls` reporting `urls: Glint is clean`).
- **Voiceover:**
  > "Glint is engineered to ship on Even Hub today: every glyph is verified against the G2 firmware font table via `@evenrealities/pretext`, every bridge call passes `FakeBridge.assertNoViolations()`, and the packaged `glint.ehpk` bundle passes the official Even Hub store review URL scanner with zero warnings. Thank you—and see you at Daos Hub in Dubai!"
