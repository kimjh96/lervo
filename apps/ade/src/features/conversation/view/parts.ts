// The parts a conversation shows from chunks of their own: the Markdown renderers and the
// full-size image viewer. Both load as soon as the interface starts, so the start screen's
// JavaScript stays within its budget and a conversation rarely waits for them.
import { type ChunkState, useViewChunk, viewChunk } from "../../../chunks";

/** The Markdown renderers an agent's text shows through. */
export const markdownChunk = viewChunk(() => import("./markdown"));

/** The full-size viewer a pressed image opens in. */
export const viewerChunk = viewChunk(() =>
  import("./image-viewer").then((module) => module.ImageViewer),
);

void markdownChunk.load();
void viewerChunk.load();

/**
 * The code of a part that could not load, or null while each loads or has loaded. A failed part
 * stays failed for the process's life (`viewChunk`), so where the conversation shows its
 * failures, this line stays until a restart.
 */
export function usePartFailure(): string | null {
  const markdown: ChunkState<unknown> = useViewChunk(markdownChunk, false);
  const viewer: ChunkState<unknown> = useViewChunk(viewerChunk, false);
  if (markdown.kind === "failed") return markdown.code;
  return viewer.kind === "failed" ? viewer.code : null;
}
