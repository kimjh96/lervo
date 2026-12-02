import { describe, expect, it } from "vitest";

import type { AgentMemoryEntry } from "../src/agent-memory-entry.js";
import {
  adoptOldRecords,
  adoptionCounts,
  type AdoptionDirectory,
  type OldCommitment,
} from "../src/work-record-adoption.js";
import { pendingWorkCalls } from "../src/work-record-calls.js";
import { EMPTY_WORK_LEDGER, foldWorkLedger, OWNER, type WorkAgent } from "../src/work-record.js";

const room = `wsp_${"1".repeat(24)}`;
const id = (letter: string) => `agt_${letter.repeat(24)}`;
const [lead, worker, other] = [id("a"), id("b"), id("c")];
const party = (agentId: string, workspaceId = room): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId,
});
const now = "2026-12-02T12:00:00.000Z";
const session = (name: string) => `sha256:${name.padEnd(64, "0")}`;
const from = (name: string): AgentMemoryEntry["source"] => ({
  origin: "agent_record",
  sessionDigest: session(name),
  workDigest: null,
  evidence: [],
});
const directory: AdoptionDirectory = {
  leadOf: (workspaceId) => (workspaceId === room ? party(lead) : null),
  fallbackLead: party(lead),
  agentOfSession: (digest) =>
    ({ [session("juno")]: worker, [session("orin")]: other })[digest] ?? null,
  nameOf: (agentId) => ({ [lead]: "Yuna", [worker]: "Juno", [other]: "Orin" })[agentId] ?? agentId,
};

let items = 0;
function commitment(fields: Partial<AgentMemoryEntry> = {}): OldCommitment {
  items += 1;
  return {
    itemId: `memory_${items.toString(16).padStart(24, "0")}`,
    entry: {
      schemaVersion: 1,
      agentId: worker,
      workspaceId: room,
      subject: "release/notes",
      kind: "commitment",
      text: "Write the release notes.",
      scope: { paths: [], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      waitsOn: null,
      level: "agent",
      recordedAt: "2026-12-01T00:00:00.000Z",
      ...fields,
    },
  };
}
const adopt = (commitments: OldCommitment[], more: object = {}) =>
  adoptOldRecords({ commitments, owedAnswers: [], unreadable: [], ...more }, directory, now);

describe("what an old record becomes (ADR-0700)", () => {
  it("gives a recorded commitment to its agent and conversation, and the lead the move", () => {
    const [item] = adopt([commitment()]).items;
    expect(item).toMatchObject({
      kind: "commitments",
      title: "Write the release notes.",
      record: {
        worker: party(worker),
        requester: party(lead),
        with: party(lead),
        state: "open",
        revision: 1,
        callRevision: 0,
        doneWhen: "Its agent says it is done. Whole text: lervo agent memory show release/notes.",
      },
    });
  });

  it("leaves the lead's own work with the lead, asked for by the owner", () => {
    expect(adopt([commitment({ agentId: lead })]).items[0]!.record).toMatchObject({
      worker: party(lead),
      requester: OWNER,
      with: party(lead),
    });
  });

  it("puts the work of a conversation without a lead in the owner's list", () => {
    const elsewhere = `wsp_${"9".repeat(24)}`;
    expect(adopt([commitment({ workspaceId: elsewhere })]).items[0]!.record).toMatchObject({
      worker: party(worker, elsewhere),
      requester: OWNER,
      with: OWNER,
    });
  });

  it("keeps a commitment that names no conversation as a plan item nobody works on", () => {
    expect(adopt([commitment({ workspaceId: null })]).items[0]).toMatchObject({
      kind: "commitments",
      title: "Juno, in no conversation: Write the release notes.",
      record: null,
    });
  });

  it("keeps a guess as a plan item, marked as one", () => {
    const guess = commitment({
      source: { origin: "turn_capture", sessionDigest: null, workDigest: null, evidence: [] },
    });
    expect(adopt([guess]).items[0]).toMatchObject({
      kind: "guesses",
      title: "Guessed by AI, never promised: Write the release notes.",
      record: null,
    });
  });

  it("writes what it waited for, and what would end it, as text", () => {
    const { record } = adopt([
      commitment({
        closesOn: [{ kind: "plan_item", itemId: `pli_${"4".repeat(24)}` }],
        waitsOn: {
          event: "pr_merged",
          anchor: { kind: "pull_request", repository: "kimjh96/lervo", number: 7 },
          fromAgentId: null,
          conversationId: null,
          since: now,
        },
      }),
    ]).items[0]!;
    expect(record!.doneWhen).toBe(
      `plan item pli_${"4".repeat(24)} is done. It waited for pr_merged of kimjh96/lervo#7, which nothing checks now. Whole text: lervo agent memory show release/notes.`,
    );
  });

  it("shortens a long text, and never where its whole text is", () => {
    const { title, record } = adopt([
      commitment({
        text: "가".repeat(600),
        closesOn: Array.from({ length: 12 }, (_, n) => ({
          kind: "plan_item" as const,
          itemId: `pli_${n.toString(16).padStart(24, "0")}`,
        })),
      }),
    ]).items[0]!;
    expect([...title]).toHaveLength(240);
    expect([...record!.doneWhen].length).toBeLessThanOrEqual(240);
    expect(record!.doneWhen).toContain("lervo agent memory show release/notes.");
  });

  it("makes one record of a commitment half handed over, with the receiver as worker", () => {
    const given = commitment();
    // The giver's command wrote the receiver's, from the giver's session.
    const received = commitment({
      agentId: other,
      recordedAt: "2026-12-01T09:00:00.000Z",
      source: from("juno"),
    });
    for (const order of [
      [given, received],
      [received, given],
    ]) {
      const adoption = adopt(order);
      expect(adoption.items).toHaveLength(1);
      expect(adoption.items[0]!.record!.worker).toEqual(party(other));
      expect(adoption.items[0]!.from).toEqual([received.itemId, given.itemId]);
      expect(adoptionCounts(adoption.items)).toEqual(adoption.read);
    }
  });

  it("keeps two agents' own commitments apart although they say the same", () => {
    for (const source of [from("orin"), from("unknown"), { ...from("x"), sessionDigest: null }])
      expect(
        adopt([
          commitment({ source: from("juno") }),
          commitment({ agentId: other, recordedAt: "2026-12-01T09:00:00.000Z", source }),
        ]).items,
      ).toHaveLength(2);
  });

  it("keeps two agents' own commitments apart when anything about them differs", () => {
    for (const difference of [
      { text: "Write other notes." },
      { subject: "release/other" },
      { workspaceId: `wsp_${"2".repeat(24)}` },
    ])
      expect(
        adopt([commitment(), commitment({ agentId: other, ...difference })]).items,
      ).toHaveLength(2);
  });

  it("makes an owed answer the move of the agent that owes it", () => {
    const owed = { workspaceId: room, agentId: worker, waiting: other, atMs: Date.parse(now) };
    expect(adopt([], { owedAnswers: [owed] }).items[0]).toMatchObject({
      kind: "owedAnswers",
      title: "Answer Orin",
      record: { worker: party(worker), requester: party(other), with: party(worker) },
    });
  });

  it("gives what could not be read to the lead, and to the plan when there is none", () => {
    const unreadable = [{ id: "memory_lost", workspaceId: null }];
    expect(adopt([], { unreadable }).items[0]).toMatchObject({
      title: "An old record could not be read: memory_lost",
      record: { worker: party(lead), requester: OWNER, with: party(lead) },
    });
    expect(
      adoptOldRecords(
        { commitments: [], owedAnswers: [], unreadable },
        { ...directory, fallbackLead: null },
        now,
      ).items[0]!.record,
    ).toBeNull();
  });

  it("calls nobody, and gives the same IDs every time", () => {
    const old = [commitment(), commitment({ agentId: lead, subject: "own" })];
    const more = {
      owedAnswers: [{ workspaceId: room, agentId: worker, waiting: other, atMs: Date.parse(now) }],
      unreadable: [{ id: "memory_lost", workspaceId: room }],
    };
    const { items: moved, read } = adopt(old, more);
    const ledger = foldWorkLedger(
      moved.flatMap(({ record }) =>
        record === null
          ? []
          : [
              {
                type: "plan.work.changed" as const,
                payload: { record, cause: "assigned" as const, by: record.requester },
              },
            ],
      ),
      EMPTY_WORK_LEDGER,
    );
    expect(ledger.records.size).toBe(4);
    expect(pendingWorkCalls(ledger, now)).toEqual([]);
    expect(adoptionCounts(moved)).toEqual(read);
    expect(adopt(old, more).items.map(({ itemId }) => itemId)).toEqual(
      moved.map(({ itemId }) => itemId),
    );
  });
});
