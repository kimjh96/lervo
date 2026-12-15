import type { ComponentProps } from "react";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";
import type { AgentProfile as Profile } from "./AgentProfile";

// The profile shows only when the person opens an agent, so it loads as its own chunk and the start
// screen's bundle carries none of it (ADE performance, "Size"). The frame loads it right after the
// first paint, so opening an agent never waits for it.
const chunk = viewChunk(() =>
  withMessages("agent-profile", () => import("./AgentProfile")).then(
    (module) => module.AgentProfile,
  ),
);

/** Loads the profile's chunk ahead of the first agent the person opens. */
export function preloadAgentProfile(): void {
  void chunk.load();
}

/**
 * One agent's profile, from its chunk. A chunk the frame already loaded renders at once, as the
 * workspace header's does, without React.lazy's held-back Suspense reveal. A chunk that could not
 * load says so where the profile would be.
 */
export function AgentProfile(props: ComponentProps<typeof Profile>) {
  const state = useViewChunk(chunk);
  if (state.kind === "failed")
    return <ChunkFailure chunk={chunk} code={state.code} size="meta" place="content" />;
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: Changing views
  return <View {...props} />;
}
