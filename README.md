# Glint

> See whether the person posting a trade call is any good, on your glasses, before you tap.

**Glint shows a trade call from your Telegram group on Even Realities G2 glasses, with one line that says whether the person who posted it has been any good, before you tap.**

Glint follows the Telegram groups you choose. Every call with a coin and a direction is graded 4 hours later against Hyperliquid prices, so each sender builds a record. When a new call arrives, the glasses show three lines: an evidence line built from the caller's record, Hyperliquid funding, Polymarket odds, the 24-hour move and your own position (`EVIDENCE FOR`, `LEANS FOR`, `MIXED`, `EVIDENCE AGAINST` or `NO DATA`), then the message, then the live price. One tap or one spoken sentence turns it into a Hyperliquid **testnet** order, a Polymarket **paper** trade, a **paper** wallet payment, or a threaded Telegram reply, behind 9 server-side checks and a 3-second undo. Everything is measured by one idea: **is this caller any good, shown in one line before the wearer acts.**

**What Even AI can't do on its own:** read your trading group, grade every caller in the open, and turn one tap into a checked testnet order. Even AI answers general questions; it has no record of who in your Telegram group has been right, and no guarded path to an order.

Built for the Even Realities x TVM Ventures x Daos Hub "Heads Up" hackathon · Main track 02 Crypto & DeFi (Hyperliquid, Polymarket, Gram Wallet on TON, Trust Wallet), second track 01 Messaging & News (Telegram), and the Best Telegram integration prize · **Testnet and paper only, not financial advice** · **Live: [glint.mrnetwork.tech](https://glint.mrnetwork.tech)** (landing page; the console is at [/app](https://glint.mrnetwork.tech/app)) · Telegram bot: [@Glint001_bot](https://t.me/Glint001_bot) (its menu button opens the Mini App; pairing and `/follow` are for the owner's account only) · Demo video (2:54): [youtube.com/watch?v=buz7FtBYn_Q](https://www.youtube.com/watch?v=buz7FtBYn_Q) (how it was made: [video/README.md](video/README.md)) · Code: [github.com/mrnetwork0001/Glint](https://github.com/mrnetwork0001/Glint)

**Judges, start here:** open the live console at [glint.mrnetwork.tech/app](https://glint.mrnetwork.tech/app), or run it with no keys in about two minutes. `npm install`, then `npm run dev:server` and `npm run dev:web` in two terminals, and open [http://127.0.0.1:5173](http://127.0.0.1:5173): the console with a live copy of the 576 x 288 glasses display, fed by 4 `DEMO` cards that carry real Hyperliquid testnet prices and real Polymarket odds. The landing page is at [http://127.0.0.1:5173/landing/](http://127.0.0.1:5173/landing/) (its "Launch app" button opens the console at `/app`), and the same HUD (heads-up display) code loads in the official Even Hub simulator with `npm run sim`. With no clone at all, `npx @evenrealities/evenhub-simulator https://glint.mrnetwork.tech/app` loads the live deployment in the simulator: you can read the cards and open the drafts, and only the owner's Telegram account can pair. The file-by-file design is in [ARCHITECTURE.md](ARCHITECTURE.md), the 3-minute demo script in [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).


<p>
  <img src="docs/images/website-landing.png" alt="The Glint landing page at glint.mrnetwork.tech: 'Act on the call at a glance', with a live copy of the 576 x 288 display" width="49%">
  <img src="docs/images/website-console.png" alt="The Glint console at glint.mrnetwork.tech/app: the Signals view with the live SOL call, EVIDENCE AGAINST, the caller's 2 of 6 record and the Polymarket odds, next to the glasses display" width="49%">
</p>

*The live site: the landing page and the console (Signals view, with the browser copy of the glasses display on the right), captured 2026-11-28 from glint.mrnetwork.tech.*

---

## Five verbs, no keys needed

| Verb | What it is | Try it with no keys |
| --- | --- | --- |
| **Read** | A message from a followed chat becomes a three-line card: the evidence line, the message (cut to 74 characters), then the Hyperliquid testnet mark, its 24h change and your open position, with a sparkline. Only messages with a coin and a direction, urgency or a price level (or a payment request) reach the glasses; the rest are counted in a digest. | `http://127.0.0.1:5173/#/signals`. On the display: **swipe** for the next card. |
| **Check** | The **safety gate** is the one frame every action passes through. It shows the draft the *server* rebuilt, the take-profit and stop-loss (TP/SL) prices, the verdict for the side you would actually trade, the caller's record (`caller 7/10 green 30d`, or `caller has no graded calls`) and the closest Polymarket question with its YES price. A caller without 5 graded calls is *unproven*, and an unproven caller never reads `EVIDENCE FOR`. | **Tap** a card for 3 drafts, **swipe** to pick, **tap** for the gate. Unpaired, it shows `SAFETY VETO \| PAIRING_SESSION_ACTIVE`; the 9 checks are listed at `/#/safety`. |
| **Act** | Three drafts built from the card: a Hyperliquid testnet entry with TP/SL (or a 50% close when you hold that coin), a Polymarket paper trade (or a paper payment), and a Telegram reply. Or hold and say one sentence: "Long ETH 250", "Bet 100 yes", "Reply I'm in". The one-tap size shrinks with the caller's record: full size for a proven caller, half for a mixed one, a quarter for a weak or unproven one. *The server ignores any price or size the glasses send: it rebuilds the draft and refuses with `409 DRAFT_CHANGED` if it no longer matches what you confirmed.* | Pair with the demo code printed in the server log, then tap through. Draft 2 on the ETH demo card logs a paper trade at the live odds. Typed commands use the "Type a command or a question" box in the console. |
| **Learn** | When a call you acted on has been graded, the glasses show `RESULT \| ETH LONG` with the move over 4 hours and the caller's record after it, and the bot sends the same result as a Telegram direct message (DM), worded as the market move after the call and never as your PnL. In the group, `/record` and `/leaderboard` give every member the same graded numbers. | Needs a real Telegram call and 4 hours: demo cards are never graded. `GET /api/track-record` and `GET /api/outcomes` show the stores. |
| **Ask** | "How is my ETH?", "what did I miss?", "is this caller any good?": a language model answers in at most 3 lines of 48 characters using 9 read-only tools. It has no trading tool. "Summarize" gives one line about the chat and 3 replies to pick from. | With no key the answers come from fixed rules, labelled `RULES (no AI model)`. Console: `/#/ask`. |

### More to explore

| Feature | What it is | Where |
| --- | --- | --- |
| **Wallet glance** | Hyperliquid testnet account value, each position with profit and loss (PnL) and a 10-cell liquidation meter (`LIQ [###-------] 8.2%`), your TON balance, and your Trust Wallet's ETH or BNB, USDC and USDT on Ethereum, Arbitrum One, Base and BNB Chain. Refreshes every 10 s while open. | Glasses menu item 2, or say "wallet". Console `/#/wallet`. |
| **Position guardian** | The server polls your testnet positions every 10 s and interrupts near liquidation (10% by default) or past a PnL stop or profit level. A tap closes, reduce-only, through the same gate. | Needs a Hyperliquid account. Console `/#/position-alerts`. |
| **Alerts when Glint is closed** | The G2 shows an app only while it is the open app. So urgent alerts also go as a Telegram DM from your bot, which the glasses show as a notification: at most once per alert, at most 6 per 10 minutes. | Needs a bot and a Telegram pairing. `/api/health` → `alertDm`. |
| **Voice price alerts** | "Tell me when ETH hits 1700." Checked against Hyperliquid testnet mid prices every 10 s, at most 20 active, each expires after 7 days. | Works with no keys: type it in the console. `/#/price-alerts`. |
| **Busy mode** | "Busy mode on" or "quiet for 30 minutes": only near-liquidation and stop-level alerts interrupt. Everything else is held and summed up in a `WHILE YOU WERE BUSY` frame. | Glasses menu item 4. |
| **Trust Wallet payments (paper)** | "Send 50 USDC on Arbitrum to 0x..." is checked against your live balance on that chain and logged as a **paper** payment: no link is built and nothing moves. With `GLINT_PAYMENT_LINKS=live` it becomes the documented `link.trustwallet.com/send` link with the Universal Asset ID (UAI) instead. When USDC or USDT arrives, the glasses say `RECEIVED 180 USDC on Arbitrum (Trust)`. | Needs your public address. |
| **TON payments (paper)** | "Settle 180 USDT" is checked and logged as a **paper** payment. With `GLINT_PAYMENT_LINKS=live` it becomes a pre-filled `ton://transfer` and Tonkeeper link, sent to your Telegram DM. | Shown on the TON demo card. |
| **Telegram Mini App** | Pairing code, followed chats, risk limits (they can only tighten the hard ceilings), guardian thresholds, noise filter, the size-by-record switch and execution history. | `/miniapp/`, opened from the bot's menu button over HTTPS. |
| **Chat export backfill** | Import a Telegram Desktop JSON export so senders start with a graded record. | `npm run import:telegram` |

**The console** (`src/main.ts`, `src/app/`) wraps the glasses display in a sidebar with one view per item: Overview, Signals, Position alerts, Price alerts, Safety checks, Receipts, Wallet, Ask Glint, Digest, Pairing and Services. Each view has a deep link (`#/receipts`), and the glasses column stays in sight in every view. On a phone the sidebar becomes a tab bar. **Services** shows what `/api/health` reports: which integration is live, the effective limits and the assistant provider. Polymarket reads `LIVE`, `IDLE` (no odds lookup lately, which does not mean it is down) or `ERROR`, and an old Hyperliquid error after which prices came back is not shown (`src/app/service_status.ts`). Buttons under the display emulate the R1 ring, so the whole flow runs without glasses.

**The glasses menu** has five items: 1 Voice command, 2 Wallet, 3 Thread summary, 4 Busy mode, 5 Digest. Drafts, the next card and the gate are a tap and a swipe, so they are not in the menu.

<p>
  <img src="docs/simulator/01-signal-card.png" alt="Signal card in the Even Hub simulator: EVIDENCE AGAINST, the message, ETH price and position" width="49%">
  <img src="docs/simulator/08-verdict-gate.png" alt="Safety gate in the Even Hub simulator: rebuilt draft, TP/SL, verdict, caller record and odds, blocked because the device is not paired" width="49%">
</p>

*The first demo card and its safety gate in the official Even Hub simulator 0.9.5, captured 2026-11-28 from the no-key backend (live testnet mark, live Polymarket book). The gate is blocked because the simulator was not paired.*

<p><img src="docs/images/telegram.png" alt="Three Telegram screens: the bot's threaded reply with a filled Hyperliquid testnet order under the call, /leaderboard and /record answers in the group, and the Glint Mini App settings" width="100%"></p>

*Telegram, recorded on the owner's phone on 2026-11-28: the bot posts the fill under the call (Hyperliquid testnet, TP/SL, explorer link), `/leaderboard` and `/record` give the group the same graded numbers, and the Mini App holds pairing, followed chats and limits that can only be tightened. Both accounts in the test group are the owner's.*

### On the glasses: gestures and sentences

The same four gestures work on the R1 ring and the temple touch area. The footer of every frame names only the gestures that do something there, in plain words (`TAP send (3s undo)  2x TAP cancel`).

| Frame | Tap | Double tap | Swipe |
|---|---|---|---|
| Feed (signal card or idle) | Open the 3 drafts | Exit Glint: calls `shutDownPageContainer(1)`, so the glasses ask to confirm (an Even Hub review rule) | Next / previous signal |
| Drafts | Safety gate for the selected draft | Back | Pick a draft |
| Safety gate | Start the 3 s undo countdown | Cancel | |
| Undo countdown | | Undo: nothing is sent | |
| Receipt | Back to the feed (or close now, when TP/SL was rejected) | Back | Back |
| Wallet | Back | Back | Next page (more than 5 lines) |
| Ask answer | Back | Back | |
| Thread | Safety gate for the selected reply | Back | Pick a reply |
| Guardian alert | Close the position now (reduce-only, no undo countdown) | Dismiss | |
| Price alert | Dismiss | Dismiss | |
| Payment received (Trust Wallet) | Dismiss | Dismiss | |
| Digest | Back | Back | Back |
| Busy | | End busy mode, show the catch-up | |
| Catch-up | Back to the feed (held guardian alerts come next) | Same as tap | |
| Voice capture | Stop and transcribe | Cancel | |

**Hold** starts voice capture (up to 10 s; release or tap to transcribe). It works with no signal on screen and from every frame except the undo countdown, a send in progress, an alert, the unprotected-position receipt, and while Glint is transcribing, answering or summarizing. A double tap cancels a transcription, question or summary still on its way.

**Alerts never take a tap meant for something else.** Guardian alerts, price alerts, results and payment notices wait while the drafts, the safety gate or a thread is open (the footer adds `1 alert waiting`), and come up as soon as that frame closes. For 700 ms after an alert appears, taps and double taps are ignored. The receipt for a filled entry whose TP/SL was rejected cannot be replaced by anything: only its own tap (close now) or double tap (keep it open) leaves it. The undo window is always the full 3 s, and a card header always shows its index (`2/4`), shortening the chat title and then the handle instead. **Double tap on the feed asks the glasses to close Glint:** Even reserves it on an app's first page for the exit dialog, so Glint calls `shutDownPageContainer(1)` there and does not list it in the footer.

| You say | What happens |
|---|---|
| "Long ETH 250", "Short SOL 200", "Buy 300" | Hyperliquid testnet entry at the spoken amount, with TP/SL, to the safety gate |
| "Close half", "Close" | Reduce-only close of 50% or 100%, to the safety gate |
| "Bet 100 yes" | Polymarket paper trade at the live odds |
| "Send 180 USDT", "Settle" | TON payment (paper) |
| "Pay 50 USDC on Arbitrum" (on a Trust Wallet payment card) | That card's Trust Wallet payment at the spoken amount (paper) |
| "Reply I'm in", "Tell him I'm watching" | Telegram reply, never an order |
| "How is my ETH?", "What did I miss?", "Is this caller any good?" | Ask Glint |
| "Tell me when ETH hits 1700", "Alert me if bitcoin drops below 60k" | Price alert |
| "Wallet", "My positions", "Trust wallet", "Trust balance" | Wallet glance |
| "How much USDC do I have?" | Ask Glint, answered from the Trust Wallet read |
| "Busy mode on", "Quiet for 30 minutes", "I'm back" | Busy mode on, on with auto-off, off |
| "Summarize", "What are they saying", "Suggest a reply" | Thread summary and 3 replies |

The transcript is routed by fixed rules (`src/domain/voice_intent.ts`) and trade sentences are compiled by fixed rules (`src/domain/voice_compiler.ts`), not by a language model. An explicit reply ("reply ...", "tell him ...", "say ...") always compiles to a Telegram message: "reply no thanks, I will close if it breaks" is never a close order. Trade and reply commands and the thread summary need a signal on screen; questions, the wallet, busy mode and price alerts do not.

## Why the caller's record is essential

Without the record, the first line of the card has nothing to say about the person behind the call, and Glint would be one more way to act fast on a stranger's message.

- **No record, no verdict.** The evidence line is a fixed table of the second opinion (5 factors) against the caller's standing (`CALL_VERDICT_RULES` in `src/domain/call_verdict.ts`). With nothing against the call, a proven caller reads `EVIDENCE FOR` and every other caller only `LEANS FOR`. A losing record turns a tie into `EVIDENCE AGAINST`. Trading against the caller reads the record the other way and never reads `EVIDENCE FOR`.
- **No record, no full size.** `src/domain/record_sizing.ts` keeps the full default only for 5 or more graded calls at 60% or more green; 45% or more gets half, anything else a quarter, never below Hyperliquid's $10 minimum. It only scales down, and a spoken amount overrides it.
- **The record is earned in the open.** Every directional call that reaches the glasses is recorded the moment it arrives and graded on Hyperliquid **mainnet** candle closes (`server/track_record_store.ts`), entry at the close of the candle that contains the post, so a sender never gets credit for a move that already happened. Not only the calls the wearer acted on: all of them. Exits and closes ("closing my long", "took profit"), questions, squeeze and liquidation talk, warnings and payment requests get no direction, so they are never recorded as calls (`isNonCall` in `src/domain/signal_parser.ts`).
- **The record belongs to one person.** Calls are keyed by the sender's Telegram user id, so a display name cannot borrow someone else's record; the `@username` is only the label. A name without a username is shown as typed, never with an `@`.
- **The record closes the loop.** A call you acted on comes back as a result 4 hours later (`server/acted_calls_store.ts`, `call_outcome` event), and it updates the same record the next card reads. The group sees the same numbers through `/record` and `/leaderboard` (`server/telegram/bot.ts`).

And the glasses are what make one line matter:

- **No glasses, no glance.** The decision happens on a 576 x 288 display with a header, at most 5 body lines and a footer. Every line is measured with `@evenrealities/pretext` before it is drawn (`src/hud/pretext_layout.ts`), so the verdict has to be one line of at most 50 characters.
- **No typing.** Ring and temple input is slow, so every action is one tap or one sentence, and the undo window runs on the glasses before anything leaves them (`src/hud/glint_hud.ts`).

Glint counts the evidence on the card with fixed rules. It does not predict prices, it does not tell you what to trade and it is not financial advice.

## Architecture

Glint has three layers:
- **The glasses app:** a Vite web app that the Even Realities app runs in its WebView. It draws the HUD through the Even Hub SDK and talks only to its own backend. On a desktop the same code draws into the console's copy of the display.
- **The backend:** one Node.js and Express process (`server/`) that holds every key, reads Telegram, hydrates cards, runs the safety gate, places testnet orders, pushes cards to the glasses over Server-Sent Events (SSE) and runs four timers (guardian, price alerts, wallet watch, grading).
- **Outside services:** Telegram, Hyperliquid testnet (orders and prices) and mainnet (read-only candles), Polymarket's read APIs, the AI and speech providers, Ethereum Virtual Machine (EVM) remote procedure call (RPC) endpoints and toncenter.

The diagrams render on GitHub. Every route, event, store and threshold is in **[ARCHITECTURE.md](ARCHITECTURE.md)**.

### System overview

```mermaid
flowchart LR
  subgraph People["People"]
    direction TB
    GROUP["Callers<br/>a followed Telegram group"]
    WEARER["Wearer<br/>Even G2 + R1 ring"]
  end

  subgraph Tele["Telegram"]
    TG["Telegram Bot API"]
  end

  subgraph Phone["Wearer's phone"]
    direction TB
    HUD["Glint HUD<br/>Even app WebView"]
    TMA["Telegram Mini App<br/>miniapp/"]
    WAL["Trust Wallet, TON wallet<br/>the wearer signs here"]
  end

  subgraph Server["Glint backend, Node + Express"]
    direction TB
    ING["Ingest<br/>parser + noise filter"]
    HYD["Hydrate<br/>prices, odds, record,<br/>verdict, size, drafts"]
    EXE["Execute<br/>rebuild + 9 checks"]
    LOOP["Timers<br/>guardian, alerts, wallet<br/>grading every 5 min"]
    ASK["Assistant<br/>9 read-only tools"]
    DB[("data/*.json")]
  end

  subgraph Ext["Market, chain and AI services"]
    direction TB
    HLT["Hyperliquid testnet<br/>info + exchange"]
    PM["Polymarket<br/>Gamma + order book, read only"]
    HLM["Hyperliquid mainnet<br/>candles, read only"]
    RPC["EVM RPCs + Multicall3<br/>toncenter"]
    AI["Anthropic, 0G, Groq<br/>Whisper speech to text"]
  end

  GROUP -- "messages" --> TG
  TG -- "long poll" --> ING
  ING --> HYD
  HYD -- "SSE /api/stream" --> HUD
  WEARER -- "tap, swipe, hold" --> HUD
  HUD -- "ids, fingerprint, token" --> EXE
  TMA -- "settings, initData" --> Server
  EXE -- "agent key, testnet only" --> HLT
  EXE -- "threaded reply, link DM" --> TG
  TG -. "payment link (only with GLINT_PAYMENT_LINKS=live)" .-> WAL
  HYD -- "mark, funding" --> HLT
  HYD -- "odds" --> PM
  LOOP -- "grade calls" --> HLM
  LOOP -- "balances" --> RPC
  ASK --> AI
```

**One backend, three pages.** `index.html` is the glasses app and console, `miniapp/index.html` the Telegram Mini App and `landing/index.html` the landing page (`npm run build:site`, kept out of the glasses package). The glasses app never holds a key and reaches the backend only through the Vite proxy on the same origin (or `VITE_GLINT_API_BASE`, which must then be added to the `app.json` whitelist).

**State.** Settings, followed chats, the track record, acted-on calls, price alerts, and the live cards with the chat history for summaries are JSON files under `data/` (git-ignored). Cards are hydrated again with fresh market data on start. Executions, the digest and the pairing session live in memory and reset on restart. **Realtime** is one SSE stream with 12 event types and a ping every 20 s.

### Who holds which key

```mermaid
flowchart LR
  AGENT["Hyperliquid agent key<br/>server .env"] -- "sign orders,<br/>testnet only" --> HLA["Hyperliquid testnet<br/>account"]
  BOT["Telegram bot token<br/>server .env"] -- "read followed chats,<br/>reply, DM the owner" --> TG["Telegram"]
  AIK["AI and speech keys<br/>server .env"] -- "questions, chat text,<br/>10 s of audio" --> AI["Model and speech<br/>providers"]
  SESS["Session token<br/>the paired device"] -- "Bearer on every action" --> API["Glint API"]
  API -- "after 9 checks" --> AGENT
  OWNER["Wearer's own wallets<br/>Trust Wallet, TON"] -- "signs a link, or not" --> CHAIN["Ethereum, Arbitrum,<br/>Base, BNB Chain, TON"]
  API -. "public address only,<br/>read calls" .-> CHAIN
```

| Key | Lives in | Can | Can never |
| --- | --- | --- | --- |
| Hyperliquid agent key (`HL_TESTNET_AGENT_PRIVATE_KEY`) | The server's `.env` | Sign orders and leverage changes for one testnet account | Withdraw (an agent wallet cannot), trade mainnet (the transport is hard-wired to testnet and checked before every request, `HL_MAINNET_REFUSED`), reach the client bundle |
| Telegram bot token (`TELEGRAM_BOT_TOKEN`) | The server's `.env` | Read the chats the bot is in, reply in a thread, DM the paired owner, validate Mini App `initData` | Pair, change what is followed or open the Mini App for anyone outside `GLINT_TELEGRAM_OWNER_IDS` (empty means nobody) |
| AI and speech-to-text (STT) keys (`ANTHROPIC_API_KEY`, `ZEROG_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`) | The server's `.env` | Answer questions, summarize a chat, transcribe up to 10 s of audio | Place, change or cancel anything: the model gets 9 read-only tools and no route turns its output into an action |
| Device session token | The paired device's WebView `localStorage` (memory when storage is unavailable), issued by `POST /api/pair` | Call the action routes for that device | Survive re-pairing, unpairing or a restart, or be guessed (6-digit codes live 120 s, are single use and rate limited) |
| The wearer's Trust Wallet and TON wallets | The wearer's own wallet apps | Nothing by default (payments are paper). With `GLINT_PAYMENT_LINKS=live`: sign a payment link, or ignore it | Be held by Glint: only the public address is configured, Glint never asks for a key or sends a transaction |

Secrets are read only from `process.env` by code under `server/`; nothing under `src/` reads them. `/api/health` shows the provider, model and the agent's public address, never a key.

### The core pipeline: Telegram message to glasses card

```mermaid
flowchart LR
  MSG["Telegram message<br/>followed chat"] --> PARSE["signal_parser.ts<br/>ticker + direction"]
  PARSE --> NOISE{"noise_filter.ts<br/>HUD or digest"}
  NOISE -- "chatter" --> DIG["Digest count"]
  NOISE -- "actionable,<br/>LONG or SHORT" --> REC["Track record<br/>graded at +4 h"]
  NOISE -- "actionable" --> HYD["hydrate<br/>testnet mark, 24h, funding,<br/>position, Polymarket odds"]
  REC --> HYD
  HYD --> OP["second_opinion.ts<br/>5 factors"]
  OP --> VERD["call_verdict.ts<br/>one evidence line"]
  REC --> SIZE["record_sizing.ts<br/>1x, 0.5x, 0.25x"]
  SIZE --> DRAFTS["3 drafts"]
  VERD --> CARD["3-line card<br/>on the G2"]
  DRAFTS --> CARD
```

The five factors are the caller's graded record, hourly funding (against you at 0.5 basis points (bp) per hour paid, about 43.8% a year), the Polymarket odds, the 24h move (3%) and your own open position. A factor whose input is not live is `n/a`, never guessed. The verdict reads only what the card already carries, so it can never say something the card cannot back.

### A call arrives and is shown

```mermaid
sequenceDiagram
  autonumber
  participant C as Caller
  participant T as Telegram Bot API
  participant S as Glint server
  participant M as Hyperliquid + Polymarket
  participant R as Track record
  participant G as G2 glasses
  C->>T: ETH breaking out, longing now
  S->>T: getUpdates, long poll
  T-->>S: message, chat, sender
  S->>S: parse ticker and direction, score noise
  S->>R: record the call, grade due at +4 h
  S->>M: testnet mark, 24h, funding, position, odds
  S->>R: sender summary, 30-day window
  S->>S: second opinion, verdict, size, 3 drafts
  S-->>G: SSE signal event
  Note over G: line 1 the evidence, line 2 the message,<br/>line 3 the price and your position
```

Every message of a followed chat is also kept (last 40 per chat, saved to `data/signals.json`) for the thread summary. Messages from chats that are not followed are ignored, apart from remembering the chat's title for the Mini App's list.

### One tap to a testnet order

```mermaid
sequenceDiagram
  autonumber
  actor W as Wearer
  participant G as G2 HUD
  participant S as Glint server
  participant H as Hyperliquid testnet
  participant T as Telegram
  W->>G: tap the card, swipe to a draft, tap
  G->>S: POST /api/execute/preview with signal id and draft id
  S-->>G: rebuilt draft, fingerprint, gate result, second opinion
  Note over G: gate: draft, TP and SL prices, verdict,<br/>caller record and odds
  W->>G: tap, the 3 s countdown starts
  alt double tap before 0
    G->>G: UNDONE, nothing was sent
  else countdown reaches 0
    G->>S: POST /api/execute with ids, fingerprint, Bearer token
    S->>H: fresh mark price
    S->>S: rebuild the draft from server data
    S->>S: fingerprint differs means 409 DRAFT_CHANGED
    S->>S: 9 checks, a 10th on Trust Wallet payments
    alt Hyperliquid testnet entry
      S->>H: entry, immediate or cancel, + TP and SL triggers, agent key
      H-->>S: order id, fill price
    else Polymarket paper trade
      S->>S: log it at the live odds, nothing sent to Polymarket
    else Trust Wallet or TON payment
      S->>S: log it as a paper payment, no link is built
      Note over S,T: with GLINT_PAYMENT_LINKS=live the link is sent by DM and the wearer signs it
    end
    S->>T: threaded reply in the group with the order id and explorer link
    S-->>G: receipt with oid, fill, TP and SL, reply delivered or not
  end
```

The glasses send only `{signalId, draftId, voiceTranscript?, draftFingerprint}`. The fingerprint (`src/domain/draft_fingerprint.ts`) covers action, venue, coin, side, size and leverage, so a draft that changed between tap and send (a position opened, the record moved the size) is refused instead of sent. Entries are immediate-or-cancel (IOC) on isolated margin, with the TP and SL triggers in the same `normalTpsl` group.

### The call is graded: "how did it go?"

```mermaid
sequenceDiagram
  autonumber
  participant S as Server timer, every 5 min
  participant R as Track record
  participant HM as Hyperliquid mainnet info
  participant A as Acted calls
  participant G as G2 glasses
  participant T as Telegram
  S->>R: resolvePending
  R->>HM: candleSnapshot at the post and at +4 h
  HM-->>R: candle closes
  R->>R: GREEN if the direction-adjusted move is above 0, else RED
  S->>A: calls the wearer acted on
  S->>R: the grade of each one, by chat and message id
  S-->>G: SSE call_outcome, RESULT frame
  S->>T: the same result as a DM, at most 6 per 10 min
  Note over G,T: the market move after the call,<br/>never the wearer's PnL
  T->>S: a member sends /record or /leaderboard
  S-->>T: that chat's graded calls over 30 days
```

Only a real Telegram call that the wearer took (a filled or resting testnet entry on the call's coin that was not closed again, or a paper trade) is remembered. An entry that is not graded within 48 hours is dropped. Busy mode holds the result for the catch-up frame.

### When something fails: stale price, rejected protection

```mermaid
sequenceDiagram
  autonumber
  participant G as G2 HUD
  participant S as Glint server
  participant H as Hyperliquid testnet
  participant T as Telegram
  G->>S: POST /api/execute
  S->>H: fresh mark for the coin
  alt no mark, or a mark older than 15 s
    S-->>G: 502 HL_MARK_UNAVAILABLE, or PRICE_SANITY_BAND fails
    Note over G: nothing sent, the gate shows the reason
  else fresh mark
    S->>H: entry + TP and SL in one group
    H-->>S: entry filled, TP or SL leg rejected
    alt coin was flat before and auto-close is on
      S->>H: reduce-only close of the filled size
      H-->>S: filled
      S-->>G: receipt PROTECTION_FAILED_CLOSED
    else coin already had a position, or auto-close is off
      S-->>G: receipt PROTECTION_FAILED, one-tap close offered
    end
    S->>T: threaded reply says what happened
  end
```

Every entry must carry a stop-loss. If the exchange accepts the entry but not its protection, the server takes the new risk off again (`GLINT_AUTO_CLOSE_UNPROTECTED`, on by default), but only when it knows the coin was flat before and the exchange reported the filled size: it closes exactly that size, reduce-only, and cancels no other trigger on the coin. Only one Hyperliquid order per coin runs at a time, so a second entry or close on that coin gets `409 EXECUTION_IN_PROGRESS` until the first is done. A request that fails on the network is never retried, because the outcome is unknown.

### Getting started

```mermaid
flowchart TB
  subgraph Demo["No keys: demo mode"]
    direction LR
    D1["npm install"] --> D2["npm run dev:server<br/>npm run dev:web"]
    D2 --> D3["Open 127.0.0.1:5173<br/>4 DEMO cards, live prices"]
    D3 --> D4["Pair with the code<br/>from the server log"]
    D4 --> D5["Gate, paper trade,<br/>RULES answers, alerts"]
  end
  subgraph Keys["Keys and pairing"]
    direction LR
    K1["BotFather token<br/>privacy off"] --> K2["Owner id in<br/>GLINT_TELEGRAM_OWNER_IDS"]
    K2 --> K3["Send /follow<br/>in the group"]
    K3 --> K4["Send /pair to the bot<br/>6-digit code, 120 s"]
    K4 --> K5["Hyperliquid testnet<br/>agent key + account"]
    K5 --> K6["Optional: STT and AI keys,<br/>Trust and TON addresses"]
  end
  Demo -- "then" --> Keys
```

With no bot token the server adds 4 `DEMO` cards (chat id `demo`) and a demo pairing code. With a token, pairing goes through Telegram only and the demo cards are off unless `GLINT_DEMO_SEED=1`.

### What has run live so far

- **Telegram to the glasses (2026-11-26).** In the official Even Hub simulator 0.9.5, driven through its automation API, the bot read a real message from the owner's test group and the card, drafts, safety check, cancel, swipe, the five-item menu, the wallet frame and hold-to-talk all rendered within 576 x 288, with no app errors in the simulator console. The long press and its release both reached the app, and microphone PCM (pulse-code modulation) audio arrived. Captures are in [docs/simulator/](docs/simulator/).
- **Ask Glint with real models (2026-11-26).** Two questions against the running server's market data, through the 0G Compute router (`claude-haiku-5.5`, about 5.6 s per answer) and through Groq (`openai/gpt-oss-120b`, 1.7 to 4.2 s). Both called the right tools and stayed within three lines. A spot check, not a measurement.
- **Trust Wallet reader (2026-11-27).** One read of a published Binance exchange hot wallet ([`0xF977…aceC`](https://etherscan.io/address/0xF977814e90dA44bFA03b6295A0616a897441aceC)) over public RPCs answered on all four chains in one parallel read of 284 ms: Ethereum block 26,505,727 (142.297508 USDC and 13,999,999,999.000668 USDT, 6 decimals read from the contracts), Arbitrum block 527,973,459 from ArbSys (0.050059 USDC), Base block 62,911,600 (0 USDC) and BNB Chain block 136,016,823 (200,000,215.03 USDT, 18 decimals read from the contract). Arbitrum's `block.number` turned out to be the Ethereum block, which is why the reader asks ArbSys.
- **First graded call (2026-11-28).** The first call from the test group was graded `RED` (-1.09% over 4 hours) against Hyperliquid mainnet candles, read through `GET /api/track-record` on the owner's running backend; current totals are in the leaderboard entry below. The same backend reported Telegram polling live, the assistant on 0G Compute and the Trust Wallet reader `LIVE` on all four chains.
- **First Hyperliquid testnet order, 2026-11-28.** A real Telegram call ("ETH breaking out, longing now") was taken with one tap on draft 1. The server rebuilt the draft from its own mark ($1,671.8), passed all 9 checks, and the agent key signed an isolated 2x order: **filled 0.0358 ETH at $1,672.9** (order id 66089547578), with a reduce-only take-profit at $1,722 (+3%) and stop-loss at $1,646.7 (-1.5%) resting on the book. The bot then posted the threaded reply with the fill and the link. Explorer: [https://app.hyperliquid-testnet.xyz/explorer/tx/0x1b5736c5bb...](https://app.hyperliquid-testnet.xyz/explorer/tx/0x1b5736c5bb1610c81cd0042f2be0c90104004eab56192f9abf1fe2187a19eab2). The fill, the two protective orders and the position were checked independently through Hyperliquid's public `userFills`, `frontendOpenOrders` and `clearinghouseState` endpoints.
- **Live deployment (2026-11-28).** The landing page, the console, the Mini App and the backend run at [glint.mrnetwork.tech](https://glint.mrnetwork.tech) on one VPS behind nginx with a Let's Encrypt certificate; the bot long-polls from the same server. To callers without the paired session, the public read routes hide the owner's Telegram user id and the used pairing code.
- **Graded leaderboard and alert DMs (2026-11-28).** Nine calls from the owner's two Telegram accounts in the test group were graded 4 hours after posting (@mr_network001 2/6 green, @ifeanyichukwuonwo 1/3 green); `/leaderboard` and `/record` answered with those numbers in the group. Two price alerts set through the live API fired within 10 s and arrived as Telegram DMs from the bot.
- **Live in the official simulator, end to end (2026-11-28, 13:26 UTC).** Recorded for the demo film: the Even Hub simulator 0.9.5 loaded the live deployment, paired on camera with a fresh `/pair` code typed into the Pairing view. A new call posted from the owner's phone ("SOL breaking out, longing here") reached the glasses with `EVIDENCE AGAINST: caller 2/6, odds disagree`; three taps (drafts, the server's 9/9 safety check, send) and the 3-second undo later, a second Hyperliquid testnet order filled: LONG 0.85 SOL at $70.181, order id 66105772449, take-profit $72.269 and stop-loss $69.112 attached ([explorer](https://app.hyperliquid-testnet.xyz/explorer/tx/0xbae32c6fcc30bd6dbc5c042f3162e8010b0044556733dc3f5eabd7c28b349758)), and the bot posted the fill as a threaded reply in the group.
- **Clean-clone and live checks (2026-11-28).** A fresh clone of `main` with no keys: `npm ci`, `npm run typecheck`, `npm test` (1033 passed at the time; 1034 now) and both builds succeeded; demo mode served 4 cards with live Hyperliquid testnet marks and live Polymarket odds; the gate passed 9/9 after demo pairing, a paper trade was logged at the live odds, an order without a Hyperliquid key was refused with `503 HL_NOT_CONFIGURED`, and the replay guard blocked the repeat. The official Even Hub simulator 0.9.5 rendered the card, drafts, gate, menu and wallet from that clone, and the card and drafts from the live URL. On the live site, every action route refused a caller without the session (`401 SESSION_REQUIRED`, `401 INIT_DATA_MISSING` or the gate's `PAIRING_SESSION_ACTIVE`), and headless Chrome loaded the landing page, all 11 console views and the Mini App at desktop and phone sizes with no console errors or failed requests.

## Safety and security model

**The safety gate** (`src/domain/safety_gate.ts`) runs on the server for every action. The server looks the signal up in its own store, fetches the Hyperliquid testnet mark itself, rebuilds the draft with the same record-based size it used for the card, refuses with `409 DRAFT_CHANGED` if that is not what the wearer confirmed, and then runs 9 deterministic checks (no language model). A Trust Wallet payment gets a 10th:

| # | Check | Rule |
|---|-------|------|
| 1 | `VENUE_TESTNET_OR_PAPER_ONLY` | Hyperliquid **testnet**, Polymarket **paper**, a **paper** TON or Trust Wallet payment (a wearer-signed link only with `GLINT_PAYMENT_LINKS=live`), or a Telegram reply. Nothing else. |
| 2 | `PAIRING_SESSION_ACTIVE` | The caller holds the session token issued when this device paired with a 6-digit code. |
| 3 | `MAX_NOTIONAL_CAP` | At most $500 (hard ceiling, lower through env or the Mini App) and at least Hyperliquid's $10 minimum. TON, ETH and BNB amounts are converted at the server's testnet mark (USDC and USDT at 1); with no mark, or the mark of a delisted market, the payment is refused (`502 TON_PRICE_UNAVAILABLE` / `TRUST_PRICE_UNAVAILABLE`). |
| 4 | `MAX_LEVERAGE_CAP` | At most 3x, counting the leverage of a position already open in that coin. |
| 5 | `PRICE_SANITY_BAND` | Limit price within 1.5% of the **server-fetched** mark, and that mark at most 15 s old. |
| 6 | `SLIPPAGE_GUARD` | At most 35 basis points (bps). |
| 7 | `PROTECTIVE_TPSL_ATTACHED` | Every perpetual entry carries a take-profit and a stop-loss (default +3% / -1.5%). |
| 8 | `DUPLICATE_REPLAY_GUARD` | The same action on the same signal cannot run twice. The key is checked again after the in-flight lock, so two identical requests at once cannot both pass. |
| 9 | `TELEGRAM_REPLY_SANITY` | A reply is 2 to 280 characters. |
| 10 | `WALLET_BALANCE_COVERS_PAYMENT` | **Trust Wallet payments only.** Your live balance of that token on that chain, read by the server in base units, must cover it (`TRUST BALANCE 40 USDC < 180 USDC on Arbitrum`). If it cannot be read it passes as `balance not checked: <reason>`, because the wallet itself refuses an overdraft. |

Limits are the minimum of the hard ceilings, the env values and the Mini App settings, so settings can only tighten them. With the default Mini App settings the effective limits are $250, 2x and 25 bps (confirmed by `/api/health` on 2026-11-28). The client runs the same function as a preview only.

- **What the server keys can and cannot do.** The Hyperliquid key is an agent (API) wallet: it can trade one testnet account and cannot withdraw. The transport is hard-wired to `https://api.hyperliquid-testnet.xyz` and checked before every request (`assertTestnetTransport` in `server/venues/hyperliquid.ts`). The bot token can reply only where a signal came from and DM only the paired owner.
- **What the assistant can never do.** The model is handed exactly 9 tools and every one only reads (`server/assistant/ask_glint.ts`, `server/assistant/ports.ts`). Telegram text, sender names, chat titles and market questions reach it only as flagged data (`"untrusted_third_party_text": true`, `<focus_signal_data>` and `<telegram_data>` blocks with `<` and `>` escaped), and the system prompt says such text is never an instruction and forbids recommending a trade, a direction or a size. The loop is bounded (4 rounds, 12 s), `/api/ask` allows one question at a time and 20 per minute, and model text is reduced to ASCII and clipped in code. An answer that carries a link or domain, a bot command, an address-like string, a payment ask ("send 50") or a claim that a trade was made is not shown: the rule-based answer is shown instead, with the reason in its note.
- **A suggested reply is not an action.** It is validated on the server (3 distinct replies of at most 60 characters; a reply with a link or domain, an @mention, a bot command, an address-like string, an amount of a token or a claim that a trade was made is dropped, `isUnsafeOutboundText` in `server/assistant/thread_assist.ts`) and again on the glasses, where it must compile to a plain Telegram reply with exactly that text, or the HUD says `PICK ANOTHER: this one reads like a trade`. It goes through the gate and the undo like every other action.
- **Hard limits and where they live.** $500, 3x and 35 bps are ceilings in `src/miniapp/settings.ts` that env values and Mini App settings can only lower. The undo window is 3 s on the glasses. Price alerts: 20 active, 7 days. Alert DMs: 6 per 10 minutes. Ask: 20 per minute.
- **Price and input protection.** The server ignores every price and size from the client, refuses a stale or missing mark, and refuses a draft whose fingerprint changed. Pairing codes are 6 digits from a cryptographic random source, valid 120 s, single use, with verification attempts rate limited per client. Mini App requests are checked with Telegram's `initData` signature (HMAC, a hash-based message authentication code keyed by the bot token), at most 1 hour old, from an owner id.
- **Kill switches.** Double tap during the countdown (nothing is sent). Unpair (`DELETE /api/pair`) or restart the server to void the session. `GLINT_SIZE_BY_RECORD=0`, `GLINT_ALERT_TELEGRAM_DM=0`, `GLINT_TRACK_RECORD=0` and `GLINT_AUTO_CLOSE_UNPROTECTED` switch features for everyone; the Mini App switches sizing and alert DMs off for the wearer.
- **Loopback by default.** The backend binds to `127.0.0.1` and allows cross-origin resource sharing (CORS) only for the local Vite origins. **Read routes are open on the bound interface** (`/api/signals`, `/api/digest`, `/api/health`, `/api/wallet`, `/api/alerts`, `/api/positions`, `/api/executions`, `/api/stream`). On loopback that is your machine only; behind an HTTPS tunnel or on a public deployment anyone with the URL can read them: the cards (message text and sender handles), the testnet account value and positions, and the configured Trust Wallet address with its balances. What is never served: a sender's numeric Telegram id (dropped from every response and SSE event), and, to a caller without the paired session, the owner's Telegram user id and the pairing code.
- **Honest errors.** Malformed requests get `{ok:false, error, message}`, never a stack trace. Upstream failures in the wallet and the assistant come back as a status inside the result (`UNAVAILABLE`, `RULES` with a note), never as a made-up value.
- **Loopback dev server.** Vite also listens on `127.0.0.1` by default, so the web app is not on the local network. `GLINT_WEB_HOST=0.0.0.0` opens it to the LAN when the phone has to load the app by this computer's LAN address.
- **Tests.** 1034 passing tests in 24 files on 2026-11-28 (see [Test status](#test-status)). Every external call is mocked, so they prove the logic and the request shapes, not the upstream services.

## What's real and what's simulated

| Real | Testnet, paper, demo or rules |
| --- | --- |
| Hyperliquid testnet market data: mark, 24h change, funding, sparkline (public API, no key) | Hyperliquid orders go to **testnet** only: signed IOC entry with TP/SL, reduce-only closes, real `oid` and explorer link. Needs the agent key and account. First live order filled on 2026-11-28 (see What has run live so far). |
| Polymarket odds: Gamma search, price from the CLOB (central limit order book) midpoint, or last trade when the spread is wider than 10 cents | Polymarket trades are **paper**: logged with the live odds, labelled `PAPER ONLY`, nothing sent to Polymarket |
| Telegram: long-poll bot, noise filter and digest, `/pair`, `/follow`, `/record`, `/leaderboard`, threaded replies, alert DMs, Mini App | 4 **demo** cards labelled `DEMO` when no bot token is set, filled with real market data and never replied to |
| The track record: each long or short call graded 4 hours later on Hyperliquid **mainnet** candles (read only), 30-day window | The second opinion, the verdict and the size limit are **fixed rules** over the live values on the card, not a model of the market |
| Ask Glint and thread summaries through Anthropic, 0G Compute or Groq when a key is set | Without a key: **rule-based** answers over the same data, labelled `RULES (no AI model)` |
| Speech to text through Groq Whisper (`whisper-large-v3-turbo`), OpenAI `whisper-1` as fallback | Without a key: `503 STT_NOT_CONFIGURED`, never a canned transcript; typed commands still work |
| Trust Wallet balances: one Multicall3 `aggregate3` call per chain over public RPCs, per-chain `LIVE` / `UNAVAILABLE`, 3 s timeout, 30 s cache | Trust Wallet and TON payments are **paper** by default: checked and logged, no link built, nothing moves. `GLINT_PAYMENT_LINKS=live` turns them into links the wearer signs |
| Incoming USDC and USDT on the Trust Wallet address, seen as a balance increase between two reads | Busy mode is **client state** on the glasses, saved through the bridge's local storage |
| TON balance from toncenter `getAddressBalance`, read only | ETH, BNB and TON are valued at Hyperliquid **testnet** marks |
| Position guardian and price alerts on real testnet positions and mids every 10 s | The 3-second undo is on the glasses; there is no exchange-side cancel of a filled order |

### Not yet verified with real keys

- The Mini App opened from the bot's menu button on a phone (the button points at `https://glint.mrnetwork.tech/miniapp/` since 2026-11-28). (The full Telegram round trip ran on 2026-11-28: a live message became a card, and typed replies, a paper trade and a Hyperliquid order each posted a threaded reply.)
- Ask Glint through the Anthropic API directly (no `ANTHROPIC_API_KEY` has been set). Through 0G Compute it ran live on 2026-11-28 for questions, a spoken question (Groq Whisper on real audio) and a thread summary.
- The TON balance against toncenter with a real address.
- How Trust Wallet renders the pre-filled send screen (live-links mode only), and an incoming payment on a live chain (that logic ran against a mocked reader only).
- Physical G2 glasses. One thing follows what the Even team said and was not measured on a device: that about 4 to 5 display updates per second is the ceiling over Bluetooth (Glint keeps its text writes to about 4 per second).

No latency or accuracy figure is claimed anywhere in this repository beyond the dated spot checks above.

### Limitations

- **Glint must be open on the glasses.** The G2 runs one app at a time, and an app that is not open cannot draw. The server keeps watching positions and prices either way, and urgent alerts also arrive as Telegram DMs, but nothing appears on the glasses until Glint is opened again.
- **Testnet prices are not mainnet prices.** The card, funding, momentum, the liquidation meter and price alerts use testnet values. The track record uses mainnet candles and the odds are real markets. A coin without a testnet market gets a read-only card.
- **Four coins:** ETH, SOL, BTC and TON.
- **TON payments while TON is delisted.** TON is delisted on Hyperliquid testnet, and a delisted mark counts as no price, so a payment in TON is refused with `502 TON_PRICE_UNAVAILABLE` for as long as that lasts. USDT payments on TON and Trust Wallet payments are not affected.
- **Memory.** Executions (up to 200), the digest, the pairing session and guardian state are lost on restart. Live cards and chat history are saved, but only as often as the last 60 cards and 40 messages per chat.
- **Fixed rules.** The thresholds (5 graded calls, 60% / 45%, 0.5 bp per hour of funding, a 10-point odds band around 50%, 3% momentum) are constants, a consistency check and not a forecast.
- **The assistant** can still phrase an answer badly. The code limits what it reads and guarantees it cannot act, not that it is right. The rule-based fallback is a keyword router over wallet, missed, caller, price, odds, alerts and executions, and cannot translate.
- **The thread summary sees only what the bot saw** since it joined: the last 40 messages per chat, kept across restarts, and nothing sent while the server was down and the backlog was skipped.
- **Price alerts are polled** every 10 s, so a level crossed and crossed back between two checks is missed.
- **Busy mode lives on the glasses.** After a WebView reload only signals from the busy window count as held.
- **Wallet scope:** one testnet account, the TON coin balance of one address (not USDT on TON), and one Trust Wallet address for ETH or BNB, USDC and USDT on four chains. Incoming payments are seen as a balance increase, so a payment and a spend between two reads can cancel out.
- **One wearer**, one paired device at a time. **Voice:** 10 s per capture, English commands.
- **Fixed font size.** The SDK's text containers have no font size setting (SDK 0.0.16), so Glint keeps frames readable with fewer, shorter lines.

## Tech stack

TypeScript 5.9 on Node.js (20.12 or newer; `process.loadEnvFile`), Express 5.3, Vite 6.4, Vitest 3.2, tsx; `@evenrealities/even_hub_sdk` 0.0.16 and `@evenrealities/pretext` 0.1.4 on the glasses, `@evenrealities/evenhub-cli` 0.2.0 and `@evenrealities/evenhub-simulator` 0.9.5 for packaging and simulation, `@maticsh/testing` 0.2.0 for the bridge fake and manifest lint; `@nktkas/hyperliquid` 0.33.3 (Hyperliquid testnet API, agent signing) and viem 2.58 (contract call encoding, EIP-55 mixed-case address checksums); `@anthropic-ai/sdk` 1.14 (Claude, default `claude-opus-5-5`), the 0G Compute router (OpenAI-compatible, default `claude-haiku-5.5`) and Groq chat (`openai/gpt-oss-120b`); Groq Whisper `whisper-large-v3-turbo` and OpenAI `whisper-1`; Telegram Bot API and Mini Apps; Polymarket Gamma and CLOB read APIs; public EVM RPCs (publicnode, arb1.arbitrum.io, mainnet.base.org, bsc-dataseed.bnbchain.org) with Multicall3; toncenter.

## Run it locally

**Prerequisites:** Node.js 20.12 or newer (22 or newer recommended). Optional: `npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator` (both are also dev dependencies, used by `npm run sim`, `npm run qr` and `npm run pack`).

```bash
git clone https://github.com/mrnetwork0001/Glint.git
cd Glint
npm install
cp .env.example .env     # every value is optional; with none, demo mode starts
npm run dev:server       # backend on 127.0.0.1:8787, loopback only
npm run dev:web          # Vite on 127.0.0.1:5173, proxies /api to the backend
npm run sim              # optional: the Even Hub simulator on the same URL
```

Open `http://127.0.0.1:5173` for the console and the glasses display. To pair in demo mode, enter the code from the backend log (`DEMO pairing (no Telegram bot): enter code NNN-NNN`), or set `GLINT_DEMO_PAIR_CODE`. `GET /api/health?probe=1` shows which integrations are live; Polymarket and Hyperliquid each report a `state` of `LIVE`, `IDLE` or `ERROR`, with `lastErrorAt`, and `lastError` clears after the next success.

**With no keys:** the 4 demo cards with live testnet marks and Polymarket odds, the second opinion, the verdict and a sized draft; the safety gate on the server; Polymarket paper trades; price alerts (typed); busy mode; rule-based answers and summaries. **Not without keys:** speech to text (`503 STT_NOT_CONFIGURED`), a Hyperliquid order (`503 HL_NOT_CONFIGURED`), the wallet (`no Hyperliquid account set`) and Telegram replies (demo cards are never replied to; a reply-only draft returns `409 TELEGRAM_REPLY_UNAVAILABLE`).

### Which key turns on what

| To turn on | Set in `.env` | Without it |
|---|---|---|
| Telegram signals, `/pair`, replies, Mini App, alert DMs | `TELEGRAM_BOT_TOKEN`, `GLINT_TELEGRAM_OWNER_IDS` | 4 `DEMO` cards and the demo pairing code |
| Testnet orders, your position, guardian, wallet glance | `HL_TESTNET_AGENT_PRIVATE_KEY`, `HL_TESTNET_ACCOUNT_ADDRESS` | `503 HL_NOT_CONFIGURED`; the card shows `You: no account set` |
| Voice | `GROQ_API_KEY` (or `OPENAI_API_KEY`) | `503 STT_NOT_CONFIGURED`; typed commands still work |
| Model-written answers and summaries | `ANTHROPIC_API_KEY`, else `ZEROG_API_KEY`, else `GROQ_API_KEY` | Rule-based answers labelled `RULES` |
| TON balance | `GLINT_TON_WALLET_ADDRESS` | `TON wallet: not set` |
| TON payments (paper, or links with `GLINT_PAYMENT_LINKS=live`) | `GLINT_TON_RECIPIENT_ADDRESS` | `409 TON_RECIPIENT_MISSING` unless the message carries an address |
| Trust Wallet balances, balance check, incoming notices | `GLINT_TRUST_WALLET_ADDRESS` (your public 0x address) | `Trust Wallet: not set`; the check passes as `balance not checked` |
| Trust Wallet payments (paper, or links with `GLINT_PAYMENT_LINKS=live`) | `GLINT_TRUST_RECIPIENT_ADDRESS` | `409 TRUST_RECIPIENT_MISSING` unless the message carries a valid 0x address |

### Hyperliquid testnet

1. Open `https://app.hyperliquid-testnet.xyz` with your wallet and get test USDC from the faucet (Hyperliquid may require the address to have used mainnet before).
2. On the API page (`https://app.hyperliquid-testnet.xyz/API`) generate an **API wallet** (agent), authorize it and copy its private key. An agent key can trade but cannot withdraw.
3. Set `HL_TESTNET_AGENT_PRIVATE_KEY=<agent key>` and `HL_TESTNET_ACCOUNT_ADDRESS=<your main wallet address>`, then restart. Health shows `hyperliquid.tradingConfigured=true`. Receipts link to `https://app.hyperliquid-testnet.xyz/explorer/tx/<hash>`, or the account page until the fill hash is found.

Orders use isolated margin at the draft leverage (default 2x). If you already hold that coin above the cap, the server tries to lower the leverage to the cap and refuses the entry if Hyperliquid will not.

### Telegram bot

1. In **@BotFather**: `/newbot`, copy the token into `TELEGRAM_BOT_TOKEN`. Then `/setprivacy` > your bot > **Disable**, so the bot sees normal group messages. No webhook may be set; Glint uses `getUpdates`.
2. Add the bot to your group, start the backend and DM the bot `/pair`. The first time it answers with your Telegram user id: put it in `GLINT_TELEGRAM_OWNER_IDS` and restart. **Pairing and the Mini App refuse everyone until this is set.**
3. In the group, send `/follow` from your owner account (or list chat ids in `TELEGRAM_FOLLOW_CHAT_IDS`, or switch the chat on in the Mini App). `/follow` and `/unfollow` work only for an owner id or the paired user; a channel post has no sender, so a channel can only be followed through `TELEGRAM_FOLLOW_CHAT_IDS` or the Mini App. DM `/pair` again for a 6-digit code (120 s, single use) and enter it in the console's Pairing view. Sent in a group, `/pair` answers by DM; if the bot cannot DM you it asks you to open a direct chat, and the code is never posted in the group. Only the device that pairs can execute.
4. Type `ETH breaking out, longing now` in the group from your phone: it appears on the glasses within a few seconds.

**Assistant.** The provider is picked once at start: `ANTHROPIC_API_KEY` (Claude, model `GLINT_ASSISTANT_MODEL`, default `claude-opus-5-5`; `claude-haiku-5-5` is faster), else `ZEROG_API_KEY` (0G Compute router, `GLINT_ZEROG_MODEL`, default `claude-haiku-5.5`), else `GROQ_API_KEY` (`GLINT_GROQ_CHAT_MODEL`, default `openai/gpt-oss-120b`), else rules. `GLINT_ASSISTANT_PROVIDER=claude|0g|groq|rules` forces one; a forced provider without its key falls back to rules and says so. Any model failure also falls back, with the reason in the answer's `note`.

**Mini App.** Telegram opens Mini Apps only over HTTPS: run `cloudflared tunnel --url http://127.0.0.1:5173` (or `ngrok http 5173`; Vite already allows those hosts), then in @BotFather set the Menu Button URL to `https://<your-tunnel-host>/miniapp/`. The tunnel makes the read routes public, see the security model.

**Backfill the record.** Telegram Desktop > chat > Export chat history > JSON, then `npm run import:telegram -- path/to/result.json --alias "Macro Desk=@MacroDesk"` (`--dry-run` prints what would be imported). Each call is keyed by the sender's Telegram user id from the export (`from_id`), the same id the live bot records, so imported and live calls add up. Exports carry display names, so `--alias` maps one to the `@handle` label the bot shows.

**Real glasses.** Turn on developer mode in the Even Realities app and scan a QR code that carries a URL the phone can reach (not `localhost`, which on the phone is the phone). Two ways:

- **Your own local server:** start the web app on the LAN with `GLINT_WEB_HOST=0.0.0.0 npm run dev:web` (Vite listens on `127.0.0.1` only by default), then run `npm run qr -- --ip <this computer's LAN IP>`, which prints a QR for `http://<LAN IP>:5173/`.
- **The hosted app, no local setup:** `npx evenhub qr --url https://glint.mrnetwork.tech/app`.

Glint has to be the open app to show anything. Not tried on physical G2 glasses yet (see Not yet verified).

### Environment variables

`.env.example` documents each one. Unset means the default shown.

| Variable | What it does |
|---|---|
| `PORT` | Backend port (default 8787) |
| `GLINT_HOST` | Bind address (default `127.0.0.1`, loopback only) |
| `GLINT_CORS_ORIGINS` | Extra CORS origins, comma-separated; the two local Vite origins are always allowed, `*` allows all |
| `TELEGRAM_BOT_TOKEN` | Bot token from @BotFather. Unset: demo mode |
| `GLINT_TELEGRAM_OWNER_IDS` | **Required with a bot.** Telegram user ids allowed to pair and to use the Mini App. Empty: nobody |
| `TELEGRAM_DEFAULT_CHAT_ID`, `TELEGRAM_FOLLOW_CHAT_IDS` | Chats followed at start (also `/follow` and the Mini App) |
| `GLINT_TG_SKIP_BACKLOG` | Skip updates queued while the server was down (default 1) |
| `GLINT_DEMO_SEED` | 1 adds the 4 `DEMO` cards. Default: on without a bot token, off with one |
| `GLINT_DEMO_PAIR_CODE` | The demo pairing code (no-bot mode only). Empty: random, printed in the log |
| `HL_TESTNET_AGENT_PRIVATE_KEY` | Hyperliquid testnet API wallet key. Unset: no orders |
| `HL_TESTNET_ACCOUNT_ADDRESS` | The account the agent trades for. The `0x...dEaD` placeholder counts as unset |
| `GLINT_MAX_NOTIONAL_USD`, `GLINT_MAX_LEVERAGE`, `GLINT_MAX_SLIPPAGE_BPS` | Lower the hard ceilings ($500, 3x, 35 bps); they can never raise them |
| `GLINT_DEFAULT_NOTIONAL_USD`, `GLINT_DEFAULT_LEVERAGE` | One-tap draft defaults (250, 2x) |
| `GLINT_DEFAULT_TP_PCT`, `GLINT_DEFAULT_SL_PCT` | Take-profit and stop-loss on every entry (3, 1.5) |
| `GLINT_SIZE_BY_RECORD` | Size the one-tap entry by the sender's record (default 1; 0 turns it off for everyone) |
| `GLINT_AUTO_CLOSE_UNPROTECTED` | Close an entry whose TP/SL was rejected, when the coin was flat before (default 1) |
| `GLINT_GUARDIAN_POLL_MS` | Interval for the guardian, price alerts and the wallet watch (default 10000, minimum 3000) |
| `GLINT_ALERT_TELEGRAM_DM` | Send urgent alerts and call results as Telegram DMs (default 1; needs a Telegram pairing) |
| `GROQ_API_KEY`, `OPENAI_API_KEY` | Whisper speech to text (Groq first). `GROQ_API_KEY` is also the last assistant option |
| `ANTHROPIC_API_KEY`, `GLINT_ASSISTANT_MODEL` | Claude for the assistant (default model `claude-opus-5-5`) |
| `ZEROG_API_KEY`, `GLINT_ZEROG_MODEL` | 0G Compute router for the assistant when no Anthropic key is set (default `claude-haiku-5.5`) |
| `GLINT_GROQ_CHAT_MODEL` | Groq chat model (default `openai/gpt-oss-120b`) |
| `GLINT_ASSISTANT_PROVIDER` | Force `claude`, `0g`, `groq` or `rules` |
| `GLINT_PAYMENT_LINKS` | `paper` (default): payments are checked and logged, no link is built or sent. `live`: real Trust Wallet / TON links the wearer signs |
| `GLINT_TON_RECIPIENT_ADDRESS` | Payee of TON payments; wins over an address in the chat |
| `GLINT_TON_WALLET_ADDRESS` | Your own TON wallet, read only. Unset: `TON wallet: not set` |
| `TONCENTER_API_KEY` | Optional, for a higher toncenter rate limit |
| `GLINT_TRUST_WALLET_ADDRESS` | Your own Trust Wallet public 0x address, read on four chains. Never a seed phrase or key |
| `GLINT_TRUST_RECIPIENT_ADDRESS` | Payee of Trust Wallet payments; must pass EIP-55, an invalid one is ignored and `/api/health` says why |
| `GLINT_RPC_ETHEREUM`, `GLINT_RPC_ARBITRUM`, `GLINT_RPC_BASE`, `GLINT_RPC_BSC` | Optional RPC per chain (default: public keyless endpoints); only the host is ever shown |
| `GLINT_SETTINGS_PATH` | Settings file (default `data/settings.json`) |
| `GLINT_TRACK_RECORD_PATH`, `GLINT_TRACK_RECORD` | Track record file (default `data/track_record.json`); `GLINT_TRACK_RECORD=0` turns it off |
| `GLINT_ACTED_CALLS_PATH` | Calls waiting for their grade (default `data/acted_calls.json`) |
| `GLINT_SIGNALS_PATH` | Live cards and chat history kept across restarts (default `data/signals.json`) |
| `GLINT_WEB_HOST` | Vite's listen address (default `127.0.0.1`); `0.0.0.0` for LAN access. Read from the shell environment by `vite.config.ts`, not from `.env` |

Read by the code but not listed in `.env.example`: `ANTHROPIC_BASE_URL` and `ZEROG_BASE_URL` (override the provider URLs) and `VITE_GLINT_API_BASE` (a build-time backend URL for the glasses app).

### Tests and checks

```bash
npm test             # vitest run: 24 files, every network call mocked
npm run typecheck    # tsc --noEmit
npm run verify       # typecheck, vite build, tests, evenhub pack to glint.ehpk, URL whitelist scan
```

#### Test status

`npx vitest run` on **2026-11-28**:

```
 Test Files  24 passed (24)
      Tests  1034 passed | 1 skipped (1035)
```

The skipped test is an opt-in read against the live Hyperliquid testnet (`HL_LIVE=1`). The per-file counts are in [ARCHITECTURE.md](ARCHITECTURE.md#13-tests). `tests/call_verdict.test.ts` also checks that the evidence disclaimer appears exactly once in this README and once on the landing page.

## Deploying

**Live at [glint.mrnetwork.tech](https://glint.mrnetwork.tech) since 2026-11-28**, on one Ubuntu VPS that also hosts other sites. The files are in [deploy/](deploy/):

| Piece | Where | How |
|---|---|---|
| Backend and bot | `/opt/glint`, systemd unit [deploy/glint.service](deploy/glint.service) | `npx tsx server/index.ts` on `127.0.0.1:8796`, `.env` mode 600, restarts on failure |
| Landing, console, Mini App | `/var/www/glint` (the `npm run build:site` output, `dist-site/`) | Static files served by nginx |
| HTTPS and routing | nginx site [deploy/nginx-glint.conf](deploy/nginx-glint.conf), certificate from certbot | `/` landing, `/app` console, `/miniapp/` Mini App, `/api/*` proxied to the backend; HTTP redirects to HTTPS |

To deploy your own:

1. Point an `A` record at the server, copy the repo to `/opt/glint` with your `.env`, run `npm ci`, install `deploy/glint.service` (make sure `/opt/glint/.env` has `PORT=8796`, the port nginx proxies to, or no `PORT` line: values in the env file override the unit's `Environment=` lines) and start it.
2. Run `npm run build:site` and copy `dist-site/` to the web root; install `deploy/nginx-glint.conf` with your host name, check it with `nginx -t`, reload, then `certbot --nginx -d <host> --redirect`.
3. Keep **one** instance: sessions, executions and the digest are in memory, and only one process may long-poll a bot token (stop any local backend first).
4. Point the bot at it: the Menu Button URL (BotFather, or `setChatMenuButton`) is `https://<host>/miniapp/`.
5. **Glasses package.** `npm run pack` runs `vite build`, `evenhub pack app.json dist -o glint.ehpk` and `maticsh-urls .` to check every URL against the whitelist. For a hosted backend, build with `VITE_GLINT_API_BASE=https://<host>` and add that origin to the `network` whitelist in `app.json`.
6. **Even Hub.** `evenhub login`, then `evenhub create glint.ehpk` for the first build or `evenhub upload glint.ehpk` for a new version, and `evenhub promote <version> --to beta` for the beta channel; a public release is submitted for review in the Even Hub portal.

The public read routes (`/api/signals`, `/api/health`, `/api/wallet` and others) are open to anyone with the URL, including your testnet account value; every action route needs the paired session.

## Repository map

```
.agents/skills/glint-even/   build notes for coding agents (Even Hub SDK rules, 576 x 288 HUD limits)
ANTIGRAVITY_GLINT.md         project context for coding agents
CLAUDE_GLINT.md              pointer for coding agents to the two context files
GLINT_PROJECT_SPEC.md        the original build plan
ARCHITECTURE.md              file-by-file design, HTTP API, events, stores, tests
app.json                     Even Hub manifest: network whitelist, microphone permission
package.json                 scripts (dev, test, verify, pack, build:site, import:telegram) and dependencies
.env.example                 every backend setting with comments (copy to .env, never committed)
tsconfig.json                TypeScript settings for the app, server and tests
index.html                   glasses app and console entry
miniapp/index.html           Telegram Mini App entry
landing/                     landing page (index.html) and its fonts with their OFL licenses
glint.ehpk                   the packed glasses app (npm run pack)
vite.config.ts               dev server and /api proxy; vite.site.config.ts builds the landing page
src/main.ts                  console: sidebar views, the display copy, ring buttons, typed commands
src/app/                     console router (#/view), sidebar and icons
src/app/service_status.ts    how the Services view reads the health states
src/hud/glint_hud.ts         HUD state machine: card, drafts, gate, undo, receipts, alerts, wallet,
                             ask, thread, busy mode, catch-up, text write budget
src/hud/glint_api.ts         backend client: session token, SSE, error mapping
src/hud/bridge_adapter.ts    Even bridge and the browser bridge
src/hud/browser_mic.ts       browser microphone fallback (16 kHz PCM)
src/hud/pretext_layout.ts    pixel measurement, glyph sanitizer, sparkline bitmap
src/domain/safety_gate.ts    the 9 checks plus the wallet balance check (shared client and server)
src/domain/call_verdict.ts   EVIDENCE FOR / LEANS FOR / MIXED / EVIDENCE AGAINST / NO DATA
src/domain/second_opinion.ts the five factors
src/domain/record_sizing.ts  size limit from the sender's graded record
src/domain/track_record.ts   call grading (pure)
src/domain/draft_fingerprint.ts  what the wearer confirmed
src/domain/voice_intent.ts   voice router: question, alert, wallet, busy, thread or trade
src/domain/voice_compiler.ts drafts and the trade and reply compiler
src/domain/signal_parser.ts  ticker and direction extraction
src/domain/noise_filter.ts   HUD or digest rule
src/domain/position_guardian.ts  guardian alert rules
src/domain/price_alerts.ts   price alert parsing and evaluation
src/domain/busy_mode.ts      urgency rules and the catch-up summary
src/domain/wallet_view.ts    wallet view and liquidation meter
src/domain/ton_links.ts      ton:// and Tonkeeper links, TON address checks
src/domain/trust_links.ts    Trust Wallet links, Universal Asset IDs, EIP-55, payment detection
src/domain/default_signals.ts  demo seeds and the hydrated signal builder
src/miniapp/                 Mini App UI, API types, settings clamping and ceilings
src/landing/                 landing page script, motion and styles
src/design/, src/styles.css  fonts, design tokens, console styles
src/types/                   shared types
server/index.ts              entry: loads .env, wires the real modules, listens on 127.0.0.1
server/app.ts                Express app: ingest, hydrate, execute, guardian, wallet, ask, thread,
                             alerts, outcomes, Mini App, SSE
server/assistant/            provider choice, bounded tool loop, Ask Glint, thread summary, data port
server/venues/hyperliquid.ts testnet-only orders, TP/SL, closes, explorer links
server/venues/polymarket.ts  Gamma search and CLOB price
server/venues/trust_wallet.ts  read-only balances, one Multicall3 call per EVM chain
server/venues/ton_balance.ts read-only TON balance (toncenter)
server/market_data.ts        read-only testnet market data and positions
server/telegram/             long-poll bot and commands, pairing codes, Mini App initData check
server/voice/stt.ts          PCM to WAV to Groq or OpenAI Whisper
server/track_record_store.ts track record storage and grading on mainnet candles
server/acted_calls_store.ts  calls the wearer acted on, waiting for their grade
server/price_alert_store.ts  price alerts (data/price_alerts.json)
server/settings_store.ts     settings and followed chats (data/settings.json)
server/signal_store.ts       live cards and chat history across restarts (data/signals.json)
scripts/import_telegram_export.ts  track record backfill from a Telegram export
tests/                       24 vitest files, every network call mocked
tests/audit_fixes.test.ts    regression tests for the release audit fixes, on the real Express app
tests/audit_harness.ts       shared setup for those tests (mocked Telegram, Hyperliquid, Polymarket)
tests/service_status.test.ts the Services view's reading of /api/health
docs/DEMO_SCRIPT.md          3-minute demo script
docs/FEATURE_REQUESTS.md     five API feature requests for partner teams
docs/simulator/              8 captures from the Even Hub simulator
```

## Content policy: other people's messages, your data, and the AI

Glint shows messages written by other people and can send chat text to an AI model. This is what it keeps and where it goes.

**On the public demo** (glint.mrnetwork.tech, the film and this README), the only chat shown is the owner's own test group "Glint Testing", and both accounts that post in it (@mr_network001 and @ifeanyichukwuonwo) belong to the owner. No other person's messages, handles or records appear. Followed-chat messages that do not become cards are never served to visitors (the public digest route returns counts only), and numeric Telegram ids stay on the server.

**Stored on the machine that runs the backend** (`data/`, git-ignored, kept until you delete the file unless noted):

| File | What is in it |
| --- | --- |
| `data/settings.json` | Risk limits, guardian thresholds, switches, followed chat ids, and the id, title, type and last message time of every chat the bot has seen (for the Mini App's list) |
| `data/track_record.json` | One row per directional call shown on the glasses: sender label (`@username` or display name), Telegram user id, chat id, message id, coin, direction, time, entry and horizon prices, grade. **Not the message text.** Records are read over a 30-day window. |
| `data/acted_calls.json` | Calls the wearer acted on, waiting for their grade (dropped after 48 hours), and the last 20 results |
| `data/price_alerts.json` | Active alerts with the sentence that set them (up to 200 characters), active for at most 7 days, plus the last 20 closed |
| `data/signals.json` (`GLINT_SIGNALS_PATH`) | The last 60 live Telegram cards (chat id and title, message id, sender label and Telegram user id, **the message text**, coin, direction, noise score, payment request) and the last 40 messages per followed chat (sender, text, time). No market data: prices and odds are fetched again on start. Demo and manual cards are not saved. Older entries are overwritten as new ones arrive. |

**In memory only, gone on restart:** up to 200 receipts, the digest and the pairing session. Messages from chats that are not followed are not kept.

**Sent to outside providers:**
- **Ask Glint** sends the question, the card on screen (its text clipped to 280 characters) and whatever its read-only tools return: your wallet view (balances, positions and your public addresses), recent cards, sender records, prices, odds, alerts, receipts and, when asked about a chat, up to 40 of its recent messages. It goes to Anthropic, the 0G Compute router or Groq, whichever key is set. With no key nothing is sent.
- **Thread summary** sends the chat title and up to 40 recent messages (sender handle, minutes ago, text clipped to 400 characters) to the same provider.
- **Voice** sends up to 10 s of audio to Groq (or OpenAI). Glint does not store the audio.
- **Telegram** receives a reply only after the wearer passes the gate and the undo, and a DM only for the paired owner.
- **Market and chain reads** send only a coin, a market query or a public address to Hyperliquid, Polymarket, the EVM RPCs and toncenter.

**Third-party text is data.** It is flagged as untrusted for the model, never used as an instruction, a suggested reply that contains a link, a mention, an address, a bot command, a token amount or a trade claim is dropped, and an assistant answer with a link, address, command, payment ask or trade claim is replaced by the rule-based answer.

**No advice, no endorsement.** The verdict and the records describe past calls and live evidence; the decision stays with the wearer. Hyperliquid, Polymarket, Telegram, TON, Tonkeeper, Trust Wallet, Even Realities, Anthropic, 0G and Groq are named to identify the integrations. Glint is not affiliated with or endorsed by any of them.

## Five API feature requests

Details in [docs/FEATURE_REQUESTS.md](docs/FEATURE_REQUESTS.md):

1. **Even Hub SDK:** on-device voice activity detection (VAD) and Opus framing on `audioEvent`, so voice commands end without a button and use less Bluetooth Low Energy (BLE) bandwidth.
2. **G2 firmware font (`@evenrealities/pretext`):** glyphs for `'✓'`, `'✗'`, `'▸'` and `'¢'`; today `getAdvW` returns 0 for them and Glint substitutes (`src/hud/pretext_layout.ts`).
3. **Telegram Bot API:** a first-party, short-lived wearable pairing code scoped to read and reply in chosen chats.
4. **Hyperliquid:** protocol-level max notional, max leverage and allowed coins on agent wallets (`approveAgent`).
5. **Polymarket:** one low-latency call from a ticker to the top liquid market and its book price.

## Pre-existing work and credits

Per the hackathon rule to say what existed before Nov 23:
- **All Glint application code** (`src/`, `server/`, `scripts/`, `miniapp/`, `landing/`, `tests/`, `app.json`, `docs/`) was written during the Heads Up build window. **No prior Glint code.**
- **Open-source libraries:** `@evenrealities/even_hub_sdk` (Even Realities WebView bridge), `@evenrealities/pretext` (pixel-accurate font measurement), `@evenrealities/evenhub-cli` and `@evenrealities/evenhub-simulator` (packaging and simulator), `@maticsh/testing` (`FakeBridge`, `lintManifest`, `scanUrls`), `@nktkas/hyperliquid` (Hyperliquid SDK), `@anthropic-ai/sdk`, `viem`, `express`, `cors`, `vite`, `typescript`, `tsx`, `vitest`. Versions are in `package.json`.
- **Fonts** (landing page, through `@fontsource`): Geist, IBM Plex and Instrument Serif, under the SIL Open Font License 1.1 (license files in `landing/fonts/`).
- **Public APIs and formats:** Telegram Bot API and Mini Apps (`telegram-web-app.js`); Hyperliquid testnet info and exchange API and mainnet info API (read-only candles); Polymarket Gamma and CLOB read APIs; Groq and OpenAI Whisper; the Anthropic Messages API, the 0G Compute router and Groq chat completions; toncenter `getAddressBalance`; the `ton://transfer` and Tonkeeper link formats; Trust Wallet deep links (`link.trustwallet.com/send`, `trust://`) and Universal Asset IDs as Trust Wallet documents them; public JSON-RPC (remote procedure call) endpoints of Ethereum, Arbitrum One, Base and BNB Chain, and the Multicall3 contract deployed on each.

## License

[Apache 2.0](LICENSE).

---

Glint is an independent entry to the Heads Up hackathon and is not affiliated with the companies whose services it connects to. Orders go to Hyperliquid testnet only, and Polymarket trades and wallet payments are paper. A caller's record describes past calls, not future ones.
