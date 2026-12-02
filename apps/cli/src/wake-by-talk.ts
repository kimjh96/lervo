// Whether talk woke an agent (Lervo ADE rooms, "Bounds"; ADR-0697): a comment, an answer in a room,
// or its own promise. Agents make each by talking, so such a wake resets neither a chain's depth
// nor a loop's count; an event from outside the talk, such as a finished check, resets both.

/** A commitment whose holder wakes: the event its wait ended on; a captured one waits on none. */
export interface WokenCommitment {
  readonly wait?: { readonly event: string };
}

const TALK: ReadonlySet<string> = new Set(["review_commented", "room_answered"]);

export function wokenByTalk(commitment: WokenCommitment): boolean {
  return commitment.wait === undefined || TALK.has(commitment.wait.event);
}
