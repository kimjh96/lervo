import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

import { localProcessIdentity } from "@lervo/project-storage";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { hostProcessStartedAt } from "../src/check-slot-host.js";
import {
  exitPath,
  handedWaitDirectory,
  HANDED_WAIT_KEPT_DAYS,
  listHandedRuns,
  outputPath,
  pruneHandedWaits,
  stopHandedRunner,
  readHandedRuns,
  readJson,
  requestPath,
  runnerPath,
  writeJson,
  type HandedRunExit,
  type HandedRunRequest,
} from "../src/work-wait-files.js";
import { runWaitEndProcess } from "../src/work-wait-end.js";
import {
  runHandedProgram,
  runWaitRunnerProcess,
  type RunnerPorts,
} from "../src/work-wait-runner.js";
import { startRunner } from "../src/work-wait.js";

const execute = promisify(execFile);
const realpathOf = (path: string) => realpath(path);
const directories: string[] = [];
afterEach(async () => {
  delete process.env.LERVO_CLI_ENTRY;
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "lervo-work-wait-"));
  directories.push(path);
  return path;
}

/** A request for `program`, whose wait ends `ms` from now. */
async function requested(program: string[], ms = 60_000) {
  const path = await directory();
  const request: HandedRunRequest = {
    itemId: `pli_${"a".repeat(24)}`,
    since: new Date().toISOString(),
    until: new Date(Date.now() + ms).toISOString(),
    program,
    cwd: path,
    root: path,
    host: { host: "a1b2c3d4e5f6", boot: "t1", pidNamespace: "" },
  };
  await writeJson(requestPath(path), request);
  return { path, request };
}

function ports(end: RunnerPorts["end"] = async () => undefined) {
  const told: string[] = [];
  const ended: HandedRunExit[] = [];
  return {
    told,
    ended,
    value: {
      now: () => new Date(),
      tell: (line: string) => void told.push(line),
      end: async (request: HandedRunRequest, exit: HandedRunExit) => {
        ended.push(exit);
        await end(request, exit);
      },
      killGraceMs: 200,
      endRetryMs: [0, 0],
    } satisfies RunnerPorts,
  };
}

/** What the runner of one wait left. */
const readOne = async (root: string, itemId: string, since: string) =>
  (await readHandedRuns(root, [{ itemId, since }]))[0];

const node = (script: string) => [process.execPath, "-e", script];

/** Whether process `pid` stops existing within `ms`, looked at every 20 ms. */
async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((settle) => setTimeout(settle, 20));
  }
}

/**
 * The program's output once a line of it matches `line`. A program on a loaded host can take
 * seconds to start, so this waits for what it prints instead of guessing a time; a program that
 * never prints fails the test with what it did print.
 */
async function printed(path: string, line: RegExp): Promise<string> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const output = await readFile(outputPath(path), "utf8").catch(() => "");
    if (line.test(output)) return output;
    if (Date.now() >= deadline) {
      throw new Error(`The program never printed ${line}; it printed ${JSON.stringify(output)}.`);
    }
    await new Promise((settle) => setTimeout(settle, 20));
  }
}

/**
 * Runs the program with a stop and a deadline the test calls itself: the stop as the core sends it
 * once nobody waits, and the deadline as its timer fires, but only once the program has started.
 */
function stoppable(path: string, runner: ReturnType<typeof ports>) {
  let stop: (() => void) | null = null;
  let deadline: (() => void) | null = null;
  const running = runHandedProgram(path, {
    ...runner.value,
    onStop: (end) => {
      stop = end;
      return () => undefined;
    },
    atDeadline: (fire) => {
      deadline = fire;
      return () => undefined;
    },
  });
  return { running, stop: () => stop?.(), deadline: () => deadline?.() };
}

describe("the runner of a wait the agent handed Lervo (ADR-0730)", () => {
  it("runs the program, keeps its output, writes how it ended, and then the wait's end", async () => {
    const { path } = await requested(node("console.log('measured 2h'); process.exit(3)"));
    const runner = ports();
    const before = Date.now();
    expect(await runHandedProgram(path, runner.value)).toBe(0);
    expect(runner.told).toEqual(["started"]);
    const exit = await readJson<HandedRunExit>(exitPath(path));
    expect(exit).toMatchObject({ exitCode: 3, signal: null, timedOut: false });
    expect(runner.ended).toEqual([exit]);
    expect(await readFile(outputPath(path), "utf8")).toContain("measured 2h");
    // Its identity is its starter's host with its own number: it opens no store to read the host.
    const kept = await readJson<{
      identity: unknown;
      startedAt: string;
      processStartedAt: string | null;
    }>(runnerPath(path));
    // The time tells the runner from a later process of its number.
    expect(Date.parse(kept!.startedAt)).toBeGreaterThanOrEqual(before);
    expect(kept?.processStartedAt).toBe(hostProcessStartedAt(process.pid));
    expect(kept?.identity).toEqual({
      host: "a1b2c3d4e5f6",
      boot: "t1",
      pidNamespace: "",
      pid: process.pid,
    });
  });

  it("leaves no deadline or stop listener behind once the program has ended", async () => {
    // The runner's process only sets its exit code, so a deadline left armed would keep it alive
    // until the wait's time, and then signal a group that ended long before (Orin, #1455). The
    // deadline's own timer is watched: a count of every timer moves with timers of other work.
    const hour = 60 * 60_000;
    const armed = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    onTestFinished(() => {
      armed.mockRestore();
      cleared.mockRestore();
    });
    const { path } = await requested(node("process.exit(0)"), hour);
    const stops = process.listenerCount("SIGTERM");
    expect(await runHandedProgram(path, ports().value)).toBe(0);
    const deadlines = armed.mock.calls
      .map((call, index) => ({ ms: call[1] ?? 0, timer: armed.mock.results[index]?.value }))
      .filter(({ ms }) => ms > hour - 60_000);
    expect(deadlines).toHaveLength(1);
    expect(cleared).toHaveBeenCalledWith(deadlines[0]!.timer);
    expect(process.listenerCount("SIGTERM")).toBe(stops);
  });

  it("ends the program at the deadline, as a timeout", async () => {
    // Nothing here needs the program to have started: the group ends whatever it has reached.
    const { path } = await requested(node("setTimeout(() => {}, 60000)"), 300);
    const runner = ports();
    const started = Date.now();
    expect(await runHandedProgram(path, runner.value)).toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await readJson<HandedRunExit>(exitPath(path))).toMatchObject({
      exitCode: null,
      signal: "SIGTERM",
      timedOut: true,
    });
  });

  for (const [how, timedOut] of [
    ["at the deadline", true],
    ["on a stop", false],
  ] as const) {
    it(
      `ends the program's whole group ${how}, its own children too`,
      { timeout: 30_000 },
      async () => {
        // The deadline and the stop each come only once the program has printed its child's number:
        // a real 300 ms deadline raced the start of the program, and an empty output read as
        // process 0, which always exists (#1448, shard 2/4).
        const { path } = await requested(
          node(
            "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); console.log(c.pid); setTimeout(() => {}, 60000)",
          ),
        );
        const runner = ports();
        const control = stoppable(path, runner);
        const child = Number((await printed(path, /^\d+$/m)).trim());
        expect(child).toBeGreaterThan(0);
        if (timedOut) control.deadline();
        else control.stop();
        expect(await control.running).toBe(0);
        expect(await readJson<HandedRunExit>(exitPath(path))).toMatchObject({
          exitCode: null,
          signal: "SIGTERM",
          timedOut,
        });
        // The grandchild ends after the group's SIGTERM, but not synchronously: on a loaded host it
        // can still exist for a while, so look until it is gone, within a bound (PR 1300, shard 4/4).
        expect(await goneWithin(child, 5_000)).toBe(true);
      },
    );
  }

  it(
    "ends a program nobody waits for, with its group, even one that ignores SIGTERM",
    { timeout: 30_000 },
    async () => {
      const { path } = await requested(
        node("process.on('SIGTERM', () => {}); console.log('up'); setTimeout(() => {}, 60000)"),
      );
      const runner = ports();
      const { running, stop } = stoppable(path, runner);
      // Once the program printed, it has its handler; then the core asks the runner to stop.
      await printed(path, /up/);
      const asked = Date.now();
      stop();
      expect(await running).toBe(0);
      expect(Date.now() - asked).toBeLessThan(2_000);
      expect(await readJson<HandedRunExit>(exitPath(path))).toMatchObject({
        exitCode: null,
        signal: "SIGKILL",
        timedOut: false,
      });
    },
  );

  it(
    "takes every SIGTERM it gets, so a second one never ends it before its program (Bora, #1225)",
    { timeout: 30_000 },
    async () => {
      const { path } = await requested(
        node("process.on('SIGTERM', () => {}); console.log('up'); setTimeout(() => {}, 60000)"),
      );
      // No stop port: the runner listens for real signals, as its own process does.
      const listening = process.listenerCount("SIGTERM");
      const running = runHandedProgram(path, ports().value);
      await printed(path, /up/);
      // The core looks twice within the grace; with a once-only handler the second signal would end
      // this process, which runs the runner.
      process.kill(process.pid, "SIGTERM");
      await new Promise((settle) => setTimeout(settle, 50));
      process.kill(process.pid, "SIGTERM");
      expect(await running).toBe(0);
      expect(await readJson<HandedRunExit>(exitPath(path))).toMatchObject({ signal: "SIGKILL" });
      expect(process.listenerCount("SIGTERM")).toBe(listening);
    },
  );

  it("signals only a runner it knows alive by number and start time, and without an exit", async () => {
    const root = await directory();
    const files = { itemId: `pli_${"e".repeat(24)}`, sinceMs: Date.now() };
    const at = handedWaitDirectory(root, files.itemId, new Date(files.sinceMs).toISOString());
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
      stdio: "ignore",
    });
    const gone = new Promise((settle) => child.once("exit", settle));
    try {
      await new Promise((settle) => child.once("spawn", settle));
      const identity = { ...localProcessIdentity(), pid: child.pid! };
      // The runner that wrote this ended before the process that has its number now started.
      const before = new Date(Date.now() - 60_000).toISOString();
      await writeJson(runnerPath(at), { identity, startedAt: before });
      expect(await stopHandedRunner(root, files)).toBe("not_signalled");
      // An earlier version also kept the start as `ps` printed it, in the zone the host had then.
      const started = "Thu Jan  1 09:00:00 1970";
      await writeJson(runnerPath(at), { identity, started, startedAt: new Date().toISOString() });
      await writeJson(exitPath(at), { exitCode: 0, signal: null, endedAt: "x", timedOut: false });
      expect(await stopHandedRunner(root, files)).toBe("ended");
      await rm(exitPath(at));
      expect(await stopHandedRunner(root, files)).toBe("signalled");
      await gone;
      expect(child.signalCode).toBe("SIGTERM");
      expect(await listHandedRuns(root)).toEqual([files]);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("says why when the program cannot start, and writes no end", async () => {
    const { path } = await requested(["/nonexistent/lervo-program"]);
    const runner = ports();
    expect(await runHandedProgram(path, runner.value)).toBe(1);
    expect(runner.told).toEqual(["failed ENOENT"]);
    expect(await readJson(exitPath(path))).toBeNull();
    expect(runner.ended).toEqual([]);
  });

  it("leaves the end to the core when the records cannot take it", async () => {
    const { path } = await requested(node("process.exit(0)"));
    const runner = ports(async () => {
      throw new Error("the store is busy");
    });
    expect(await runHandedProgram(path, runner.value)).toBe(0);
    expect(runner.ended).toHaveLength(2);
    expect(await readJson<HandedRunExit>(exitPath(path))).toMatchObject({ exitCode: 0 });
  });

  it("is read by the core: an exit, a live runner, or a runner gone without one", async () => {
    const root = await directory();
    const itemId = `pli_${"b".repeat(24)}`;
    const since = new Date().toISOString();
    const at = handedWaitDirectory(root, itemId, since);
    // No files: the wait began only after its runner wrote them, so they are gone.
    expect(await readOne(root, itemId, since)).toEqual({ exit: null, alive: false });
    await writeJson(runnerPath(at), { identity: localProcessIdentity() });
    expect(await readOne(root, itemId, since)).toEqual({ exit: null, alive: true });
    const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
    const dead = { ...localProcessIdentity(), pid: Number(gone.stdout.toString()) };
    await writeJson(runnerPath(at), { identity: dead });
    expect(await readOne(root, itemId, since)).toEqual({ exit: null, alive: false });
    const exit = { exitCode: 0, signal: null, endedAt: since, timedOut: false };
    await writeJson(exitPath(at), exit);
    expect(await readOne(root, itemId, since)).toEqual({ exit, alive: false });
    // An exit file that does not read never counts as an end.
    await writeFile(exitPath(at), "{");
    expect(await readOne(root, itemId, since)).toEqual({ exit: null, alive: false });
  });

  it("reads a runner as alive when `ps` rounds its start past the time it wrote", async () => {
    const root = await directory();
    const itemId = `pli_${"f".repeat(24)}`;
    const since = new Date().toISOString();
    const at = handedWaitDirectory(root, itemId, since);
    await writeFile(join(root, "ps"), '#!/bin/sh\necho "$4 Sat Dec  5 09:30:01 2026"\n', {
      mode: 0o700,
    });
    vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH ?? ""}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    const identity = localProcessIdentity();
    // A runner of an earlier version kept no start of its process; one that could not read it, null.
    for (const kept of [{}, { processStartedAt: null }]) {
      await writeJson(runnerPath(at), { identity, startedAt: "2026-12-05T09:30:00.400Z", ...kept });
      expect(await readOne(root, itemId, since)).toEqual({ exit: null, alive: true });
      await writeJson(runnerPath(at), { identity, startedAt: "2026-12-05T09:29:50.000Z", ...kept });
      expect(await readOne(root, itemId, since)).toEqual({ exit: null, alive: false });
    }
  });

  it("tells a runner from a later process of its number after the clock was set back", async () => {
    const root = await directory();
    const files = { itemId: `pli_${"a".repeat(24)}`, sinceMs: Date.now() };
    const since = new Date(files.sinceMs).toISOString();
    const at = handedWaitDirectory(root, files.itemId, since);
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
      stdio: "ignore",
    });
    onTestFinished(() => void child.kill("SIGKILL"));
    await new Promise((settle) => child.once("spawn", settle));
    const identity = { ...localProcessIdentity(), pid: child.pid! };
    const read = () => readOne(root, files.itemId, since);
    for (const back of [60_000, 3_600_000]) {
      // The runner ended, and the clock went back, before the process that has its number started.
      const runnerStart = new Date(Date.now() + back).toISOString();
      const runner = { identity, startedAt: runnerStart, processStartedAt: runnerStart };
      await writeJson(runnerPath(at), runner);
      expect(await read()).toEqual({ exit: null, alive: false });
      expect(await stopHandedRunner(root, files)).toBe("not_signalled");
    }
    // The runner itself stays alive when the clock went back after it wrote its start, or before.
    const processStartedAt = hostProcessStartedAt(child.pid!);
    for (const moved of [-3_600_000, 3_600_000]) {
      const startedAt = new Date(Date.now() + moved).toISOString();
      await writeJson(runnerPath(at), { identity, startedAt, processStartedAt });
      expect(await read()).toEqual({ exit: null, alive: true });
    }
  });

  it("asks `ps` once for every live runner and answers in the waits' order (pli_51f7663a)", async () => {
    const root = await directory();
    const since = new Date().toISOString();
    const wait = (digit: string) => ({ itemId: `pli_${digit.repeat(24)}`, since });
    const [live, ended, gone, reused] = [wait("1"), wait("2"), wait("3"), wait("4")];
    const at = ({ itemId }: { itemId: string }) => handedWaitDirectory(root, itemId, since);
    const self = { ...localProcessIdentity(), pid: process.pid };
    const parent = { ...localProcessIdentity(), pid: process.ppid };
    await writeJson(runnerPath(at(live)), {
      identity: self,
      processStartedAt: "2026-12-05T09:30:01.000Z",
    });
    const exit = { exitCode: 3, signal: null, endedAt: since, timedOut: false };
    await writeJson(exitPath(at(ended)), exit);
    // Its number runs, as the first process of a host always does, but its end is known.
    await writeJson(runnerPath(at(ended)), { identity: { ...localProcessIdentity(), pid: 1 } });
    await writeJson(runnerPath(at(reused)), {
      identity: parent,
      processStartedAt: "2026-12-05T09:30:01.000Z",
    });
    const asked = join(root, "asked");
    await writeFile(
      join(root, "ps"),
      `#!/bin/sh
echo "$@" >> "${asked}"
echo "${process.ppid} Sat Dec  5 11:00:00 2026"
echo "  ${process.pid} Sat Dec  5 09:30:01 2026"
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH ?? ""}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(await readHandedRuns(root, [reused, gone, ended, live])).toEqual([
      { exit: null, alive: false },
      { exit: null, alive: false },
      { exit, alive: false },
      { exit: null, alive: true },
    ]);
    expect(await readFile(asked, "utf8")).toBe(
      `-o pid=,lstart= -p ${process.ppid},${process.pid}\n`,
    );
  });

  it("reads an exit its runner wrote just before it was found gone", async () => {
    const root = await directory();
    const itemId = `pli_${"8".repeat(24)}`;
    const since = new Date().toISOString();
    const at = handedWaitDirectory(root, itemId, since);
    const processStartedAt = "2026-12-05T09:30:01.000Z";
    await writeJson(runnerPath(at), { identity: localProcessIdentity(), processStartedAt });
    const exit = { exitCode: 0, signal: null, endedAt: since, timedOut: false };
    // The exit comes while `ps` answers, and the number then belongs to a later process.
    await writeFile(
      join(root, "ps"),
      `#!/bin/sh
echo '${JSON.stringify(exit)}' > "${exitPath(at)}"
echo "$4 Sat Dec  5 11:00:00 2026"
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH ?? ""}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(await readOne(root, itemId, since)).toEqual({ exit, alive: false });
  });

  it("does not know or signal a runner whose start `ps` does not give", async () => {
    const root = await directory();
    const files = { itemId: `pli_${"9".repeat(24)}`, sinceMs: Date.now() };
    const since = new Date(files.sinceMs).toISOString();
    const at = handedWaitDirectory(root, files.itemId, since);
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
      stdio: "ignore",
    });
    onTestFinished(() => void child.kill("SIGKILL"));
    await new Promise((settle) => child.once("spawn", settle));
    const identity = { ...localProcessIdentity(), pid: child.pid! };
    await writeJson(runnerPath(at), { identity, startedAt: since });
    await writeFile(join(root, "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH ?? ""}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(await readOne(root, files.itemId, since)).toEqual({ exit: null, alive: null });
    expect(await stopHandedRunner(root, files)).toBe("not_signalled");
  });

  it("keeps a wait's files a week after they last changed, and no longer", async () => {
    const root = await directory();
    const now = new Date();
    const since = now.toISOString();
    const old = handedWaitDirectory(root, `pli_${"c".repeat(24)}`, since);
    const recent = handedWaitDirectory(root, `pli_${"d".repeat(24)}`, since);
    await writeJson(exitPath(old), { exitCode: 0 });
    await writeJson(exitPath(recent), { exitCode: 0 });
    const weekAgo = new Date(now.getTime() - (HANDED_WAIT_KEPT_DAYS * 86_400_000 + 60_000));
    for (const path of [exitPath(old), old]) await utimes(path, weekAgo, weekAgo);
    await pruneHandedWaits(root, now);
    await expect(stat(old)).rejects.toThrow();
    expect((await stat(recent)).isDirectory()).toBe(true);
  });

  it("starts apart from its starter, in a group of its own, with Lervo's background mark", async () => {
    const path = await directory();
    const entry = join(path, "runner.mjs");
    const seen = join(path, "seen.json");
    await writeFile(
      entry,
      [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ mark: process.env.LERVO_BACKGROUND, entry: process.env.LERVO_CLI_ENTRY, args: process.argv.slice(2) }));`,
        "process.stdout.write('started\\n');",
        "setTimeout(() => {}, 30000);",
      ].join("\n"),
    );
    process.env.LERVO_CLI_ENTRY = entry;
    const started = await startRunner(join(path, "wait"), path);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    try {
      const { stdout } = await execute("ps", ["-o", "pgid=", "-p", String(started.pid)]);
      expect(Number(stdout.trim())).toBe(started.pid);
      // It writes the wait's end through the CLI that started it, so it is told that CLI's entry.
      expect(await readJson(seen)).toEqual({
        mark: "1",
        entry,
        args: ["work", "wait-runner", join(path, "wait")],
      });
    } finally {
      started.stop();
    }
  });

  it("is refused when its runner says it could not start the program", async () => {
    const path = await directory();
    const entry = join(path, "runner.mjs");
    await writeFile(entry, "process.stdout.write('failed ENOENT\\n'); process.exit(1);");
    process.env.LERVO_CLI_ENTRY = entry;
    expect(await startRunner(join(path, "wait"), path)).toEqual({ ok: false, code: "ENOENT" });
  });

  it("writes the wait's end through a short `work wait-end` of the CLI that started it", async () => {
    // The runner holds no store (pli_0a33418a): the CLI it names opens it for the one write.
    const { path, request } = await requested(node("process.exit(0)"));
    const entry = join(path, "cli.mjs");
    const seen = join(path, "end.json");
    await writeFile(
      entry,
      [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));`,
      ].join("\n"),
    );
    process.env.LERVO_CLI_ENTRY = entry;
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    onTestFinished(() => write.mockRestore());
    expect(await runWaitRunnerProcess(path)).toBe(0);
    expect(write).toHaveBeenCalledWith("started\n");
    expect(await readJson(seen)).toEqual({
      args: ["work", "wait-end", path],
      cwd: await realpathOf(request.root),
    });
  });

  it("leaves the end to the core when the wait's request or exit does not read", async () => {
    const { path } = await requested(node("process.exit(0)"));
    // The request reads, but the program never ended, so there is no exit to write.
    expect(await runWaitEndProcess(path)).toBe(1);
    expect(await runWaitEndProcess(join(path, "none"))).toBe(1);
  });
});
