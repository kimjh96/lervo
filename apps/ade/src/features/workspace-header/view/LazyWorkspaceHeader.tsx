import type { ComponentProps } from "react";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";
import type { WorkspaceHeader as Header } from "./WorkspaceHeader";

// The header shows only in a workspace, so it loads as its own chunk and the start screen's bundle
// carries none of it (ADE performance, "Size"). The frame loads it right after the first paint,
// with the conversation, so opening a workspace never waits for it.
const chunk = viewChunk(() =>
  withMessages("workspace-header", () => import("./WorkspaceHeader")).then(
    (module) => module.WorkspaceHeader,
  ),
);

/** Loads the header's chunk ahead of the first workspace. */
export function preloadWorkspaceHeader(): void {
  void chunk.load();
}

/**
 * The workspace's header, from its chunk. A chunk the frame already loaded renders at once, as the
 * conversation's does, without React.lazy's held-back Suspense reveal. A chunk that could not load
 * says so where the header would be.
 */
export function WorkspaceHeader(props: ComponentProps<typeof Header>) {
  const state = useViewChunk(chunk);
  if (state.kind === "failed")
    return <ChunkFailure chunk={chunk} code={state.code} size="meta" place="content" />;
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: History loads or a workspace reopens
  return <View {...props} />;
}
