import React from "react";
import { Sequence } from "remotion";
import { C, mono, sans } from "../theme";
import { Browser, ClipPlayer, markOf } from "../ui/Footage";
import { Eyebrow, Grid, Phone, ease, easeSoft } from "../ui/Glint";
import { Fill, In, P, useCue } from "./common";

const STEP: React.FC<{ n: string; title: string; sub: string; p: number }> = ({ n, title, sub, p }) => (
  <div style={{ display: "flex", gap: 22, padding: "20px 0", borderTop: `1px solid ${C.line}`, opacity: 0.28 + 0.72 * p }}>
    <span style={{ fontFamily: mono, fontSize: 18, letterSpacing: "0.1em", color: p > 0.5 ? C.accent : C.faint, paddingTop: 6 }}>{n}</span>
    <div style={{ transform: `translateY(${(1 - p) * 8}px)` }}>
      <div style={{ fontFamily: sans, fontSize: 30, fontWeight: 400, letterSpacing: "-0.02em", color: C.ink }}>{title}</div>
      <div style={{ marginTop: 4, fontFamily: mono, fontSize: 17, color: C.muted }}>{sub}</div>
    </div>
  </div>
);

/**
 * Connect your account, step by step, on the live site (scripts/connect.mjs, one take): the landing
 * page and "Launch app", then the Pairing view with the code from the bot typed in and "Paired with
 * @mr_network001". The phone is the owner's recording of /pair and the code arriving (owner clip,
 * two moments joined: a notification banner was cut out).
 */
export const Connect: React.FC = () => {
  const { f, rel } = useCue("connect");
  const tAdd = rel("Add");
  const tFollow = rel("follow.");
  const tPair = rel("pair,");
  const tType = rel("type");
  const tPaired = rel("paired.");
  // The website take in two parts: landing -> console (clip 96..), then Pairing -> typed -> paired
  // (clip 280..), placed so the typing starts on the word "type".
  const seg2 = Math.max(120, tType - (markOf("c_connect", "connect.typing") - 280));
  const steps: [string, string, string, number][] = [
    ["01", "Add @Glint001_bot to your group", "Telegram, the group you trade from", tAdd],
    ["02", "Send /follow in the group", "Glint reads that chat from now on", tFollow],
    ["03", "Send /pair to the bot", "a six-digit code, valid 120 s, single use", tPair],
    ["04", "Type the code into Glint", "this device is paired to your Telegram account", tType],
  ];
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.45} />
      <div style={{ position: "absolute", left: 120, top: 110 }}><In at={0}><Eyebrow>Connect your account · live site, one take</Eyebrow></In></div>
      <div style={{ position: "absolute", left: 120, top: 190, width: 460 }}>
        {steps.map(([n, title, sub, at]) => <STEP key={n} n={n} title={title} sub={sub} p={ease(f, at - 4, 14)} />)}
        <div style={{ borderTop: `1px solid ${C.line}` }} />
        <div style={{ marginTop: 22, fontFamily: mono, fontSize: 17, color: C.accent, opacity: ease(f, tPaired - 6, 12) }}>Paired with {P.live.sender}</div>
      </div>
      <Sequence durationInFrames={seg2 + 8} layout="none">
        <Browser name="c_connect" url="glint.mrnetwork.tech" width={960} left={620} top={200} startFrom={96} exit={seg2 - 6} />
      </Sequence>
      <Sequence from={seg2} layout="none">
        <Browser name="c_connect" url="glint.mrnetwork.tech/app#/pairing" width={960} left={620} top={200} startFrom={280} enter={-20} />
      </Sequence>
      {/* The code arrives on the phone on the word "pair", before it is typed on the site. */}
      <Sequence from={Math.max(0, tPair - 135)} layout="none">
        <Phone clipName="tg-pair" x={1606} y={196} h={620} p={easeSoft(f - Math.max(0, tPair - 135), 0, 18)} />
      </Sequence>
    </Fill>
  );
};

/** One window of the official simulator, as recorded (its own title bar and controls). */
const SimWindow: React.FC<{ name: string; left: number; top: number; width: number; startFrom: number; p: number }> = ({ name, left, top, width, startFrom, p }) => {
  const c = { s_glasses: { w: 1152, h: 720 }, s_browser: { w: 1200, h: 1600 } }[name as "s_glasses" | "s_browser"];
  const h = (width * c.h) / c.w;
  return (
    <div style={{ position: "absolute", left, top, width, height: h, borderRadius: 10, overflow: "hidden", boxShadow: `0 0 0 1px ${C.lineStrong}, 0 40px 100px rgba(0,0,0,0.6)`, opacity: p, transform: `translateY(${(1 - p) * 30}px)` }}>
      <ClipPlayer name={name} startFrom={startFrom} style={{ width, height: h }} />
    </div>
  );
};

/**
 * The live take (scripts/simtake.mjs): the official Even Hub simulator 0.9.5 on the live server,
 * recorded window by window and not edited, while the owner posts a new call from the phone. The
 * phone is the owner's recording (one notification banner frozen over); it is synced to the
 * simulator on the moment the call arrives.
 */
export const Live: React.FC = () => {
  const { f } = useCue("live");
  const card = markOf("s_glasses", "live.card");
  const s0 = card - 100; // the scene opens 3.3 s before the card arrives
  const at = (m: string) => markOf("s_glasses", m) - s0;
  const marks: [string, string, number][] = [
    ["01", "call arrives", at("live.card")],
    ["02", "tap · drafts", at("live.drafts")],
    ["03", "tap · safety check", at("live.gate")],
    ["04", "tap · send, 3 s undo", at("live.send")],
    ["05", "filled on testnet", at("live.send") + 200], // FILLED on the glasses 6.7 s after the send tap
  ];
  const o = P.live.order;
  return (
    <Fill bg={C.bg}>
      <Grid opacity={0.35} />
      <div style={{ position: "absolute", left: 120, top: 70 }}><In at={0}><Eyebrow>Live · official Even Hub simulator 0.9.5 · glint.mrnetwork.tech · real call, real testnet order</Eyebrow></In></div>
      {/* the phone: synced so the call is posted as it reaches the glasses (the bot polls continuously) */}
      <Phone clipName="tg-live" x={110} y={150} h={760} startFrom={80} p={easeSoft(f, 0, 20)} />
      <SimWindow name="s_glasses" left={520} top={150} width={980} startFrom={s0} p={easeSoft(f, 4, 20)} />
      <SimWindow name="s_browser" left={1530} top={150} width={280} startFrom={s0 + 2} p={easeSoft(f, 10, 20)} />
      <div style={{ position: "absolute", left: 520, top: 790, width: 1290, display: "flex", justifyContent: "space-between" }}>
        {marks.map(([n, label, t]) => {
          const p = ease(f, t - 2, 10);
          return (
            <div key={n} style={{ fontFamily: mono, fontSize: 18, letterSpacing: "0.06em", color: p > 0.5 ? C.ink : C.faint }}>
              <span style={{ color: p > 0.5 ? C.accent : C.faint, marginRight: 10 }}>{n}</span>{label}
            </div>
          );
        })}
      </div>
      <div style={{ position: "absolute", left: 520, top: 840, fontFamily: mono, fontSize: 16, color: C.muted, opacity: ease(f, at("live.send") + 210, 14) }}>
        {o.side} {o.sz} {o.coin} @ ${o.fillPx} · oid {o.oid} · TP ${o.tp} / SL ${o.sl} · {o.timeISO.slice(0, 10)} {o.timeISO.slice(11, 16)} UTC · Hyperliquid testnet
      </div>
      <div style={{ position: "absolute", left: 520, top: 872, fontFamily: mono, fontSize: 15, color: C.faint, opacity: ease(f, 30, 20) }}>
        Taps sent through the simulator's input API, the same events as a temple or R1 ring tap · recorded window by window, not edited
      </div>
    </Fill>
  );
};
