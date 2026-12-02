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
import { type WatchTurns } from "./core-link-turn-push.js";
import type { RoomDelivery } from "./room-delivery.js";
import { isDeliveredTurn } from "./room-envelope.js";
import type { RoomOutput } from "./room-link-ports.js";
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import type { WorkLink, WorkNotice } from "./work-link.js";

export type WorkDue = Promise<readonly RoomDelivery[]> | null;

export class CoreLinkWork {
  /** This app tells of each stop itself (`session.stopped`). */
  private tells = false;

  /** Absent, this core keeps no records and starts no turns. */
  private readonly link: WorkLink | undefined;
  /** What each session's conversation is still to be shown. */
  private readonly notices = new Map<string, { code: WorkNotice; text?: string }[]>();

  constructor(
    make: CoreLinkHandlers["workLink"],
    private readonly track: (task: Promise<void>) => void,
  ) {
    this.link = make?.((sessionId, code, text) =>
      this.notices.set(sessionId, [
        ...(this.notices.get(sessionId) ?? []),
        { code, ...(text === undefined ? {} : { text }) },
      ]),
    );
  }

  /** The lines the session's conversation is still to be shown, each once. */
  lines(sessionId: string | undefined): HostedDecodedEvent[] {
    if (sessionId === undefined) return [];
    const notices = this.notices.get(sessionId) ?? [];
    this.notices.delete(sessionId);
    return notices.map(({ code, text }) => ({
      kind: "item",
      content: { kind: "lervo_notice", code, parameters: text === undefined ? {} : { text } },
      createdAtMs: Date.now(),
    }));
  }

  /** How an app watches the turns the core starts by itself. */
  watchTurns(): WatchTurns | undefined {
    const { link } = this;
    return link === undefined ? undefined : (push, sessions) => link.watch(push, sessions);
  }

  /**
   * A turn is written to a session with `give`. The owner's words, the ones no delivery carried and
   * no agent wrote, go only once they are kept for their record: a core that stops before gives
   * nothing, and the app says that they were not sent.
   */
  sent(
    sessionId: string | undefined,
    deliveryId: string | undefined,
    text: string,
    give: () => void,
  ): void {
    const owner = deliveryId === undefined && !isDeliveredTurn(text);
    const kept =
      sessionId === undefined ? null : this.link?.sent(sessionId, deliveryId, owner, text);
    if (kept === undefined || kept === null) give();
    else this.track(within(kept, KEEP_WAIT_MS).then(give));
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

  /** The room's answer and the turns that ride it; what cannot be read carries none. */
  static async answered(
    routed: RoomOutput,
    output: readonly HostedDecodedEvent[],
    due: WorkDue,
  ): Promise<readonly [RoomOutput, readonly RoomDelivery[]]> {
    return Promise.all([
      routed.settled?.catch(() => ({ events: output })) ?? routed,
      due?.catch(() => []) ?? [],
    ]);
  }
}
