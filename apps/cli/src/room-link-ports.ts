// What the core link's room side is given and answers (Lervo ADE rooms, "The core link and the
// session host"): what a decoder's session host reads, what keeps a room's answers across a
// restart, and what a decoder's answer carries.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { ConversationTitle } from "./room-conversation-title.js";
import type { ReadHeldMessage } from "./room-held-text.js";
import type { ProgressEvidence } from "./room-progress-evidence.js";
import type { DeliveredTurnEnd } from "./room-recovery.js";
import type { RoomDelivery } from "./room-router.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import type { RoutingFile } from "./room-routing-store.js";

/** What a decoder's session host reads: deliveries (ADR-0657) and a peer's origin (ADR-0670). */
export const roomReads = (request: Readonly<Record<string, unknown>>) =>
  [request.deliveries === true, request.peerOrigin === true] as const;

/**
 * What lets a room's answers outlive the resident process (Lervo ADE rooms, "Answers across a
 * restart"): the routing state's file, and a reader of a delivered turn's own transcript.
 */
export interface RoomKept {
  readonly file: RoutingFile;
  readonly readTurn: (turn: DeliveredTurn) => Promise<DeliveredTurnEnd | null>;
  /** Whether the resident process a claim names still runs; the system's word by default. */
  readonly alive?: (holder: string) => boolean;
  /** Reads a message the exchange held back from its sender's transcript, after a restart. */
  readonly readHeld?: ReadHeldMessage;
  /** Names the conversations a waited batch's messages came from. */
  readonly title?: ConversationTitle;
  /** The evidence of progress loop detection reads; absent, a streak alone finds a loop. */
  readonly evidence?: ProgressEvidence;
}

/** What a decoder's answer carries for the room: the events to show, and turns for other agents. */
export interface RoomOutput {
  events: readonly HostedDecodedEvent[];
  deliveries?: RoomDelivery[];
  /**
   * The whole answer, when the output ends a delivered turn whose claim the routing state's
   * file has to confirm: the answer waits for it and then carries what the turn sets off.
   */
  settled?: Promise<RoomOutput>;
}
