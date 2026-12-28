// The conversations' outboxes, which outlive the cards that send through them.
import type { Drafts } from "../../../ports";
import { ReplyOutbox } from "./reply-outbox";

/** Each conversation's outbox, for as long as the app that keeps its drafts runs. */
const outboxes = new WeakMap<Drafts, Map<string, ReplyOutbox>>();

/** Where a conversation's reply card keeps its draft. */
export const replyDraftKey = (workspaceId: string): string => `reply:${workspaceId}`;

/** The outbox of the conversation whose card keeps its draft under `draftKey`. */
export function outboxFor(drafts: Drafts, draftKey: string | undefined): ReplyOutbox {
  if (draftKey === undefined) return new ReplyOutbox(drafts, undefined);
  const known = outboxes.get(drafts) ?? new Map<string, ReplyOutbox>();
  outboxes.set(drafts, known);
  const outbox = known.get(draftKey) ?? new ReplyOutbox(drafts, draftKey);
  known.set(draftKey, outbox);
  return outbox;
}
