// The core link's decoders and the work records (ADR-0700): what a decoder says of a session's turn
// goes to the work link, and the turns the records ask for ride the answer.
import {
  reportsBackground,
  reportsTurnEnds,
  type HostedBackgroundTask,
  type HostedDecodedEvent,
  type HostedStreamDecoder,
} from "@lervo/adapter-contract";

import { CommandFailure } from "./command-error-output.js";
import { KEEP_WAIT_MS, within } from "./core-link-wait.js";
import type { TurnReport, WatchTurns } from "./core-link-turn-push.js";
import type { RoomDelivery } from "./room-delivery.js";
import { isDeliveredTurn } from "./room-envelope.js";
import type { LastWorked } from "./room-link.js";
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import type { WorkLink } from "./work-link.js";
import { WorkNotices } from "./work-notices.js";

export type WorkDue = Promise<readonly RoomDelivery[]> | null;

export class CoreLinkWork {
  /** This app tells of each stop itself (`session.stopped`). */
  private tells = false;

  /** Absent, this core keeps no records and starts no turns. */
  private readonly link: WorkLink | undefined;
  /** What each session's conversation is still to be shown. */
  private readonly notices = new WorkNotices();

  constructor(
    private readonly handlers: Pick<CoreLinkHandlers, "workLink" | "keepOwnerWords">,
    private readonly track: (task: Promise<void>) => void,
  ) {
    this.link = handlers.workLink?.((sessionId, code, shown) =>
      this.notices.add(sessionId, code, shown),
    );
  }

  /** The lines that ride the session's answer. */
  lines(sessionId: string | undefined): HostedDecodedEvent[] {
    return this.notices.lines(sessionId);
  }

  /** How a message went, told before the app asks for turns. */
  readonly reported = async (report: TurnReport): Promise<boolean> =>
    (await this.link?.reported(report)) ?? false;

  /** How an app watches the turns the core starts by itself. */
  watchTurns(): WatchTurns | undefined {
    const { link } = this;
    if (link === undefined) return undefined;
    return (push, sessions, write) => {
      this.notices.sendWith(write);
      return link.watch(push, sessions);
    };
  }

  /**
   * A turn is written to a session with `give`. The owner's words, which an app numbers and which an
   * older one sends with no delivery, go only once they are kept for their record: a core that stops before gives
   * nothing, and the app says that they were not sent.
   */
  sent(
    sessionId: string | undefined,
    { deliveryId, messageId }: { deliveryId?: string | undefined; messageId?: string | undefined },
    text: string,
    give: () => void,
  ): void {
    const owner = deliveryId === undefined && !isDeliveredTurn(text);
    this.ownerSaid(sessionId, messageId, text, null);
    const kept =
      sessionId === undefined
        ? null
        : this.link?.sent(sessionId, deliveryId, owner, text, messageId);
    if (kept === undefined || kept === null) give();
    else this.track(within(kept, KEEP_WAIT_MS).then(give));
  }

  /** The owner answered a question with choices, in the turn that asked it: no record is made. */
  answered(
    sessionId: string | undefined,
    messageId: string | undefined,
    answers: Readonly<Record<string, string>>,
  ): void {
    const said = Object.values(answers).join("\n");
    this.ownerSaid(sessionId, messageId, said, Object.keys(answers).join("\n"));
  }

  /** Only what the app numbered is the owner's. */
  private ownerSaid(
    sessionId: string | undefined,
    messageId: string | undefined,
    text: string,
    question: string | null,
  ): void {
    if (sessionId === undefined || messageId === undefined) return;
    const kept = this.handlers.keepOwnerWords?.({ sessionId, messageId, text, question });
    if (kept !== undefined) this.track(kept.catch(() => undefined));
  }

  /** An app that does not tell of a stop asks the provider to stop, which says the same. */
  interrupted(sessionId: string | undefined): void {
    if (sessionId !== undefined && !this.tells) void this.link?.stop(sessionId);
  }

  /** The owner pressed stop, answered once it is saved. */
  async stopped(sessionId: string): Promise<object> {
    this.tells = true;
    if (this.link === undefined || (await this.link.stop(sessionId))) return {};
    throw new CommandFailure("work_stop_unsaved", "The stop holds, but it could not be saved.");
  }

  exited(sessionId: string): void {
    this.link?.exited(sessionId);
  }

  /** The turns the records ask for once this output ended a turn; null when it ended none. */
  due(
    sessionId: string | undefined,
    decoder: HostedStreamDecoder,
    events: readonly HostedDecodedEvent[],
    background: readonly HostedBackgroundTask[] | null,
  ): WorkDue {
    if (this.link === undefined || sessionId === undefined) return null;
    const ends = reportsTurnEnds(decoder) ? decoder.takeTurnEnds() : [];
    // An app that did not ask for them leaves them with the decoder.
    const said = background ?? (reportsBackground(decoder) ? decoder.takeBackground() : null);
    // A watch may run for ever, so it never keeps a turn from having ended.
    const tasks = said?.filter(({ kind }) => kind !== "monitor").length ?? null;
    const due = this.link.output(sessionId, events, ends, tasks);
    if (ends.length > 0 || tasks === 0) return due;
    this.track(
      due.then(
        () => undefined,
        () => undefined,
      ),
    );
    return null;
  }

  /** Of an agent's sessions in a conversation, the one whose turn was recorded last. */
  readonly lastWorked: LastWorked = async (...of) => (await this.link?.lastWorked(...of)) ?? null;
}
