import type { ConversationItem } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { useAgentStore } from "../src/features/agents/model";
import { stillOpens } from "../src/features/conversation/model/opening";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { openWithNames } from "../src/features/conversation/model/speaker-names";
import { useConversationStore } from "../src/features/conversation/model/store";

const PROJECT = "prj_here";
const reply: ConversationItem = {
  kind: "agent_message",
  itemId: "i1",
  createdAtMs: 1,
  state: "complete",
  text: "Done.",
};
const crossed: ConversationItem = {
  kind: "peer_message",
  itemId: "i0",
  createdAtMs: 0,
  state: "complete",
  from: "Ada",
  text: "Look at this.",
};
const MEMBER = {
  agentId: "agt_ben",
  sessionId: "ses_ben",
  window: { items: [reply], hasEarlier: false, hasLater: false },
};

/** Brings the lead's page, as the controller does. */
const leadReads = (...items: ConversationItem[]) =>
  useConversationStore.setState({
    sessionId: "ses_lead",
    window: { items, hasEarlier: false, hasLater: false },
  });
const joins = () => useRoomStore.setState({ members: { [MEMBER.sessionId]: MEMBER } });
/** Shows the list of `projectId`, as its answer does. */
const answers = (projectId: string) =>
  useAgentStore.setState({ projectId, loaded: true, failure: null });

beforeEach(() => {
  useConversationStore.setState(useConversationStore.getInitialState());
  useRoomStore.setState(useRoomStore.getInitialState());
  useAgentStore.setState(useAgentStore.getInitialState());
  answers("prj_before");
});

// The names came a second after the rows and carried them all up at once (pli_064d5f30).
describe("the names a conversation opens with", () => {
  it("waits for the project's agents when others joined it", () => {
    openWithNames(PROJECT);
    joins();
    leadReads(reply);
    expect(stillOpens()).toBe(true);
    useAgentStore.setState({ asks: 7 });
    expect(stillOpens()).toBe(true);
    answers(PROJECT);
    expect(stillOpens()).toBe(false);
  });

  it("waits while a failed list is asked again, and no longer than its last try", () => {
    openWithNames(PROJECT);
    joins();
    leadReads(reply);
    useAgentStore.setState({ projectId: PROJECT, loaded: false, failure: null });
    expect(stillOpens()).toBe(true);
    useAgentStore.setState({ failure: "core_unreachable" });
    expect(stillOpens()).toBe(false);
  });

  // A core that did not answer left the conversation empty for minutes (Orin, pli_fae9f1d0).
  it("shows the rows without names once the wait is over", () => {
    const waits: { ms: number; run: () => void }[] = [];
    let left = 0;
    const after = (ms: number, run: () => void) => {
      waits.push({ ms, run });
      return () => (left += 1);
    };
    openWithNames(PROJECT, { withinMs: 2_000, after });
    joins();
    leadReads(reply);
    expect(stillOpens()).toBe(true);
    expect(waits.map(({ ms }) => ms)).toEqual([2_000]);
    waits[0]?.run();
    expect(stillOpens()).toBe(false);
    expect(left).toBe(1);
  });

  it("waits for them when a message crossed into it", () => {
    openWithNames(PROJECT);
    leadReads(crossed, reply);
    expect(stillOpens()).toBe(true);
    answers(PROJECT);
    expect(stillOpens()).toBe(false);
  });

  it("shows a conversation of one agent as soon as its rows are read", () => {
    openWithNames(PROJECT);
    expect(stillOpens()).toBe(true);
    leadReads(reply);
    expect(stillOpens()).toBe(false);
    // An agent that joins later takes its place in the conversation already shown.
    joins();
    expect(stillOpens()).toBe(false);
  });

  it("waits for no list that already answered, and hides no rows already shown", () => {
    answers(PROJECT);
    openWithNames(PROJECT);
    expect(useRoomStore.getState().naming).toBe(false);
    answers("prj_before");
    joins();
    leadReads(reply);
    openWithNames(PROJECT);
    expect(stillOpens()).toBe(false);
  });

  it("goes on showing the rows of an open that failed once it recovers", () => {
    openWithNames(PROJECT);
    joins();
    leadReads(reply);
    useConversationStore.setState({
      error: { code: "session_start_failed", process: null, step: "resume" },
    });
    useConversationStore.setState({ error: null });
    expect(stillOpens()).toBe(false);
  });

  it("ends with the conversation", () => {
    const stop = openWithNames(PROJECT);
    joins();
    leadReads(reply);
    stop();
    expect(useRoomStore.getState().naming).toBe(false);
  });
});
