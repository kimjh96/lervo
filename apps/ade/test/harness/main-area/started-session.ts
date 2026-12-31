// An agent whose session starts in the open conversation: what it said first lands with the page the
// app's own reads of a joined session bring, not as a live item.
import type { ConversationItem } from "@lervo/session-host-contract";

import { RoomMembers } from "../../../src/features/conversation/model/room-members";
import type { SessionHost } from "../../../src/ports";

import { words } from "./conversation-items";

const LEAD = "agt_lead";
const STARTED = { agentId: "agt_started", sessionId: "ses_started" };
/** How many paragraphs it said first: a row far taller than a frame of its opening shows. */
const PARAGRAPHS = 8;

let followed: RoomMembers | null = null;

const said = (at: number, text: string): ConversationItem => ({
  kind: "agent_message",
  itemId: `started_${at}`,
  createdAtMs: at,
  state: "complete",
  text,
});

/** A session host whose one session runs and whose newest page holds `items`. */
function hostOf(items: readonly ConversationItem[]): SessionHost {
  const page = { kind: "conversation.page", requestId: "req_started", ...STARTED, items };
  const host: Pick<
    SessionHost,
    "connection" | "post" | "request" | "send" | "onMessage" | "onState"
  > = {
    connection: "connected",
    post: async () => "req_attach",
    request: async () => ({ ...page, hasEarlier: false, hasLater: false }) as never,
    send: async () => undefined as never,
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  };
  return host as SessionHost;
}

/** Starts the session of an agent that joins now and said a long message `at`. */
function startSession(at: number): void {
  followed?.close();
  const text = Array.from({ length: PARAGRAPHS }, () => words(3)).join("\n\n");
  followed = new RoomMembers(
    hostOf([said(at, text)]),
    LEAD,
    () => true,
    () => false,
  );
  followed.follow([STARTED]);
}

/** What a driver does with an agent whose session starts. */
export const startedSession = { startSession };
