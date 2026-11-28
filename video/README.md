# Glint demo film

A 2:54 film made with [Remotion](https://www.remotion.dev) for the judges of the Even Realities x TVM Ventures x Daos Hub "Heads Up" hackathon: a stranger's trade call lands in a Telegram group, Glint puts it on G2 with one evidence line, one tap goes through nine server checks and a 3-second undo, and a real Hyperliquid testnet order placed from that call is read back from the chain's public API.

Thesis: **See whether the person posting a trade call is any good, on your glasses, before you tap.**

Status: the 4K master was rendered on 2026-11-28 (`out/glint-demo-4k.mp4`, 3840 x 2160, 2:54, -14 LUFS, with a 1080p copy and the thumbnails next to it). `out/`, the footage and the owner's recordings are not in git, so a fresh clone renders the Telegram phones as marked placeholders until `npm run owner` is given clips (`OWNER_CLIPS.md`).

## Looks

One timeline, four looks, chosen by a prop (`look`):

| Look | What it is | Composition |
| --- | --- | --- |
| **C** "Hardware launch" (the owner's choice) | Even's official G2 renders, Glint's real display composited into the lens openings | `Glint` (default) |
| **S** "C-safe" | Identical shots, timing, camera, light and type, with every Even render replaced by Glint's own glasses drawing (the landing page's line drawing) | `GlintSafe` |
| A "Dark glass", B "Kinetic editorial" | The style samples from the first round | `StyleA`, `StyleB` (opening only) |

**C uses official Even Realities renders pending written permission.** No press kit or media grant was found, and Even's Terms of Service say: "You shall not, without prior authorization from Even Realities, publicly display, exhibit, perform, or distribute any materials belonging to the Even Realities Services in any place or platform open to the public." Publish C only after Even or the organisers say yes in writing; otherwise publish S. Sources: `public/brand/even/SOURCES.md`.

## What is real

- **Connect (scene "connect") and the live take (scene "live"), recorded 2026-11-28 13:22-13:27 UTC for the organizers' video guidance.** `scripts/connect.mjs` recorded the live site in one headless-Chrome take: the landing page, "Launch app", the Pairing view, the six-digit code the owner had just received from `/pair` typed in, and "Paired with @mr_network001". `scripts/simtake.mjs` then opened the official Even Hub simulator 0.9.5 on https://glint.mrnetwork.tech with that session and recorded its two windows ("Glasses Display" and "Browser") with `screencapture -l <window id>`, never the rest of the screen, while the owner posted "SOL breaking out, longing here" in the test group from the phone. The script sent three taps through the simulator's input API (drafts, safety check, send); after the 3 s undo a Hyperliquid testnet order filled (LONG 0.85 SOL at $70.181, oid 66105772449, TP $72.269, SL $69.112) and the bot replied in the thread (message 59). The simulator recording is not edited; the owner's two phone recordings had notification banners cut out (draft1) or frozen over (draft2). The evidence scene shows this SOL call's factors.

- **The Hyperliquid testnet order (scene "fill").** Every figure is read back into `data/proof.json` by `scripts/proof.mjs` (read-only, last read 2026-11-28 07:16 UTC) from Hyperliquid's public testnet info API (`userFills`, `frontendOpenOrders`, `clearinghouseState`, `orderStatus` for `0xcd0a2370f2dc12c1802707b7d9ab3fec891e3c02`) and the testnet explorer API (`userDetails`): tx `0x1b5736c5bb1610c81cd0042f2be0c90104004eab56192f9abf1fe2187a19eab2`, block 791,404,745, filled at 06:35:51 UTC on 2026-11-28, order id 66089547578, LONG 0.0358 ETH at $1,672.9, isolated 2x, reduce-only take-profit $1,722 (oid 66089547579) and stop-loss $1,646.7 (oid 66089547580) resting, agent key `0xE34e…996D`. The call was "ETH breaking out, longing now" by @mr_network001 in the owner's "Glint Testing" group at 05:55 UTC; the server mark was $1,671.8 and the safety summary "RISK PASS: 9/9 CHECKS" (from the running backend's `/api/executions`). The open ETH position was left open. The explorer's tx page answered "invalid block height" from its own backend before Hyperliquid's 08:00-08:20 UTC testnet upgrade; it served again afterwards and was recorded at 08:47 UTC (`explorer_tx`: hash, block 791404745, Long ETH 0.0358 at limit 1,675.9, the two reduce-only legs; the page prints local time, 07:35:51 UTC+1).
- **The glasses display.** Every green frame is a real capture of Glint running in the official Even Hub simulator 0.9.5 (`GET /api/screenshot/glasses`, 576 x 288, sampled about 10 times a second by `scripts/glasses.mjs`, ring input through `POST /api/input`), with the backend paired to the owner's Telegram session, on 2026-11-28 07:02-07:03 UTC: the real ETH call card (12/12, `EVIDENCE AGAINST: funding against you, 24h -5.5%`), drafts and the safety gate on the newest live call (`SERVER: RISK PASS: 9/9 CHECKS`, then cancelled), the 3 s undo on a reply draft (`SENDING IN 3..`, then `UNDONE - NOTHING WAS SENT`), and the wallet frame (`ETH LONG 0.0358 ... LIQ [##########] 48.9%`, Trust Wallet on four chains).
- **In-lens composites (looks C and S).** A composite of an official Even G2 render (look C: the folded front view, and from the "why" scene on the three-quarter view with the arms open) or Glint's own line drawing (look S, front view only) and the real display captures above: the frame is masked to each lens opening (traced from the render's alpha channel by `scripts/lensmask.mjs`), placed in the upper-middle of the lens with a slight perspective, a phosphor glow kept inside the lens and a faint reflection. It shows what the wearer reads, not a photograph of the glasses running Glint. The G2 display size (576 x 288 per eye, green) is from Even's docs (hub.evenrealities.com/docs/build/display).
- **The console and landing page.** Recorded from the local build (http://127.0.0.1:5173) in headless Chrome at 1600 x 900, device scale 2, on 2026-11-28 07:27-07:29 UTC, with the paired session injected at runtime (never stored or shown): the landing hero, the Signals view, Receipts (the FILLED order and the earlier reply), Wallet, Ask Glint (a real answer from 0G Compute, `claude-haiku-5.5`: "ETH LONG 0.0358, entry 1672.90 ...") and a price alert set from the typed command box. The Ask question and the price alert were typed in the console, not spoken; the film says "typed" on screen. The footage was recorded before the deployment; the address bars and the closing card show `glint.mrnetwork.tech`, where the same build has run since 2026-11-28.
- **The evidence factors and records.** The ETH call's five factors, its size line (`SIZE $60 = 0.25x | unproven caller`) and the sender record (@mr_network001: 0 of 1 graded calls green, -1.09% over 4 h) are from the backend's `/api/signals` and `/api/track-record`, read 2026-11-28 07:16 UTC. Prices on the factor rows move; the row text is as read then.
- **Telegram on the phone.** The owner's own screen recordings from 2026-11-28, trimmed and muted by `scripts/owner.mjs`: the call and the bot's threaded reply with the fill (opening and "fill" scenes), a price-alert DM from the bot ("voice" scene; everything in the chat list except the bot's row is blurred before the DM opens), and `/leaderboard` and `/record` answered with the graded numbers, 2/6 and 1/3 green ("group" scene; two moments of one recording joined with a short cross-fade). The alerts were set through the live API at the owner's request so the DM could be recorded.
- **What is real vs paper, said once in the film:** orders are Hyperliquid testnet, and Polymarket bets and wallet payments are paper.
- **Why glasses (scene "why").** The folded front render turns through Even's side render into the three-quarter render with the arms open (`Unfold` in `src/ui/Glint.tsx`): three official stills, not a 3D model. The callouts state what Even has published: a 576 x 288 green display per eye, the R1 ring, touch-sensitive temples and four microphones. The display and the temple have pointers; the microphones do not, because their positions are not public.
- **Numbers.** 1,031 passing tests in 24 files (1 opt-in live test skipped) from `npx vitest run` on 2026-11-28 08:42 UTC, as shown on screen (the repository has gained tests since); 9 checks, 3 s undo, $250 / 2x / 25 bps effective limits from `/api/health`.
- **Logos.** Glint's mark redrawn from `landing/index.html`; Even Realities, Telegram, Hyperliquid (with the ™ its kit requires), Polymarket, TON, Trust Wallet (own colours), 0G, Ethereum, Arbitrum, Base, BNB Chain, TVM Ventures and Daos Hub are the files and rules in `landing/logos/SOURCES.md`, one-colour marks drawn white through a mask. Claude/Anthropic, Groq and OpenAI appear as names in type only.
- **Narration, music and sound.** ElevenLabs: narrator Michael Onoja (`lessJP1z7bvQVbfEDaZ9`, `eleven_multilingual_v2`, each line normalised to -16 LUFS), score from ElevenLabs Music, 14 effects from ElevenLabs sound generation.

### Writes made while filming (all 2026-11-28, UTC)

| Time | What | Effect |
| --- | --- | --- |
| 07:02:39-07:03:27 | Simulator: drafts and the safety gate on the SOL call, then double tap (cancel); the 3 s undo on a reply draft, undone after about 1.3 s; menu and wallet | Nothing sent (still 2 executions afterwards) |
| about 07:13, 07:26, 07:28 | Ask Glint "How is my ETH?" (read-only tools) | Three answers, nothing else |
| about 07:13, 07:26, 07:29 | Price alert "ETH above $1,700" set, then cancelled within about 15 s | 0 alerts active afterwards |
| about 09:58 (live server) | Two price alerts (ETH above $1,652, then above $1,655) set through the live API with the owner's pairing, at the owner's request, so the alert DM could be recorded | Both fired at once (the testnet price was already above) and the bot sent the owner one DM each; 0 alerts active afterwards |

No order, close, paper trade or payment link was sent by the film's scripts, and no message was posted in any group; the only Telegram messages were the two alert DMs to the owner in the last row. (The earlier read-only capture passes were repeated twice to get full-resolution frames.)

## Build it

The ElevenLabs key is read at runtime from `/Users/mrnetwork/.config/elevenlabs/.env` (`scripts/env.mjs`) and never stored here. The backend (`npm run dev:server`), the web app (`npm run dev:web`) and the Even Hub simulator must be running for captures.

```
npm install
npm run proof                                   # data/proof.json from Hyperliquid testnet + the backend (read-only)
npm run vo && npm run music && npm run sfx && npm run timing
SIM=http://127.0.0.1:9899 ONLY=g_act,g_undo,g_wallet,g_eth,g_idle npm run glasses   # simulator frames
GLINT_TOKEN_FILE=<token file> ONLY=landing,c_signals,c_receipts,c_wallet,c_ask,c_alert npm run capture
npm run encode
node scripts/lensmask.mjs && VIEW=tq node scripts/lensmask.mjs   # lens masks from the official renders: folded front, open three-quarter (look C)
npm run studio                                  # preview
npm run draft                                   # half-scale check render (look C)
npx remotion render src/index.ts GlintSafe out/draft-C-safe.mp4 --scale 0.5 --crf 24   # C-safe
COMP=Glint SHEET=1 npm run stills -- scenes     # one still per scene + contact sheet
npm run owner -- tg-call-and-fill 3 7           # swap in an owner clip (OWNER_CLIPS.md)
npm run render4k && npm run finish             # 4K master (look C), -14 LUFS / -1 dBTP
npm run poster                                  # YouTube thumbnails: Poster (look C) and PosterSafe (look S), PNG + JPEG
```

Switch looks: the `Glint` composition renders C, `GlintSafe` renders C-safe; for any other look pass a prop, for example `npx remotion render src/index.ts Glint out/x.mp4 --props='{"look":"S"}'`. Switch the narrator: change `voices.narrator` (`name`, `id`) in `script.json` (alternatives are listed there), then `npm run vo && npm run timing`.

The simulator was driven through a same-origin helper page (`scripts/sim-shim.html`) that stores the session token from the URL hash in the simulator's localStorage, then opens the app; the token is never written to disk. `capture.mjs` and `glasses.mjs` refuse to run without `ONLY=`, so no step repeats by accident.
