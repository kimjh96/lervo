import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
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

  it.each([8, 30])(
    "keeps the week when a clock %i days ahead stamps one turn, and counts that turn in no week yet",
    (ahead) => {
      const week = Array.from({ length: 1_300 }, (_, item) => turn(item + 1, item * 0.1 * HOUR));
      const last = 1_299 * 0.1 * HOUR;
      const stray = turn(1, last + ahead * DAY);
      const after = turn(2, last + HOUR);
      const now = new Date(start + last + HOUR);
      const exact = turnGovernanceSummary(
        { turns: [...week, after], hours: [], countedSince: at(0) },
        now,
      );
      const counts = counted([...week, stray, after]);
      expect(turnGovernanceSummary(counts, now)).toEqual(exact);
      expect(exact).toMatchObject({ countedSince: at(0) });
      // Folded into its hour, the turn ahead is still counted in no week.
      const folded = counted([...week, stray, ...week]);
      expect(folded.hours.map((hour) => Date.parse(hour.startedAt))).toContain(
        Math.floor(Date.parse(stray.at) / HOUR) * HOUR,
      );
      expect(turnGovernanceSummary(folded, now)).toEqual(
        turnGovernanceSummary({ turns: [...week, ...week], hours: [], countedSince: at(0) }, now),
      );
    },
  );

  it("names the oldest turn already past when the first turn was stamped ahead", () => {
    const counts = counted([turn(1, 8 * DAY), turn(2, HOUR), turn(3, 2 * HOUR)]);
    expect(turnGovernanceSummary(counts, new Date(start + 3 * HOUR))).toMatchObject({
      namedTurnCount: 2,
      countedSince: at(HOUR),
    });
    const onlyAhead = turnGovernanceSummary(counted([turn(1, 8 * DAY)]), new Date(start));
    expect(onlyAhead).toMatchObject({ namedTurnCount: 0, countedSince: at(0) });
  });

  it.each(["after", "before"])(
    "says so when hours stamped ahead %s the week push some of it out",
    (place) => {
      const week = Array.from({ length: 160 }, (_, item) => turn(1, item * HOUR));
      const ahead = Array.from({ length: 60 }, (_, item) => turn(1, 30 * DAY + item * HOUR));
      const later = Array.from({ length: 500 }, () => turn(1, 160 * HOUR));
      const stamped = place === "after" ? [...week, ...ahead] : [...ahead, ...week];
      const counts = counted([...stamped, ...later]);
      expect(counts.hours).toHaveLength(192);
      // 28 of the 220 folded hours are gone, so nothing before the 29th is vouched for.
      expect(turnGovernanceSummary(counts, new Date(start + 160 * HOUR))).toMatchObject({
        namedTurnCount: 132 + 500,
        countedSince: at(28 * HOUR),
      });
    },
  );

  it("never says the counts reach further back when an hour from before them is dropped", () => {
    // A clock set back stamps turns before the counts began; dropping those vouches for nothing.
    const began = { turns: [turn(1, -5 * HOUR)], hours: [], countedSince: at(3 * HOUR) };
    const counts = [
      ...Array.from({ length: 192 }, (_, item) => turn(1, (10 + item) * HOUR)),
      ...Array.from({ length: 500 }, () => turn(1, 210 * HOUR)),
    ].reduce<TurnGovernanceCounts>(countTurn, began);
    expect(counts.hours).toHaveLength(192);
    expect(counts.countedSince).toBe(at(3 * HOUR));
  });

  it("drops what is older than seven days, to the hour, and then names no shorter period", () => {
    const turns = Array.from({ length: 3_000 }, (_, item) => turn(item, item * 0.1 * HOUR));
    const counts = counted(turns);
    const last = 2_999 * 0.1 * HOUR;
    expect(counts.hours.length).toBeLessThanOrEqual(8 * 24);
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

  it("moves a file whose hours are no list aside whole instead of writing over it", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-governance-tally-"));
    const state = join(root, ".lervo/state");
    await mkdir(state, { recursive: true });
    const text = JSON.stringify({ schemaVersion: 3, turns: [turn(1, 0)], hours: {}, pending: [] });
    await writeFile(join(state, "turn-governance.json"), text);
    expect(await readTurnGovernance(root)).toBeNull();
    const kept = await readdir(join(state, "knowledge/set-aside"));
    expect(kept).toHaveLength(1);
    expect(await readFile(join(state, "knowledge/set-aside", kept[0]!), "utf8")).toBe(text);
  });
});
