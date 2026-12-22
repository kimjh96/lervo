import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedgerEvent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  agentWrittenRecords,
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
    /** The records found in the lines from `from` up to `to`. */
    written: (from: number, to: number, ledger: ReturnType<typeof ledgerOf>) =>
      turnWrittenRecords({
        reading,
        path,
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
      { title: "work 5", doneWhen: "done 5", at: starts[2] },
      { title: "work 6", doneWhen: "done 6", at: starts[4] },
      { title: "work 9", doneWhen: "done 9", at: starts[6] },
    ]);
    for (let cut = 2; cut < 7; cut += 1)
      expect([...(await written(1, cut, ledger)), ...(await written(cut, 7, ledger))]).toEqual(
        whole,
      );
  });

  it("are none, without a read of the store, when no line says its time", async () => {
    const { starts } = await transcript(["untimed"]);
    const read = async () => {
      throw new Error("read");
    };
    const stretch = { path: "/nowhere", lines: ["untimed"], starts, read };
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
    expect(await agentWrittenRecords(failing, yuna, span)).toEqual([]);
    await expect(
      agentWrittenRecords(
        { ...failing, writableEventSchemaVersion: workRecordEventSchemaVersion },
        yuna,
        span,
      ),
    ).rejects.toThrow("locked");
  });
});
