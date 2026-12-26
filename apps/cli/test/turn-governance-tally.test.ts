import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readTurnGovernance, updateTurnGovernance } from "../src/turn-governance-record.js";
import {
  countTurn,
  turnGovernanceSummary,
  type TurnGovernanceCounts,
  type TurnGovernanceRecord,
} from "../src/turn-governance-tally.js";

const start = Date.parse("2026-11-01T00:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (milliseconds: number) => new Date(start + milliseconds).toISOString();

/** Each turn differs from its neighbours, so a turn lost, doubled, or miscounted changes a sum. */
function turn(position: number, milliseconds: number): TurnGovernanceRecord {
  return {
    turnKey: `evt_${position}`,
    at: at(milliseconds),
    changedCount: 3,
    namedCount: position % 5 === 0 ? 0 : 2,
    governingCount: position % 3 === 0 ? 0 : 1,
    missedCount: position % 7 === 0 ? null : position % 2,
    query: position % 4 === 0 ? "none" : position % 11 === 0 ? "unknown" : "ran",
    ...(position % 6 === 0 ? {} : { codePathCount: 3, namedPathCount: position % 4 }),
    ...(position % 13 === 0 ? { untold: ["turn_change_unavailable"] } : {}),
  };
}

function counted(turns: readonly TurnGovernanceRecord[]): TurnGovernanceCounts {
  return turns.reduce<TurnGovernanceCounts | null>(countTurn, null)!;
}

describe("the seven-day counts of turns (pli_ae97be49)", () => {
  it("counts every turn of a busy week, not only the ones still kept one by one", () => {
    // 2,000 turns over six and a half days: four times the turns kept one by one.
    const turns = Array.from({ length: 2_000 }, (_, item) =>
      turn(item, Math.floor((item * 6.5 * DAY) / 2_000)),
    );
    const counts = counted(turns);
    expect(counts.turns).toHaveLength(500);
    expect(counts.hours.length).toBeLessThanOrEqual(7 * 24 + 1);
    const now = new Date(start + 6.5 * DAY);
    // The same turns, none of them folded, are the exact answer.
    const exact = turnGovernanceSummary({ turns, hours: [], countedSince: at(0) }, now);
    expect(turnGovernanceSummary(counts, now)).toEqual(exact);
    expect(exact).toMatchObject({ namedTurnCount: 1_600, countedSince: at(0) });
  });

  it("drops what is older than seven days, to the hour, and then names no shorter period", () => {
    const turns = Array.from({ length: 3_000 }, (_, item) => turn(item, item * 0.1 * HOUR));
    const counts = counted(turns);
    const last = 2_999 * 0.1 * HOUR;
    expect(counts.hours.length).toBeLessThanOrEqual(7 * 24 + 1);
    const summary = turnGovernanceSummary(counts, new Date(start + last))!;
    expect(summary).not.toHaveProperty("countedSince");
    // The hour the window begins in counts whole.
    const from = Math.floor((last - 7 * DAY) / HOUR) * HOUR;
    const inWindow = turns.filter((each) => Date.parse(each.at) >= start + from);
    expect(summary.namedTurnCount).toBe(
      inWindow.filter((each) => (each.namedCount ?? 0) > 0).length,
    );
    // Read a day later without another turn, the oldest day has left the counts.
    const later = turnGovernanceSummary(counts, new Date(start + last + DAY))!;
    expect(later.namedTurnCount).toBe(
      inWindow.filter(
        (each) => Date.parse(each.at) >= start + from + DAY && (each.namedCount ?? 0) > 0,
      ).length,
    );
  });

  it("keeps a count no folded turn made absent, never zero", () => {
    const bare = Array.from({ length: 501 }, (_, item) => ({
      turnKey: `evt_${item}`,
      at: at(item * 1_000),
      changedCount: 1,
      namedCount: 1,
      governingCount: 0,
      missedCount: 0,
      query: "ran" as const,
    }));
    const counts = counted(bare);
    expect(counts.hours).toEqual([
      {
        startedAt: at(0),
        namedTurnCount: 1,
        noQueryTurnCount: 0,
        queryUnknownTurnCount: 0,
        governedTurnCount: 0,
        missedTurnCount: 0,
        missedUnknownTurnCount: 0,
      },
    ]);
  });

  it("keeps the folded hours through the file each turn is written to", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-tally-"));
    const turns = Array.from({ length: 1_000 }, (_, item) => turn(item, item * 60_000));
    const counts = counted(turns);
    expect(counts.hours.length).toBeGreaterThan(0);
    await updateTurnGovernance(root, () => ({ schemaVersion: 3, ...counts, pending: [] }));
    expect(await readTurnGovernance(root)).toEqual({ schemaVersion: 3, ...counts, pending: [] });
  });

  it("says a file from before the sums reaches back only to its oldest turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-tally-"));
    await mkdir(join(root, ".lervo/state"), { recursive: true });
    const file = join(root, ".lervo/state/turn-governance.json");
    const turns = Array.from({ length: 500 }, (_, item) => turn(item, item * 60_000));
    await writeFile(file, JSON.stringify({ schemaVersion: 3, turns, pending: [] }));
    const state = await readTurnGovernance(root);
    expect(turnGovernanceSummary(state, new Date(start + DAY))).toMatchObject({
      countedSince: at(0),
    });
    // The moment stays when that oldest turn is folded into its hour.
    expect(countTurn(state, turn(500, DAY)).countedSince).toBe(at(0));
    expect(await readFile(file, "utf8")).not.toContain("countedSince");
  });
});
