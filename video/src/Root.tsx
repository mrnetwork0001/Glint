import React from "react";
import { Composition, Still } from "remotion";
import { Film, endOf } from "./Film";
import { T } from "./timing";
import { Poster } from "./Poster";
import "./theme";

// The owner chose C. `--props='{"look":"S"}'` (or the GlintSafe composition) renders C-safe.
const LOOK = "C" as const;

export const Root: React.FC = () => (
  <>
    <Composition id="Glint" component={Film} durationInFrames={T.totalFrames} fps={T.fps} width={1920} height={1080} defaultProps={{ look: LOOK }} />
    <Composition id="GlintSafe" component={Film} durationInFrames={T.totalFrames} fps={T.fps} width={1920} height={1080} defaultProps={{ look: "S" }} />
    {/* YouTube thumbnail: Poster (Even's render) and PosterSafe (Glint's own drawing). */}
    <Still id="Poster" component={Poster} width={1920} height={1080} defaultProps={{ look: LOOK }} />
    <Still id="PosterSafe" component={Poster} width={1920} height={1080} defaultProps={{ look: "S" as const }} />
    {(["A", "B", "C", "S"] as const).map((l) => (
      <Composition key={l} id={`Style${l}`} component={Film} durationInFrames={endOf("glance")} fps={T.fps} width={1920} height={1080} defaultProps={{ look: l, until: "glance" }} />
    ))}
  </>
);
