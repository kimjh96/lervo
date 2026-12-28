import type { ComponentType } from "react";
import { Presence } from "@lervo/ui";

import { ChunkFailure } from "../ChunkFailure/ChunkFailure";
import { useViewChunk, type ViewChunk } from "../view-chunk";

/**
 * A line loaded as its own chunk that comes and goes: its view, which moves by itself, or, while
 * there is something to show, why it could not load.
 */
export function ShownView(props: { chunk: ViewChunk<ComponentType>; shown: boolean }) {
  const { chunk, shown } = props;
  const state = useViewChunk(chunk, shown);
  if (state.kind === "failed")
    return (
      <Presence dwell={false}>
        {/* motion: Coming and going */}
        {shown ? <ChunkFailure code={state.code} size="caption" place="inline" /> : null}
      </Presence>
    );
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: Coming and going
  return <View />;
}
