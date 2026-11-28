import React from "react";
import { AbsoluteFill, Audio, Freeze, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";
import { T, scene, wordAt } from "./timing";
import { C } from "./theme";
import { Look, LookCtx } from "./style";
import { Captions } from "./ui/Captions";
import { Grain } from "./ui/Grain";
import { clamp } from "./ui/motion";
import { Glance, Open, Problem, Turn } from "./scenes/Opening";
import { Why } from "./scenes/Why";
import { Connect, Live } from "./scenes/Live";
import { Act, Close, FillScene, Group, MiniApp, Record, Stack, Unique, Voice, Wallet } from "./scenes/Product";

const SCENES: Record<string, React.FC> = {
  open: Open, problem: Problem, turn: Turn, why: Why, connect: Connect, live: Live, glance: Glance, record: Record, act: Act, fill: FillScene,
  voice: Voice, wallet: Wallet, group: Group, miniapp: MiniApp, stack: Stack, unique: Unique, close: Close,
};
const OVERLAP = 12; // frames each scene starts early, to dissolve over the last

/** Each scene eases in (a short rise, un-blur and settle) over the tail of the previous one, holding its first frame. */
const SceneIn: React.FC<{ S: React.FC; first: boolean; fast: boolean }> = ({ S, first, fast }) => {
  const f = useCurrentFrame();
  if (first) return <S />;
  const d = fast ? 8 : OVERLAP;
  const p = interpolate(f, [OVERLAP - d, OVERLAP], [0, 1], { ...clamp, easing: (t) => 1 - Math.pow(1 - t, 3) });
  const body = f < OVERLAP ? <Freeze frame={0}><S /></Freeze> : <Sequence from={OVERLAP} layout="none"><S /></Sequence>;
  return <AbsoluteFill style={{ opacity: p, transform: `scale(${(fast ? 1.06 : 1.03) - (fast ? 0.06 : 0.03) * p})`, filter: p < 1 ? `blur(${(1 - p) * (fast ? 6 : 10)}px)` : undefined }}>{body}</AbsoluteFill>;
};

// --- Music, ducked under every spoken line.
const LINES = T.scenes.flatMap((s) => s.lines.map((l) => [l.startFrame, l.words[l.words.length - 1].end] as const));
const DUCK: number[] = (() => {
  const v = new Array<number>(T.totalFrames + 1).fill(0);
  for (let f = 0; f <= T.totalFrames; f++) {
    let d = 0;
    for (const [a, b] of LINES) d = Math.max(d, interpolate(f, [a - 10, a, b, b + 14], [0, 1, 1, 0], clamp));
    v[f] = d;
  }
  return v;
})();
const musicVolume = (f: number, end: number) => {
  const fadeIn = interpolate(f, [0, 20], [0, 1], clamp);
  const fadeOut = interpolate(f, [end - 45, end], [1, 0], clamp);
  return (0.55 - 0.38 * DUCK[Math.min(T.totalFrames, Math.max(0, f))]) * fadeIn * fadeOut;
};

interface Fx { file: string; at: number; vol: number; dur?: number }
function effects(): Fx[] {
  const sc = (id: string) => scene(id).from;
  const w = (id: string, word: string, n = 0) => wordAt(id, word, n);
  const fx: Fx[] = [
    { file: "tick", at: 6, vol: 0.25 }, { file: "tick", at: 36, vol: 0.25 },
    { file: "notify", at: w("open", "lands") - 2, vol: 0.5 },
    { file: "pop", at: w("open", "ETH") - 4, vol: 0.35 },
    { file: "whoosh", at: sc("problem") - 8, vol: 0.25 },
    { file: "riser", at: sc("turn") - 70, vol: 0.32 },
    { file: "impact", at: w("turn", "Glint.") - 3, vol: 0.45 },
    { file: "glint", at: w("turn", "Glint.") + 2, vol: 0.45 },
    { file: "scan", at: w("turn", "See") - 2, vol: 0.22 },
    // the glasses unfold (Why scene): turn, two hinge clicks, then the display lights
    { file: "whoosh", at: w("why", "Even") - 6, vol: 0.3 },
    { file: "click", at: w("why", "Even") + 4, vol: 0.4 },
    { file: "click", at: w("why", "Even") + 9, vol: 0.32 },
    { file: "glint", at: w("why", "display") - 4, vol: 0.3 },
    // connect: steps tick in; the code is typed on the site
    { file: "whoosh", at: sc("connect") - 8, vol: 0.25 },
    ...["Add", "follow.", "pair,"].map((x) => ({ file: "tick", at: w("connect", x) - 4, vol: 0.3 })),
    { file: "typing", at: w("connect", "type") + 2, vol: 0.22 },
    { file: "chime", at: w("connect", "paired.") - 2, vol: 0.3 },
    // live: the call lands, three taps, the fill
    { file: "whoosh", at: sc("live") - 8, vol: 0.25 },
    { file: "notify", at: sc("live") + 100, vol: 0.4 },
    // the three taps in the simulator take and the fill (offsets from the clip's marks, scene starts 100 f before the card)
    { file: "click", at: sc("live") + 100 + 139, vol: 0.4 },
    { file: "click", at: sc("live") + 100 + 242, vol: 0.4 },
    { file: "click", at: sc("live") + 100 + 371, vol: 0.4 },
    { file: "countdown", at: sc("live") + 100 + 377, vol: 0.2, dur: 90 },
    { file: "chime", at: sc("live") + 100 + 571, vol: 0.32 },
    { file: "whoosh", at: sc("record") - 8, vol: 0.25 },
    ...["record,", "funding,", "Polymarket", "move."].map((x) => ({ file: "pop", at: w("record", x) - 6, vol: 0.28 })),
    { file: "stamp", at: w("record", "never") - 2, vol: 0.4 },
    { file: "whoosh", at: sc("voice") - 8, vol: 0.25 },
    { file: "typing", at: w("voice", "Ask") + 4, vol: 0.2 },
    { file: "chime", at: w("voice", "model") + 6, vol: 0.22 },
    { file: "click", at: w("voice", "One") + 4, vol: 0.4 },
    { file: "whoosh", at: sc("group") - 8, vol: 0.25 },
    { file: "typing", at: w("group", "Slash") - 4, vol: 0.2 },
    // the Mini App: the tap on the bot's Glint button (clip held 40 f, tap about 19 f in), then the rows
    { file: "click", at: sc("miniapp") + 58, vol: 0.36 },
    { file: "tick", at: w("miniapp", "Mini") + 6, vol: 0.28 },
    { file: "tick", at: w("miniapp", "limits") - 10, vol: 0.28 },
    { file: "tick", at: w("miniapp", "limits") + 26, vol: 0.28 },
    { file: "whoosh", at: sc("stack") - 8, vol: 0.25 },
    ...["Telegram", "Hyperliquid", "Polymarket", "Trust", "TON", "0G"].map((x) => ({ file: "pop", at: w("stack", x) - 6, vol: 0.26 })),
    { file: "stamp", at: w("stack", "withdraw.") - 4, vol: 0.32 },
    { file: "riser", at: sc("unique") - 60, vol: 0.22 },
    ...["read", "grade", "turn"].map((x) => ({ file: "impact", at: w("unique", x) - 6, vol: 0.18 })),
    { file: "whoosh", at: sc("close") - 8, vol: 0.25 },
    { file: "glint", at: w("close", "Glint.") - 2, vol: 0.45 },
  ];
  return fx.filter((x) => x.at >= 0 && x.at < T.totalFrames);
}

export type FilmProps = { look: Look; until?: string } & Record<string, unknown>;

/** The film. `until` (a scene id) ends the cut after that scene, for the style samples. */
export const Film: React.FC<FilmProps> = ({ look, until }) => {
  const lastIdx = until ? T.scenes.findIndex((s) => s.id === until) : T.scenes.length - 1;
  const scenes = T.scenes.slice(0, lastIdx + 1);
  const end = scenes[scenes.length - 1].from + scenes[scenes.length - 1].durationInFrames;
  const fast = look === "B";
  // Captions sit out where big type already carries the words.
  const hideCaptions = (f: number) => {
    const s = T.scenes.find((x) => f >= x.from && f < x.from + x.durationInFrames);
    return !s || ["open", "problem", "turn", "why", "unique", "close"].includes(s.id) || (s.id === "record" && f >= wordAt("record", "describes") - 6);
  };
  return (
    <LookCtx.Provider value={look}>
      <AbsoluteFill style={{ background: C.bg }}>
        {scenes.map((s, i) => {
          const S = SCENES[s.id];
          const from = i === 0 ? s.from : s.from - OVERLAP;
          const dur = s.durationInFrames + (i === 0 ? 0 : OVERLAP);
          return S ? (
            <Sequence key={s.id} from={from} durationInFrames={dur} name={s.id}>
              <SceneIn S={S} first={i === 0} fast={fast} />
            </Sequence>
          ) : null;
        })}
        <Grain opacity={look === "B" ? 0.07 : 0.05} />
        <Captions hidden={hideCaptions} />
        <Audio src={staticFile("audio/music.mp3")} volume={(f) => musicVolume(f, end)} />
        {scenes.flatMap((s) => s.lines).map((l, i) => (
          <Sequence key={`vo${i}`} from={l.startFrame} durationInFrames={l.durationFrames} name={`vo ${l.text.slice(0, 18)}`}>
            <Audio src={staticFile(l.file)} volume={1} />
          </Sequence>
        ))}
        {effects().filter((x) => x.at < end).map((x, i) => (
          <Sequence key={`fx${i}`} from={x.at} durationInFrames={x.dur ?? 150} name={`fx ${x.file}`}>
            <Audio src={staticFile(`audio/sfx/${x.file}.mp3`)} volume={(f) => x.vol * (x.dur ? interpolate(f, [0, 6, x.dur - 10, x.dur], [0, 1, 1, 0], clamp) : 1)} />
          </Sequence>
        ))}
      </AbsoluteFill>
    </LookCtx.Provider>
  );
};

export const endOf = (until?: string) => {
  const s = until ? T.scenes.find((x) => x.id === until)! : T.scenes[T.scenes.length - 1];
  return s.from + s.durationInFrames;
};
