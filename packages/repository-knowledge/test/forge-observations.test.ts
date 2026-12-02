import { describe, expect, it } from "vitest";

import {
  closeHookObservations,
  forgeCallWindow,
  EMPTY_FORGE_OBSERVATION_LOG,
  FORGE_OBSERVATION_LIMIT,
  hookObservations,
  observedForgeEvents,
  parseForgeObservation,
  retainForgeObservations,
  reviewCommentsOn,
  type ForgeObservation,
  type ForgeObservationLog,
  unknownSessionWindow,
} from "../src/index.js";

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const anchor = { kind: "pull_request", repository: "kimjh96/lervo", number: 908 } as const;
const pullRequest = { repository: "kimjh96/lervo", number: 908 };
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();
const now = new Date(Date.UTC(2026, 11, 1, 10, 10, 0));
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

const hook = (agentId: string | null, occurredAt: string, number = 908): ForgeObservation => ({
  anchor: { ...anchor, number },
  event: "review_commented",
  agentId,
  source: "hook",
  occurredAt,
});
const poll = (
  occurredAt: string,
  ownAccount = true,
  forgeId = `PRR_${occurredAt.replace(/\W/gu, "")}`,
): ForgeObservation => ({
  anchor,
  event: "review_commented",
  agentId: null,
  source: "poll",
  occurredAt,
  forgeId,
  ownAccount,
});
const log = (
  observations: ForgeObservation[],
  overrides: Partial<ForgeObservationLog> = {},
): ForgeObservationLog => ({ ...EMPTY_FORGE_OBSERVATION_LOG, observations, ...overrides });

describe("forge observations", () => {
  it("records a command's events once their pull request or tag is known", () => {
    const events = observedForgeEvents("gh pr review 908 --approve && gh pr merge feature/x", {
      repository: "kimjh96/lervo",
      agentId: juno,
      occurredAt: at(1),
    });
    expect(hookObservations(events)).toEqual([hook(juno, at(1))]);
  });

  it("reads back only well-formed records, with no other field", () => {
    const record = poll(at(3));
    expect(parseForgeObservation(JSON.parse(JSON.stringify({ ...record, body: "x" })))).toEqual(
      record,
    );
    for (const broken of [
      { ...record, source: "transcript" },
      { ...record, agentId: "LERVO_AGENT_ID" },
      { ...record, occurredAt: "yesterday" },
      { ...record, anchor: { kind: "pull_request", repository: "o/r", number: 0 } },
      { ...record, event: "ci_completed" },
      null,
    ])
      expect(parseForgeObservation(broken)).toBeNull();
  });
});

describe("the observation log's bound", () => {
  it("keeps a polled review once, and nothing older than 7 days", () => {
    const kept = retainForgeObservations(log([poll(at(1))]), [poll(at(1)), poll(at(2))], now);
    expect(kept.observations.map((record) => record.occurredAt)).toEqual([at(1), at(2)]);
    const aged = retainForgeObservations(log([hook(juno, daysAgo(8))]), [hook(juno, at(5))], now);
    expect(aged.observations).toEqual([hook(juno, at(5))]);
    // The dropped hook record moves the watermark to its end.
    expect(aged.hookEvictedThrough).toBe(daysAgo(8));
  });

  it("keeps a hook record after the oldest open review wait's since past 7 days, under the cap", () => {
    const open = log([hook(juno, daysAgo(8)), poll(daysAgo(8))], { keepHooksAfter: daysAgo(9) });
    expect(retainForgeObservations(open, [], now).observations).toEqual([hook(juno, daysAgo(8))]);
  });

  it("drops the oldest first at 512 records, protected or not", () => {
    const many = Array.from({ length: FORGE_OBSERVATION_LIMIT + 2 }, (_, index) =>
      hook(
        juno,
        new Date(now.getTime() - (FORGE_OBSERVATION_LIMIT + 2 - index) * 1000).toISOString(),
      ),
    );
    const kept = retainForgeObservations(log([], { keepHooksAfter: daysAgo(1) }), many, now);
    expect(kept.observations).toHaveLength(FORGE_OBSERVATION_LIMIT);
    expect(kept.observations[0]).toEqual(many[2]);
  });

  it("closes a tool call's open records at its end, and leaves others open", () => {
    const started = hookObservations(
      observedForgeEvents("gh pr comment 908 -b x", {
        repository: "kimjh96/lervo",
        agentId: juno,
        occurredAt: at(1),
      }),
      "toolu_1",
    );
    expect(started).toEqual([{ ...hook(juno, at(1)), toolUseId: "toolu_1" }]);
    const other = { ...hook(orin, at(2)), toolUseId: "toolu_2" };
    expect(closeHookObservations([...started, other], "toolu_1", at(9))).toEqual([
      { ...started[0], endedAt: at(9) },
      other,
    ]);
  });
});

describe("review comment attribution", () => {
  const on = (observations: ForgeObservation[]) => reviewCommentsOn(log(observations), pullRequest);
  const started = (agentId: string | null, start: string, end?: string): ForgeObservation => ({
    ...hook(agentId, start),
    toolUseId: `toolu_${start.replace(/\W/gu, "")}`,
    ...(end === undefined ? {} : { endedAt: end }),
  });

  it("names the agent whose command was running when the forge made the comment", () => {
    expect(
      on([poll(at(10)), poll(at(30)), started(juno, at(8), at(12)), started(orin, at(28), at(31))]),
    ).toEqual([
      { at: at(10), authorAgentId: juno },
      { at: at(30), authorAgentId: orin },
    ]);
  });

  it("matches a comment in a chain that ran longer than two minutes", () => {
    // `gh pr comment 908 -b x && gh pr checks 908 --watch`: the comment at its start, the end at 9m.
    const minutes = (value: number) => new Date(Date.parse(at(0)) + value * 60_000).toISOString();
    expect(on([poll(minutes(0.5)), started(juno, at(0), minutes(9))])).toEqual([
      { at: minutes(0.5), authorAgentId: juno },
    ]);
    // While the chain still runs, its open record matches too.
    expect(on([poll(minutes(5)), started(juno, at(0))])).toEqual([
      { at: minutes(5), authorAgentId: juno },
    ]);
  });

  it("takes a shared-account comment no agent could have made as someone else's", () => {
    // The owner's review on the web: no record and no window of any agent then.
    expect(on([poll(at(10))])).toEqual([{ at: at(10), authorAgentId: null, sharedAccount: true }]);
    // A command that ended before it, or an open one past its 15 minutes, names nothing.
    const late = new Date(Date.parse(at(0)) + 20 * 60_000).toISOString();
    expect(on([poll(at(40)), started(juno, at(0), at(20))])).toEqual([
      { at: at(40), authorAgentId: null, sharedAccount: true },
    ]);
    expect(on([poll(late), started(juno, at(0))])).toEqual([
      { at: late, authorAgentId: null, sharedAccount: true },
    ]);
  });

  it("calls a shared-account comment unattributed while an agent's execution window was open", () => {
    // The holder's own comment through a call the reader could not read, such as `curl`.
    const curl = forgeCallWindow(juno, at(5), "toolu_curl");
    expect(on([poll(at(10)), curl])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
    // The owner's web review while that window is open cannot be told from it either.
    expect(on([poll(at(10)), { ...curl, endedAt: at(30) }])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
    // Once it closed, a later review is someone else's; the owner's own window hides nothing.
    expect(on([poll(at(50)), { ...curl, endedAt: at(30) }, forgeCallWindow(null, at(45))])).toEqual(
      [{ at: at(50), authorAgentId: null, sharedAccount: true }],
    );
  });

  it("calls a shared-account comment unattributed when the bound dropped a record that could name it", () => {
    const kept = retainForgeObservations(log([]), [started(juno, daysAgo(8), daysAgo(8))], now);
    expect(kept.hookEvictedThrough).toBe(daysAgo(8));
    const again = { ...kept, observations: [poll(daysAgo(8)), poll(at(10))] };
    expect(reviewCommentsOn(again, pullRequest)).toEqual([
      { at: daysAgo(8), authorAgentId: null, unattributed: true },
      { at: at(10), authorAgentId: null, sharedAccount: true },
    ]);
  });

  it("counts a hook record only through a polled comment it names", () => {
    // `gh pr review 908 --approve; echo done` exited 0 but posted nothing: no comment at all.
    expect(on([started(orin, at(5), at(6))])).toEqual([]);
  });

  it("passes another account's comment as anyone's", () => {
    expect(on([poll(at(10), false), started(juno, at(9), at(11))])).toEqual([
      { at: at(10), authorAgentId: null },
    ]);
  });

  it("takes a comment only the owner's terminal was posting then as someone else's", () => {
    // The owner's own terminal has no agent: with no agent's window open, its comment ends a wait.
    expect(on([poll(at(10)), started(null, at(9), at(11))])).toEqual([
      { at: at(10), authorAgentId: null, sharedAccount: true },
    ]);
  });

  it("calls the owner terminal's comment unattributed while an agent's window was open", () => {
    const window = { ...forgeCallWindow(juno, at(5), "toolu_curl"), endedAt: at(20) };
    expect(on([poll(at(10)), started(null, at(9), at(11)), window])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
  });

  it("calls a comment unattributed when an agent and the owner's terminal were both posting", () => {
    expect(on([poll(at(10)), started(null, at(9), at(11)), started(juno, at(8), at(12))])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
  });

  it("takes neither author when two agents' commands overlap on the pull request", () => {
    // Juno's example: B's `gh pr review` runs 0-5 s and its review lands at 3 s; holder A's
    // `gh pr comment ... && gh pr checks --watch` starts at 2 s and its comment lands at 4 s.
    const b = started(orin, at(0), at(5));
    const a = started(juno, at(2));
    expect(on([poll(at(3)), poll(at(4)), b, a])).toEqual([
      { at: at(3), authorAgentId: null, unattributed: true },
      { at: at(4), authorAgentId: null, unattributed: true },
    ]);
  });

  it("gives every comment of one command to its agent, however many the command made", () => {
    // Juno's case: A's open command makes two comments; B's command runs more than 10 s from both.
    const a = started(juno, at(0));
    expect(on([poll(at(10)), poll(at(20)), a, started(orin, at(31), at(34))])).toEqual([
      { at: at(10), authorAgentId: juno },
      { at: at(20), authorAgentId: juno },
    ]);
    // B's command ending 4 s after the first comment is within the clock skew of both: neither.
    expect(on([poll(at(10)), poll(at(20)), a, started(orin, at(11), at(14))])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
      { at: at(20), authorAgentId: null, unattributed: true },
    ]);
  });

  it("names no author while the holder's window closed within the clock skew", () => {
    // Orin's case: the holder's window closed 3 s before the comment, which falls inside another
    // agent's record: the forge's clock may be 3 s ahead, so the comment may be the holder's.
    const window = { ...forgeCallWindow(juno, at(0), "toolu_curl"), endedAt: at(9) };
    expect(on([poll(at(12)), window, started(orin, at(10), at(14))])).toEqual([
      { at: at(12), authorAgentId: null, unattributed: true },
    ]);
    // Past the skew, the other agent's record names it.
    expect(on([poll(at(25)), window, started(orin, at(20), at(30))])).toEqual([
      { at: at(25), authorAgentId: orin },
    ]);
  });

  it("weighs every record within the clock skew, not only the nearest", () => {
    // Juno's examples. A ran 0-5 s and the forge stamped A's comment at 8 s; Orin ran 7-12 s.
    expect(on([poll(at(8)), started(juno, at(0), at(5)), started(orin, at(7), at(12))])).toEqual([
      { at: at(8), authorAgentId: null, unattributed: true },
    ]);
    // The owner's terminal ran across the comment; A's record ended 4 s before it.
    expect(on([poll(at(10)), started(null, at(8), at(12)), started(juno, at(0), at(6))])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
  });

  it("gives a holder both comments one closed record spans", () => {
    const loop = 'for f in a.md b.md; do gh pr comment 908 -F "$f"; done';
    expect(
      observedForgeEvents(loop, { repository: "o/r", agentId: juno, occurredAt: at(0) }).map(
        (event) => [event.event, event.target],
      ),
    ).toEqual([["review_commented", { kind: "pull_request", repository: "o/r", number: 908 }]]);
    // Orin's case: `for f in a.md b.md; do gh pr comment 908 -F "$f"; done`, 0-40 s.
    expect(on([poll(at(10)), poll(at(20)), started(juno, at(0), at(40))])).toEqual([
      { at: at(10), authorAgentId: juno },
      { at: at(20), authorAgentId: juno },
    ]);
  });

  it("leaves a comment unattributed beside a window of a session whose agent is unknown", () => {
    const unknown = { ...unknownSessionWindow(at(5), "toolu_x"), endedAt: at(30) };
    expect(on([poll(at(10)), unknown])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
    // Even beside an agent's own record on the pull request.
    expect(on([poll(at(10)), unknown, started(juno, at(8), at(12))])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
    // It survives the file.
    expect(parseForgeObservation(JSON.parse(JSON.stringify(unknown)))).toEqual(unknown);
    expect(parseForgeObservation({ ...poll(at(10)), sessionUnknown: true })).toBeNull();
  });

  it("names no author from an agent's execution window alone", () => {
    const curl = { ...forgeCallWindow(juno, at(5), "toolu_curl"), endedAt: at(30) };
    expect(on([poll(at(10)), curl])).toEqual([
      { at: at(10), authorAgentId: null, unattributed: true },
    ]);
    // The agent's own record beside its own window still names it.
    expect(on([poll(at(10)), curl, started(juno, at(8), at(12))])).toEqual([
      { at: at(10), authorAgentId: juno },
    ]);
  });

  it("gives each comment its own author when the commands do not overlap", () => {
    const b = started(orin, at(0), at(5));
    const a = started(juno, at(30));
    expect(on([poll(at(3)), poll(at(34)), b, a])).toEqual([
      { at: at(3), authorAgentId: orin },
      { at: at(34), authorAgentId: juno },
    ]);
  });

  it("gives a record written only at a command's end the two minutes before it", () => {
    expect(on([poll(at(10)), hook(juno, at(100))])).toEqual([{ at: at(10), authorAgentId: juno }]);
    expect(on([poll(at(10)), hook(juno, at(200))])).toEqual([
      { at: at(10), authorAgentId: null, sharedAccount: true },
    ]);
  });
});
