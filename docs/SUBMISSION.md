# Glint: DoraHacks submission texts

Ready to paste. Replace the placeholders in the links block before submitting. Every claim below is checked against the code and the README as of 2026-11-28.

---

## Project name

Glint

## Tagline

See whether the person posting a trade call is any good, on your glasses, before you tap.

---

## Short description

**What Glint does that Even AI can't do on its own:** read your trading group, grade every caller in the open, and turn one tap into a checked testnet order.

Trading groups on Telegram are full of calls like "ETH breaking out, longing now". You rarely know whether the person posting has been right before, and checking means taking your phone out.

Glint is for people who trade from group chats and wear Even Realities G2 glasses. It follows the Telegram groups you choose and grades every call with a coin and a direction 4 hours later against Hyperliquid prices, so each sender builds a record. When a new call arrives, the glasses show three lines: an evidence line built from the caller's record, Hyperliquid funding, Polymarket odds and the day's move, then the message, then the live price and your position. One tap or one short sentence turns it into a Hyperliquid testnet order, a Polymarket paper trade, a paper wallet payment, or a threaded Telegram reply, after 9 server-side checks and a 3-second undo. The one-tap size shrinks for callers without a good record. In the group, /record and /leaderboard show everyone the same numbers.

Tracks: 02 Crypto & DeFi (main), 01 Messaging & News, and the Best Telegram integration prize. Testnet and paper only, not financial advice.

---

## Long description

### Problem

Most calls in Telegram trading groups come from people you have never checked. "ETH breaking out, longing now" says nothing about whether the sender is usually right. Finding out, and acting, means your phone and three apps. Acting fast on a stranger's call is the risky part.

### Who it is for

Traders who follow calls in Telegram groups and wear Even Realities G2 glasses with the R1 ring. Also the groups, because the records are shared with every member.

### How it works

- **Read.** A Telegram bot follows the groups you choose. Calls become cards on the glasses; chatter goes to a digest.
- **Check the caller.** Every call is graded 4 hours later on Hyperliquid mainnet candles, keyed by the sender's Telegram user id. The first line of the card is a rule-based evidence line (`EVIDENCE FOR`, `LEANS FOR`, `MIXED`, `EVIDENCE AGAINST` or `NO DATA`) over five factors: the caller's record, funding, Polymarket odds, the 24-hour move and your own position. A caller with fewer than 5 graded calls is unproven and never reads `EVIDENCE FOR`.
- **Act.** One tap opens three drafts: a Hyperliquid testnet entry with take-profit and stop-loss, a Polymarket paper trade (or a paper payment), and a reply. Or one sentence: "Long ETH 250", "Bet 100 yes", "Reply I'm in". The default size is full for a proven caller, half for a mixed one and a quarter otherwise. The server ignores any price or size from the glasses, rebuilds the draft, runs 9 checks and gives a 3-second undo.
- **Ask and watch.** A model with 9 read-only tools answers spoken questions in three lines. Also price alerts, a wallet glance (Hyperliquid testnet, TON, Trust Wallet on four chains), busy mode and alert DMs.
- **Share.** `/record` and `/leaderboard` give the group the same graded numbers.

### What is real

Shown live with the owner's accounts: a real Telegram message became a card with its evidence line; the safety check passed 9/9; a reply went through the undo and was posted threaded under the message; a Polymarket paper trade was logged at live odds; 0G Compute (Claude Haiku) answered a spoken question from real Trust Wallet balances; every frame runs in the official Even Hub simulator. One tap on a live call placed a real Hyperliquid testnet order through the same gate: filled 0.0358 ETH at $1,672.9 with a reduce-only take-profit and stop-loss on the book, signed by an agent key that cannot withdraw, and the bot posted the threaded reply with the explorer link (https://app.hyperliquid-testnet.xyz/explorer/tx/0x1b5736c5bb1610c81cd0042f2be0c90104004eab56192f9abf1fe2187a19eab2). Polymarket bets and wallet payments are paper. 1034 tests pass, network calls mocked.

### Tracks

Main track 02 Crypto & DeFi (Hyperliquid, Polymarket, Gram Wallet on TON, Trust Wallet), second track 01 Messaging & News (Telegram), and the Best Telegram integration prize.

---

## Why it fits each judging criterion

- **Usefulness on G2 (30%).** It answers the question a trader has at the moment a call lands, whether the caller is any good, in one line on a 576 x 288 display, so the phone stays in the pocket.
- **Read and write (25%).** Read is three measured lines; write is one tap or one short sentence, with defaults chosen for you (size by the caller's record, +3% / -1.5% TP/SL) and model-suggested replies that you pick with a swipe.
- **Technical execution (20%).** Real Telegram bot, Hyperliquid testnet and mainnet APIs, Polymarket order book, four EVM chains through Multicall3, 0G Compute, Whisper speech to text, a server-side gate with draft fingerprints, and 1034 passing tests.
- **UX for display and voice (15%).** Every line is measured with `@evenrealities/pretext` before it is drawn, every footer names only the gestures that work there, voice is routed by fixed rules, and alerts never steal a tap meant for something else.
- **Business potential and safety (10%).** Trading groups already exist on Telegram, and a shared, earned record is useful to the whole group. Testnet and paper only, an agent key that cannot withdraw, 9 deterministic checks, a 3-second undo, and an assistant with no trading tool.

---

## Tracks to select

- **02 Crypto & DeFi (main).** Every card carries Hyperliquid funding and price and Polymarket odds, and acts as a Hyperliquid testnet order, a Polymarket paper trade, or a paper Gram Wallet/TON or Trust Wallet payment.
- **01 Messaging & News.** The input is a live Telegram group: calls become cards, the rest a digest, and the wearer can summarize the chat and reply from the glasses.
- **Best Telegram integration prize.** A long-poll bot with `/follow`, `/pair`, threaded replies, `/record` and `/leaderboard` for the whole group, alert DMs, and a Telegram Mini App for settings with `initData` checks.

---

## What existed before Nov 23

No prior Glint code: all application code (`src/`, `server/`, `scripts/`, `miniapp/`, `landing/`, `tests/`, `app.json`, `docs/`) was written during the Heads Up build window. It uses open-source libraries (Even Hub SDK, `@evenrealities/pretext`, the Even Hub CLI and simulator, `@maticsh/testing`, `@nktkas/hyperliquid`, `@anthropic-ai/sdk`, viem, Express, Vite and others) and public APIs, all listed in the README under "Pre-existing work and credits".

---

## Links

- Live app: https://glint.mrnetwork.tech (console at /app)
- Code: https://github.com/mrnetwork0001/Glint (to be made public before submission)
- Demo video: https://www.youtube.com/watch?v=buz7FtBYn_Q
- Glasses package (optional): <EHPK_RELEASE_URL> (the packed app, `glint.ehpk` in the repo root, built with `npm run pack`)
- Feature requests (optional): `docs/FEATURE_REQUESTS.md` in the repo (five requests for Even Hub SDK, the G2 font, Telegram, Hyperliquid and Polymarket)
- Run it with no keys: README, "Judges, start here"

---

## 60-second pitch outline (Dec 1 finalist call)

1. **The moment (10 s).** A call lands in your Telegram group: "ETH breaking out, longing now". You do not know the sender, and checking means your phone.
2. **The answer (15 s).** Glint puts that call on your G2 with one evidence line built from the caller's graded record, funding and Polymarket odds. Every call in the group is graded 4 hours later, so records are earned, not claimed.
3. **Acting (15 s).** One tap or one sentence: a testnet order with stop-loss, a paper bet, or a threaded reply. The server rebuilds the draft, runs 9 checks, and you get 3 seconds to undo. Unproven callers get a quarter of the size.
4. **The group (10 s).** `/record` and `/leaderboard` show every member the same numbers, which is why a group would want Glint in the chat.
5. **Honesty and next step (10 s).** Testnet and paper only, no advice. Real today: the Telegram loop, the gate, a filled testnet order, paper trades, the 0G assistant, the Trust Wallet reader and the live site. Next: real-glasses testing and the Even Hub listing.
