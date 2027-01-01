// A message the person sends from the reply card of the harness's conversation, through the app's own
// outbox: its row stands at the end until the session's copy, which `arrive` brings, takes it.
import { noImages, storedDrafts } from "../../stored-drafts";
import { ReplyOutbox } from "../../../src/features/conversation/model/reply-outbox";

import { words } from "./conversation-items";
import { countSent } from "./live-arrivals";

/** What the outbox would do later, which a driver brings on (`lapseSends`). */
const waits: (() => void)[] = [];
/** The time the next message is sent at, on the harness's clock of item places. */
let sentAt = 0;

/** The outbox of the harness's conversation. The session takes each message at once. */
export const OUTBOX = new ReplyOutbox(storedDrafts(), undefined, {
  now: () => sentAt,
  after: (run) => void waits.push(run),
});
OUTBOX.connect({ send: () => Promise.resolve(), check: undefined });

/** Sends the message whose copy `arrive("message", at)` brings; the conversation goes to its end. */
function sendOwn(at: number): void {
  sentAt = at;
  const text = words(at);
  OUTBOX.post({
    key: `sending_${at}`,
    text,
    marks: [],
    card: { words: text, images: [], files: [] },
    lent: noImages,
  });
  countSent();
}

/** Ends every wait the outbox set on its clock, as a long time without the copy does. */
const lapseSends = (): void => waits.splice(0).forEach((run) => run());

/** What a driver does with the person's own messages. */
export const ownMessage = { sendOwn, lapseSends };
