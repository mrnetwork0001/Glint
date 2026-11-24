# 🟢 ANTIGRAVITY_GLINT — Persistent Project Context Directive

> **Project Name:** GLINT  
> **Target Event:** Even Realities × TVM Ventures × Daos Hub "Heads Up" Hackathon ($10,000 USDT + 10 Pairs of Even G2)  
> **Build Window:** November 23 – November 29, 2026 @ 23:59 GMT+4 (Dubai)  
> **Demo Day:** December 3, 2026 @ Daos Hub, Dubai  
> **Entered Tracks:** Track 01 (Messaging & News: Telegram) + Track 02 (Crypto & DeFi: Hyperliquid, Polymarket, Gram Wallet) + Special Prize (Best Telegram Integration)  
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

3. **Submission Requirements Checklist:**
   - Public GitHub repository (`mrnetwork0001/Glint`) with setup instructions and pre-Nov 23 open-source attribution in `README.md`.
   - Up to 3-minute demo video running in `@evenrealities/evenhub-simulator`.
   - Packaged `.ehpk` build via `@evenrealities/evenhub-cli`.
   - 5 API Feature Requests documented in `README.md` and `docs/FEATURE_REQUESTS.md`.

4. **Repository Key Files:**
   - Master Spec: [GLINT_PROJECT_SPEC.md](file:///Users/mrnetwork/Glint/GLINT_PROJECT_SPEC.md)
   - Directives: [ANTIGRAVITY_GLINT.md](file:///Users/mrnetwork/Glint/ANTIGRAVITY_GLINT.md)
   - Skill Instructions: [.agents/skills/glint-even/SKILL.md](file:///Users/mrnetwork/Glint/.agents/skills/glint-even/SKILL.md)
