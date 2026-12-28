// A `decoder.decoded` answer as the session host receives it (ADE core link, "Decoders"): each
// conversation item annotated and never with a shell output, and the bytes, the deliveries, and
// the background work and the turn's activity only when there are any.
import type {
  HostedBackgroundTask,
  HostedDecodedContent,
  HostedDecodedEvent,
  HostedTurnActivity,
} from "@lervo/adapter-contract";

import { withoutShellOutput } from "./lervo-command-detail.js";
import { withRecordedSender } from "./room-transcript-content.js";
import type { RoomDelivery } from "./room-delivery.js";

/** What a `decoder.decoded` answer carries besides its events. */
export interface DecodedExtras {
  readonly input?: string | undefined;
  /** The bytes that stop a turn, only for the opening of a decoder that asked for them. */
  readonly stopInput?: string | undefined;
  /** The session runs on outdated settings, only for an opening that asked (ADR-1065). */
  readonly settingsOutdated?: boolean | undefined;
  readonly deliveries?: readonly RoomDelivery[] | undefined;
  /** The provider's background tasks, only when the decoder's output changed them. */
  readonly background?: readonly HostedBackgroundTask[] | null;
  /** What the turn does now, only when the decoder's output changed it. */
  readonly activity?: HostedTurnActivity | null;
}

/**
 * An item as the session host receives it: annotated, never with a shell output, and with a peer
 * message's sender only when the core named it from its record.
 */
export function shownContent(
  content: HostedDecodedContent,
  annotate: ((content: HostedDecodedContent) => HostedDecodedContent) | undefined,
): HostedDecodedContent {
  const recorded = withRecordedSender(content);
  return withoutShellOutput(annotate?.(recorded) ?? recorded);
}

/** The answer's line, with `annotate` applied to every item before its shell output is dropped. */
export function decodedAnswer(
  id: number,
  events: readonly HostedDecodedEvent[],
  annotate: ((content: HostedDecodedContent) => HostedDecodedContent) | undefined,
  extras: DecodedExtras = {},
): string {
  const { input, stopInput, settingsOutdated, deliveries, background, activity } = extras;
  return JSON.stringify({
    kind: "decoder.decoded",
    id,
    events: events.map((event) =>
      event.kind === "item" || event.kind === "start"
        ? { ...event, content: shownContent(event.content, annotate) }
        : event,
    ),
    ...(input === undefined ? {} : { input }),
    ...(stopInput === undefined ? {} : { stopInput }),
    ...(settingsOutdated === true ? { settingsOutdated } : {}),
    ...(deliveries === undefined || deliveries.length === 0 ? {} : { deliveries }),
    ...(background === undefined || background === null
      ? {}
      : { background: { tasks: background } }),
    ...(activity === undefined || activity === null ? {} : { activity }),
  });
}
