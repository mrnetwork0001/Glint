# Owner clips: what to record on your phone

The film shows Telegram on a phone in three places. Until you record them, those phones show a
yellow placeholder card ("Owner clip: <name>, <n> s"), so the film still renders end to end.
Each clip is one file drop plus one command.

## Phone settings (all clips)

- **Portrait**, Telegram in **dark mode** (Settings > Appearance > Night Mode, or follow the system).
- **Do Not Disturb** on (Control Center > Focus), so no other notifications slide in.
- **Clean status bar**: charge the phone above 50% or turn Low Power Mode off (no yellow battery),
  Wi-Fi on, no screen-recording call banner. Close other apps.
- Text size: default. Do not zoom.
- Record with **iPhone Screen Recording** from Control Center (the round record button). Long-press
  it first and make sure **Microphone is Off**. The 3 s countdown is trimmed out later.
- Keep your thumb movements slow; hold still for a second before and after each action.
- Stop the recording from the red status pill, then AirDrop the file to this Mac.

## 1. `tg-call-and-fill` (about 7 s): the call and the bot's threaded fill

Used in the cold open (the call landing) and in the "real order" scene (the reply with the fill).

1. Open Telegram, the **Glint Testing** group.
2. Scroll so the message **"ETH breaking out, longing now"** (from @mr_network001, this morning)
   is near the top of the screen. Start recording here.
3. Hold 1.5 s on the message.
4. Slowly scroll down until the bot's reply under it is fully visible: **"Glint: going LONG $60
   ETH-PERP on Hyperliquid testnet (2x, TP +3% / SL -1.5%) / Filled 0.0358 ETH @ $1672.9 | oid
   66089547578 / TP $1722 / SL $1646.7 / <explorer link>"**. (If Telegram shows it as a reply, tap
   nothing: the quoted call above the reply is exactly what we want.)
5. Hold 3 s on the reply with the fill. Stop.

Do not type anything in the group for this clip.

## 2. `tg-leaderboard` (about 7 s): /leaderboard and /record

Record after about **11:30 your time** today, once enough calls are graded for the ranked list.

1. Open the **Glint Testing** group. Start recording.
2. Type **/leaderboard** and send. Wait for the bot's answer ("Caller records, last 30 days ...").
   Hold 2 s on it.
3. Type **/record** and send. Wait for the answer. Hold 2 s. Stop.

These two commands are your own messages in your own group; the bot only answers them.

## 3. `tg-alert-dm` (about 7 s): a price alert arriving as a DM from the bot

Used in the "voice" scene, after the alert is set in the console.

1. Open Telegram on the chat list, with the bot's row visible. Start recording.
2. Set a price alert that will fire (in the console, or ask for one to be fired). Wait for the bot's row to show the alert text.
3. Tap the bot's row to open the DM. Hold 3 s on the alert message. Stop.

The chat list shows other people's chats, so the edit blurs everything except the bot's row until the DM opens. If you would rather not show the list at all, start recording inside the bot's DM.

## Swap a clip in (one file drop, one command)

Put the file here, named exactly:

```
/Users/mrnetwork/Glint/video/public/footage/owner/tg-call-and-fill.mov
/Users/mrnetwork/Glint/video/public/footage/owner/tg-leaderboard.mov
/Users/mrnetwork/Glint/video/public/footage/owner/tg-alert-dm.mov
```

Then run (start second and duration trim the clip; the 3 s countdown and the stop tap go away):

```
cd /Users/mrnetwork/Glint/video
npm run owner -- tg-call-and-fill 3 7
npm run owner -- tg-leaderboard 3 7
npm run owner -- tg-alert-dm 3 4
```

The command mutes the clip (`-an`), trims it, encodes it to 30 fps H.264 and registers it in
`src/footage.json` as `owner_<name>`; the phone frames switch from the placeholder to your clip
automatically. Re-render the draft with `npm run draft` to check.
