// ADR-1049: an end no record says wakes the work link by itself, however quiet the repositories are.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { localProcessIdentity, openProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handWait,
  heldRunWaits,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { residentWorkLink } from "../src/work-link-resident.js";
import { endHandedRunWaits } from "../src/work-room-waits.js";
import { WatchedRunEnds } from "../src/work-run-ends-watch.js";
import { handedWaitDirectory } from "../src/work-wait-files.js";
import { exitPath, outputPath, runnerPath, writeJson } from "../src/work-wait-run-files.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

const SINCE = "2026-12-27T09:00:00.000Z";
const UNTIL = "2026-12-27T19:00:00.000Z";
/** Later than the grace a runner has after its deadline. */
const PAST_GRACE = "2026-12-27T19:02:00.000Z";
const WORK = "pli_000000000000000000000001";
const OTHER = "pli_000000000000000000000002";
const HARU: WorkAgent = { kind: "agent", agentId: "agt_haru", workspaceId: "wsp_room" };
const EXIT = { exitCode: 0, signal: null, endedAt: SINCE, timedOut: false };
const failure = (code: string): Error => Object.assign(new Error("it failed"), { code });

/** The timers one watch asked for, run by hand. */
class Timers {
  readonly armed = new Set<() => void>();

  readonly schedule = (run: () => void): (() => void) => {
    this.armed.add(run);
    return () => this.armed.delete(run);
  };

  fire(): void {
    for (const run of [...this.armed]) {
      this.armed.delete(run);
      run();
    }
  }
}

interface FakeWatch {
  readonly directory: string;
  readonly changed: (name: string | null) => void;
  readonly failed: (error: unknown) => void;
  open: boolean;
}

/**
 * Ends watched in a real directory. The system's watch is a fake one the test speaks through, unless
 * the test asks for the system's own.
 */
async function watchedEnds(watchFails: Error | null = null, systemWatch = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-run-ends-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".lervo"), { recursive: true });
  const timers = new Timers();
  const watches: FakeWatch[] = [];
  const lines: string[] = [];
  const fakeWatch = (
    directory: string,
    changed: FakeWatch["changed"],
    failed: FakeWatch["failed"],
  ): (() => void) => {
    if (watchFails !== null) throw watchFails;
    const opened: FakeWatch = { directory, changed, failed, open: true };
    watches.push(opened);
    return () => {
      opened.open = false;
    };
  };
  const ends = new WatchedRunEnds({
    schedule: timers.schedule,
    report: (line) => lines.push(line),
    ...(systemWatch ? {} : { watchDirectory: fakeWatch }),
  });
  const directoryOf = (itemId: string): string => handedWaitDirectory(root, itemId, SINCE);
  for (const itemId of [WORK, OTHER]) await mkdir(directoryOf(itemId), { recursive: true });
  const wake = vi.fn();
  return { root, timers, watches, lines, ends, wake, directoryOf };
}

/** Long enough for a file check that is on its way to say what it found. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));
const held = (...itemIds: string[]) => itemIds.map((itemId) => ({ itemId, since: SINCE }));

describe("the ends of handed programs no record says (ADR-1049)", () => {
  it("asks for a look when an exit file stands there after the runner's time to write it", async () => {
    const { root, timers, watches, ends, wake, directoryOf } = await watchedEnds();
    ends.start(wake);
    ends.expect(root, held(WORK));
    timers.fire();
    await settled();
    // The program still runs: nothing is asked, and nothing is tried again by the clock.
    expect(wake).not.toHaveBeenCalled();
    expect(timers.armed.size).toBe(0);

    await writeJson(exitPath(directoryOf(WORK)), EXIT);
    watches[0]!.changed("exit.json");
    watches[0]!.changed("exit.json");
    expect(timers.armed.size).toBe(1);
    await settled();
    expect(wake).not.toHaveBeenCalled();
    timers.fire();
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
    expect(ends.foundIn(root)).toBe(1);
    expect(ends.foundIn("/another")).toBe(0);
  });

  it("hears of an exit file from the system's own watch, after its first check found none", async () => {
    const { root, timers, ends, wake, directoryOf } = await watchedEnds(null, true);
    onTestFinished(ends.start(wake));
    ends.expect(root, held(WORK));
    timers.fire();
    await settled();
    expect(timers.armed.size).toBe(0);

    // Only the watch can ask for a check now. The system may begin to watch late, so the file is
    // written until it is heard of.
    await vi.waitFor(
      async () => {
        await writeJson(exitPath(directoryOf(WORK)), EXIT);
        expect(timers.armed.size).toBe(1);
      },
      { timeout: 20_000, interval: 200 },
    );
    timers.fire();
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
  }, 30_000);

  it("finds an exit file written before the system began to watch", async () => {
    const { root, timers, ends, wake, directoryOf } = await watchedEnds();
    await writeJson(exitPath(directoryOf(WORK)), EXIT);
    ends.start(wake);
    ends.expect(root, held(WORK));
    timers.fire();
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
  });

  it("checks nothing for a program's output, and checks when the name is not known", async () => {
    const { root, timers, watches, ends, wake } = await watchedEnds();
    ends.start(wake);
    ends.expect(root, held(WORK));
    timers.fire();
    watches[0]!.changed("output.log");
    expect(timers.armed.size).toBe(0);
    watches[0]!.changed(null);
    expect(timers.armed.size).toBe(1);
  });

  it("keeps one watch of a wait that holds, and drops the watch of one that ended", async () => {
    const { root, timers, watches, ends, wake, directoryOf } = await watchedEnds();
    await writeJson(exitPath(directoryOf(WORK)), EXIT);
    ends.start(wake);
    ends.expect(root, held(WORK, OTHER));
    ends.expect(root, held(OTHER));
    expect(watches.map(({ open }) => open)).toEqual([false, true]);
    expect(timers.armed.size).toBe(1);
    timers.fire();
    await settled();
    // Its runner wrote the record, so its file asks for nothing.
    expect(wake).not.toHaveBeenCalled();
    // Another repository's waits are its own.
    ends.expect("/another", []);
    expect(watches[1]!.open).toBe(true);
  });

  it("asks for nothing when the wait ended while its file was looked at", async () => {
    const { root, timers, ends, wake, directoryOf } = await watchedEnds();
    await writeJson(exitPath(directoryOf(WORK)), EXIT);
    ends.start(wake);
    ends.expect(root, held(WORK));
    timers.fire();
    ends.expect(root, []);
    await settled();
    expect(wake).not.toHaveBeenCalled();
  });

  it("tries an end again once when its record could not be written, by repository", async () => {
    const { root, timers, ends, wake } = await watchedEnds();
    ends.start(wake);
    ends.unwritten(root);
    ends.unwritten(root);
    ends.unwritten("/another");
    expect(timers.armed.size).toBe(2);
    timers.fire();
    expect(wake).toHaveBeenCalledTimes(2);
    expect([ends.foundIn(root), ends.foundIn("/another")]).toEqual([1, 1]);
    // It failed again, so it is asked again.
    ends.unwritten(root);
    timers.fire();
    expect(ends.foundIn(root)).toBe(2);
  });

  it("watches and tries nothing before it is started or once it stopped", async () => {
    const { root, timers, watches, ends, wake } = await watchedEnds();
    ends.expect(root, held(WORK));
    ends.unwritten(root);
    expect([watches.length, timers.armed.size]).toEqual([0, 0]);
    const stop = ends.start(wake);
    ends.expect(root, held(WORK));
    ends.unwritten(root);
    expect([watches.length, timers.armed.size]).toEqual([1, 2]);
    stop();
    expect([watches[0]!.open, timers.armed.size]).toEqual([false, 0]);
    watches[0]!.changed("exit.json");
    expect(timers.armed.size).toBe(0);
    ends.expect(root, held(WORK));
    expect(watches).toHaveLength(1);
  });

  it("keeps what a later start watches when an earlier one stops", async () => {
    const { root, watches, ends, wake } = await watchedEnds();
    const stopFirst = ends.start(vi.fn());
    ends.start(wake);
    ends.expect(root, held(WORK));
    stopFirst();
    expect(watches[0]!.open).toBe(true);
    ends.unwritten(root);
  });

  it("says a directory it could not watch with its code, and still checks the file once", async () => {
    const { root, timers, lines, ends, wake, directoryOf } = await watchedEnds(failure("EMFILE"));
    await writeJson(exitPath(directoryOf(WORK)), EXIT);
    ends.start(wake);
    ends.expect(root, held(WORK));
    expect(lines).toEqual([expect.stringMatching(/^work_run_end_unwatched\b.*EMFILE/u)]);
    timers.fire();
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
  });

  it("says a watch that broke later, and nothing of files that are not there", async () => {
    const { root, timers, watches, lines, ends, wake } = await watchedEnds();
    ends.start(wake);
    ends.expect(root, held(WORK));
    timers.fire();
    watches[0]!.failed(failure("ENOENT"));
    await settled();
    expect(lines).toEqual([]);
    watches[0]!.failed(failure("EIO"));
    expect(lines).toEqual([expect.stringMatching(/^work_run_end_unwatched\b.*EIO/u)]);
  });
});

describe("what the look tells of the run waits it reads (ADR-1049)", () => {
  const apply = (ledger: WorkLedger, move: WorkMove): WorkLedger => {
    if (!move.ok) throw new Error(move.code);
    return foldWorkLedger(move.events, ledger);
  };
  const waiting = (): WorkLedger => {
    const given = apply(EMPTY_WORK_LEDGER, assigned(EMPTY_WORK_LEDGER, SINCE));
    return apply(
      given,
      handWait(given, { itemId: WORK, agent: HARU, on: "run", now: SINCE, until: UNTIL }),
    );
  };
  const look = async (move: (ledger: WorkLedger) => WorkMove | Error) => {
    const told: string[] = [];
    const ledger = waiting();
    await endHandedRunWaits(
      {
        now: () => SINCE,
        ledger: async () => ledger,
        move: async (_root, decide) => {
          const result = move(ledger);
          if (result instanceof Error) throw result;
          return decide(ledger);
        },
        handedRunsLeft: async (_root, waits) => {
          told.push("read");
          return waits.map(() => ({ exit: EXIT, alive: false }));
        },
        runEnds: {
          expect: (root, waits) =>
            told.push(`expect ${root} ${waits.map(({ itemId }) => itemId).join()}`),
          unwritten: (root) => told.push(`unwritten ${root}`),
        },
      },
      "/repository",
      ledger,
    );
    return told;
  };

  it("names the waits before it reads their files, and asks for no other try of a written end", async () => {
    const ended = await look((ledger) => ({ ok: true, itemId: WORK, events: [], ledger }) as never);
    expect(ended).toEqual([`expect /repository ${WORK}`, "read"]);
  });

  it("asks for another try of an end it could not write", async () => {
    const refused = await look(() => new Error("database is locked"));
    expect(refused).toEqual([`expect /repository ${WORK}`, "read", "unwritten /repository"]);
  });

  it("ends the wait whose program ended, and not the one beside it (pli_51f7663a)", async () => {
    let ledger = waiting();
    ledger = apply(ledger, assigned(ledger, SINCE, OTHER));
    ledger = apply(
      ledger,
      handWait(ledger, { itemId: OTHER, agent: HARU, on: "run", now: SINCE, until: UNTIL }),
    );
    const ended = await endHandedRunWaits(
      {
        now: () => SINCE,
        ledger: async () => ledger,
        move: async (_root, decide) => {
          const move = decide(ledger);
          if (move.ok) ledger = foldWorkLedger(move.events, ledger);
          return move;
        },
        handedRunsLeft: async (_root, waits) =>
          waits.map(({ itemId }) =>
            itemId === OTHER ? { exit: EXIT, alive: false } : { exit: null, alive: true },
          ),
      },
      "/repository",
      ledger,
    );
    expect(heldRunWaits(ended).map(({ itemId }) => itemId)).toEqual([WORK]);
  });

  // Orin, pli_2bb32c4b: an end written while `ps` was asked, or while an earlier end was written.
  it.each([
    ["is found gone", "the read", false, SINCE],
    ["cannot be told, past the grace", "the read", null, PAST_GRACE],
    ["is found gone", "an earlier write", false, SINCE],
    ["cannot be told, past the grace", "an earlier write", null, PAST_GRACE],
  ] as const)(
    "is met, not lost, when its runner %s and its exit came during %s",
    async (_runner, during, alive, now) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-lost-")));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      let ledger = waiting();
      ledger = apply(ledger, assigned(ledger, SINCE, OTHER));
      ledger = apply(
        ledger,
        handWait(ledger, { itemId: OTHER, agent: HARU, on: "run", now: SINCE, until: UNTIL }),
      );
      const last = heldRunWaits(ledger).at(-1)!;
      const endLast = () =>
        writeJson(exitPath(handedWaitDirectory(root, last.itemId, last.since)), EXIT);
      const ends: Record<string, string | null> = {};
      await endHandedRunWaits(
        {
          now: () => now,
          ledger: async () => ledger,
          move: async (_root, decide) => {
            const move = decide(ledger);
            if (!move.ok) throw new Error(move.code);
            for (const event of move.events)
              if (event.type === "plan.work.waiting")
                ends[event.payload.itemId] = event.payload.ended;
            ledger = foldWorkLedger(move.events, ledger);
            if (during === "an earlier write") await endLast();
            return move;
          },
          handedRunsLeft: async (_root, waits) => {
            if (during === "the read") await endLast();
            return waits.map(() => ({ exit: null, alive }));
          },
        },
        root,
        ledger,
      );
      const first = last.itemId === WORK ? OTHER : WORK;
      expect(ends).toEqual({ [first]: "lost", [last.itemId]: "met" });
    },
  );

  it("says that no wait holds, so the last one's watch ends", async () => {
    const expected = vi.fn();
    await endHandedRunWaits(
      {
        now: () => SINCE,
        ledger: async () => EMPTY_WORK_LEDGER,
        move: async () => {
          throw new Error("nothing to write");
        },
        runEnds: { expect: expected, unwritten: () => undefined },
      },
      "/repository",
      EMPTY_WORK_LEDGER,
    );
    expect(expected).toHaveBeenCalledWith("/repository", []);
  });
});

const assigned = (ledger: WorkLedger, now: string, itemId = WORK): WorkMove =>
  assignWork(ledger, {
    itemId,
    by: HARU,
    to: HARU,
    parentId: null,
    title: `the work ${itemId}`,
    doneWhen: "it is finished",
    after: [],
    now,
  });

describe("the resident link in a quiet repository (ADR-1049)", () => {
  useSessionFixture();

  it("ends a wait whose runner left only its exit file, and stops watching with the app", async () => {
    const stopRunEnds = vi.fn();
    const begin = WatchedRunEnds.prototype.start;
    const start = vi.spyOn(WatchedRunEnds.prototype, "start").mockImplementation(function (
      this: WatchedRunEnds,
      changed,
    ) {
      const stop = begin.call(this, changed);
      return () => {
        stopRunEnds();
        stop();
      };
    });
    onTestFinished(() => start.mockRestore());
    const { root } = await repository(22);
    await registerRepository({
      registryPath: defaultRepositoryRegistryPath(),
      repositoryRoot: root,
    });
    const now = new Date().toISOString();
    const until = new Date(Date.parse(now) + 3_600_000).toISOString();
    const storage = await openProjectStorage(root);
    onTestFinished(() => storage.close());
    moveWork(storage, (ledger) => assigned(ledger, now), { now });
    moveWork(
      storage,
      (ledger) => handWait(ledger, { itemId: WORK, agent: HARU, on: "run", now, until }),
      { now },
    );
    const waitOf = () => readWorkLedger(storage).waits.get(WORK);
    expect(waitOf()).toMatchObject({ on: "run", ended: null });
    const directory = handedWaitDirectory(root, WORK, now);
    await mkdir(directory, { recursive: true });
    // This process stands for the runner, so the wait does not read as lost.
    await writeJson(runnerPath(directory), { identity: localProcessIdentity() });
    await writeFile(outputPath(directory), "it runs\n");

    const looks: string[] = [];
    const link = residentWorkLink(
      (line) => {
        if (line.startsWith("work_look ")) looks.push(line);
      },
      () => undefined,
    );
    const watch = link.watch(() => undefined, { running: [], unknown: [] });
    try {
      await vi.waitFor(() => expect(looks.length).toBeGreaterThan(0), { timeout: 20_000 });
      await settled();
      expect(waitOf()).toMatchObject({ ended: null });
      await writeJson(exitPath(directory), { ...EXIT, exitCode: 3 });
      await vi.waitFor(() => expect(waitOf()).toMatchObject({ ended: "met" }), {
        timeout: 25_000,
        interval: 200,
      });
      expect(stopRunEnds).not.toHaveBeenCalled();
    } finally {
      watch.stop();
    }
    await vi.waitFor(() => expect(stopRunEnds).toHaveBeenCalledTimes(1));
  }, 60_000);
});
