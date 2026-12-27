// The parts a conversation or an input card shows from chunks of their own: the Markdown renderers,
// the full-size image viewer, and what adds files and images to a card. All load as soon as the
// interface starts, so the start screen's JavaScript stays within its budget and a conversation
// rarely waits for them.
import { type ChunkState, useViewChunk, viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";

/** The Markdown renderers an agent's text shows through. */
export const markdownChunk = viewChunk(() => import("./markdown"));

/** The full-size viewer a pressed image opens in. */
export const viewerChunk = viewChunk(() =>
  import("./image-viewer").then((module) => module.ImageViewer),
);

/** What adds files and images to a card, and words the files and the notices. */
export const attachingChunk = viewChunk(() =>
  withMessages("attaching", () => import("./attaching")),
);

void markdownChunk.load();
void viewerChunk.load();
void attachingChunk.load();

/**
 * The code of a part that could not load, or null while each loads or has loaded. A failed part
 * stays failed for the process's life (`viewChunk`), so where the conversation shows its
 * failures, this line stays until a restart.
 */
export function usePartFailure(): string | null {
  const markdown: ChunkState<unknown> = useViewChunk(markdownChunk, false);
  const viewer: ChunkState<unknown> = useViewChunk(viewerChunk, false);
  const attaching: ChunkState<unknown> = useViewChunk(attachingChunk, false);
  const failed = [markdown, viewer, attaching].find((part) => part.kind === "failed");
  return failed?.kind === "failed" ? failed.code : null;
}
