import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile } from "remotion";
import { C, mono, sans, serif } from "../theme";
import { clamp, expo, pop, soft } from "../ui/motion";
import { Words } from "../ui/Words";
import { Beam, Eyebrow, G2, Grid, LensComposite, Mark, Phone, Resolve, Tag, Wordmark, ease, easeSoft } from "../ui/Glint";
import { syncTo } from "../ui/Footage";
import { Fill, Head, In, P, hm, useCue } from "./common";
import { artOf, hw } from "../style";
import { GlassesArt } from "../ui/GlassesArt";

const CALL = P.glint.call;

/** The real message as a card: sender, chat, time, text. */
const CallCard: React.FC<{ x: number; y: number; w: number; p: number; size?: number; light?: boolean; bouncy?: boolean }> = ({ x, y, w, p, size = 58, light }) => (
  <div style={{
    position: "absolute", left: x, top: y, width: w, opacity: Math.min(1, p * 1.5), transform: `translateY(${(1 - p) * 30}px) scale(${0.96 + 0.04 * p})`, transformOrigin: "0 100%",
    background: light ? "rgba(255,252,245,0.85)" : C.raised, boxShadow: `0 0 0 1px ${light ? "rgba(12,11,9,0.16)" : C.lineStrong}`, borderRadius: 3, padding: "26px 30px",
  }}>
    <div style={{ display: "flex", justifyContent: "space-between", fontFamily: mono, fontSize: 17, letterSpacing: "0.08em", color: light ? "rgba(12,11,9,0.55)" : C.muted }}>
      <span>{CALL.sender} · {CALL.chat}</span><span>{hm(CALL.timeISO)}</span>
    </div>
    <div style={{ marginTop: 16, fontFamily: sans, fontWeight: 300, fontSize: size, letterSpacing: "-0.035em", lineHeight: 1.05, color: light ? "#0c0b09" : C.ink }}>{CALL.text}</div>
  </div>
);

export const Open: React.FC = () => {
  const { f, rel, look, dur } = useCue("open");
  const tLands = rel("lands");
  const tEth = rel("ETH");
  const card = look === "B" ? pop(f, tEth - 4) : interpolate(f, [tEth - 6, tEth + 16], [0, 1], { ...clamp, easing: expo });
  const push = interpolate(f, [0, dur], [1, 1.04], clamp);
  if (look === "B") {
    return (
      <Fill bg={C.bg}>
        <div style={{ position: "absolute", left: 120, top: 120 }}><In at={0}><Eyebrow>Telegram · {CALL.chat} · {hm(CALL.timeISO)}</Eyebrow></In></div>
        <div style={{ position: "absolute", left: 120, top: 210, width: 1500 }}>
          <Head size={150} style={{ letterSpacing: "-0.055em" }}><Words text="Early this morning," at={4} every={4} /></Head>
          <Head size={150} style={{ letterSpacing: "-0.055em", color: C.muted }}><Words text="a call lands." at={tLands - 6} every={4} accent={{ "lands.": C.accent }} /></Head>
        </div>
        <CallCard x={120} y={680} w={1100} p={card} size={78} />
      </Fill>
    );
  }
  return (
    <Fill bg={C.bg}>
      <div style={{ position: "absolute", inset: 0, transform: `scale(${push})` }}>
        {hw(look) ? (
          <>
            {look === "C" ? <Img src={staticFile("brand/even/g2-three-quarter.png")} style={{ position: "absolute", left: 620, top: 160, width: 1500, opacity: 0.55 * easeSoft(f, 0, 40), transform: `translateX(${interpolate(f, [0, dur], [30, -30], clamp)}px)` }} />
              : <div style={{ position: "absolute", left: 600, top: 40, width: 1400, height: 1400, opacity: 0.35 * easeSoft(f, 0, 40), transform: `translateX(${interpolate(f, [0, dur], [30, -30], clamp)}px) perspective(1600px) rotateY(-28deg)` }}><GlassesArt /></div>}
            <AbsoluteFill style={{ background: "linear-gradient(90deg, #0c0b09 0%, #0c0b09 38%, rgba(12,11,9,0.4) 70%, rgba(12,11,9,0.85) 100%)" }} />
          </>
        ) : <Grid opacity={0.8} />}
        <div style={{ position: "absolute", left: 140, top: 150 }}><In at={0}><Eyebrow>Telegram · {CALL.chat} · {hm(CALL.timeISO)}</Eyebrow></In></div>
        <div style={{ position: "absolute", left: 140, top: 230, width: 860 }}>
          <Head size={92}><Words text="Early this morning," at={4} every={4} /></Head>
          <Head size={92} style={{ color: C.muted }}><Words text="a call lands." at={tLands - 6} every={4} accent={{ "lands.": C.accent }} /></Head>
        </div>
        <CallCard x={140} y={560} w={860} p={card} />
        <Phone clipName="tg-call-and-fill" stopAt={30} x={hw(look) ? 1360 : 1220} y={hw(look) ? 230 : 110} h={hw(look) ? 720 : 860} p={easeSoft(f, 2, 26)} rot={hw(look) ? -4 : 0} />
      </div>
    </Fill>
  );
};

export const Problem: React.FC = () => {
  const { f, rel, look } = useCue("problem");
  const tWho = rel("Who");
  const tHave = rel("Have");
  const tChecking = rel("Checking");
  const rec = P.trackRecord.find((r) => r.sender === CALL.sender);
  const brand = look === "B";
  const ink = brand ? "#140a04" : C.ink;
  const sub = brand ? "rgba(20,10,4,0.66)" : C.muted;
  return (
    <Fill bg={brand ? C.accent : C.bg} color={ink}>
      {!brand ? <Grid opacity={0.6} /> : null}
      <div style={{ position: "absolute", left: 140, top: brand ? 170 : 220, width: 1500 }}>
        <Head size={brand ? 170 : 128} style={{ letterSpacing: "-0.055em" }}><Words text="Who sent it?" at={tWho - 4} every={4} /></Head>
        <Head size={brand ? 170 : 128} style={{ letterSpacing: "-0.055em" }}><Words text="Have they ever been right?" at={tHave - 4} every={4} accent={{ "right?": brand ? C.bg : C.accent }} /></Head>
        <div style={{ marginTop: 40, fontSize: 40, fontWeight: 300, letterSpacing: "-0.02em", color: sub }}><Words text="Checking means your phone. Acting fast on a stranger is risky." at={tChecking - 4} every={2} /></div>
      </div>
      {rec ? (
        <div style={{ position: "absolute", right: 140, bottom: 150, textAlign: "right", opacity: ease(f, tHave + 20, 20) }}>
          <div style={{ fontFamily: mono, fontSize: 16, letterSpacing: "0.12em", textTransform: "uppercase", color: sub }}>This sender, graded so far</div>
          <div style={{ marginTop: 10, fontFamily: mono, fontSize: 30, color: ink }}>{rec.green} of {rec.total} {rec.total === 1 ? "call" : "calls"} green · 30 days</div>
        </div>
      ) : null}
    </Fill>
  );
};

export const Turn: React.FC = () => {
  const { f, rel, look, dur } = useCue("turn");
  const tName = rel("Glint.");
  const tSee = rel("See");
  const tGlasses = rel("glasses,");
  const draw = interpolate(f, [tName - 14, tName + 10], [0, 1], { ...clamp, easing: soft });
  const lit = interpolate(f, [tName, tName + 8], [0, 1], { ...clamp, easing: expo });
  const name = interpolate(f, [tName + 2, tName + 22], [0, 1], { ...clamp, easing: expo });
  const tag = "See whether the person posting a trade call is any good, on your glasses, before you tap.";
  if (hw(look)) {
    const push = interpolate(f, [0, dur], [1, 1.06], clamp);
    const sweep = interpolate(f, [tName - 4, tName + 30], [0, 1], clamp);
    return (
      <Fill bg="#050504">
        <AbsoluteFill style={{ background: "radial-gradient(50% 45% at 50% 42%, rgba(241,236,225,0.10), transparent 70%)" }} />
        <div style={{ opacity: easeSoft(f, 0, 30) }}>
          <LensComposite name="g_idle" cx={960} cy={420} size={1500} push={push} on={0} sweep={sweep} art={artOf(look)} />
        </div>
        <div style={{ position: "absolute", left: 0, right: 0, top: 690, display: "flex", justifyContent: "center" }}><Wordmark size={74} p={draw} lit={lit} name={name} /></div>
        <div style={{ position: "absolute", left: 260, right: 260, top: 830, textAlign: "center", fontSize: 44, fontWeight: 300, letterSpacing: "-0.025em", lineHeight: 1.2 }}>
          <Words text={tag} at={tSee - 4} every={2} accent={{ "good,": C.accent }} />
        </div>
      </Fill>
    );
  }
  const brand = look === "B";
  const ink = brand ? "#140a04" : C.ink;
  return (
    <Fill bg={brand ? C.accent : C.bg} color={ink}>
      {!brand ? <Grid opacity={0.5} /> : null}
      {/* light leaves the lit pixel and runs down to the line it resolves */}
      {!brand ? <Beam a={[960 + 60, 352]} b={[960, 600]} p={interpolate(f, [tName + 6, tSee + 4], [0, 1], { ...clamp, easing: soft })} bend={0.25} fade={interpolate(f, [tGlasses, tGlasses + 20], [1, 0], clamp)} /> : null}
      <div style={{ position: "absolute", left: 0, right: 0, top: 260, display: "flex", justifyContent: "center", transform: `scale(${brand ? 1 + 0.15 * (1 - lit) : 1})` }}>
        <Wordmark size={brand ? 150 : 120} p={draw} lit={lit} name={name} color={ink} pixel={brand ? C.bone : C.accent} />
      </div>
      <div style={{ position: "absolute", left: 220, right: 220, top: 610, textAlign: "center", fontSize: brand ? 64 : 56, fontWeight: 300, letterSpacing: "-0.035em", lineHeight: 1.15 }}>
        {brand ? <Words text={tag} at={tSee - 4} every={2} accent={{ "good,": C.bg }} /> : (
          <Resolve text={tag} at={tSee - 2} dur={44} noiseColor={C.accent} />
        )}
      </div>
    </Fill>
  );
};

/** Display line positions in the 576 x 288 frame (feed card: evidence, message, price). */
const LINES = [60, 87, 114];

export const Glance: React.FC = () => {
  const { f, rel, look, dur } = useCue("glance");
  const tArr = rel("arrives");
  const tEv = rel("evidence,");
  const tMsg = rel("message,");
  const tPx = rel("price");
  const syncAt = tArr + 6; // the swipe to the ETH card lands as the light arrives
  const start = syncTo("g_eth", "g_eth.swipe", syncAt);
  const labels: [string, number, number][] = [["01  The evidence", LINES[0], tEv], ["02  The message", LINES[1], tMsg], ["03  Price · your position", LINES[2], tPx]];
  if (hw(look)) {
    const focus = interpolate(f, [tEv - 20, tEv + 40], [0, 1], { ...clamp, easing: soft });
    const size = interpolate(f, [0, tEv - 20, tEv + 40, dur], [1700, 1760, 3900, 4100], { ...clamp, easing: soft });
    return (
      <Fill bg="#050504">
        <AbsoluteFill style={{ background: "radial-gradient(55% 50% at 50% 45%, rgba(241,236,225,0.09), transparent 70%)" }} />
        <LensComposite name="g_eth" cx={interpolate(focus, [0, 1], [960, 1060])} cy={interpolate(focus, [0, 1], [470, 560])} size={size} focus={focus} startFrom={start} on={easeSoft(f, syncAt - 8, 14)} both sweep={interpolate(f, [syncAt - 20, syncAt + 10], [0, 1], clamp)} art={artOf(look)} view="open" />
        <div style={{ position: "absolute", left: 140, top: 110 }}><In at={4}><Eyebrow>{look === "C" ? "Even Realities G2" : "G2"} · 576 × 288 per eye · Glint's real display, simulator capture</Eyebrow></In></div>
        <div style={{ position: "absolute", left: 120, top: 150, display: "flex", gap: 14, opacity: ease(f, tEv - 10, 12) }}>
          {labels.map(([t, , at]) => (
            <div key={t} style={{ padding: "10px 16px", background: "rgba(5,5,4,0.78)", boxShadow: `0 0 0 1px ${C.line}`, borderRadius: 2, fontFamily: mono, fontSize: 22, letterSpacing: "0.05em", color: f >= at - 6 ? C.ink : C.faint }}>{t}</div>
          ))}
        </div>
      </Fill>
    );
  }
  const W = look === "B" ? 1120 : 1040;
  const X = look === "B" ? 680 : 760, Y = 330;
  const k = W / 576;
  const msgP = interpolate(f, [0, 12], [0, 1], { ...clamp, easing: expo });
  const fly = interpolate(f, [tArr - 14, syncAt], [0, 1], { ...clamp, easing: soft });
  return (
    <Fill bg={C.bg}>
      {look === "A" ? <Grid opacity={0.5} /> : null}
      <div style={{ position: "absolute", left: 140, top: 110 }}><In at={2}><Eyebrow>Even Realities G2 · 576 × 288 · official Even Hub simulator</Eyebrow></In></div>
      {/* the raw message, before it is read */}
      <div style={{ position: "absolute", left: 140, top: 180, width: 560, opacity: msgP * (1 - fly * 0.65) }}>
        <div style={{ fontFamily: mono, fontSize: 16, letterSpacing: "0.1em", color: C.muted }}>{CALL.sender} · {CALL.chat}</div>
        <div style={{ marginTop: 12, fontSize: 40, fontWeight: 300, letterSpacing: "-0.03em", lineHeight: 1.1 }}>“{CALL.text}”</div>
        <div style={{ marginTop: 18 }}><Tag color={C.muted}>raw message</Tag></div>
      </div>
      <Beam a={[560, 250]} b={[X + 12, Y + LINES[0] * k - 8]} p={fly} bend={-0.2} fade={interpolate(f, [syncAt + 10, syncAt + 30], [1, 0], clamp)} />
      <G2 name="g_eth" x={X} y={Y} w={W} startFrom={start} p={easeSoft(f, 0, 18)} glow={0} />
      {labels.map(([t, ly, at]) => {
        const p = ease(f, at - 6, 16);
        const yy = Y + ly * k - 12;
        return (
          <div key={t} style={{ position: "absolute", left: 140, top: yy, opacity: p, transform: `translateX(${(1 - p) * -20}px)` }}>
            <span style={{ fontFamily: mono, fontSize: look === "B" ? 30 : 24, letterSpacing: "0.04em", color: C.ink }}>{t}</span>
          </div>
        );
      })}
      {/* leaders from each label to its line on the display */}
      <svg width={1920} height={1080} style={{ position: "absolute", left: 0, top: 0 }}>
        {labels.map(([t, ly, at]) => {
          const p = ease(f, at - 2, 14);
          const y = Y + ly * k - 2;
          return <path key={t} d={`M ${look === "B" ? 600 : 560} ${y} L ${X - 10} ${y}`} stroke={C.accent} strokeWidth={1.5} fill="none" opacity={p} strokeDasharray={1000} strokeDashoffset={1000 * (1 - p)} />;
        })}
      </svg>
    </Fill>
  );
};

export const Serif: React.FC<{ children: React.ReactNode; color?: string }> = ({ children, color = C.accent }) => <span style={{ fontFamily: serif, fontStyle: "italic", color }}>{children}</span>;
void Img; void staticFile; void Mark;
