# Even Hub listing: Glint

Everything needed to put Glint on Even Hub, the Even Realities G2 app store. Researched on 2026-11-28 from the Even Hub CLI 0.2.0 (`npx evenhub --help`, `node_modules/@evenrealities/evenhub-cli/README.md`) and the developer docs:

- Submission and QA rubric: https://hub.evenrealities.com/docs/ship/app-submission
- Packaging and `app.json`: https://hub.evenrealities.com/docs/ship/packaging
- Network whitelist and CORS: https://hub.evenrealities.com/docs/build/networking
- Listing fields and icon rules: https://hub.evenrealities.com/docs/cli/apps
- Icon design rules: https://hub.evenrealities.com/docs/build/design-guidelines
- Exit rule (`shutDownPageContainer(1)`): https://hub.evenrealities.com/docs/build/page-lifecycle
- FAQ (about 10 MB package cap, localStorage, CORS): https://hub.evenrealities.com/docs/reference/faq

Steps marked **OWNER ONLY** need the owner's Even Hub account or a decision only the owner can make. Nothing here has been uploaded.

## 1. Read this first: the app needs a server, and two review blockers remain

**The backend.** The glasses app holds no keys. It calls the Glint backend for every card, draft, safety check, order, answer and transcript. By default it calls `/api` on its own origin, which on a developer machine is the Vite proxy. The Even Hub docs do not say which origin a packaged `.ehpk` is loaded from, but it is not a server running Glint. A build uploaded as-is therefore has no backend.

What that build does was tested: `dist/` was served by a plain static server and opened in the official simulator 0.9.5. The glasses show `GLINT | WAITING FOR SIGNALS`, then "No signals yet. Post a ticker and a direction in a followed chat.", with `OFFLINE` in the footer. The phone page shows "Can't reach the Glint server. Nothing can be sent." with a Try again button. There is no crash and no black screen, but nothing works, and the glasses never say that the server is missing. Capture: `assets/even-hub/reference/packaged-build-no-backend-glasses.png`.

Reviewers install the build as a beta tester and test the core flow on the glasses and ring alone (app-submission rubric, "Locked phone"). An app with no server has no core flow, so expect a rejection.

**To work for a reviewer or a user, a package needs all of these:**

1. **A hosted backend on HTTPS** (section 7), always on, one instance.
2. **The API base baked in at build time:** `VITE_GLINT_API_BASE=https://<backend-host> npm run pack`. Vite reads it during the build only, so changing it later means building and uploading again.
3. **That exact origin in the `network` whitelist** in `app.json`, with the scheme and no path or wildcard, for example `"https://glint-demo.up.railway.app"`. Without it the Even app blocks the request before it leaves the WebView. `npm run pack` runs `maticsh-urls .`, which checks the bundle's URLs against the whitelist.
4. **CORS on the server:** `GLINT_CORS_ORIGINS=*`. The docs do not say what origin the packaged WebView sends, so a wildcard is the only setting known to work. Glint sends no cookies (no `credentials: 'include'`), so `*` is valid. Requests carry a session header, which triggers a preflight; the `cors` middleware answers it. The docs are explicit that the whitelist does not bypass CORS.
5. **Pairing a reviewer can complete.** Orders, replies, voice and Ask need a paired session (`SAFETY VETO | PAIRING_SESSION_ACTIVE` otherwise). With a Telegram bot, only ids in `GLINT_TELEGRAM_OWNER_IDS` can pair, so a reviewer cannot. A review backend should run in **demo mode** (no `TELEGRAM_BOT_TOKEN`) with a fixed `GLINT_DEMO_PAIR_CODE`. The reviewer enters that code on the phone page. This also keeps the owner's Telegram chats and handle out of review.

**Review blocker 1, in code: double tap on the first page.** The rubric says: "Root-page double-tap calls `bridge.shutDownPageContainer(1)`" and "Apps that exit silently or do nothing on double-tap are rejected." Glint does nothing on a double tap in the feed and idle frames. `src/hud/glint_hud.ts` returns early for `GLANCE_READ`, assuming the glasses show their own exit dialog, and no file in `src/` calls `shutDownPageContainer`. The fix is a few lines: in that branch of the double-tap handler, call `bridge.shutDownPageContainer(1)` and add a test. It was not made here because this task did not cover changes to `src/`.

**Review blocker 2, in the listing: a privacy policy.** The Confirm button stays disabled until the listing has developer information, product screenshots, permission information and the icon. The privacy policy must cover every permission, and the backend domains must be documented and traceable to the developer. Section 5 has the text.

**Also check:**

- `supported_languages` is `["en", "it"]`, but the app's text is English only. Release notes are needed "One per `supported_language`". Unless Italian is planned, change it to `["en"]` before packing.
- The `network` permission `desc` in `app.json` is written for developers ("VITE_GLINT_API_BASE, which must then be whitelisted here") and is shown to users. A user-facing version is in section 4.
- First-run rubric: "First launch needing setup shows an on-glasses message that explains what to do. Never a black screen." Today the glasses show only `OFFLINE` in the footer when the server is missing, and the phone shows the explanation. A glasses line such as "Glint server not reachable" would meet the rubric more clearly. This is a suggestion, not a confirmed rejection reason.
- Content rubric: "No ... financial advice". Glint is testnet and paper only, and the listing says it is not financial advice. Keep that wording.

## 2. Store fields

| Field | Limit (CLI 0.2.0, counted in Unicode code points) | Value |
| --- | --- | --- |
| Name | 1 to 20, must not contain "Even", must equal `app.json` `name` | `Glint` (5) |
| Tagline | 1 to 50 | `Is the trade caller any good? Know before you tap.` (50) |
| Description | 1 to 2000 | Section 3, long version (checked under 2000) |
| Changelog for an upload | up to 500, required | Section 9 |
| Icon | 24x24 PNG, see section 6 | `assets/even-hub/glint-icon-24.png` |
| Category | not in the docs or the CLI; set in the portal if it asks | Finance (otherwise Productivity) |
| Support | | https://github.com/mrnetwork0001/Glint/issues |
| Website | | https://github.com/mrnetwork0001/Glint |

The requested tagline, "See whether the person posting a trade call is any good, on your glasses, before you tap.", is 89 characters, and the CLI rejects anything over 50. The tagline above is the closest version that fits. The long sentence is the first line of the description.

## 3. Descriptions

**Short (for any short-description box, 143 characters):**

> See whether the person posting a trade call is any good, on your glasses, before you tap. Testnet and paper trading only. Not financial advice.

**Long (for `--description-file`; copy the text between the lines into a plain file, 1,341 characters):**

---
See whether the person posting a trade call is any good, on your glasses, before you tap.

Glint reads the Telegram chats you follow. When someone posts a call such as "ETH long, breaking resistance", your G2 shows a three-line card: the evidence for or against the call, the message, and the live Hyperliquid testnet price with your position.

The caller's record: every call Glint shows is graded on the market move that followed. An unproven caller never reads as evidence for, and the one-tap size shrinks for weak or unproven callers.

Three drafts per card: a Hyperliquid testnet entry with take-profit and stop-loss (or a 50% close), a Polymarket paper trade, and a Telegram reply. Swipe to pick, tap for the safety check.

The safety check runs on the server: it rebuilds the draft, fetches the price itself and runs 9 fixed checks. Nothing is sent without your tap, and every send has a 3-second undo.

Hold to talk: "long ETH 250", "reply I'm in", "how is my ETH?", "alert me if BTC drops below 90k".

Also on the glasses: your wallet across Hyperliquid testnet, TON and Trust Wallet, price alerts, position alerts, busy mode and a digest of the messages that did not make a card.

Testnet and paper trading only. Not financial advice. Glint needs the Glint server (open source, self-hosted): https://github.com/mrnetwork0001/Glint
---

## 4. Permissions and whitelist

These are the `app.json` permissions, with user-facing wording. Each one is used in code, so neither should be flagged as unused.

| Permission | Why Glint needs it | Suggested `desc` (300 characters at most) |
| --- | --- | --- |
| `network` | Every card, draft, safety check, order, answer and transcript comes from the Glint server. The app links to the Hyperliquid testnet explorer for a receipt. The bundled Telegram Mini App page loads `telegram-web-app.js` from telegram.org. | `Connects to your Glint server, which reads your followed Telegram chats and Hyperliquid testnet and Polymarket prices and sends only the orders and replies you confirm. Opens Hyperliquid testnet explorer links.` |
| `g2-microphone` | Hold to talk: up to 10 seconds of audio for a 3-word command or a question. | `Records a short voice command while you hold the touchpad. The audio goes to your Glint server for speech to text and is not stored.` (current text is also fine) |

The phone microphone (`phone-microphone`) is not requested and not used.

**Whitelist entries.** These are full origins with no wildcards (networking doc):

- `https://app.hyperliquid-testnet.xyz`: receipt links to the explorer (already present)
- `https://telegram.org`: `telegram-web-app.js` for the Mini App page in the same bundle (already present)
- `https://<backend-host>`: **add this when hosting.** It must be exactly the origin passed in `VITE_GLINT_API_BASE`.

The glasses app calls no other host. Hyperliquid, Polymarket, Telegram, the speech and language model providers, toncenter and the EVM RPCs are all called by the server, not by the WebView.

## 5. Privacy policy (for the listing)

The portal needs a privacy policy that covers every permission. The text below covers both permissions and names every place data goes. It is based on the README's [content policy](https://github.com/mrnetwork0001/Glint#content-policy-other-peoples-messages-your-data-and-the-ai). Once this file is on GitHub, its URL is https://github.com/mrnetwork0001/Glint/blob/main/docs/EVEN_HUB_LISTING.md#5-privacy-policy-for-the-listing.

> **Glint privacy policy.** Glint is developed by Ifeanyichukwu Onwo (mrnetwork, https://github.com/mrnetwork0001). The glasses app stores only a pairing session token and which alerts you have seen, in the app's local storage on your phone. It sends requests only to the Glint server it was built for, at `<backend-host>`, which the developer operates. It also opens Hyperliquid testnet explorer links.
>
> **Microphone (`g2-microphone`).** Audio is recorded only while you hold the touchpad, for at most 10 seconds. It is sent to the Glint server, which forwards it to Groq (or OpenAI) for speech to text. The audio is not stored.
>
> **Network.** The Glint server reads the Telegram chats you choose to follow, through a Telegram bot. It keeps up to 60 recent cards and the last 40 messages per followed chat, with sender, text and time. It also keeps a record of graded calls (sender label and Telegram user id, coin, direction and prices, not the message text), your risk settings and your price alerts. All of this is in files on the server and nowhere else. Receipts, the digest and the pairing session are kept in memory only. When you ask a question or ask for a summary, the question, the card on screen and up to 40 recent messages of that chat are sent to the configured language model provider (Anthropic, the 0G Compute router or Groq). Market and chain reads send only a coin, a market query or a public address to Hyperliquid, Polymarket, toncenter and public EVM RPC endpoints. Telegram receives a reply only after you confirm it on the glasses. Nothing is sold or shared for advertising. Uninstalling the app clears its local storage, and the server's data is removed by deleting its data files. Contact: https://github.com/mrnetwork0001/Glint/issues.

For a review backend in demo mode, no Telegram chats are read, and the four `[DEMO]` cards are not stored.

## 6. Icon and screenshots

**Icon** (`assets/even-hub/`):

- `glint-icon-24.png`: the upload file. It is 24x24, and every pixel is either fully transparent or opaque `#F4F4F4`, in raster-aligned 2x2 blocks. A check written from the CLI's own validator found 0 errors (106 bytes). The design is the Glint wordmark on a 12x12 grid: a display frame with one lit block, right of centre.
- `glint-icon-96-preview.png`, `glint-icon-192-preview.png`: nearest-neighbour previews on a dark background, for viewing only. Do not upload them.

The rubric also asks that "Both foreground and background are supplied (neither null nor empty)". No doc says what format the background takes. If the portal's icon editor asks for a background, use solid black or the editor's default (monochrome only; colour is rejected).

**Screenshots** (`assets/even-hub/screenshots/`, 576x288 PNG). These are taken with the official simulator 0.9.5's glasses capture (`GET /api/screenshot/glasses`) against the local server, using only `[DEMO]` cards. No Telegram handle of the owner appears:

1. `01-signal-card-evidence.png`: `[DEMO] @MacroDesk`, ETH, `EVIDENCE AGAINST: funding against you, 24h -5.5%`
2. `02-drafts.png`: the three drafts and the record-based size (`SIZE $60 = 0.25x | unproven caller`)
3. `03-safety-check.png`: the safety check stopping an unpaired draft (`SAFETY VETO | PAIRING_SESSION_ACTIVE`)
4. `04-wallet.png`: the wallet: Hyperliquid testnet account, position with its liquidation distance, TON not set, Trust Wallet balances

Things to know about them:

- **No Ask answer screenshot.** `POST /api/ask` needs a paired session. The local server runs with the Telegram bot, so pairing needs the owner's `/pair` code. To add one: pair the simulator (or run a demo-mode backend with `GLINT_DEMO_PAIR_CODE`), hold to talk or type "how is my ETH?" in the console, then `curl -s http://127.0.0.1:9898/api/screenshot/glasses -o 05-answer.png`.
- The wallet frame shows the owner's real testnet balance ($998.84) and real Trust Wallet balances (about $7). It shows no address. Retake it on a demo backend if you would rather not show them.
- A safety check that passes (`SAFETY CHECK PASSED`, tap to send) also needs pairing. The veto is honest and shows the gate working.
- The docs do not give a screenshot count, size or format. They say only "Screenshots match what the app actually renders on device" and to use the simulator's screenshot function. These files are the simulator's native size.

## 7. Hosting the backend (needed for review)

Requirements: one always-on Node 22+ process (`tsx server/index.ts`). It must not sleep, because the Telegram long poll, the guardian and the SSE stream run inside it and sessions are in memory. It needs HTTPS and, with a bot, a small persistent disk for `data/`. Run only one instance, because only one process may long-poll a bot token. Free tiers that sleep, such as Render's free web service, are a poor fit.

| Host | Fit | Rough cost (check the pricing page) |
| --- | --- | --- |
| **Railway** | Builds from the GitHub repo with no Dockerfile, has volumes, never sleeps, gives HTTPS on `*.up.railway.app` | Hobby plan, about $5 a month including usage |
| Render | Background or web service with HTTPS. Paid instance needed to avoid sleep; a disk is extra | Starter about $7 a month, plus about $0.25/GB for a disk |
| Fly.io | `fly launch`, a volume and HTTPS on `*.fly.dev`; needs a Dockerfile or buildpack and a card | About $2 to 5 a month for a 256 to 512 MB machine |

Steps on Railway (**OWNER ONLY**: signing up and secrets):

1. New project, then Deploy from GitHub repo `mrnetwork0001/Glint`.
2. Start command: `npx tsx server/index.ts`. Build command: `npm ci`. The dev dependencies include `tsx`, so do not prune them.
3. Variables for a **review backend in demo mode**:
   - `GLINT_HOST=0.0.0.0` (Railway sets `PORT`, which Glint reads)
   - `GLINT_CORS_ORIGINS=*`
   - `GLINT_DEMO_SEED=1`
   - `GLINT_DEMO_PAIR_CODE=<a code you give reviewers>`
   - Leave `TELEGRAM_BOT_TOKEN` unset. This turns on demo mode: the four `[DEMO]` cards and no access to your chats.
   - Optional: `GROQ_API_KEY` (voice and the assistant), `ANTHROPIC_API_KEY` or `ZEROG_API_KEY` (Ask), `HL_TESTNET_AGENT_PRIVATE_KEY` with `HL_TESTNET_ACCOUNT_ADDRESS` (real testnet orders, capped at $500 notional). Use a separate testnet API wallet for review: anyone with the pair code could place testnet orders.
4. For a **personal backend** with your bot, also set `TELEGRAM_BOT_TOKEN` and `GLINT_TELEGRAM_OWNER_IDS`, attach a volume mounted at `/app/data`, and stop the local server first. Two processes cannot long-poll one bot.
5. Settings, then Networking, then Generate Domain, which gives `https://<name>.up.railway.app`. Check `https://<name>.up.railway.app/api/health`.
6. Locally: add `"https://<name>.up.railway.app"` to the `network` whitelist in `app.json`, then build with the base URL: `VITE_GLINT_API_BASE=https://<name>.up.railway.app npm run pack`. The scan must still end with `urls: Glint is clean`.

Notes: the server trusts `X-Forwarded-For` only from loopback (`trust proxy: loopback`), so behind a host's proxy the pairing rate limit is shared by all clients. That is fine for review. The Telegram Mini App (`/miniapp/`) needs the web app itself on HTTPS as well; reviewers do not need it.

## 8. What reviewers need

Put this in the review notes or the description if the portal has no notes field. Questions about review go to shawn.deng@evenrealities.com.

> Glint is a testnet and paper-trading HUD; nothing touches real funds. This build talks to a demo server at https://<backend-host> that shows four sample cards marked [DEMO] and reads no real chats. To try every step: open Glint, then on the phone page enter the pairing code `<GLINT_DEMO_PAIR_CODE>` (Pair this device). On the glasses: swipe for the next card, tap for three drafts, swipe to pick, tap for the safety check, tap again to send (3-second undo; double tap cancels). Menu, then Wallet, shows the testnet account. Hold to talk: "how is my ETH?". Unpaired, the safety check shows SAFETY VETO | PAIRING_SESSION_ACTIVE by design.

Without a hosted backend, reviewers see only the waiting frame and the "Can't reach the Glint server" phone page (section 1).

## 9. Changelog line

For `evenhub upload -m` and the release notes (1 to 3 lines; one per supported language):

> First release: Telegram trade calls on G2 with the caller's graded record, three drafts, a server-side safety check with 3-second undo, voice commands, wallet and price alerts. Hyperliquid testnet and Polymarket paper only.

## 10. Commands in order

Run them from `/Users/mrnetwork/Glint`. Use `npx evenhub` (the CLI is a dev dependency), or install it globally.

| # | Command | What it does | Who |
| --- | --- | --- | --- |
| 0 | Fix the double tap (section 1), host the backend, add its origin to the whitelist (section 7) | Clears both review blockers | Code fix: anyone; hosting: **OWNER ONLY** |
| 1 | `VITE_GLINT_API_BASE=https://<backend-host> npm run verify` | Typecheck, build with the server URL, 1,031 tests, pack `glint.ehpk`, URL scan | anyone |
| 2 | `npx evenhub pack app.json dist -o glint.ehpk -c` | Validates the pack and checks that `io.mrnetwork.glint` is still free | anyone |
| 3 | `npx evenhub login` | Interactive password prompt. Saves credentials to `~/.config/evenhub/credentials.yaml` | **OWNER ONLY** |
| 4 | `npx evenhub self-check` | Shows the signed-in account, its role and namespace | **OWNER ONLY** |
| 5 | `npx evenhub create glint.ehpk --name "Glint" --tagline "Is the trade caller any good? Know before you tap." --description-file store-description.txt --icon assets/even-hub/glint-icon-24.png` | Creates the app and its first build (private Draft). `store-description.txt` is the long description from section 3. The icon is checked locally first; exit 6 means it was rejected. | **OWNER ONLY** |
| 6 | `npx evenhub promote 1.0.0 --to beta` | Optional. Puts the build on the beta channel for invited testers (`npx evenhub testers add a@example.com`). | **OWNER ONLY** |
| 7 | Portal (https://evenhub.evenrealities.com): complete the listing (developer information, screenshots from `assets/even-hub/screenshots/`, permission information, privacy policy from section 5, category), then click the build's tag, then Public, then **Submit this build for review?**, then Confirm | Starts review. Public publishing is in the portal only: the CLI refuses it. The tag locks while In Review. | **OWNER ONLY** |
| 8 | Wait for the email from noreply@evenrealities.com ("You have an update on your Even Hub App Submission"), then read the result and notes in the portal | The email does not say approved or rejected | **OWNER ONLY** |
| 9 | Later versions: bump `version` in `app.json`, then `npm run pack`, then `npx evenhub upload glint.ehpk -m "<changelog>"` | Uploading the same version again exits 4. After a rejection, submit a higher version. | **OWNER ONLY** |

`npx evenhub update --icon ... / --tagline ...` edits the listing only before any build is approved or in review. After that, listing edits go through the portal (exit 7, code 1022). Published versions cannot be rolled back: fix forward.
