import React from "react";
import { AbsoluteFill, Sequence, interpolate } from "remotion";
import { C, mono, sans, serif } from "../theme";
import { clamp, expo, pop, soft } from "../ui/motion";
import { Words } from "../ui/Words";
import { Count } from "../ui/Count";
import { Browser, clip, markOf, syncTo } from "../ui/Footage";
import { Beam, Eyebrow, G2, Grid, Logo, Phone, Tag, Wordmark, ease, easeSoft } from "../ui/Glint";
import { Cell, Fill, Head, In, P, hm, short, usd, useCue } from "./common";
import { artOf, hw } from "../style";
import { LensWindow } from "../ui/Glint";

const DARK = "#0c0b09";
const STANCE: Record<string, [string, string]> = { FOR: ["For", "#2f7a4f"], AGAINST: ["Against", "#b8401f"], NEUTRAL: ["Neutral", "rgba(12,11,9,0.5)"], NA: ["No data", "rgba(12,11,9,0.5)"] };
const FACTOR: Record<string, string> = { CALLER: "Caller's record", FUNDING: "Funding", ODDS: "Polymarket odds", MOMENTUM: "24h move", POSITION: "Your position" };

/** The evidence: five factors (real, from the backend), graded calls, and the no-advice line. */
export const Record: React.FC = () => {
  const { f, rel } = useCue("record");
  const cues = [rel("record,"), rel("funding,"), rel("Polymarket"), rel("move."), rel("move.") + 8];
  const tGraded = rel("graded");
  const tEarns = rel("earns");
  const tDesc = rel("describes");
  const tNever = rel("never");
  const rec = P.live.record;
  const ink = DARK;
  return (
    <Fill bg={C.bone} color={ink}>
      <Grid color="rgba(12,11,9,0.06)" opacity={1} />
      <div style={{ position: "absolute", left: 120, top: 96 }}><In at={0}><Eyebrow color="rgba(12,11,9,0.6)">The evidence line · fixed rules, no model</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 120, top: 160, width: 900 }}>
        {P.live.factors.map((x, i) => {
          const p = ease(f, cues[i] - 6, 16);
          const [st, col] = STANCE[x.stance] ?? [x.stance, ink];
          return (
            <div key={x.id} style={{ display: "flex", alignItems: "center", height: 84, borderTop: "1px solid rgba(12,11,9,0.16)", opacity: p, transform: `translateX(${(1 - p) * -24}px)` }}>
              <div style={{ width: 340, fontSize: 34, fontWeight: 400, letterSpacing: "-0.02em" }}>{FACTOR[x.id]}</div>
              <div style={{ width: 170 }}><Tag color={col} size={15}>{st}</Tag></div>
              <div style={{ fontFamily: mono, fontSize: 21, color: "rgba(12,11,9,0.62)" }}>{x.short}</div>
            </div>
          );
        })}
        <div style={{ borderTop: "1px solid rgba(12,11,9,0.16)" }} />
        <div style={{ marginTop: 20, fontFamily: mono, fontSize: 18, color: "rgba(12,11,9,0.55)", opacity: ease(f, cues[4]) }}>The live SOL call's factors, as the backend read them on {P.live.readAtISO.slice(0, 10)}</div>
      </div>
      <div style={{ position: "absolute", left: 1120, top: 160, width: 680 }}>
        <In at={tGraded - 6}>
          <div style={{ fontFamily: mono, fontSize: 16, letterSpacing: "0.12em", textTransform: "uppercase", color: "rgba(12,11,9,0.55)" }}>Every call · graded at +4 h</div>
          <svg width={680} height={120} style={{ marginTop: 18 }}>
            <line x1={10} y1={60} x2={660} y2={60} stroke="rgba(12,11,9,0.3)" strokeWidth={1.5} strokeDasharray={700} strokeDashoffset={700 * (1 - ease(f, tGraded, 30))} />
            <circle cx={10} cy={60} r={8} fill={C.accent} />
            <circle cx={660} cy={60} r={8} fill={ink} opacity={ease(f, tGraded + 24)} />
            <text x={10} y={30} fontFamily={mono} fontSize={18} fill={ink}>call</text>
            <text x={660} y={30} fontFamily={mono} fontSize={18} fill={ink} textAnchor="end">+4 h · Hyperliquid candle close</text>
            <text x={10} y={100} fontFamily={mono} fontSize={16} fill="rgba(12,11,9,0.55)">keyed by Telegram user id</text>
            <text x={660} y={100} fontFamily={mono} fontSize={16} fill="rgba(12,11,9,0.55)" textAnchor="end">green or red</text>
          </svg>
        </In>
        {rec ? (
          <Cell at={tEarns - 4} left={0} top={190} width={680} light>
            <div style={{ fontFamily: mono, fontSize: 16, letterSpacing: "0.1em", color: "rgba(12,11,9,0.55)", textTransform: "uppercase" }}>A real record · /api/track-record</div>
            <div style={{ marginTop: 10, fontSize: 32, letterSpacing: "-0.02em" }}>{rec.sender}: {rec.green} of {rec.total} graded {rec.total === 1 ? "call" : "calls"} green</div>
            <div style={{ marginTop: 8, fontFamily: mono, fontSize: 18, color: "rgba(12,11,9,0.6)" }}>{rec.avgMovePct != null ? `${rec.avgMovePct}% over 4 h · ` : ""}{rec.winRatePct}% · weak caller · {P.live.sizing.multiplier}× size (${P.live.sizing.notionalUsd})</div>
          </Cell>
        ) : null}
      </div>
      <div style={{ position: "absolute", left: 120, right: 120, top: 760 }}>
        <Head size={68} style={{ color: ink }}>
          <Words text="Glint describes the evidence." at={tDesc - 6} every={3} />
          <br />
          <Words text="It never tells you what to trade." at={tNever - 8} every={3} accent={{ never: C.accent }} />
        </Head>
      </div>
    </Fill>
  );
};

/** One tap: drafts, the 9-check gate, the 3 s undo, cancelled. Real simulator frames. */
export const Act: React.FC = () => {
  const { f, rel, look } = useCue("act");
  const tTap = rel("tap");
  const tSafety = rel("safety");
  const tNine = rel("nine");
  const tThen = rel("Then");
  const tDouble = rel("Double");
  const actStart = syncTo("g_act", "g_act.tap", tTap + 4);
  const undoAt = tThen - 50; // the undo clip begins so its send lands on "three" and its undo on "Double"
  const undoStart = syncTo("g_undo", "g_undo.send", tThen + 8 - undoAt);
  const swap = interpolate(f, [undoAt + 40, undoAt + 52], [0, 1], clamp);
  const W = 1060, X = 120, Y = 250;
  const chips: [string, string, number][] = [["Tap", "three drafts", tTap], ["Tap", "safety check", tSafety], ["Tap", "3 s to undo", tThen], ["2× Tap", "undone, nothing sent", tDouble]];
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.45} />
      <div style={{ position: "absolute", left: X, top: 120 }}><In at={0}><Eyebrow>Ring or temple · one tap at a time</Eyebrow></In></div>
      {hw(look) ? (
        <>
          <div style={{ opacity: 1 - swap }}><LensWindow name="g_act" x={X} y={Y - 30} w={W} h={620} startFrom={actStart} art={artOf(look)} p={easeSoft(f, 0, 16)} drift={f * 1.2} /></div>
          <Sequence from={undoAt} layout="none"><div style={{ opacity: swap }}><LensWindow name="g_undo" x={X} y={Y - 30} w={W} h={620} startFrom={syncTo("g_undo", "g_undo.send", tThen + 8 - undoAt)} art={artOf(look)} drift={(f - undoAt) * 1.2} /></div></Sequence>
        </>
      ) : (
        <>
          <div style={{ opacity: 1 - swap }}><G2 name="g_act" x={X} y={Y} w={W} startFrom={actStart} p={easeSoft(f, 0, 16)} /></div>
          <Sequence from={undoAt} layout="none"><div style={{ opacity: swap }}><G2 name="g_undo" x={X} y={Y} w={W} startFrom={syncTo("g_undo", "g_undo.send", tThen + 8 - undoAt)} /></div></Sequence>
        </>
      )}
      <div style={{ position: "absolute", left: 1290, top: 250, width: 520 }}>
        {chips.map(([g, what, at], i) => {
          const p = ease(f, at - 4, 14);
          const live = f >= at - 4 && (i === chips.length - 1 || f < chips[i + 1][2] - 4);
          return (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 18, height: 70, borderTop: `1px solid ${C.line}`, opacity: 0.25 + 0.75 * p }}>
              <span style={{ width: 120, fontFamily: mono, fontSize: 20, letterSpacing: "0.08em", color: live ? C.accent : C.muted }}>{g.toUpperCase()}</span>
              <span style={{ fontSize: 30, fontWeight: 300, letterSpacing: "-0.02em", color: live ? C.ink : C.body }}>{what}</span>
            </div>
          );
        })}
        <div style={{ borderTop: `1px solid ${C.line}` }} />
        <div style={{ marginTop: 34, fontFamily: mono, fontSize: 15, letterSpacing: "0.12em", color: C.muted, textTransform: "uppercase", opacity: ease(f, tNine - 6) }}>Server checks, every action</div>
        <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: 18, rowGap: 6 }}>
          {P.glint.checks.map((c, i) => {
            const p = ease(f, tNine + i * 3, 10);
            return <div key={c.id} style={{ fontFamily: mono, fontSize: 14, color: C.body, opacity: p, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}><span style={{ color: C.positive }}>✓ </span>{c.id.toLowerCase().replace(/_/g, " ")}</div>;
          })}
        </div>
      </div>
      <div style={{ position: "absolute", left: X, top: hw(look) ? Y + 610 : Y + W / 2 + 26, fontFamily: mono, fontSize: 15, color: C.muted, letterSpacing: "0.06em", opacity: easeSoft(f, 10) }}>
        Drafts and gate on a live call from the test group. Undo on a reply draft: nothing was sent.
      </div>
    </Fill>
  );
};

/** The real Hyperliquid testnet order, read back from the chain's public API. */
export const FillScene: React.FC = () => {
  const { f, rel, look, dur } = useCue("fill");
  const tPlaced = rel("placed");
  const tFilled = rel("Filled");
  const tTake = rel("take-profit");
  const tBot = rel("bot");
  const o = P.order;
  const brand = look === "B";
  const bg = brand ? C.accent : C.bg;
  const ink = brand ? "#140a04" : C.ink;
  const sub = brand ? "rgba(20,10,4,0.66)" : C.muted;
  const recStart = syncTo("c_receipts", "c_receipts.hover", 30);
  return (
    <Fill bg={bg} color={ink}>
      {!brand ? <Grid opacity={0.45} /> : null}
      <div style={{ position: "absolute", left: 120, top: 110, display: "flex", alignItems: "center", gap: 16 }}>
        <In at={0}><div style={{ display: "flex", alignItems: "center", gap: 14 }}><Logo id="hyperliquid" h={30} color={ink} /><span style={{ fontFamily: mono, fontSize: 18, letterSpacing: "0.12em", textTransform: "uppercase", color: sub }}>Hyperliquid™ testnet · {o.fillTimeISO.slice(0, 10)} · {o.fillTimeISO.slice(11, 19)} UTC</span></div></In>
      </div>
      <div style={{ position: "absolute", left: 120, top: 190, width: 900 }}>
        <In at={tPlaced - 6}><div style={{ fontSize: 34, fontWeight: 300, letterSpacing: "-0.02em", color: sub }}>“{P.glint.call.text}” · one tap · draft 1</div></In>
        <div style={{ marginTop: 26, fontFamily: mono, fontSize: 18, letterSpacing: "0.14em", color: sub, opacity: ease(f, tFilled - 6) }}>FILLED · {o.side} {o.filledSz} {o.coin} · {o.leverage.value}× {o.leverage.type}</div>
        <div style={{ fontFamily: sans, fontWeight: 300, fontSize: 168, letterSpacing: "-0.06em", lineHeight: 1, marginTop: 6, opacity: ease(f, tFilled - 6) }}>
          <Count to={o.avgPx} at={tFilled - 4} dur={30} decimals={1} prefix="$" />
        </div>
        <div style={{ marginTop: 30 }}>
          {[["Take-profit", usd(o.takeProfit.triggerPx, 0), "reduce-only · resting", o.takeProfit.oid], ["Stop-loss", usd(o.stopLoss.triggerPx, 1), "reduce-only · resting", o.stopLoss.oid]].map(([k, v, s, id], i) => (
            <div key={String(k)} style={{ display: "flex", alignItems: "baseline", gap: 24, height: 64, borderTop: `1px solid ${brand ? "rgba(20,10,4,0.2)" : C.line}`, opacity: ease(f, tTake - 4 + i * 8) }}>
              <span style={{ width: 230, fontSize: 30, letterSpacing: "-0.02em" }}>{k}</span>
              <span style={{ width: 200, fontFamily: mono, fontSize: 30 }}>{v}</span>
              <span style={{ fontFamily: mono, fontSize: 17, color: sub }}>{s} · oid {id}</span>
            </div>
          ))}
          <div style={{ borderTop: `1px solid ${brand ? "rgba(20,10,4,0.2)" : C.line}` }} />
        </div>
        <div style={{ marginTop: 22, fontFamily: mono, fontSize: 17, lineHeight: 1.7, color: sub, opacity: ease(f, tTake + 20) }}>
          order {o.oid} · block {o.block.toLocaleString("en-US")}<br />tx {short(o.tx, 12, 10)}<br />agent key {short(o.agent, 6, 4)} · cannot withdraw
        </div>
      </div>
      <Browser name="explorer_tx" url={`app.hyperliquid-testnet.xyz/explorer/tx/${o.tx.slice(0, 10)}…`} width={760} left={1060} top={200} enter={tFilled + 14} exit={tBot - 16}
        cams={[{ f: 0, rect: { x: 110, y: 60, w: 1100, h: 520 }, z: 1.35 }, { f: 200, rect: { x: 110, y: 140, w: 900, h: 300 }, z: 1.6 }]} light={brand} />
      <Browser name="c_receipts" url="glint.mrnetwork.tech/app#/receipts" width={760} left={1060} top={200} startFrom={recStart} enter={6} exit={tFilled + 8}
        cams={[{ f: 0, rect: { x: 300, y: 250, w: 700, h: 120 }, z: 2.0 }, { f: 150, rect: { x: 300, y: 260, w: 700, h: 100 }, z: 2.2 }]} light={brand} />
      {/* the end of the owner's clip: the bot's threaded reply with the fill */}
      <Phone clipName="tg-call-and-fill" x={1260} y={110} h={860} p={easeSoft(f, tBot - 10, 20)} light={brand} hold={tBot - 10} startFrom={Math.max(0, (clip("owner_tg-call-and-fill")?.durationFrames ?? 0) - (dur - tBot + 10))} />
    </Fill>
  );
};

/** Ask Glint (0G Compute, read-only tools) and a price alert, typed in the console's command box. */
export const Voice: React.FC = () => {
  const { f, rel, dur } = useCue("voice");
  const tModel = rel("model");
  const tOne = rel("One");
  const askStart = syncTo("c_ask", "c_ask.answer", tModel + 6);
  const alertStart = syncTo("c_alert", "c_alert.set", tOne + 26);
  const DISP = { x: 1087, y: 123, w: 484, h: 242 }; // the console's copy of the display (recorded rect)
  const swap = interpolate(f, [tOne - 10, tOne + 2], [0, 1], clamp);
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.45} />
      <div style={{ position: "absolute", left: 120, top: 110 }}><In at={0}><Eyebrow>Ask Glint · {P.health.assistant.provider === "ZEROG" ? "0G Compute" : P.health.assistant.provider} · {P.health.assistant.model}</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 120, top: 190, width: 560 }}>
        <Head size={80}><Words text="Ask in plain words." at={2} every={4} accent={{ "words.": C.accent }} /></Head>
        <div style={{ marginTop: 40, display: "flex", flexDirection: "column", gap: 16 }}>
          <In at={6}><Tag color={C.ink} size={20}>“How is my ETH?”</Tag></In>
          <In at={tModel}><div style={{ fontSize: 28, fontWeight: 300, color: C.body, lineHeight: 1.35 }}>3 lines from read-only tools.<br />No tool can trade.</div></In>
          <In at={tOne - 4}><Tag color={C.ink} size={20}>“tell me when ETH hits 1700”</Tag></In>
          <In at={tOne + 8}><div style={{ fontSize: 28, fontWeight: 300, color: C.body }}>Set, then watched every 10 s.</div></In>
        </div>
        <div style={{ marginTop: 34, fontFamily: mono, fontSize: 14, color: C.muted, lineHeight: 1.6, opacity: ease(f, 20) }}>Typed in the console's command box; the same HUD code as the glasses.{" "}<span style={{ opacity: ease(f, tOne + 20) }}>When an alert hits, the bot sends a Telegram DM (the phone shows two earlier ones).</span></div>
      </div>
      <div style={{ opacity: 1 - swap }}>
        <Browser name="c_ask" url="glint.mrnetwork.tech/app#/ask" width={1100} left={720} top={200} startFrom={askStart} cams={[{ f: 0, rect: DISP, z: 2.8 }]} />
      </div>
      <div style={{ opacity: swap }}>
        <Browser name="c_alert" url="glint.mrnetwork.tech/app#/price-alerts" width={1100} left={720} top={200} startFrom={alertStart} cams={[{ f: 0, rect: DISP, z: 2.8 }]} />
      </div>
      {/* The alert as it reached the owner: a Telegram DM from the bot (owner clip, live backend). */}
      <Phone clipName="tg-alert-dm" x={1500} y={300} h={700} rot={3} p={easeSoft(f, tOne + 20, 16)} startFrom={0} hold={tOne + 20} />
    </Fill>
  );
};

/** The wallet frame on the glasses: testnet position with its liquidation meter, Trust Wallet on four chains. */
export const Wallet: React.FC = () => {
  const { f, rel, look } = useCue("wallet");
  const tLiq = rel("liquidation");
  const tTrust = rel("Trust");
  // Open the menu off-screen; the wallet frame (loaded) holds until the scene ends, before the clip's "back" tap.
  const start = markOf("g_wallet", "g_wallet.open") + 45;
  const stop = markOf("g_wallet", "g_wallet.open") + 165;
  const W = 1060, X = 120, Y = 260, k = W / 576;
  const chains = P.wallet.trust.chains;
  const ids = ["ethereum", "arbitrum", "base", "bnb"];
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.45} />
      <div style={{ position: "absolute", left: X, top: 120 }}><In at={0}><Eyebrow>Menu · 2 Wallet</Eyebrow></In></div>
      {hw(look) ? <LensWindow name="g_wallet" x={X} y={Y - 30} w={W} h={620} startFrom={start} stopAt={stop} art={artOf(look)} p={easeSoft(f, 0, 16)} drift={f * 1.2} /> : <G2 name="g_wallet" x={X} y={Y} w={W} startFrom={start} stopAt={stop} p={easeSoft(f, 0, 16)} />}
      {!hw(look) ? (
        <>
          <div style={{ position: "absolute", left: X + 6, top: Y + 48 * k, width: 560 * k, height: 24 * k, border: `2px solid ${C.accent}`, borderRadius: 2, opacity: ease(f, tLiq - 4) * interpolate(f, [tTrust - 4, tTrust + 6], [1, 0.25], clamp) }} />
          <div style={{ position: "absolute", left: X + 6, top: Y + 102 * k, width: 400 * k, height: 50 * k, border: `2px solid ${C.accent}`, borderRadius: 2, opacity: ease(f, tTrust - 4) }} />
        </>
      ) : null}
      <div style={{ position: "absolute", left: 1290, top: 260, width: 520 }}>
        <In at={tLiq - 6}>
          <div style={{ fontFamily: mono, fontSize: 15, letterSpacing: "0.12em", color: C.muted, textTransform: "uppercase" }}>Liquidation meter</div>
          <div style={{ marginTop: 10, fontFamily: mono, fontSize: 26, color: C.ink }}>liq {usd(P.position.liquidationPx, 0)} · entry {usd(P.position.entryPx, 1)}</div>
        </In>
        <In at={tTrust - 6} style={{ marginTop: 60 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}><Logo id="trust" h={40} /><span style={{ fontSize: 30, letterSpacing: "-0.02em" }}>Trust Wallet · public address only</span></div>
          <div style={{ marginTop: 22 }}>
            {chains.map((c, i) => (
              <div key={c.chain} style={{ display: "flex", alignItems: "center", gap: 16, height: 52, borderTop: `1px solid ${C.line}`, opacity: ease(f, tTrust + 4 + i * 4) }}>
                <Logo id={ids[i]} h={24} />
                <span style={{ width: 170, fontSize: 24 }}>{c.chain}</span>
                <span style={{ fontFamily: mono, fontSize: 16, color: C.muted }}>block {c.blockNumber.toLocaleString("en-US")}</span>
                <span style={{ marginLeft: "auto" }}><Tag color={C.positive} size={12}>{c.status}</Tag></span>
              </div>
            ))}
          </div>
        </In>
      </div>
    </Fill>
  );
};

/** The group angle: /record and /leaderboard (the owner's Telegram clip). */
export const Group: React.FC = () => {
  const { f, rel } = useCue("group");
  const tSlash = rel("Slash");
  const tLead = rel("leaderboard");
  const tSame = rel("same");
  const ink = DARK;
  return (
    <Fill bg={C.bone} color={ink}>
      <Grid color="rgba(12,11,9,0.06)" />
      <div style={{ position: "absolute", left: 140, top: 120 }}><In at={0}><Eyebrow color="rgba(12,11,9,0.6)">In the group · Telegram bot {P.health.bot ? "@" + P.health.bot : ""}</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 140, top: 260, width: 900 }}>
        <Head size={120} style={{ fontFamily: mono, fontWeight: 400, letterSpacing: "-0.04em" }}><Words text="/record" at={tSlash - 4} /></Head>
        <Head size={120} style={{ fontFamily: mono, fontWeight: 400, letterSpacing: "-0.04em" }}><Words text="/leaderboard" at={tLead - 6} /></Head>
        <div style={{ marginTop: 50, fontSize: 48, fontWeight: 300, letterSpacing: "-0.03em" }}><Words text="Every member sees the same graded numbers." at={tSame - 8} every={2} accent={{ "same": C.accent }} /></div>
      </div>
      <Phone clipName="tg-leaderboard" x={1240} y={84} h={860} p={easeSoft(f, 0, 22)} light />
    </Fill>
  );
};

/**
 * Settings inside Telegram: the Mini App opened from the bot's menu button (owner clip, recorded on
 * the live deployment). The three rows name what the clip scrolls through; the limits line is the
 * Mini App's own ("Hard ceilings: $500, 3x, 35 bps. You can only make these stricter.").
 */
export const MiniApp: React.FC = () => {
  const { f, rel } = useCue("miniapp");
  const tSet = rel("Settings");
  const tMini = rel("Mini");
  const tLim = rel("limits");
  const ink = DARK;
  const rows: [string, string, number][] = [
    ["Chats", "Choose the groups Glint follows", tMini + 10],
    ["Limits", "Only stricter than $500 · 3x · 35 bps", tLim - 6],
    ["Alerts", "Alert levels, noise filter, size by record", tLim + 30],
  ];
  return (
    <Fill bg={C.bone} color={ink}>
      <Grid color="rgba(12,11,9,0.06)" />
      <div style={{ position: "absolute", left: 140, top: 120 }}><In at={0}><Eyebrow color="rgba(12,11,9,0.6)">In Telegram · Mini App · opened from the bot's menu button</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 140, top: 250, width: 980 }}>
        <Head size={112}><Words text="Settings live in" at={tSet - 4} every={3} /></Head>
        <Head size={124} style={{ fontFamily: serif, fontStyle: "italic", fontWeight: 400, letterSpacing: "-0.02em", color: C.accent }}><Words text="Telegram." at={tMini - 14} /></Head>
        <div style={{ marginTop: 56, borderTop: "1px solid rgba(12,11,9,0.16)" }}>
          {rows.map(([k, v, at]) => {
            const p = ease(f, at, 14);
            return (
              <div key={k} style={{ display: "flex", alignItems: "baseline", gap: 30, padding: "20px 0", borderBottom: "1px solid rgba(12,11,9,0.16)", opacity: 0.2 + 0.8 * p }}>
                <span style={{ width: 150, fontFamily: mono, fontSize: 20, letterSpacing: "0.12em", textTransform: "uppercase", color: p > 0.5 ? C.accent : "rgba(12,11,9,0.5)" }}>{k}</span>
                <span style={{ fontSize: 36, fontWeight: 300, letterSpacing: "-0.02em", transform: `translateY(${(1 - p) * 8}px)` }}>{v}</span>
              </div>
            );
          })}
        </div>
      </div>
      {/* The first frame (the bot chat with the Glint button) is held 40 f, so the tap lands and the Mini App opens on the words "Mini App". */}
      <Phone clipName="tg-miniapp" x={1240} y={84} h={860} p={easeSoft(f, 0, 22)} hold={40} stopAt={125} light />
    </Fill>
  );
};

/** Under the hood: the integrations (official logos), what is real, what each key can never do. */
export const Stack: React.FC = () => {
  const { f, rel } = useCue("stack");
  const cue = (w: string, n = 0) => rel(w, n);
  const items: { id: string; label: string; role: string; at: number }[] = [
    { id: "telegram", label: "Telegram", role: "calls in · threaded replies · /record", at: cue("Telegram") },
    { id: "hyperliquid", label: "Hyperliquid™", role: "testnet orders · prices · funding", at: cue("Hyperliquid") },
    { id: "polymarket", label: "Polymarket", role: "live odds · paper trades", at: cue("Polymarket") },
    { id: "trust", label: "Trust Wallet", role: "4 chains · read-only balances", at: cue("Trust") },
    { id: "ton", label: "TON", role: "paper payments", at: cue("TON") },
    { id: "zerog", label: "0G Compute", role: "assistant · read-only tools", at: cue("0G") },
  ];
  const tOrders = cue("Orders");
  const tKey = cue("key");
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.45} />
      <div style={{ position: "absolute", left: 120, top: 100, display: "flex", alignItems: "center", gap: 22 }}>
        <In at={0}><div style={{ display: "flex", alignItems: "center", gap: 20 }}><Logo id="even" h={22} /><span style={{ fontFamily: mono, fontSize: 17, letterSpacing: "0.12em", color: C.muted, textTransform: "uppercase" }}>G2 · Even Hub SDK · R1 ring</span></div></In>
      </div>
      <div style={{ position: "absolute", left: 120, top: 180, width: 1680, display: "grid", gridTemplateColumns: "repeat(3, 1fr)", borderTop: `1px solid ${C.line}`, borderLeft: `1px solid ${C.line}` }}>
        {items.map((it) => {
          const p = ease(f, it.at - 6, 16);
          return (
            <div key={it.id} style={{ height: 190, padding: "30px 34px", borderRight: `1px solid ${C.line}`, borderBottom: `1px solid ${C.line}`, background: p > 0.5 ? C.raised : "transparent" }}>
              <div style={{ opacity: p, transform: `translateY(${(1 - p) * 16}px)` }}>
                <div style={{ display: "flex", alignItems: "center", gap: 18, height: 50 }}><Logo id={it.id} h={it.id === "zerog" ? 34 : 44} /><span style={{ fontSize: 36, letterSpacing: "-0.02em" }}>{it.label}</span></div>
                <div style={{ marginTop: 18, fontFamily: mono, fontSize: 18, color: C.muted }}>{it.role}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div style={{ position: "absolute", left: 120, top: 588, fontSize: 22, color: C.muted, opacity: ease(f, cue("answers.") - 4) }}>
        Also, named only: Claude by Anthropic, Groq and OpenAI Whisper (assistant and speech fallbacks).
      </div>
      <div style={{ position: "absolute", left: 120, top: 660, display: "flex", gap: 18 }}>
        {[["Hyperliquid testnet", "orders"], ["Polymarket paper", "bets"], ["Paper", "payments"]].map(([a, b], i) => (
          <In key={a} at={tOrders - 4 + i * 10}><div style={{ padding: "18px 26px", boxShadow: `0 0 0 1px ${C.warning}`, borderRadius: 2 }}><div style={{ fontFamily: mono, fontSize: 14, letterSpacing: "0.12em", color: C.warning, textTransform: "uppercase" }}>{b}</div><div style={{ marginTop: 6, fontSize: 32, letterSpacing: "-0.02em" }}>{a}</div></div></In>
        ))}
      </div>
      <div style={{ position: "absolute", left: 120, top: 820, width: 1680 }}>
        {[["Hyperliquid agent key", "sign testnet orders", "withdraw or trade mainnet"], ["Assistant", "use 9 read-only tools", "place, change or cancel orders"]].map(([k, can, never], i) => (
          <div key={k} style={{ display: "flex", alignItems: "baseline", gap: 30, height: 62, borderTop: `1px solid ${C.line}`, opacity: ease(f, tKey - 10 + i * 8) }}>
            <span style={{ width: 420, fontSize: 30, letterSpacing: "-0.02em" }}>{k}</span>
            <span style={{ width: 420, fontFamily: mono, fontSize: 20, color: C.body }}>can: {can}</span>
            <span style={{ fontFamily: mono, fontSize: 20, color: C.accent }}>never: {never}</span>
          </div>
        ))}
      </div>
    </Fill>
  );
};

/** What makes it different: three claims, each with its proof. Full-bleed signal orange. */
export const Unique: React.FC = () => {
  const { f, rel } = useCue("unique");
  const claims: [string, string, number][] = [
    ["It reads your trading group.", "A Telegram bot in the groups you choose: calls become cards, the rest a digest.", rel("read")],
    ["It grades every caller in the open.", "Every call graded 4 h later on Hyperliquid candles · /record and /leaderboard for the group.", rel("grade")],
    ["One tap, nine checks, a real order.", "The server rebuilds it · 9 checks · 3 s undo · Hyperliquid testnet, paper bets and payments.", rel("turn")],
  ];
  const ink = "#140a04";
  return (
    <Fill bg={C.accent} color={ink}>
      <div style={{ position: "absolute", left: 140, top: 110 }}><In at={0}><Eyebrow color="rgba(20,10,4,0.7)" dot={ink}>What Even AI can't do on its own</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 140, top: 200, width: 1640 }}>
        {claims.map(([c, proof, at], i) => (
          <div key={i} style={{ borderTop: "1px solid rgba(20,10,4,0.3)", padding: "26px 0 30px", display: "flex", alignItems: "baseline", gap: 40 }}>
            <span style={{ fontFamily: mono, fontSize: 22, opacity: ease(f, at - 6) }}>0{i + 1}</span>
            <div style={{ flex: 1 }}>
              <Head size={76}><Words text={c} at={at - 6} every={3} /></Head>
              <div style={{ marginTop: 12, fontFamily: mono, fontSize: 23, color: "rgba(20,10,4,0.86)", opacity: ease(f, at + 10) }}>{proof}</div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ position: "absolute", left: 140, bottom: 80, fontFamily: mono, fontSize: 19, color: "rgba(20,10,4,0.75)", opacity: ease(f, rel("turn") + 20) }}>
        1,034 passing tests · runs in the official Even Hub simulator 0.9.5 · live at glint.mrnetwork.tech
      </div>
    </Fill>
  );
};

/** The close: the wordmark, the line, the hosts and the repo. */
export const Close: React.FC = () => {
  const { f, rel, dur } = useCue("close");
  const tName = rel("Glint.");
  const tIs = rel("Is");
  const draw = interpolate(f, [tName - 12, tName + 8], [0, 1], { ...clamp, easing: soft });
  const lit = interpolate(f, [tName, tName + 8], [0, 1], { ...clamp, easing: expo });
  const fadeOut = interpolate(f, [dur - 16, dur], [1, 0], clamp);
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.5} />
      <AbsoluteFill style={{ opacity: fadeOut }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 250, display: "flex", justifyContent: "center" }}><Wordmark size={110} p={draw} lit={lit} name={ease(f, tName + 2, 20)} /></div>
        <div style={{ position: "absolute", left: 0, right: 0, top: 470, textAlign: "center" }}>
          <Head size={64}><Words text="Is the caller any good? Know before you tap." at={tIs - 4} every={3} accent={{ "tap.": C.accent }} /></Head>
        </div>
        <div style={{ position: "absolute", left: 0, right: 0, top: 650, display: "flex", justifyContent: "center", alignItems: "center", gap: 30, opacity: ease(f, tIs + 26) }}>
          <span style={{ fontFamily: mono, fontSize: 18, letterSpacing: "0.1em", color: C.muted, textTransform: "uppercase" }}>Built for Heads Up by</span>
          <Logo id="even" h={20} /><Logo id="tvm" h={24} /><Logo id="daos" h={26} />
        </div>
        <div style={{ position: "absolute", left: 0, right: 0, top: 760, textAlign: "center", fontFamily: mono, fontSize: 24, color: C.ink, opacity: ease(f, tIs + 34) }}>
          <span style={{ fontSize: 34, letterSpacing: "-0.01em" }}>glint.mrnetwork.tech</span>
          <div style={{ marginTop: 12, fontSize: 20, color: C.muted }}>github.com/mrnetwork0001/Glint</div>
          <div style={{ marginTop: 10, fontSize: 17, color: C.faint }}>Hyperliquid testnet and paper only · not financial advice</div>
        </div>
      </AbsoluteFill>
    </Fill>
  );
};
void pop; void Beam; void Cell; void hm;
