import { useState } from "react";

import { ShownView, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { type Drafts, useDrafts } from "../../../../ports";
import { FAILED } from "../../model/held-start";
import { refusalWords } from "../../model/refusal-words";
import { useStartStore } from "../../model/store";

// The line shows only after a start failed unseen, so it loads as its own chunk and the start
// screen's bundle carries none of it (ADE performance, "Size"). Pressing it opens the start card with
// the failure, so it comes with the words of a refused start.
const chunk = viewChunk(() =>
  Promise.all([
    withMessages("failed-starts", () => import("./FailedStarts")),
    refusalWords.load(),
  ]).then(([module]) => module.FailedStarts),
);

/** Loads the line's chunk ahead of the first start that fails unseen. */
export function preloadFailedStarts(): void {
  void chunk.load();
}

/**
 * Whether the line the last run of the app left can show with the first screen, so it never comes
 * later and moves the list. With none left there is nothing to wait for.
 */
export function useFailedStartsReady(drafts: Drafts): boolean {
  const [left] = useState(() => drafts.read(FAILED) !== "");
  return useViewChunk(chunk, left).kind !== "waiting" || !left;
}

/** The starts that failed unseen, or why their line cannot show while there are some. */
export function FailedStarts() {
  const drafts = useDrafts();
  const shown = useStartStore(({ failures }) =>
    failures === null ? drafts.read(FAILED) !== "" : failures.length > 0,
  );
  return <ShownView chunk={chunk} shown={shown} />;
}
