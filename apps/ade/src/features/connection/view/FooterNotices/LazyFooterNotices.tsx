import type { ComponentProps } from "react";
import { Presence } from "@lervo/ui";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import type { FooterNotices as Footer } from "./FooterNotices";
import styles from "./footer-failure.module.css";

// Most launches have no notice, and a wait shows only after its delay, so the footer loads as its
// own chunk and the start screen's bundle carries none of it (ADE performance, "Size"). The frame
// loads it right after the first paint.
const chunk = viewChunk(() =>
  withMessages("footer-notices", () => import("./FooterNotices")).then(
    (module) => module.FooterNotices,
  ),
);

/** Loads the footer's chunk ahead of the first notice. */
export function preloadFooterNotices(): void {
  void chunk.load();
}

/**
 * The sidebar footer's notices, from their chunk. The place stands from the first paint, so a
 * notice that already waits when the chunk arrives opens its space as any other does. While the
 * chunk could not load no notice can show, so its failure stays in their place, whether or not
 * there is something to say.
 */
export function FooterNotices(props: ComponentProps<typeof Footer>) {
  // The footer mounts with the frame, so the frame loads the chunk once it has painted.
  const state = useViewChunk(chunk, false);
  const View = state.kind === "loaded" ? state.view : null;
  return (
    <Presence align="end" dwell={false}>
      {state.kind === "failed" ? (
        <div className={styles.failure}>
          <ChunkFailure code={state.code} size="caption" place="inline" />
        </div>
      ) : View === null ? null : (
        <View {...props} />
      )}
    </Presence>
  );
}
