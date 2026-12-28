import type { ComponentProps } from "react";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import type { NoticeDetail as Detail } from "./NoticeDetail";

// A notice's detail shows only once a person opens the footer's line, so it and its sentences load
// as their own chunk and the start screen's bundle carries none of them (ADE performance, "Size").
// The footer loads it when a line that opens first shows, and opens the line only once the load
// settled, so the details' space opens to its full size (ADE motion, "Space").
const chunk = viewChunk(() =>
  withMessages("notice-detail", () => import("./NoticeDetail")).then(
    (module) => module.NoticeDetail,
  ),
);

/**
 * Loads the details' chunk; resolves once it settled, so a detail, or why it could not load,
 * renders at once.
 */
export function loadNoticeDetails(): Promise<void> {
  return chunk.load().then(() => undefined);
}

/**
 * A footer notice's detail, from its chunk, or why the chunk could not load in its place. The
 * footer's press loads the chunk before it opens the detail, so mounting the detail loads nothing:
 * after a failed press it keeps its failure line. The chunk keeps its failure, so a later press
 * loads nothing either; Restart relaunches the window, whose new process loads it.
 */
export function NoticeDetail(props: ComponentProps<typeof Detail>) {
  const state = useViewChunk(chunk, false);
  if (state.kind === "failed")
    return <ChunkFailure code={state.code} size="caption" place="inline" />;
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: Details open only after loadNoticeDetails resolves, so this renders at once
  return <View {...props} />;
}
