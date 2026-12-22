import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handWork,
  retireParty,
  type WorkAgent,
  type WorkLedgerEvent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  agentWrittenRecords,
  assignmentsGivenOut,
  storedAssignmentsGivenOut,
  turnWrittenRecords,
  workRecordsWritten,
} from "../src/owner-rule-turn-written-records.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const agent = (name: string, workspaceId = "wsp_room"): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId,
});
const [yuna, juno] = [agent("yuna"), agent("juno")];
/** The nth second of the test's minute. */
const at = (second: number) => new Date(Date.UTC(2026, 11, 22, 3, 15, second)).toISOString();
const ms = (second: number) => Date.parse(at(second));

/** `by` gives work `n` at that second. */
function assigned(n: number, by: WorkAgent = yuna): readonly WorkLedgerEvent[] {
  const move = assignWork(EMPTY_WORK_LEDGER, {
    itemId: `pli_${n.toString(16).padStart(24, "0")}`,
    by,
    to: juno,
    parentId: null,
    title: `work ${n}`,
    doneWhen: `done ${n}`,
    after: [],
    now: at(n),
  });
  if (!move.ok) throw new Error(move.code);
  return move.events;
}
const ledgerOf = (...events: (readonly WorkLedgerEvent[])[]) =>
  foldWorkLedger(events.flat(), EMPTY_WORK_LEDGER);

/** What makes work `n` a judgeable assignment, with the author's other work around it. */
const given = (n: number, others: number[]) => ({
  assignment: {
    itemId: `pli_${n.toString(16).padStart(24, "0")}`,
    createdAt: at(n),
    others: others.map((other) => `work ${other}`),
  },
});

/** A line `T:<second> <text>` was recorded at that second; every other line says no time. */
const reading = {
  lineTime: (line: string) => {
    const second = /^T:(\d+)/u.exec(line)?.[1];
    return second === undefined ? null : ms(Number(second));
  },
} as unknown as KnowledgeDeliveryReading;

async function transcript(lines: string[]) {
  const root = await mkdtemp(join(tmpdir(), "lervo-written-records-"));
  roots.push(root);
  const path = join(root, "session.jsonl");
  await writeFile(path, lines.map((line) => `${line}\n`).join(""));
  const starts = lines.map((_, index) =>
    Buffer.byteLength(
      lines
        .slice(0, index)
        .map((line) => `${line}\n`)
        .join(""),
    ),
  );
  return {
    starts,
    path,
    /** The records found in the lines from `from` up to `to`, of a stretch that starts at `start`. */
    written: (from: number, to: number, ledger: ReturnType<typeof ledgerOf>, start = from) =>
      turnWrittenRecords({
        reading,
        path,
        from: starts[start]!,
        lines: lines.slice(from, to),
        starts: starts.slice(from, to),
        read: async (span) => workRecordsWritten(ledger, yuna, span),
      }),
  };
}

describe("the work records an agent wrote in a stretch (ADR-0877)", () => {
  it("are those it asked for in the span, oldest first, whoever else wrote then", () => {
    const ledger = ledgerOf(
      assigned(5),
      assigned(3),
      assigned(4, juno),
      assigned(2, agent("yuna", "wsp_other")),
      assigned(1),
      assigned(9),
    );
    expect(
      workRecordsWritten(ledger, yuna, { since: ms(1), until: ms(5) }).map(({ title }) => title),
    ).toEqual(["work 3", "work 5"]);
  });

  it("stay their writer's after a hand-over or a party that is gone moves the requester", () => {
    const orin = agent("orin");
    const mine = `pli_${"0".repeat(23)}1`;
    const child = assignWork(ledgerOf(assigned(1, orin)), {
      itemId: `pli_${"0".repeat(23)}2`,
      by: juno,
      to: agent("bora"),
      parentId: mine,
      title: "work 2",
      doneWhen: "done 2",
      after: [],
      now: at(2),
    });
    if (!child.ok) throw new Error(child.code);
    const before = ledgerOf(assigned(1, orin), child.events);
    const handed = handWork(before, { itemId: mine, by: orin, to: yuna });
    if (!handed.ok) throw new Error(handed.code);
    const gone = retireParty(before, { party: juno, lead: yuna });
    if (!gone.ok) throw new Error(gone.code);
    for (const events of [handed.events, gone.events]) {
      const after = foldWorkLedger(events, before);
      expect(after.records.get(child.itemId)?.requester).toEqual(yuna);
      const titles = (writer: WorkAgent) =>
        workRecordsWritten(after, writer, { since: ms(1), until: ms(5) }).map(({ title }) => title);
      expect(titles(juno)).toEqual(["work 2"]);
      expect(titles(yuna)).toEqual([]);
    }
  });

  it("leaves out a record Lervo made in the agent's name", () => {
    const byLervo = assigned(3).map((event) => {
      const payload = event.payload as unknown as Record<string, unknown>;
      return { ...event, payload: { ...payload, by: { kind: "lervo" } } } as WorkLedgerEvent;
    });
    const ledger = ledgerOf(byLervo, assigned(4));
    expect(ledger.records.size).toBe(2);
    expect(
      workRecordsWritten(ledger, yuna, { since: ms(1), until: ms(5) }).map(({ title }) => title),
    ).toEqual(["work 4"]);
  });

  it("count as handed out when made since then by an agent for another one", () => {
    const byLervo = assigned(6).map((event) => {
      const payload = event.payload as unknown as Record<string, unknown>;
      return { ...event, payload: { ...payload, by: { kind: "lervo" } } } as WorkLedgerEvent;
    });
    const ledger = ledgerOf(
      assigned(1),
      assigned(2),
      assigned(3, juno),
      assigned(4, agent("orin", "wsp_other")),
      byLervo,
    );
    expect(assignmentsGivenOut(ledger, new Date(ms(2))).sort()).toEqual([
      given(2, []).assignment.itemId,
      given(4, []).assignment.itemId,
    ]);
  });

  it("carry what an assignment is judged with, but not work the agent keeps or old neighbours", () => {
    const early = assigned(1).map(
      (event) =>
        JSON.parse(
          JSON.stringify(event).replaceAll(at(1), new Date(ms(1) - 11 * 60_000).toISOString()),
        ) as WorkLedgerEvent,
    );
    const own = assignWork(EMPTY_WORK_LEDGER, {
      itemId: `pli_${"0".repeat(22)}aa`,
      by: yuna,
      to: yuna,
      parentId: null,
      title: "own work",
      doneWhen: "done",
      after: [],
      now: at(4),
    });
    if (!own.ok) throw new Error(own.code);
    const ledger = ledgerOf(early, assigned(2), assigned(3, juno), own.events, assigned(5));
    const written = workRecordsWritten(ledger, yuna, { since: ms(1), until: ms(9) });
    expect(written.map(({ title, assignment }) => [title, assignment?.others])).toEqual([
      ["work 2", ["work 5"]],
      ["own work", undefined],
      ["work 5", ["work 2"]],
    ]);
  });

  it("fall in one stretch each, and keep one place however the turn is cut", async () => {
    const lines = [
      "T:1 prompt",
      "T:2 말",
      "T:4 call",
      "untimed",
      "T:6 result",
      "T:8 말",
      "T:9 end",
    ];
    const { written, starts } = await transcript(lines);
    // Made between a check's last line and the next check's first, on a line's own second, and last.
    const ledger = ledgerOf(assigned(5), assigned(6), assigned(9));
    const whole = await written(1, 7, ledger);
    expect(whole).toEqual([
      { title: "work 5", doneWhen: "done 5", at: starts[2], ...given(5, [6, 9]) },
      { title: "work 6", doneWhen: "done 6", at: starts[4], ...given(6, [5, 9]) },
      { title: "work 9", doneWhen: "done 9", at: starts[6], ...given(9, [5, 6]) },
    ]);
    for (let cut = 2; cut < 7; cut += 1)
      expect([...(await written(1, cut, ledger)), ...(await written(cut, 7, ledger))]).toEqual(
        whole,
      );
  });

  it("of a stretch read only from a later line are all its records, each at its own line", async () => {
    const { written, starts } = await transcript([
      "T:1 prompt",
      "T:2 말",
      "T:4 call",
      "T:6 result",
    ]);
    const ledger = ledgerOf(assigned(1), assigned(3), assigned(5));
    expect(await written(3, 4, ledger, 1)).toEqual([
      { title: "work 3", doneWhen: "done 3", at: starts[1], ...given(3, [1, 5]) },
      { title: "work 5", doneWhen: "done 5", at: starts[2], ...given(5, [1, 3]) },
    ]);
  });

  it("are unknown, never none, when the lines before the stretch cannot be read", async () => {
    const { written, path } = await transcript(["T:1 prompt", "T:9 말"]);
    const ledger = ledgerOf(assigned(5));
    expect(await written(1, 2, ledger)).toHaveLength(1);
    await rm(path);
    await expect(written(1, 2, ledger)).rejects.toThrow("ENOENT");
  });

  it("are none, without a read of the store, when no line says its time", async () => {
    const { starts } = await transcript(["untimed"]);
    const read = async () => {
      throw new Error("read");
    };
    const stretch = { path: "/nowhere", from: 0, lines: ["untimed"], starts, read };
    expect(await turnWrittenRecords({ ...stretch, reading })).toEqual([]);
    expect(
      await turnWrittenRecords({
        ...stretch,
        lines: ["T:1"],
        reading: {} as KnowledgeDeliveryReading,
      }),
    ).toEqual([]);
  });

  it("are none in a store older than work records, and a store that fails is an error", async () => {
    const failing = {
      writableEventSchemaVersion: 1,
      events: {
        latest: () => {
          throw new Error("locked");
        },
      },
    } as unknown as Parameters<typeof agentWrittenRecords>[0];
    const span = { since: ms(1), until: ms(2) };
    const current = { ...failing, writableEventSchemaVersion: workRecordEventSchemaVersion };
    expect(await agentWrittenRecords(failing, yuna, span)).toEqual([]);
    expect(await storedAssignmentsGivenOut(failing, new Date(ms(1)))).toEqual([]);
    await expect(storedAssignmentsGivenOut(current, new Date(ms(1)))).rejects.toThrow("locked");
    await expect(agentWrittenRecords(current, yuna, span)).rejects.toThrow("locked");
  });
});
