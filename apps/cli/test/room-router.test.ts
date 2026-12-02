import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { ConversationNote } from "../src/conversation-notes.js";
import type { RoomEvent } from "../src/room-events.js";
import { EXCHANGE_LIMIT, RoomRouter, type RoomContext } from "../src/room-router.js";

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
  { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
];

function context(agentId: string, sessions: Record<string, string>): RoomContext {
  return {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    agentId,
    team,
    sessions: new Map(Object.entries(sessions)),
  };
}

function said(text: string): HostedDecodedEvent[] {
  return [
    { kind: "status", event: "turn_started" },
    { kind: "start", content: { kind: "agent_message", text: "" }, createdAtMs: 1 },
    { kind: "delta", text },
    { kind: "finish" },
    { kind: "status", event: "turn_finished" },
  ];
}

function owner(text: string): HostedDecodedEvent[] {
  return [{ kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 }];
}

function router() {
  let id = 0;
  const room = new RoomRouter(
    () => 1_000_000,
    () => `dlv_${++id}`,
  );
  const sessions = { agt_elio: "s-elio", agt_ciel: "s-ciel" };
  room.know("s-elio", context("agt_elio", sessions));
  room.know("s-ciel", context("agt_ciel", sessions));
  return room;
}

describe("routing between a conversation's agents", () => {
  it("delivers mentions, shows them as the sender's, joins newcomers, and returns answers", () => {
    const room = router();
    expect(room.sent("s-elio", undefined, owner("Implement retries."))).toEqual(
      owner("Implement retries."),
    );

    const elio = room.observe("s-elio", said("@Ciel please implement retries."));
    expect(elio.deliveries).toEqual([
      expect.objectContaining({ deliveryId: "dlv_1", agentId: "agt_ciel", sessionId: "s-ciel" }),
    ]);
    const toCiel = elio.deliveries[0]?.text ?? "";
    expect(toCiel).toContain("[Lervo room] From Elio (Product Owner):");
    expect(toCiel).toContain("- Owner: Implement retries.");
    expect(toCiel).toContain("\n\n[Lervo room] Sent 1970-01-01 00:16:40Z. ");

    // The delivered turn shows as Elio's message, never as the owner's.
    expect(room.sent("s-ciel", "dlv_1", owner(toCiel))).toEqual([
      {
        kind: "item",
        content: { kind: "peer_message", from: "Elio", text: "@Ciel please implement retries." },
        createdAtMs: 1,
      },
    ]);

    // Asking Arin first keeps the answer to Elio owed, and tells Elio so once; Arin, without a
    // session, joins.
    const ciel = room.observe("s-ciel", said("Before I start: @Arin is Retry-After in seconds?"));
    expect(ciel.deliveries.map((item) => [item.agentId, item.sessionId])).toEqual([
      ["agt_arin", null],
      ["agt_elio", "s-elio"],
    ]);
    expect(ciel.deliveries[1]?.text).toContain("[Lervo room] Answer from Ciel (Developer):");
    expect(ciel.deliveries[1]?.text).toContain("Its answer to you is still owed");
    expect(ciel.deliveries[1]?.text).toContain("[Lervo room] Sent 1970-01-01 00:16:40Z. ");
    expect(ciel.events.at(-1)).toMatchObject({
      content: {
        kind: "lervo_notice",
        code: "room_joined",
        parameters: { agent: "Arin", by: "Ciel" },
      },
    });

    room.know(
      "s-arin",
      context("agt_arin", { ...{ agt_elio: "s-elio", agt_ciel: "s-ciel" }, agt_arin: "s-arin" }),
    );
    room.sent("s-arin", "dlv_2", owner(ciel.deliveries[0]?.text ?? ""));
    const arin = room.observe("s-arin", said("Seconds, but the sandbox omits it."));
    expect(arin.deliveries.map((item) => item.agentId)).toEqual(["agt_ciel"]);
    expect(arin.deliveries[0]?.text).toContain("[Lervo room] Answer from Arin (Researcher):");

    room.sent("s-ciel", arin.deliveries[0]?.deliveryId, owner(arin.deliveries[0]?.text ?? ""));
    // A second turn that asks another agent tells Elio nothing again.
    const again = room.observe("s-ciel", said("@Arin and on a 429 without the header?"));
    expect(again.deliveries.map((item) => item.agentId)).toEqual(["agt_arin"]);
    const done = room.observe("s-ciel", said("Implemented with a 2 s default."));
    expect(done.deliveries.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(done.deliveries[0]?.text).toContain("Continue your work with this answer.");
  });

  it("takes naming the agent that asked as the answer, so the exchange ends there", () => {
    const room = router();
    room.know("s-arin", context("agt_arin", { agt_elio: "s-elio", agt_arin: "s-arin" }));
    room.sent("s-elio", undefined, owner("Check the capital."));
    const asked = room.observe("s-elio", said("@Arin what is the capital of Australia?"));
    room.sent("s-arin", asked.deliveries[0]?.deliveryId, []);
    const answered = room.observe("s-arin", said("@Elio, it is Canberra."));
    expect(answered.deliveries.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(answered.deliveries[0]?.text).toContain("[Lervo room] Answer from Arin (Researcher):");
    room.sent("s-elio", answered.deliveries[0]?.deliveryId, []);
    // Elio owes Arin nothing, so telling the owner ends the exchange.
    expect(room.observe("s-elio", said("Arin says it is Canberra.")).deliveries).toEqual([]);
  });

  it("pauses at the exchange budget, asks the opener to summarize, and resumes on the owner's turn", () => {
    const room = router();
    room.sent("s-elio", undefined, owner("Discuss the plan."));
    let paused: ReturnType<RoomRouter["observe"]> | undefined;
    for (let turn = 0; turn <= EXCHANGE_LIMIT && paused === undefined; turn += 1) {
      const [session, mention] = turn % 2 === 0 ? ["s-elio", "@Ciel"] : ["s-ciel", "@Elio"];
      const answer = room.observe(session, said(`${mention} round ${turn}`));
      if (
        answer.events.some(
          (event) => event.kind === "item" && event.content.kind === "lervo_notice",
        )
      )
        paused = answer;
      else
        room.sent(session === "s-elio" ? "s-ciel" : "s-elio", answer.deliveries[0]?.deliveryId, []);
    }
    expect(paused?.events.at(-1)).toMatchObject({
      content: { code: "room_paused", parameters: { limit: EXCHANGE_LIMIT } },
    });
    expect(paused?.deliveries.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(paused?.deliveries[0]?.text).toContain("Summarize the exchange for the owner");
    // While paused, mentions deliver nothing; the owner's turn opens a new exchange.
    expect(room.observe("s-ciel", said("@Elio one more")).deliveries).toEqual([]);
    room.sent("s-elio", undefined, owner("Go on."));
    expect(room.observe("s-elio", said("@Ciel continue")).deliveries).toHaveLength(1);
  });

  it("opens a conversation an agent started, which shows who started it and from where", () => {
    const room = router();
    const start = {
      workspaceId: "wsp_new",
      agentId: "agt_ciel",
      title: "Fix retry budget",
      text: "Fix the retry budget.",
      preparedAt: "2026-11-27T00:00:00.000Z",
    };
    // A start of another agent is never this session's to open.
    expect(room.starts("s-ciel", [{ ...start, agentId: "agt_elio" }]).deliveries).toEqual([]);
    const opened = room.starts("s-ciel", [start]);
    expect(opened.events).toMatchObject([
      {
        content: {
          kind: "lervo_notice",
          code: "conversation_started",
          parameters: { agent: "Ciel", title: "Fix retry budget", workspace: "wsp_new" },
        },
      },
    ]);
    expect(opened.deliveries).toMatchObject([
      { workspaceId: "wsp_new", agentId: "agt_ciel", sessionId: null },
    ]);
    const text = opened.deliveries[0]?.text ?? "";
    expect(text).toContain("[Lervo room] From Ciel (Developer):\nFix the retry budget.");
    expect(text).toContain("You started this conversation for this work, and you lead it.");

    // The new session's first turn echoes the delivery.
    room.know("s-new", { ...context("agt_ciel", {}), workspaceId: "wsp_new" });
    const shown = room.sent("s-new", opened.deliveries[0]?.deliveryId, owner(text));
    expect(shown.map((event) => (event.kind === "item" ? event.content : null))).toEqual([
      {
        kind: "lervo_notice",
        code: "conversation_started_by",
        parameters: { agent: "Ciel", workspace: "wsp_1" },
      },
      {
        kind: "peer_message",
        from: "Ciel",
        text: "Fix the retry budget.",
        // Nothing in the new conversation repeats it, so it names where it came from.
        origin: { workspaceId: "wsp_1" },
      },
    ]);
  });

  it("hands a conversation it started to the teammate that leads it", () => {
    const room = router();
    const handed = room.starts("s-ciel", [
      {
        workspaceId: "wsp_handed",
        agentId: "agt_elio",
        startedBy: "agt_ciel",
        title: "Port the verifier",
        text: "Port the verifier.",
        preparedAt: "2026-11-27T00:00:00.000Z",
      },
    ]);
    // Ciel's turn delivers it, to Elio, who leads it.
    expect(handed.deliveries).toMatchObject([
      { workspaceId: "wsp_handed", agentId: "agt_elio", sessionId: null },
    ]);
    const text = handed.deliveries[0]?.text ?? "";
    expect(text).toContain("[Lervo room] From Ciel (Developer):\nPort the verifier.");
    expect(text).toContain("Ciel started this conversation for your work and handed it to you");
    // The lead's own start is never another session's to deliver.
    expect(
      room.starts("s-elio", [
        {
          workspaceId: "wsp_handed",
          agentId: "agt_elio",
          startedBy: "agt_ciel",
          title: "Port the verifier",
          text: "Port the verifier.",
          preparedAt: "2026-11-27T00:00:00.000Z",
        },
      ]).deliveries,
    ).toEqual([]);
  });

  it("sends a sub-conversation's report up to its starter, and the answer back down (ADR-0666)", () => {
    let id = 0;
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    // Elio started the sub-conversation wsp_sub from wsp_1 for Ciel, who leads it.
    room.know("s-elio", context("agt_elio", { agt_elio: "s-elio" }));
    room.know("s-ciel-sub", {
      ...context("agt_ciel", { agt_ciel: "s-ciel-sub" }),
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
    });

    const report = room.observe("s-ciel-sub", said("@Elio the retry budget is merged."));
    // The report goes up to Elio's conversation, and no copy of Elio joins the sub-conversation.
    expect(report.deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_1", agentId: "agt_elio", sessionId: null }),
    ]);
    expect(report.deliveries[0]?.text).toContain("reports from a sub-conversation");
    expect(report.deliveries[0]?.text).toContain("[Lervo room] Sent 1970-01-01 00:16:40Z. ");
    expect(report.events).toContainEqual(
      expect.objectContaining({
        content: {
          kind: "lervo_notice",
          code: "reported_to",
          parameters: { agent: "Elio", workspace: "wsp_1" },
        },
      }),
    );
    // Up there, the report opens with where it came from.
    const shown = room.sent("s-elio", report.deliveries[0]?.deliveryId, [
      {
        kind: "item",
        content: { kind: "user_message", text: report.deliveries[0]?.text ?? "" },
        createdAtMs: 1,
      },
    ]);
    expect(shown[0]).toMatchObject({
      content: { code: "reported_from", parameters: { agent: "Ciel", workspace: "wsp_sub" } },
    });

    // Elio's answer that names Ciel goes back down to the sub-conversation.
    const answer = room.observe("s-elio", said("@Ciel thanks, start the next layer."));
    expect(answer.deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_sub", agentId: "agt_ciel" }),
    ]);
    // A later mention of Ciel stays in Elio's conversation.
    const later = room.observe("s-elio", said("@Ciel one more thing."));
    expect(later.deliveries).toEqual([expect.objectContaining({ workspaceId: "wsp_1" })]);
  });

  it("crosses down only the answer in the turn the report started (ADR-0666)", () => {
    let id = 0;
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    // Elio started wsp_sub from wsp_1 for Ciel. Arin works in wsp_1 with Elio; Ciel does not.
    const parentSessions = { agt_elio: "s-elio", agt_arin: "s-arin" };
    room.know("s-elio", context("agt_elio", parentSessions));
    room.know("s-arin", context("agt_arin", parentSessions));
    room.know("s-ciel-sub", {
      ...context("agt_ciel", { agt_ciel: "s-ciel-sub" }),
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
    });
    const [report] = room.observe(
      "s-ciel-sub",
      said("@Elio the retry budget is merged."),
    ).deliveries;

    // Arin's mention of Ciel is not an answer to the report: it stays here, and Ciel joins.
    const arin = room.observe("s-arin", said("@Ciel which backoff did you pick?"));
    expect(arin.deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_1", agentId: "agt_ciel", sessionId: null }),
    ]);
    expect(arin.events).not.toContainEqual(
      expect.objectContaining({ content: expect.objectContaining({ code: "answered_to" }) }),
    );

    // The turn the report started answers it down below.
    room.sent("s-elio", report?.deliveryId, owner(report?.text ?? ""));
    const elio = room.observe("s-elio", said("@Ciel thanks, start the next layer."));
    expect(elio.deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_sub", agentId: "agt_ciel" }),
    ]);
  });

  it("answers each of two waiting reports below, in the turn each one starts", () => {
    let id = 0;
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    room.know("s-elio", context("agt_elio", { agt_elio: "s-elio" }));
    room.know("s-ciel-sub", {
      ...context("agt_ciel", { agt_ciel: "s-ciel-sub" }),
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
    });
    // Ciel reports twice while Elio works; both reports wait in Elio's queue.
    const [first] = room.observe("s-ciel-sub", said("@Elio retries are merged.")).deliveries;
    const [second] = room.observe("s-ciel-sub", said("@Elio backoff is merged.")).deliveries;
    for (const report of [first, second]) {
      room.sent("s-elio", report?.deliveryId, owner(report?.text ?? ""));
      const answer = room.observe("s-elio", said("@Ciel thanks."));
      expect(answer.deliveries).toEqual([
        expect.objectContaining({ workspaceId: "wsp_sub", agentId: "agt_ciel" }),
      ]);
    }
    // Both reports are answered, so a later mention stays here.
    expect(room.observe("s-elio", said("@Ciel one more thing.")).deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_1", agentId: "agt_ciel" }),
    ]);
  });

  it("keeps a new request to a reporter in the conversation it was asked in", () => {
    let id = 0;
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    // As on 2026-12-01: Ciel reported up to Elio, and Elio then asks Ciel for other work in a
    // turn that Arin's message started.
    const parentSessions = { agt_elio: "s-elio", agt_arin: "s-arin" };
    room.know("s-elio", context("agt_elio", parentSessions));
    room.know("s-arin", context("agt_arin", parentSessions));
    room.know("s-ciel-sub", {
      ...context("agt_ciel", { agt_ciel: "s-ciel-sub" }),
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
    });
    room.observe("s-ciel-sub", said("@Elio the retry budget is merged."));
    const [fromArin] = room.observe(
      "s-arin",
      said("@Elio PR 12 is ready for a review."),
    ).deliveries;
    room.sent("s-elio", fromArin?.deliveryId, owner(fromArin?.text ?? ""));
    const elio = room.observe("s-elio", said("@Ciel please review PR 12."));
    // The request stays here, where Ciel joins, and never reaches Ciel's session below. Arin,
    // whom Elio still owes an answer, hears the turn as progress.
    expect(elio.deliveries.filter((item) => item.agentId === "agt_ciel")).toEqual([
      expect.objectContaining({ workspaceId: "wsp_1", agentId: "agt_ciel", sessionId: null }),
    ]);
  });

  it("answers a report below even when the reporter also works in the parent conversation", () => {
    let id = 0;
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    const parentSessions = { agt_elio: "s-elio", agt_ciel: "s-ciel" };
    room.know("s-elio", context("agt_elio", parentSessions));
    room.know("s-ciel", context("agt_ciel", parentSessions));
    room.know("s-ciel-sub", {
      ...context("agt_ciel", { agt_ciel: "s-ciel-sub" }),
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
    });
    const [report] = room.observe(
      "s-ciel-sub",
      said("@Elio the retry budget is merged."),
    ).deliveries;
    room.sent("s-elio", report?.deliveryId, owner(report?.text ?? ""));
    // The owner's words written into the running turn leave it the report's answer.
    room.sent("s-elio", undefined, owner("Also check the release notes."));
    const elio = room.observe("s-elio", said("@Ciel thanks, start the next layer."));
    expect(elio.deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_sub", agentId: "agt_ciel" }),
    ]);
    // Elio's next turn, which Ciel's question here started, answers Ciel here.
    const [asked] = room.observe("s-ciel", said("@Elio which release takes it?")).deliveries;
    room.sent("s-elio", asked?.deliveryId, owner(asked?.text ?? ""));
    expect(room.observe("s-elio", said("@Ciel v0.76.0.")).deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_1", agentId: "agt_ciel", sessionId: "s-ciel" }),
    ]);
  });

  it("records a crossing as a mention of the conversation it goes to, and closes it there", () => {
    let id = 0;
    const recorded: RoomEvent[] = [];
    const notes: ConversationNote[] = [];
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
      (_root, events) => void recorded.push(...events),
      (note) => void notes.push(note),
    );
    const stored = { repositoryRoot: "/repo", provider: "claude" };
    room.know("s-elio", { ...context("agt_elio", { agt_elio: "s-elio" }), ...stored });
    room.know("s-ciel-sub", {
      ...context("agt_ciel", { agt_ciel: "s-ciel-sub" }),
      ...stored,
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
    });
    const [report] = room.observe("s-ciel-sub", said("@Elio retries are merged.")).deliveries;
    expect(recorded).toEqual([
      expect.objectContaining({
        type: "room.mention.recorded",
        payload: expect.objectContaining({
          workspaceId: "wsp_1",
          fromAgentId: "agt_ciel",
          toAgentId: "agt_elio",
          depth: 1,
        }),
      }),
    ]);
    // Elio's turn that the report started holds its receipt, and its end writes Elio's note in
    // the conversation that took the report.
    room.sent("s-elio", report?.deliveryId, owner(report?.text ?? ""));
    expect(recorded.map((event) => event.type)).toEqual([
      "room.mention.recorded",
      "room.mention.delivered",
    ]);
    room.observe("s-elio", said("@Ciel thanks."));
    expect(notes).toEqual([expect.objectContaining({ agentId: "agt_elio", workspaceId: "wsp_1" })]);
  });

  it("keeps the progress of a turn that asks another agent out of the parent conversation", () => {
    // A sub-conversation that Elio started from another conversation and takes part in.
    const inSub = (agentId: string): RoomContext => ({
      ...context(agentId, { agt_elio: "s-elio", agt_ciel: "s-ciel" }),
      workspaceId: "wsp_sub",
      parent: { workspaceId: "wsp_parent", startedBy: "agt_elio" },
    });
    let id = 0;
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    room.know("s-elio", inSub("agt_elio"));
    room.know("s-ciel", inSub("agt_ciel"));
    const [toCiel] = room.observe("s-elio", said("@Ciel please implement retries.")).deliveries;
    room.sent("s-ciel", toCiel?.deliveryId, owner(toCiel?.text ?? ""));
    // A turn that only asks Arin wakes no one in the parent conversation.
    const asked = room.observe("s-ciel", said("@Arin is Retry-After in seconds?"));
    expect(asked.deliveries.map((item) => [item.workspaceId, item.agentId])).toEqual([
      ["wsp_sub", "agt_arin"],
    ]);
    // The turn that asks no one still reports to the agent that started the sub-conversation.
    const done = room.observe("s-ciel", said("Implemented with a 2 s default."));
    expect(done.deliveries.map((item) => [item.workspaceId, item.agentId])).toEqual([
      ["wsp_parent", "agt_elio"],
    ]);
  });

  it("leaves a session outside any conversation untouched", () => {
    const room = router();
    const events = said("@Ciel hello");
    expect(room.observe("s-unknown", events)).toEqual({ events, deliveries: [], later: [] });
  });
});
