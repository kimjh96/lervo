import type { ComponentProps } from "react";
import { useViewWait } from "@lervo/ui";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import type { WorkspaceConversation as Conversation } from "./WorkspaceConversation";

// The conversation loads as one chunk, so the start screen's bundle carries none of it (ADE
// performance, bundle budget). The frame loads it right after the first paint, so opening a
// workspace never waits for it.
const chunk = viewChunk(() =>
  withMessages("conversation", () => import("./WorkspaceConversation")).then(
    (module) => module.WorkspaceConversation,
  ),
);

/** Loads the conversation's chunk ahead of the first workspace. */
export function preloadConversation(): void {
  void chunk.load();
}

/**
 * One workspace's native conversation, from its chunk. A chunk the frame already loaded renders at
 * once. React.lazy would suspend on its first render even then, and React holds a revealed
 * Suspense boundary back for 300 ms, which delayed every first conversation by that much. A chunk
 * that could not load says so where the conversation would be.
 */
export function WorkspaceConversation(props: ComponentProps<typeof Conversation>) {
  const state = useViewChunk(chunk);
  useViewWait(state.kind === "waiting");
  if (state.kind === "failed")
    return <ChunkFailure code={state.code} size="meta" place="content" />;
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: History loads or a workspace reopens
  return <View {...props} />;
}
