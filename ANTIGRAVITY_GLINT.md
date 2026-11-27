# 🟢 ANTIGRAVITY_GLINT — Persistent Project Context Directive

> **Project Name:** GLINT  
> **Target Event:** Even Realities × TVM Ventures × Daos Hub "Heads Up" Hackathon ($10,000 USDT + 10 Pairs of Even G2)  
> **Build Window:** November 23 – November 29, 2026 @ 23:59 GMT+4 (Dubai)  
> **Demo Day:** December 3, 2026 @ Daos Hub, Dubai  
> **Entered Tracks:** Track 01 (Messaging & News: Telegram) + Track 02 (Crypto & DeFi: Hyperliquid, Polymarket, Gram Wallet) + Special Prize (Best Telegram Integration)  
> **Presented for (positioning updated Nov 25):** track 02 Crypto & DeFi (Hyperliquid, Polymarket, Gram Wallet on TON) with track 01 Messaging & News (Telegram) as the second track  
> **Core Stack:** `@evenrealities/even_hub_sdk` (`v0.0.16`) + `@evenrealities/pretext` (`v0.1.4`) + `@evenrealities/evenhub-cli` (`v0.2.0`) + `@evenrealities/evenhub-simulator` (`v0.9.5`) + `@maticsh/testing` (`v0.2.0`) + TypeScript + Vite + Node.js Backend Proxy  

---

## 📌 Core Directives for Glint Development

1. **Master Spec Source of Truth:**  
   Always consult [GLINT_PROJECT_SPEC.md](file:///Users/mrnetwork/Glint/GLINT_PROJECT_SPEC.md).

2. **Technical Architecture Guidelines:**
   - **Real Even Hub SDK Integration:** Use `@evenrealities/even_hub_sdk` for all glasses display container updates, raw microphone streaming, and temple/R1 ring gesture events, with graceful fallback to a synchronized simulator/companion preview when running in a standard desktop browser alongside `@evenrealities/evenhub-simulator`.
   - **Pixel-Accurate `576 × 288` Typography:** Use `@evenrealities/pretext` to measure and clamp every line rendered to the `576 × 288` monochrome green display so text never clips or overflows.
   - **Strict Track Allowlist Compliance:** Only integrate apps from Track 01 (**Telegram**) and Track 02 (**Hyperliquid**, **Polymarket**, **Gram Wallet**).
   - **WebView Security & Sign-In:** Never use Google OAuth inside the Even WebView and never embed API secrets in client code. Use the **6-Digit Telegram Pairing Code** flow and route all external API requests through the backend server whitelisted in `app.json`.
   - **Money Safety Gate:** All order execution runs through the deterministic safety gate (`src/domain/safety_gate.ts`, run on the server by `server/app.ts` against server-fetched data; client copies are previews only) on **Hyperliquid Testnet** or paper trading backed by live **Polymarket** CLOB prices.
   - **Read-only assistant:** Ask Glint and the thread summary (`server/assistant/`) may only read through `AssistantDataPort`. Never give the model a tool that places, changes, cancels or sends anything. A suggested reply is sent only after the wearer picks it and it passes the safety gate and the 3-second undo. Telegram text is passed to the model as delimited untrusted data.
   - **Server-side utilities (not integrated apps):** Groq / OpenAI Whisper for speech to text; the Anthropic Messages API or Groq chat completions for the assistant; toncenter for the read-only TON balance; Hyperliquid mainnet candles for grading the track record.
   - **Honest labels:** anything computed without a language model is labelled `RULES`; a value that is not live is shown as `n/a` or `UNAVAILABLE`, never guessed. Document only what the code does and keep README section 6 ("What has been verified, and how") current.
   - **One tap or one sentence:** ring input is slow. Swipe moves between signals; hold talks; the wallet opens from the menu or the word "wallet" (double tap on the feed is left to the glasses for the exit dialog). `src/domain/voice_intent.ts` routes every transcript (question, price alert, wallet, busy mode, thread summary, or trade / reply).

3. **Submission Requirements Checklist:**
   - Public GitHub repository (`mrnetwork0001/Glint`) with setup instructions and pre-Nov 23 open-source attribution in `README.md`.
   - Up to 3-minute demo video running in `@evenrealities/evenhub-simulator`.
   - Packaged `.ehpk` build via `@evenrealities/evenhub-cli`.
   - 5 API Feature Requests documented in `README.md` and `docs/FEATURE_REQUESTS.md`.

4. **Repository Key Files:**
   - Master Spec: [GLINT_PROJECT_SPEC.md](file:///Users/mrnetwork/Glint/GLINT_PROJECT_SPEC.md)
   - Directives: [ANTIGRAVITY_GLINT.md](file:///Users/mrnetwork/Glint/ANTIGRAVITY_GLINT.md)
   - Skill Instructions: [.agents/skills/glint-even/SKILL.md](file:///Users/mrnetwork/Glint/.agents/skills/glint-even/SKILL.md)
   - README (features, gestures, what is real, what is verified): [README.md](file:///Users/mrnetwork/Glint/README.md)
   - Demo script: [docs/DEMO_SCRIPT.md](file:///Users/mrnetwork/Glint/docs/DEMO_SCRIPT.md)
   - Assistant-era types and modules: `src/types/glint_plus.ts`, `server/assistant/` (`index.ts`, `llm.ts`, `ask_glint.ts`, `thread_assist.ts`, `ports.ts`), `src/domain/second_opinion.ts`, `record_sizing.ts`, `wallet_view.ts`, `price_alerts.ts`, `voice_intent.ts`, `busy_mode.ts`, `server/venues/ton_balance.ts`, `server/price_alert_store.ts`
   - New routes in `server/app.ts`: `GET /api/wallet`, `POST /api/ask`, `POST /api/assist/thread`, `GET / POST /api/alerts`, `DELETE /api/alerts/:id`
   - New env (see `.env.example`): `ANTHROPIC_API_KEY`, `GLINT_ASSISTANT_MODEL`, `GLINT_ASSISTANT_PROVIDER`, `GLINT_GROQ_CHAT_MODEL`, `GLINT_TON_WALLET_ADDRESS`, `TONCENTER_API_KEY`, `GLINT_SIZE_BY_RECORD`
