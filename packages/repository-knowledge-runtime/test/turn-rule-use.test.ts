// ADR-0898: a turn's rule records are its own session's, from its prompt up to the next one, with the
// observation that settled each delivery, wherever in the store that observation was recorded.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { expect, it } from "vitest";

import { scanTurnRuleUse, type TurnRuleUseWindow } from "../src/index.js";

const rule = (letter: string) => `rule_${letter.repeat(24)}`;
const observable = (adapter: string) => adapter === "claude";
const minute = (at: number) => new Date(Date.UTC(2026, 11, 22, 0, at)).toISOString();
type Stored = { seq: number; type: string; payload: Record<string, unknown> };

/** An event store that answers `list` as the real one does: after a sequence, by type, one page. */
function store(events: Stored[]) {
  const reads: number[] = [];
  const storage = {
    events: {
      list: ({ afterSeq, limit, types }: { afterSeq: number; limit: number; types: string[] }) => {
        reads.push(afterSeq);
        return events
          .filter((event) => event.seq > afterSeq && types.includes(event.type))
          .slice(0, limit);
      },
    },
  } as unknown as Pick<KnowledgeStoreStorage, "events">;
  return { storage, reads };
}
const delivered = (
  seq: number,
  at: number,
  turnDigest: string,
  fields: Record<string, unknown>,
  sessionDigest = "mine",
): Stored => ({
  seq,
  type: "knowledge.delivery.recorded",
  payload: {
    sessionDigest,
    turnDigest,
    adapter: "claude",
    loadedRuleIds: [],
    occurredAt: minute(at),
    ...fields,
  },
});
const observed = (
  seq: number,
  turnDigest: string,
  observedRuleIds: string[],
  sessionDigest = "mine",
): Stored => ({
  seq,
  type: "knowledge.delivery.observed",
  payload: { sessionDigest, turnDigest, observedRuleIds, occurredAt: minute(59) },
});
const acknowledged = (seq: number, at: number, appliedRuleIds: string[], session = "mine") => ({
  seq,
  type: "knowledge.delivery.acknowledged",
  payload: { sessionDigest: session, appliedRuleIds, occurredAt: minute(at) },
});
const turn = (fields: Partial<TurnRuleUseWindow> = {}): TurnRuleUseWindow => ({
  contextEventId: "evt_turn",
  sessionDigest: "mine",
  afterSeq: 10,
  from: minute(10),
  stoppedAt: minute(15),
  before: minute(20),
  ...fields,
});

it("joins a turn's deliveries to the observations recorded after it ended", () => {
  const { storage } = store([
    delivered(11, 11, "one", { loadedRuleIds: [rule("b"), rule("a")] }),
    delivered(12, 12, "two", { ruleForms: [{ ruleId: rule("c"), form: "full" }] }),
    acknowledged(13, 13, [rule("a")]),
    observed(40, "one", [rule("a")]),
  ]);
  expect(scanTurnRuleUse(storage, [turn()], observable).get("evt_turn")).toEqual({
    deliveredRuleIds: [rule("a"), rule("b"), rule("c")],
    observedRuleIds: [rule("a")],
    appliedRuleIds: [rule("a")],
    unsettledDeliveries: 1,
    unobservableDeliveries: 0,
  });
});

it("tells a delivery no observer can settle from one still waiting, unless it was settled", () => {
  const codex = { adapter: "codex", loadedRuleIds: [rule("a")] };
  const { storage } = store([
    delivered(11, 11, "one", codex),
    delivered(12, 12, "two", codex),
    observed(13, "two", [rule("a")]),
    delivered(14, 13, "three", { loadedRuleIds: [rule("b")] }),
  ]);
  expect(scanTurnRuleUse(storage, [turn()], observable).get("evt_turn")).toMatchObject({
    observedRuleIds: [rule("a")],
    unsettledDeliveries: 1,
    unobservableDeliveries: 1,
  });
});

it("counts a rule sent by title or ID as no delivery of its text", () => {
  const { storage } = store([
    delivered(11, 11, "one", {
      ruleForms: [
        { ruleId: rule("a"), form: "title" },
        { ruleId: rule("b"), form: "id" },
      ],
    }),
  ]);
  expect(scanTurnRuleUse(storage, [turn()], observable).get("evt_turn")).toEqual({
    deliveredRuleIds: [],
    observedRuleIds: [],
    appliedRuleIds: [],
    unsettledDeliveries: 0,
    unobservableDeliveries: 0,
  });
});

it("takes nothing of another session, of an earlier sequence, or of a time outside the turn", () => {
  const a = { loadedRuleIds: [rule("a")] };
  const { storage } = store([
    delivered(10, 11, "at-prompt", a),
    delivered(11, 11, "other-session", a, "theirs"),
    delivered(12, 9, "before", a),
    delivered(13, 20, "next-prompt", a),
    acknowledged(14, 12, [rule("a")], "theirs"),
    acknowledged(15, 20, [rule("a")]),
    delivered(16, 12, "own", { loadedRuleIds: [rule("b")] }),
    observed(17, "own", [rule("c")], "theirs"),
  ]);
  expect(scanTurnRuleUse(storage, [turn({ afterSeq: 10 })], observable).get("evt_turn")).toEqual({
    deliveredRuleIds: [rule("b")],
    observedRuleIds: [],
    appliedRuleIds: [],
    unsettledDeliveries: 1,
    unobservableDeliveries: 0,
  });
});

it("counts no launch rules, which no turn's hook sent and no transcript shows", () => {
  const { storage } = store([
    delivered(11, 11, "launch", { trigger: "launch", loadedRuleIds: [rule("a")] }),
    delivered(12, 12, "call", { trigger: "tool_call", loadedRuleIds: [rule("b")] }),
    observed(13, "call", [rule("b")]),
  ]);
  expect(scanTurnRuleUse(storage, [turn()], observable).get("evt_turn")).toMatchObject({
    deliveredRuleIds: [rule("b")],
    unsettledDeliveries: 0,
    unobservableDeliveries: 0,
  });
});

const start = { trigger: "session_start", loadedRuleIds: [rule("a")] };
const call = { trigger: "tool_call", loadedRuleIds: [rule("b")] };
it.each([
  { name: "inside the turn", events: [delivered(11, 14, "start", start)], counted: ["a"] },
  { name: "after its last Stop", events: [delivered(11, 15, "start", start)], counted: [] },
  {
    name: "after a held Stop, with a call of the turn after it",
    events: [delivered(11, 16, "start", start), delivered(12, 17, "call", call)],
    counted: ["a", "b"],
  },
  {
    name: "after a held Stop, with an acknowledgement after it",
    events: [delivered(11, 16, "start", start), acknowledged(12, 17, [rule("a")])],
    counted: ["a"],
  },
  {
    name: "twice after a held Stop, with a call of the turn after both",
    events: [
      delivered(11, 16, "start", start),
      delivered(12, 17, "again", { ...start, loadedRuleIds: [rule("c")] }),
      delivered(13, 18, "call", call),
    ],
    counted: ["a", "b", "c"],
  },
  {
    name: "after a held Stop, with a call that carried no rule in full after it",
    events: [
      delivered(11, 16, "start", start),
      delivered(12, 17, "call", { trigger: "tool_call" }),
    ],
    counted: ["a"],
  },
  {
    name: "after the turn's last call",
    events: [delivered(11, 16, "call", call), delivered(12, 17, "start", start)],
    counted: ["b"],
  },
  {
    name: "after its last Stop, with the next prompt's call after it",
    events: [delivered(11, 16, "start", start), delivered(12, 21, "call", call)],
    counted: [],
  },
])("places a session start $name", ({ events, counted }) => {
  const found = scanTurnRuleUse(store(events).storage, [turn()], observable).get("evt_turn")!;
  expect(found.deliveredRuleIds).toEqual(counted.map(rule));
  expect(found.unsettledDeliveries).toBe(counted.length);
});

it.each([
  { name: "with nothing after it", events: [delivered(11, 12, "start", start)], counted: [] },
  {
    name: "with a call of the turn after it",
    events: [delivered(11, 12, "start", start), delivered(12, 13, "call", call)],
    counted: ["a", "b"],
  },
])("places a session start $name in a turn no Stop ended", ({ events, counted }) => {
  const window = turn({ stoppedAt: null });
  expect(
    scanTurnRuleUse(store(events).storage, [window], observable).get("evt_turn")!.deliveredRuleIds,
  ).toEqual(counted.map(rule));
});

it("runs to the newest record when no prompt followed", () => {
  const { storage } = store([
    delivered(11, 10, "at-prompt", { loadedRuleIds: [rule("a")] }),
    acknowledged(12, 58, [rule("a")]),
  ]);
  expect(
    scanTurnRuleUse(storage, [turn({ before: null })], observable).get("evt_turn"),
  ).toMatchObject({
    deliveredRuleIds: [rule("a")],
    appliedRuleIds: [rule("a")],
  });
});

it("keeps two turns of one session apart and starts at the earlier prompt", () => {
  const { storage, reads } = store([
    delivered(6, 1, "first", { loadedRuleIds: [rule("a")] }),
    // At the second prompt's own sequence, so before that turn whatever its clock says.
    delivered(10, 10, "between", { loadedRuleIds: [rule("c")] }),
    delivered(11, 11, "second", { loadedRuleIds: [rule("b")] }),
  ]);
  const found = scanTurnRuleUse(
    storage,
    [
      turn({ contextEventId: "evt_second" }),
      turn({ contextEventId: "evt_first", afterSeq: 5, from: minute(0), before: minute(5) }),
    ],
    observable,
  );
  expect(found.get("evt_first")!.deliveredRuleIds).toEqual([rule("a")]);
  expect(found.get("evt_second")!.deliveredRuleIds).toEqual([rule("b")]);
  expect(reads).toEqual([5]);
});

it("reads on past a full page, and reads nothing for no turn", () => {
  const filler = Array.from({ length: 1000 }, (_, index) =>
    delivered(11 + index, 11, `other-${index}`, {}, "theirs"),
  );
  const { storage, reads } = store([
    ...filler,
    delivered(1011, 12, "late", { loadedRuleIds: [rule("a")] }),
  ]);
  expect(scanTurnRuleUse(storage, [turn()], observable).get("evt_turn")!.deliveredRuleIds).toEqual([
    rule("a"),
  ]);
  expect(reads).toEqual([10, 1010]);
  reads.length = 0;
  expect(scanTurnRuleUse(storage, [], observable)).toEqual(new Map());
  expect(reads).toEqual([]);
});
