// Asks what became of a reply the app held when it ended, so it is never sent twice.
import type { OutgoingReply, ReturnCause } from "./outgoing-reply";
import type { Check, ReplyOutcome } from "./reply-sending";

/** The longest a held reply waits for a session host that can be asked after it. */
const ASKS_WITHIN_MS = 60_000;

/** What is known of a reply that was asked after. */
export interface HeldAnswer {
  /** Null once the agent has the reply, or why it comes back. */
  readonly cause: ReturnCause | null;
  /** Whether the session host never saw its number, which the reply can then still go out with. */
  readonly unseen: boolean;
}

export class HeldQuestion {
  private check: Check;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly after: (run: () => void, ms: number) => void) {}

  /** Takes the conversation's way to ask, each time it changes, and asks what waits for one. */
  connect(check: Check): void {
    this.check = check;
    if (check !== undefined) for (const ask of this.waiting.splice(0)) ask();
  }

  /**
   * A reply's number reaches the lead alone, so of one that went to others first, a number the
   * session host never saw says nothing.
   */
  async ask({ messageId, to }: Pick<OutgoingReply, "messageId" | "to">): Promise<HeldAnswer> {
    if (messageId === undefined) return { cause: { kind: "unsure" }, unseen: false };
    if (this.check === undefined)
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
        this.after(resolve, ASKS_WITHIN_MS);
      });
    const { check } = this;
    const outcome: ReplyOutcome =
      check === undefined ? "unknown" : await check(messageId).catch(() => "unknown" as const);
    const unseen = outcome === "absent" && to.length === 0;
    if (outcome === "written") return { cause: null, unseen };
    return { cause: { kind: unseen || outcome === "returned" ? "not_sent" : "unsure" }, unseen };
  }
}
