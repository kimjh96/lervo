// The parts a conversation and the start screen show from chunks of their own: the Markdown
// renderers, the full-size image viewer, and the tray of what waits in the start card. All load as
// soon as the interface starts, so the start screen's JavaScript stays within its budget and
// nothing a person does waits for them for long.
import { type ChunkState, useViewChunk, viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";

/** The Markdown renderers an agent's text shows through. */
export const markdownChunk = viewChunk(() => import("./markdown"));

/** The full-size viewer a pressed image opens in. */
export const viewerChunk = viewChunk(() =>
  import("./image-viewer").then((module) => module.ImageViewer),
);

/** The tray the start card shows once something waits in it. */
export const trayChunk = viewChunk(() =>
  withMessages("waiting-tray", () => import("./WaitingTray/WaitingTray")).then(
    (module) => module.WaitingTray,
  ),
);

void markdownChunk.load();
void viewerChunk.load();
void trayChunk.load();

/**
 * The code of a part that could not load, or null while each loads or has loaded. A failed part
 * stays failed for the process's life (`viewChunk`), so where the conversation shows its
 * failures, this line stays until a restart.
 */
export function usePartFailure(): string | null {
  const markdown: ChunkState<unknown> = useViewChunk(markdownChunk, false);
  const viewer: ChunkState<unknown> = useViewChunk(viewerChunk, false);
  if (markdown.kind === "failed") return markdown.code;
  const tray: ChunkState<unknown> = useViewChunk(trayChunk, false);
  if (viewer.kind === "failed") return viewer.code;
  return tray.kind === "failed" ? tray.code : null;
}
