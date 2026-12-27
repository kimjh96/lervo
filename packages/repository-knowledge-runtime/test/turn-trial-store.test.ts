import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { DutyCheckTurn } from "../src/duty-check.js";
import { dutyCheckStore } from "../src/duty-check-store.js";
import { inFirstTrialHalf, turnTrialRuns } from "../src/turn-trial.js";
import { TurnTrialUnreadableError } from "../src/turn-trial-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const TRIAL = "trial-1";
const now = new Date("2026-12-24T09:00:00.000Z");
const trial = { id: TRIAL, startedAt: now.toISOString(), endsAt: "2026-12-25T09:00:00.000Z" };
const root = async () => {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-turn-trial-"));
  roots.push(path);
  return path;
};
const directory = (path: string) => resolve(path, ".lervo/state/knowledge/duty-check", TRIAL);
const newTurn = (key: string): DutyCheckTurn => ({
  key,
  trialId: TRIAL,
  arm: "ask",
  openedAt: now.toISOString(),
  provider: "claude",
  session: "sha256:session",
  agentId: "agt_1",
  transcriptPath: "/t.jsonl",
  places: [],
  pastLimit: 0,
  noRoom: 0,
});
/** Records one more answer without room in the turn `key`. */
const record = (path: string, key: string) =>
  dutyCheckStore.updateTurn(
    path,
    { trialId: TRIAL, key },
    (current) => {
      const turn = current ?? newTurn(key);
      return { turn: { ...turn, noRoom: turn.noRoom + 1 }, result: true };
    },
    { waitMs: 5_000 },
  );

describe("the halves and the time of a trial over turns (ADR-0974)", () => {
  it("puts about half of the turns in each half", () => {
    const first = Array.from({ length: 1000 }, (_, index) =>
      inFirstTrialHalf(TRIAL, `evt_${index}`),
    ).filter(Boolean).length;
    expect(first).toBeGreaterThan(440);
    expect(first).toBeLessThan(560);
  });

  it("covers the time from its start up to its end", () => {
    expect(turnTrialRuns(trial, now)).toBe(true);
    expect(turnTrialRuns(trial, new Date(trial.endsAt))).toBe(false);
  });
});

describe("where a trial over turns is kept (ADR-0974)", () => {
  it("reads no trial where none was started, and writes nothing", async () => {
    const path = await root();
    expect(await dutyCheckStore.readTrial(path)).toBeNull();
    expect(await dutyCheckStore.readTurns(path, TRIAL)).toEqual({
      turns: [],
      outside: { unnamedTurn: 0, trialFull: 0 },
      unreadable: 0,
    });
    expect(await readdir(path)).toEqual([]);
  });

  it("keeps every turn of a session, however many it has", async () => {
    const path = await root();
    for (let index = 0; index < 300; index += 1) await record(path, `evt_${index}`);
    const { turns } = await dutyCheckStore.readTurns(path, TRIAL);
    expect(new Set(turns.map(({ key }) => key)).size).toBe(300);
  });

  it("takes no new turn once it is full, counts it, and goes on with the old", async () => {
    const path = await root();
    await record(path, "evt_old");
    await Promise.all(
      Array.from({ length: 16_383 }, (_, index) =>
        writeFile(resolve(directory(path), `${index.toString(16).padStart(32, "0")}.json`), ""),
      ),
    );
    expect(await record(path, "evt_new")).toBeNull();
    expect(await record(path, "evt_old")).toBe(true);
    expect((await dutyCheckStore.readTurns(path, TRIAL)).outside.trialFull).toBe(1);
  }, 30_000);

  it("keeps every change made at the same time", async () => {
    const path = await root();
    await Promise.all(Array.from({ length: 8 }, () => record(path, "evt_1")));
    const { turns } = await dutyCheckStore.readTurns(path, TRIAL);
    expect(turns).toMatchObject([{ key: "evt_1", noRoom: 8 }]);
  });

  it("counts a call whose turn has no name outside both arms", async () => {
    const path = await root();
    await dutyCheckStore.countUnnamedTurn(path, TRIAL, { waitMs: 200 });
    await dutyCheckStore.countUnnamedTurn(path, TRIAL, { waitMs: 200 });
    expect(await dutyCheckStore.readTurns(path, TRIAL)).toMatchObject({
      turns: [],
      outside: { unnamedTurn: 2, trialFull: 0 },
    });
  });

  it("never writes over a turn that does not read, and counts it", async () => {
    const path = await root();
    await record(path, "evt_1");
    const [name] = await readdir(directory(path));
    await writeFile(resolve(directory(path), name!), "{");
    await expect(record(path, "evt_1")).rejects.toBeInstanceOf(TurnTrialUnreadableError);
    expect(await dutyCheckStore.readTurns(path, TRIAL)).toMatchObject({ turns: [], unreadable: 1 });
  });

  it("removes the turns of an old trial only 90 days after they last changed", async () => {
    const path = await root();
    const parent = resolve(directory(path), "..");
    for (const [name, days] of [
      ["old", 91],
      ["recent", 89],
    ] as const) {
      await mkdir(resolve(parent, name), { recursive: true });
      const at = new Date(now.getTime() - days * 86_400_000);
      await utimes(resolve(parent, name), at, at);
    }
    await dutyCheckStore.startTrial(path, trial);
    expect((await readdir(parent)).sort()).toEqual(["recent", "trial.json"]);
  });
});
