/** One canonical draft whose integration, including root apply, settled `current`. */
export interface IntegratedDraft {
  /** The stage record that settled it. */
  eventId: string;
  /** The exact target bytes it replaced; null when it created the document. */
  beforeHash: string | null;
  contentHash: string;
}

/**
 * ADR-0967: whether a document's current bytes come from before this draft. `history` holds every
 * integrated draft of the document, oldest first, and the newest place where the current bytes
 * stood decides. Undoing several drafts at once therefore undoes each of them, and a later draft
 * that wrote older bytes again undoes nothing. Bytes that no draft replaced or wrote are a later
 * edit or a reviewed normalization, which is no undo.
 */
export function integratedDraftUndone(
  history: readonly IntegratedDraft[],
  eventId: string,
  currentHash: string | null,
): boolean {
  const written = history.findIndex((draft) => draft.eventId === eventId);
  // Draft i replaced the bytes at place 2i and wrote the bytes at place 2i + 1.
  const standing = history.reduce(
    (place, draft, index) =>
      draft.contentHash === currentHash
        ? 2 * index + 1
        : draft.beforeHash === currentHash
          ? 2 * index
          : place,
    -1,
  );
  return standing !== -1 && standing < 2 * written + 1;
}
