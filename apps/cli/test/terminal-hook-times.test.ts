import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runTerminalHookTimesCommand } from "../src/terminal-hook-times-command.js";
import { formatHookTimesReport, hookTimesReport } from "../src/terminal-hook-times-report.js";
import {
  readTerminalHookTimes,
  TERMINAL_HOOK_TIME_BOUNDS,
  TERMINAL_HOOK_TIMES_DIRECTORY,
  type TerminalHookTimesRead,
} from "../src/terminal-hook-times-file.js";
import { terminalHookTimes } from "../src/terminal-hook-times.js";
import type { TerminalHookStages } from "../src/terminal-hook-stage-times.js";
import { TOOL_HOOK_P95_TARGET_MS } from "../src/performance-targets.js";

const DAY = 86_400_000;
const NOON = Date.parse("2026-12-17T12:00:00Z");
/** The UTC days a server keeps (resident-context-socket.md#hook-times). */
const KEPT_DAYS = 14;

/** The bucket the specification names for a time: the first whose bound it does not exceed, else the last. */
function bucketOf(milliseconds: number): number {
  const index = TERMINAL_HOOK_TIME_BOUNDS.findIndex((bound) => milliseconds <= bound);
  return index === -1 ? TERMINAL_HOOK_TIME_BOUNDS.length - 1 : index;
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-hook-times-"));
  roots.push(root);
  return resolve(root, TERMINAL_HOOK_TIMES_DIRECTORY);
}

/** Buckets with `count` answers at `milliseconds` each, summed over `answers`. */
function buckets(...answers: readonly [milliseconds: number, count: number][]): number[] {
  const counts = TERMINAL_HOOK_TIME_BOUNDS.map(() => 0);
  for (const [milliseconds, count] of answers) counts[bucketOf(milliseconds)]! += count;
  return counts;
}

const read = (
  answered: Record<string, number[]>,
  untimed = 0,
  split: Partial<Record<"client" | "server" | "wait" | "run", Record<string, number[]>>> = {},
  conditions: TerminalHookTimesRead["conditions"] = {},
  stagesBeside: TerminalHookTimesRead["stagesBeside"] = {},
) => ({
  files: 1,
  answered,
  client: split.client ?? {},
  server: split.server ?? {},
  wait: split.wait ?? {},
  run: split.run ?? {},
  conditions,
  stagesBeside,
  untimed,
  unreadable: [],
});

describe("the bucket a time falls in", () => {
  it("holds a time at most its bound, so the target is a bucket edge", async () => {
    expect(TERMINAL_HOOK_TIME_BOUNDS).toContain(TOOL_HOOK_P95_TARGET_MS);
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 9);
    for (const milliseconds of [0, 200, 200.4, 10_000_000]) writer.answered("tool", milliseconds);
    await writer.flush();
    const tool = (await readTerminalHookTimes(times, "2026-12-17")).answered.tool!;
    const at = (bound: number) => tool[TERMINAL_HOOK_TIME_BOUNDS.indexOf(bound)];
    expect(at(10)).toBe(1);
    expect(at(200)).toBe(1);
    expect(at(210)).toBe(1);
    expect(tool.at(-1)).toBe(1);
    expect(tool.reduce((sum, count) => sum + count, 0)).toBe(4);
  });
});

describe("a server's hook times", () => {
  it("counts each answer in its UTC day and bucket, and each untimed request, in its own file", async () => {
    const times = await directory();
    let now = NOON;
    const writer = terminalHookTimes(times, () => now, 4242);
    writer.answered("tool", 120);
    writer.answered("tool", 120);
    writer.answered("prompt", 900);
    writer.untimed();
    now = NOON + DAY;
    writer.answered("tool", 250);
    await writer.flush();
    expect(await readdir(times)).toEqual([`server-4242-${NOON}.json`]);
    const first = await readTerminalHookTimes(times, "2026-12-17");
    expect(first).toEqual({
      files: 1,
      answered: { tool: buckets([120, 2]), prompt: buckets([900, 1]) },
      client: {},
      server: {},
      wait: {},
      run: {},
      conditions: {},
      stagesBeside: {},
      untimed: 1,
      unreadable: [],
    });
    expect((await readTerminalHookTimes(times, "2026-12-18")).answered).toEqual({
      tool: buckets([250, 1]),
    });
  });

  it("sums a day over every server's file, so overlapping servers never write each other's counts", async () => {
    const times = await directory();
    const one = terminalHookTimes(times, () => NOON, 1);
    const two = terminalHookTimes(times, () => NOON, 2);
    one.answered("tool", 50);
    two.answered("tool", 50);
    two.untimed();
    await Promise.all([one.flush(), two.flush()]);
    expect(await readTerminalHookTimes(times, "2026-12-17")).toEqual({
      files: 2,
      answered: { tool: buckets([50, 2]) },
      client: {},
      server: {},
      wait: {},
      run: {},
      conditions: {},
      stagesBeside: {},
      untimed: 1,
      unreadable: [],
    });
  });

  it("keeps the kept days in a file, however long the server runs", async () => {
    const times = await directory();
    let now = NOON;
    const writer = terminalHookTimes(times, () => now, 7);
    for (let day = 0; day <= KEPT_DAYS; day += 1) {
      now = NOON + day * DAY;
      writer.answered("tool", 10);
    }
    await writer.flush();
    const [name] = await readdir(times);
    const file = JSON.parse(await readFile(resolve(times, name!), "utf8")) as {
      days: Record<string, unknown>;
    };
    expect(Object.keys(file.days)).toHaveLength(KEPT_DAYS);
    expect(file.days["2026-12-17"]).toBeUndefined();
  });

  it("removes another server's file once it is untouched for the kept days, and keeps a recent one", async () => {
    const times = await directory();
    await mkdir(times, { recursive: true });
    const old = resolve(times, "server-1-1.json");
    const recent = resolve(times, "server-2-2.json");
    await writeFile(old, "{}");
    await writeFile(recent, "{}");
    const untouched = new Date(NOON - (KEPT_DAYS * DAY + 60_000));
    await utimes(old, untouched, untouched);
    const kept = new Date(NOON - DAY);
    await utimes(recent, kept, kept);
    const writer = terminalHookTimes(times, () => NOON, 3);
    writer.answered("tool", 10);
    await writer.flush();
    expect((await readdir(times)).sort()).toEqual(
      [`server-3-${NOON}.json`, "server-2-2.json"].sort(),
    );
  });

  it("writes every count before an exit that waits for no write, and removes its old temporary file", async () => {
    const times = await directory();
    await mkdir(times, { recursive: true });
    const leftover = resolve(times, "server-1-1.json.exit.tmp");
    await writeFile(leftover, "{}");
    const untouched = new Date(NOON - (KEPT_DAYS * DAY + 60_000));
    await utimes(leftover, untouched, untouched);
    const writer = terminalHookTimes(times, () => NOON, 8);
    writer.answered("tool", 50);
    await writer.flush();
    // The count an overrun notes just before it exits; the process ends before an async write lands
    // (Orin's probe E2 on #1717).
    writer.answered("tool", 20_500);
    writer.writeBeforeExit();
    const name = `server-8-${NOON}.json`;
    const file = JSON.parse(readFileSync(resolve(times, name), "utf8")) as {
      days: Record<string, { answered: Record<string, number[]> }>;
    };
    expect(file.days["2026-12-17"]!.answered.tool).toEqual(buckets([50, 1], [20_500, 1]));
    expect(readdirSync(times)).toEqual([name]);
    await writer.flush();
  });

  it("names every file it could not read instead of counting it as none", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 5);
    writer.answered("tool", 10);
    await writer.flush();
    await writeFile(resolve(times, "server-6-6.json"), "{not json");
    await writeFile(
      resolve(times, "server-7-7.json"),
      JSON.stringify({ schemaVersion: 1, bounds: [1, 2], days: {} }),
    );
    expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
      files: 1,
      unreadable: ["server-6-6.json", "server-7-7.json"],
    });
  });

  it("names a file whose wait or run is not counts per kind as unreadable", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 13);
    writer.answered("tool", 180, 40, 25);
    await writer.flush();
    const [name] = await readdir(times);
    const file = JSON.parse(await readFile(resolve(times, name!), "utf8")) as {
      days: Record<string, Record<string, unknown>>;
    };
    const day = file.days["2026-12-17"]!;
    await writeFile(
      resolve(times, "server-8-8.json"),
      JSON.stringify({ ...file, days: { "2026-12-17": { ...day, wait: { tool: [1] } } } }),
    );
    await writeFile(
      resolve(times, "server-9-9.json"),
      JSON.stringify({ ...file, days: { "2026-12-17": { ...day, run: { tool: "25" } } } }),
    );
    expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
      files: 1,
      unreadable: ["server-8-8.json", "server-9-9.json"],
    });
  });

  it("reads no file as no server, not as an error", async () => {
    const times = await directory();
    expect(await readTerminalHookTimes(times, "2026-12-17")).toEqual({
      files: 0,
      answered: {},
      client: {},
      server: {},
      wait: {},
      run: {},
      conditions: {},
      stagesBeside: {},
      untimed: 0,
      unreadable: [],
    });
  });

  it("splits an answer that came with the client's part into the client's time and the rest", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 11);
    writer.answered("tool", 180, 150);
    writer.answered("tool", 120);
    await writer.flush();
    expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
      answered: { tool: buckets([180, 1], [120, 1]) },
      client: { tool: buckets([150, 1]) },
      server: { tool: buckets([30, 1]) },
      wait: {},
      run: {},
    });
  });

  it("splits the server's part of an answer that came with the hook's run into the wait and the run", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 12);
    writer.answered("tool", 180, 40, 25);
    writer.answered("tool", 180, 150);
    await writer.flush();
    expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
      client: { tool: buckets([40, 1], [150, 1]) },
      server: { tool: buckets([140, 1], [30, 1]) },
      wait: { tool: buckets([115, 1]) },
      run: { tool: buckets([25, 1]) },
    });
  });

  it("counts an answer by the load and the hooks beside it at once, summed over every server's file", async () => {
    const times = await directory();
    const one = terminalHookTimes(times, () => NOON, 14);
    const two = terminalHookTimes(times, () => NOON, 15);
    one.answered("tool", 180, 40, 25, { load: "1-2", beside: "0" });
    one.answered("tool", 300, 40, 25, { load: "1-2", beside: "2" });
    two.answered("tool", 180, undefined, undefined, { load: "1-2", beside: "0" });
    two.answered("tool", 90);
    await Promise.all([one.flush(), two.flush()]);
    expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
      answered: { tool: buckets([180, 2], [300, 1], [90, 1]) },
      conditions: {
        "1-2": { "0": { tool: buckets([180, 2]) }, "2": { tool: buckets([300, 1]) } },
      },
      unreadable: [],
    });
  });

  it("names a file whose conditions are not counts per band and kind as unreadable", async () => {
    const times = await directory();
    await mkdir(times, { recursive: true });
    const malformed = [
      null,
      { "1-2": 3 },
      { "1-2": { "0": 3 } },
      { "1-2": { "0": { tool: [1] } } },
    ];
    for (const [index, conditions] of malformed.entries())
      await writeFile(
        resolve(times, `server-${index}-1.json`),
        JSON.stringify({
          schemaVersion: 1,
          bounds: TERMINAL_HOOK_TIME_BOUNDS,
          days: { "2026-12-17": { answered: {}, untimed: 0, conditions } },
        }),
      );
    expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
      files: 0,
      unreadable: ["server-0-1.json", "server-1-1.json", "server-2-1.json", "server-3-1.json"],
    });
  });

  const stages = (runMicroseconds: number, rules: number): TerminalHookStages => ({
    handler: "knowledge",
    runMicroseconds,
    cpuMicroseconds: 5_000,
    namedMicroseconds: rules,
    steps: { rules: [1, rules, 4_000] },
  });

  it("sums the steps of the runs that came with them by the hooks beside, handler, and band, over every server's file", async () => {
    const times = await directory();
    const one = terminalHookTimes(times, () => NOON, 16);
    const two = terminalHookTimes(times, () => NOON, 17);
    const beside = (count: string) => ({ load: "1-2", beside: count });
    one.answered("tool", 180, 40, 90, beside("0"), stages(90_000, 30_000));
    one.answered("tool", 400, 40, 300, beside("2"), stages(300_000, 250_000));
    two.answered("tool", 420, 40, 310, beside("2"), stages(310_000, 260_000));
    two.answered("tool", 420, 40, 320, undefined, stages(320_000, 1_000));
    two.answered("tool", 90);
    await Promise.all([one.flush(), two.flush()]);
    const { stagesBeside, unreadable } = await readTerminalHookTimes(times, "2026-12-17");
    expect(unreadable).toEqual([]);
    expect(stagesBeside).toMatchObject({
      0: { knowledge: { "0-100": { answers: 1, steps: { rules: [1, 30_000, 4_000] } } } },
      2: {
        knowledge: {
          "200+": {
            answers: 2,
            runMicroseconds: 610_000,
            cpuMicroseconds: 10_000,
            namedMicroseconds: 510_000,
            steps: { rules: [2, 510_000, 8_000] },
          },
        },
      },
      unknown: { knowledge: { "200+": { answers: 1 } } },
    });
    expect(Object.keys(stagesBeside)).toEqual(["0", "2", "unknown"]);
  });

  it("reads the steps of a file from before they were split as beside an unknown number of hooks", async () => {
    const times = await directory();
    const now = terminalHookTimes(times, () => NOON, 18);
    now.answered("tool", 420, 40, 310, undefined, stages(310_000, 260_000));
    await now.flush();
    const { handler, ...sums } = stages(300_000, 250_000);
    await writeFile(
      resolve(times, "server-1-1.json"),
      JSON.stringify({
        schemaVersion: 1,
        bounds: TERMINAL_HOOK_TIME_BOUNDS,
        days: {
          "2026-12-17": {
            answered: { tool: buckets([400, 1]) },
            untimed: 0,
            stages: { [handler]: { "200+": { answers: 1, ...sums } } },
          },
        },
      }),
    );
    expect((await readTerminalHookTimes(times, "2026-12-17")).stagesBeside).toMatchObject({
      unknown: { knowledge: { "200+": { answers: 2, runMicroseconds: 610_000 } } },
    });
  });

  it.each([
    { stages: { knowledge: { "0-100": 3 } } },
    { stagesBeside: { 1: { knowledge: { "0-100": 3 } } } },
  ])(
    "names a file whose steps are not sums per handler and band as unreadable: %j",
    async (part) => {
      const times = await directory();
      await mkdir(times, { recursive: true });
      await writeFile(
        resolve(times, "server-1-1.json"),
        JSON.stringify({
          schemaVersion: 1,
          bounds: TERMINAL_HOOK_TIME_BOUNDS,
          days: { "2026-12-17": { answered: {}, untimed: 0, ...part } },
        }),
      );
      expect(await readTerminalHookTimes(times, "2026-12-17")).toMatchObject({
        files: 0,
        stagesBeside: {},
        unreadable: ["server-1-1.json"],
      });
    },
  );

  it("reads a file from before the split as whole times alone", async () => {
    const times = await directory();
    await mkdir(times, { recursive: true });
    await writeFile(
      resolve(times, "server-1-1.json"),
      JSON.stringify({
        schemaVersion: 1,
        bounds: TERMINAL_HOOK_TIME_BOUNDS,
        days: { "2026-12-17": { answered: { tool: buckets([90, 3]) }, untimed: 0 } },
      }),
    );
    expect(await readTerminalHookTimes(times, "2026-12-17")).toEqual({
      files: 1,
      answered: { tool: buckets([90, 3]) },
      client: {},
      server: {},
      wait: {},
      run: {},
      conditions: {},
      stagesBeside: {},
      untimed: 0,
      unreadable: [],
    });
  });
});

describe("a day's report", () => {
  it("meets the tool target when the 95th answer by nearest rank is in a bucket at most the target", () => {
    const report = hookTimesReport("2026-12-17", read({ tool: buckets([100, 95], [210, 5]) }));
    expect(report.kinds).toEqual([
      {
        kind: "tool",
        answered: 100,
        p50: { over: 90, atMost: 100 },
        p95: { over: 90, atMost: 100 },
        client: null,
        server: null,
        wait: null,
        run: null,
        stages: null,
        conditions: {
          load: [{ band: "unknown", answered: 100, p95: { over: 90, atMost: 100 }, overTarget: 5 }],
          beside: [
            { band: "unknown", answered: 100, p95: { over: 90, atMost: 100 }, overTarget: 5 },
          ],
          both: [
            {
              load: "unknown",
              band: "unknown",
              answered: 100,
              p95: { over: 90, atMost: 100 },
              overTarget: 5,
            },
          ],
        },
        target: { p95AtMostMs: TOOL_HOOK_P95_TARGET_MS, judgment: "met" },
      },
    ]);
  });

  it("shows the client's part and the rest over the answers that came with it, else says the split is unknown", () => {
    const split = hookTimesReport(
      "2026-12-17",
      read({ tool: buckets([180, 40]) }, 0, {
        client: { tool: buckets([150, 30]) },
        server: { tool: buckets([30, 30]) },
      }),
    );
    expect(split.kinds[0]).toMatchObject({
      client: { timed: 30, p95: { over: 140, atMost: 150 } },
      server: { timed: 30, p95: { over: 20, atMost: 30 } },
    });
    expect(formatHookTimesReport(split)).toContain(
      "    of 30 answers with the client's part: client before connecting p50 140 to 150 ms, p95 140 to 150 ms; server and connection p50 20 to 30 ms, p95 20 to 30 ms",
    );
    expect(
      formatHookTimesReport(hookTimesReport("2026-12-17", read({ tool: buckets([180, 40]) }))),
    ).toContain("    split unknown: no answer came with the client's part");
  });

  it("shows the wait before the hook ran and the hook's run over the answers that came with the run, else says so", () => {
    const split = hookTimesReport(
      "2026-12-17",
      read({ tool: buckets([180, 40]) }, 0, {
        client: { tool: buckets([40, 30]) },
        server: { tool: buckets([140, 30]) },
        wait: { tool: buckets([115, 20]) },
        run: { tool: buckets([25, 20]) },
      }),
    );
    expect(split.kinds[0]).toMatchObject({
      wait: { timed: 20, p95: { over: 110, atMost: 120 } },
      run: { timed: 20, p95: { over: 20, atMost: 30 } },
    });
    expect(formatHookTimesReport(split)).toContain(
      "    of 20 answers with the hook's run: waiting before the hook ran p50 110 to 120 ms, p95 110 to 120 ms; hook run p50 20 to 30 ms, p95 20 to 30 ms",
    );
    expect(
      formatHookTimesReport(hookTimesReport("2026-12-17", read({ tool: buckets([180, 40]) }))),
    ).toContain("    server's part split unknown: no answer came with the hook's run");
  });

  it("splits the tool answers by load and by hooks beside, and names those without either as unknown", () => {
    const report = hookTimesReport(
      "2026-12-17",
      read(
        { tool: buckets([100, 60], [200, 10], [300, 40]), stop: buckets([900, 40]) },
        0,
        {},
        {
          unknown: { "1": { tool: buckets([100, 5]) } },
          "4+": { "1": { tool: buckets([100, 10], [300, 30]) } },
          "0-1": { "0": { tool: buckets([100, 30], [200, 10]) }, "1": { tool: buckets([300, 5]) } },
        },
      ),
    );
    const tool = report.kinds.find(({ kind }) => kind === "tool")!.conditions!;
    expect(report.kinds.find(({ kind }) => kind === "stop")!.conditions).toBeNull();
    const counts = (bands: readonly { band: string; answered: number; overTarget: number }[]) =>
      bands.map(({ band, answered, overTarget }) => [band, answered, overTarget]);
    // The 200 ms answers are at the target, not over it.
    expect(counts(tool.load)).toEqual([
      ["0-1", 45, 5],
      ["4+", 40, 30],
      ["unknown", 25, 5],
    ]);
    expect(counts(tool.beside)).toEqual([
      ["0", 40, 0],
      ["1", 50, 35],
      ["unknown", 20, 5],
    ]);
    expect(tool.both.map(({ load, band, answered }) => [load, band, answered])).toEqual([
      ["0-1", "0", 40],
      ["0-1", "1", 5],
      ["4+", "1", 40],
      ["unknown", "1", 5],
      ["unknown", "unknown", 20],
    ]);
    const text = formatHookTimesReport(report);
    expect(text).toContain(
      [
        "    by the host's load per core as the answer left:",
        "      0-1: 45 answered; p95 290 to 300 ms; 11.1% over 200 ms (0 beside: 40, 0.0% over 200 ms; 1 beside: 5, 100.0% over 200 ms)",
        "      4+: 40 answered; p95 290 to 300 ms; 75.0% over 200 ms (1 beside: 40, 75.0% over 200 ms)",
        "      unknown: 25 answered; p95 290 to 300 ms; 20.0% over 200 ms; fewer than 30 answers (1 beside: 5, 0.0% over 200 ms; unknown beside: 20, 25.0% over 200 ms)",
        "    by the most other hooks held at one moment beside it:",
        "      0: 40 answered; p95 190 to 200 ms; 0.0% over 200 ms",
      ].join("\n"),
    );
    expect(text.match(/by the host's load/gu)).toHaveLength(1);
  });

  it("puts a tool run's steps beside each other per band, and says so when no answer came with them", () => {
    const tool = buckets([100, 40]);
    const sums = { answers: 2, runMicroseconds: 600_000, cpuMicroseconds: 40_000 };
    const report = hookTimesReport(
      "2026-12-17",
      read(
        { tool, stop: tool },
        0,
        {},
        {},
        {
          1: {
            claim: {
              "200+": {
                ...sums,
                namedMicroseconds: 500_000,
                steps: { write_intent: [2, 480_000, 9_000] },
              },
            },
          },
        },
      ),
    );
    expect(report.kinds.find(({ kind }) => kind === "stop")!.stages).toBeNull();
    const text = formatHookTimesReport(report);
    expect(text).toContain(
      "      claim, run 200+ ms: 2 answered; mean run 300 ms, process CPU 20, in no named step 50; write_intent 240",
    );
    const without = formatHookTimesReport(
      hookTimesReport("2026-12-17", read({ tool, stop: tool })),
    );
    // The tool kind alone says so: no other kind's run is measured by step.
    expect(without.match(/steps unknown: no answer came with them/gu)).toHaveLength(1);
  });

  it("says no answer is without its conditions when every one came with them", () => {
    const tool = buckets([100, 40]);
    const text = formatHookTimesReport(
      hookTimesReport("2026-12-17", read({ tool }, 0, {}, { "2-3": { "0": { tool } } })),
    );
    expect(text.match(/^ {6}unknown: none answered$/gmu)).toHaveLength(2);
  });

  it("misses the tool target when the 95th answer is over it, and meets it at the target", () => {
    const report = hookTimesReport("2026-12-17", read({ tool: buckets([200, 94], [210, 6]) }));
    expect(report.kinds[0]).toMatchObject({
      p95: { over: 200, atMost: 210 },
      target: { judgment: "missed" },
    });
    const atTarget = hookTimesReport("2026-12-17", read({ tool: buckets([200, 95], [210, 5]) }));
    expect(atTarget.kinds[0]).toMatchObject({
      p95: { over: 190, atMost: 200 },
      target: { judgment: "met" },
    });
  });

  it("judges no target on fewer answers than the minimum, and none for a prompt", () => {
    const report = hookTimesReport(
      "2026-12-17",
      read({ tool: buckets([5_000, 29]), prompt: buckets([900, 40]) }),
    );
    expect(report.kinds.map((times) => [times.kind, times.target])).toEqual([
      ["prompt", null],
      ["tool", { p95AtMostMs: TOOL_HOOK_P95_TARGET_MS, judgment: "not_judged" }],
    ]);
  });

  it("says unknown, not zero, when no server recorded the day or no tool hook was answered", () => {
    expect(
      formatHookTimesReport(hookTimesReport("2026-12-17", { ...read({}), files: 0 })),
    ).toContain("No server recorded hook times on this day: every time is unknown.");
    expect(
      formatHookTimesReport(hookTimesReport("2026-12-17", read({ stop: buckets([20_000, 1]) }))),
    ).toContain("tool: none answered; its p95 is unknown.");
  });

  it("names what it did not time", () => {
    const report = hookTimesReport("2026-12-17", read({ tool: buckets([100, 30]) }, 4));
    expect(report).toMatchObject({ complete: true, untimed: 4 });
    const text = formatHookTimesReport(report);
    expect(text).toContain(
      "tool: 30 answered; p50 90 to 100 ms; p95 90 to 100 ms; target p95 at most 200 ms: met",
    );
    expect(text).toContain(
      "Not timed: 4 requests the server took or declined without a client start or an answer",
    );
  });

  it("reports counts as lower bounds and judges nothing while a file could not be read", () => {
    const report = hookTimesReport("2026-12-17", {
      ...read({ tool: buckets([100, 30]) }, 4),
      unreadable: ["server-6-6.json"],
    });
    expect(report).toMatchObject({
      complete: false,
      untimed: null,
      kinds: [{ kind: "tool", answered: 30, target: { judgment: "unknown" } }],
    });
    const text = formatHookTimesReport(report);
    expect(text).toContain(
      "tool: at least 30 answered; p50 90 to 100 ms; p95 90 to 100 ms; target p95 at most 200 ms: unknown, a file could not be read",
    );
    expect(text).toContain("Not timed: an unknown number of requests the server took or declined");
    expect(text).toContain(
      "Lervo could not read 1 files, so every count above is a lower bound and no p95 is judged: server-6-6.json",
    );
  });

  it("says no readable file held the day, not that no server recorded it, when only unreadable files did", () => {
    const report = hookTimesReport("2026-12-17", {
      files: 0,
      answered: {},
      client: {},
      server: {},
      wait: {},
      run: {},
      conditions: {},
      stagesBeside: {},
      untimed: 0,
      unreadable: ["server-6-6.json"],
    });
    expect(report.untimed).toBeNull();
    const text = formatHookTimesReport(report);
    expect(text).toContain("No readable server file held this day: every time is unknown.");
    expect(text).not.toContain("No server recorded");
    expect(text).not.toContain("Not timed: 0");
  });
});

describe("lervo terminal hook-times", () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      io: {
        cwd: "/",
        stdout: (text: string) => out.push(text),
        stderr: (text: string) => err.push(text),
      },
    };
  };

  it("reports the asked day from the runtime store, today by default", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 9);
    writer.answered("tool", 100);
    await writer.flush();
    const store = resolve(times, "..");
    const today = io();
    expect(await runTerminalHookTimesCommand(["--json"], today.io, () => NOON, store)).toBe(0);
    expect(JSON.parse(today.out.join(""))).toMatchObject({
      day: "2026-12-17",
      files: 1,
      kinds: [{ kind: "tool", answered: 1, target: { judgment: "not_judged" } }],
    });
    const other = io();
    expect(
      await runTerminalHookTimesCommand(["--day", "2026-12-16"], other.io, () => NOON, store),
    ).toBe(0);
    expect(other.out.join("")).toContain("Whole hook times on 2026-12-16 (UTC)");
    expect(other.out.join("")).toContain("every time is unknown");
  });

  it("refuses a day that is not a UTC calendar day", async () => {
    const store = resolve(await directory(), "..");
    for (const day of ["2026-12-32", "2026-1-01", "yesterday"]) {
      const refused = io();
      expect(await runTerminalHookTimesCommand(["--day", day], refused.io, () => NOON, store)).toBe(
        1,
      );
      expect(refused.err.join("")).toContain("--day must be a UTC day");
    }
  });
});
