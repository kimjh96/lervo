// The core link's decoders and the work records (ADR-0700): what a decoder says of a session's turn
// goes to the work link, and the turns the records ask for ride the answer.
import {
  reportsBackground,
  reportsTurnEnds,
  type HostedBackgroundTask,
  type HostedDecodedEvent,
  type HostedStreamDecoder,
} from "@lervo/adapter-contract";

import { type WatchTurns } from "./core-link-turn-push.js";
import type { RoomDelivery } from "./room-delivery.js";
import { isDeliveredTurn } from "./room-envelope.js";
import type { RoomOutput } from "./room-link-ports.js";
import type { WorkLink } from "./work-link.js";

export type WorkDue = Promise<readonly RoomDelivery[]> | null;

export class CoreLinkWork {
  constructor(
    /** Absent, this core keeps no records and starts no turns. */
    private readonly link: WorkLink | undefined,
    private readonly track: (task: Promise<void>) => void,
  ) {}

  /** How an app watches the turns the core starts by itself. */
  watchTurns(): WatchTurns | undefined {
    const { link } = this;
    return link === undefined ? undefined : (push, sessions) => link.watch(push, sessions);
  }

  /** The owner's words are the ones no delivery carried and no agent wrote. */
  sent(sessionId: string | undefined, deliveryId: string | undefined, text: string): void {
    if (sessionId === undefined) return;
    this.link?.sent(sessionId, deliveryId, deliveryId === undefined && !isDeliveredTurn(text));
  }

  interrupted(sessionId: string | undefined): void {
    if (sessionId !== undefined) this.link?.interrupted(sessionId);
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
