/**
 * The conversation the view shows, for the state it keeps by item id: which rows it holds for the
 * reader, which items show nothing, and the heights it measured. Item ids are positions in a
 * session, so the same id names another item in another session, and that state belongs to one
 * session's items. A window of no session's items, such as the stand-in of work just sent or a
 * conversation still opening, continues the conversation shown, which continues into the first
 * session that answers. A window of another session's items is another conversation, as when a
 * session that stopped opens again as a new one, and the view shows it from nothing.
 */
export interface ShownSession {
  /** The session whose items the view last showed, or null before any. */
  readonly sessionId: string | null;
  /** Changes only when the view shows another conversation. */
  readonly key: number;
}

/** A view that showed no session's items yet. */
export const NO_SESSION: ShownSession = { sessionId: null, key: 0 };

/** The conversation the view shows once the window holds the items of `sessionId`. */
export function shownSession(shown: ShownSession, sessionId: string | null): ShownSession {
  if (sessionId === null || sessionId === shown.sessionId) return shown;
  return { sessionId, key: shown.sessionId === null ? shown.key : shown.key + 1 };
}
