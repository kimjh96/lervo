import { connect } from "node:net";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import {
  effectiveTerminalContextEnvironment,
  terminalContextEnvironment,
  type TerminalContextAnswer,
  type TerminalContextKind,
  type TerminalContextRequest,
} from "../src/terminal-context-request.js";
import { eventLoopWatchArmed } from "../src/terminal-event-loop-stalls.js";
import { terminalContextRunLimitMs } from "../src/terminal-hook-budget.js";
import type { TerminalContextLaneSlot } from "../src/terminal-context-holding.js";
import {
  startTerminalContextServer,
  type TerminalContextBusyDeclineListener,
  type TerminalContextLanes,
  type TerminalContextServer,
} from "../src/terminal-context-server.js";
import {
  TerminalContextRunBlocked,
  type TerminalContextRunner,
} from "../src/terminal-context-serving.js";

const runtimeHash = `sha256:${"a".repeat(64)}`;
const environment = { HOME: "/home/owner", CODEX_HOME: undefined } as NodeJS.ProcessEnv;
const cleanups: (() => Promise<void>)[] = [];
let current: TerminalContextServer;

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function serverWith(
  run: (request: TerminalContextRequest) => Promise<TerminalContextAnswer>,
  onOverrun?: () => void,
  runLimitMs?: number | ((kind: TerminalContextKind) => number),
  lanes?: TerminalContextLanes,
  onBusyDecline?: TerminalContextBusyDeclineListener,
  now: () => number = Date.now,
  onTaken?: () => void,
) {
  // Short: a Unix socket path holds about a hundred bytes.
  const directory = await mkdtemp(resolve(tmpdir(), "lvctx-"));
  const socketPath = resolve(directory, "context.s");
  const server = startTerminalContextServer({
    now,
    socketPath,
    runtimeHash,
    environment,
    run,
    ...(onOverrun === undefined ? {} : { onOverrun }),
    ...(runLimitMs === undefined
      ? {}
      : { runLimitMs: typeof runLimitMs === "number" ? () => runLimitMs : runLimitMs }),
    ...(lanes === undefined ? {} : { lanes }),
    ...(onBusyDecline === undefined ? {} : { onBusyDecline }),
    ...(onTaken === undefined ? {} : { onTaken }),
  });
  await server.ready;
  current = server;
  cleanups.push(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  return socketPath;
}

function request(patch: Partial<TerminalContextRequest> = {}): TerminalContextRequest {
  return {
    version: 1,
    kind: "prompt",
    runtime: runtimeHash,
    cwd: "/work/repository",
    args: ["--provider", "claude", "--contract", "2"],
    environment: terminalContextEnvironment(environment),
    elapsed: 40,
    input: '{"hook_event_name":"UserPromptSubmit","prompt":"private"}',
    ...patch,
  };
}

/** Sends `line`, commits with `G` when `commit`, and collects everything the server writes. */
function exchange(socketPath: string, line: string, commit = true, together = false) {
  return new Promise<string>((done) => {
    const socket = connect(socketPath);
    let received = "";
    // A declined oversized request closes while the client still writes; its answer still arrives.
    socket.on("error", () => undefined);
    socket.on("connect", () => socket.write(together && commit ? `${line}\nG` : `${line}\n`));
    socket.on("data", (chunk) => {
      received += chunk.toString();
      if (received === "A") {
        if (!commit) socket.end();
        else if (!together) socket.write("G");
      }
    });
    socket.on("close", () => done(received));
  });
}

const answer: TerminalContextAnswer = {
  stdout: '{"hookSpecificOutput":{}}\n',
  stderr: "",
  exitCode: 0,
};

it("answers a committed prompt with what the hook printed, over an owner-only socket", async () => {
  const run = vi.fn(async () => answer);
  const socketPath = await serverWith(run);
  expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
  const received = await exchange(socketPath, JSON.stringify(request()));
  expect(received.slice(0, 1)).toBe("A");
  expect(JSON.parse(received.slice(1))).toEqual({
    ok: true,
    stdout: answer.stdout,
    stderr: "",
    exitCode: 0,
    launches: [],
  });
  expect(run).toHaveBeenCalledWith(request(), expect.any(Function));
  // A client may send the request and its commit in one write.
  expect((await exchange(socketPath, JSON.stringify(request()), true, true)).slice(0, 1)).toBe("A");
  expect(run).toHaveBeenCalledTimes(2);
});

it("watches the event loop only while a request runs or drains, and through its exit line", async () => {
  // ADR-0602: an idle resident arms no timer; an exit line is written only while a request holds
  // the process, so the stall watch looks only then (pli_af38552e).
  expect(eventLoopWatchArmed()).toBe(false);
  const seen: boolean[] = [];
  let drained!: (value: boolean) => void;
  const drain = new Promise<boolean>((resolve) => (drained = resolve));
  const settledAnswer = vi.fn(async () => {
    seen.push(eventLoopWatchArmed());
    return { ...answer, drain: () => drain };
  });
  const socketPath = await serverWith(settledAnswer);
  await exchange(socketPath, JSON.stringify(request()));
  // Answered, still draining: the watch still looks.
  expect(eventLoopWatchArmed()).toBe(true);
  drained(true);
  await vi.waitFor(() => expect(current.busy()).toBe(false));
  expect(seen).toEqual([true]);
  expect(eventLoopWatchArmed()).toBe(false);
  // An overrun's line reads the watch before the hold ends; then the watch stops.
  const atExit: boolean[] = [];
  const failing = await serverWith(
    async () => {
      throw new Error("failed");
    },
    () => atExit.push(eventLoopWatchArmed()),
  );
  await exchange(failing, JSON.stringify(request()));
  await vi.waitFor(() => expect(atExit).toEqual([true]));
  await vi.waitFor(() => expect(eventLoopWatchArmed()).toBe(false));
});

it("answers a failed claim as no answer, so the launcher decides it in process", async () => {
  const run = vi.fn(async () => Promise.reject(new Error("broken")));
  const socketPath = await serverWith(run);
  const claim = request({
    kind: "tool",
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s" }),
  });
  const received = await exchange(socketPath, JSON.stringify(claim));
  expect(JSON.parse(received.slice(1))).toEqual({ ok: false });
  // Any other failed hook still answers with no answer.
  const prompted = await exchange(socketPath, JSON.stringify(request()));
  expect(JSON.parse(prompted.slice(1))).toMatchObject({ ok: true, stdout: "" });
});

it("declines before anything runs, with a closed reason", async () => {
  const run = vi.fn(async () => answer);
  const socketPath = await serverWith(run);
  const declined = async (line: string) =>
    JSON.parse(await exchange(socketPath, line, false)) as { declined: string };
  expect(await declined(JSON.stringify(request({ runtime: `sha256:${"b".repeat(64)}` })))).toEqual({
    declined: "runtime_mismatch",
  });
  expect(
    await declined(
      JSON.stringify(
        request({ environment: { ...request().environment, CODEX_HOME: "/elsewhere" } }),
      ),
    ),
  ).toEqual({ declined: "environment_mismatch" });
  expect(await declined("{not json")).toEqual({ declined: "invalid_request" });
  expect(await declined(JSON.stringify({ ...request(), cwd: "relative" }))).toEqual({
    declined: "invalid_request",
  });
  for (const startedAt of [0, -1, "1", null])
    expect(await declined(JSON.stringify({ ...request(), startedAt }))).toEqual({
      declined: "invalid_request",
    });
  expect(await declined(JSON.stringify(request({ input: "x".repeat(300 * 1024) })))).toEqual({
    declined: "request_too_large",
  });
  expect(run).not.toHaveBeenCalled();
});

it("closes a connection that sends no whole request line within its read time", async () => {
  const run = vi.fn(async () => answer);
  const socketPath = await serverWith(run);
  const socket = connect(socketPath);
  socket.on("error", () => undefined);
  socket.write('{"version":1');
  await new Promise<void>((resolveClosed) => socket.once("close", () => resolveClosed()));
  expect(run).not.toHaveBeenCalled();
});

it("runs nothing for a client that leaves before committing, and then serves the next one", async () => {
  const run = vi.fn(async () => answer);
  const socketPath = await serverWith(run);
  expect(await exchange(socketPath, JSON.stringify(request()), false)).toBe("A");
  expect(run).not.toHaveBeenCalled();
  const received = await exchange(socketPath, JSON.stringify(request()));
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true });
  expect(run).toHaveBeenCalledTimes(1);
});

it("declines a second prompt while one runs, and exits after a prompt that left work running", async () => {
  let finish: (value: TerminalContextAnswer) => void = () => undefined;
  const run = vi.fn(
    () =>
      new Promise<TerminalContextAnswer>((done) => {
        finish = done;
      }),
  );
  const onOverrun = vi.fn();
  const socketPath = await serverWith(run, onOverrun);
  const first = exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(JSON.parse(await exchange(socketPath, JSON.stringify(request()), false))).toEqual({
    declined: "busy",
  });
  finish({ ...answer, drain: async () => false, running: () => ["work_change"] });
  expect(JSON.parse((await first).slice(1))).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(onOverrun).toHaveBeenCalledTimes(1));
  expect(onOverrun).toHaveBeenCalledWith("undrained", "prompt", ["work_change"]);
});

it("exits after a hook that failed, naming the failure", async () => {
  const onOverrun = vi.fn();
  const socketPath = await serverWith(async () => {
    throw new Error("the hook failed");
  }, onOverrun);
  await exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(onOverrun).toHaveBeenCalledWith("failed", "prompt", []));
});

it("exits when the work after a drained answer left reads running, and not otherwise", async () => {
  for (const settled of [false, true]) {
    const onOverrun = vi.fn();
    const afterDrain = vi.fn(async () => settled);
    const socketPath = await serverWith(async () => ({ ...answer, afterDrain }), onOverrun);
    expect(
      JSON.parse((await exchange(socketPath, JSON.stringify(request()))).slice(1)),
    ).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(afterDrain).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 20));
    if (settled) expect(onOverrun).not.toHaveBeenCalled();
    else expect(onOverrun.mock.calls).toEqual([["left_running", "prompt", []]]);
  }
});

it("times the work after the drain on its own, so a slow hook is not ended for the time", async () => {
  // A hook that used most of its run limit still keeps its checkout's base afterwards.
  const onOverrun = vi.fn();
  const afterDrain = vi.fn(() => new Promise<boolean>((done) => setTimeout(() => done(true), 120)));
  const socketPath = await serverWith(
    () => new Promise((done) => setTimeout(() => done({ ...answer, afterDrain }), 60)),
    onOverrun,
    100,
  );
  await exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(afterDrain).toHaveBeenCalledTimes(1));
  await new Promise((done) => setTimeout(done, 200));
  expect(onOverrun).not.toHaveBeenCalled();
});

it("names the work that kept a hook from starting when it fails for it", async () => {
  const onOverrun = vi.fn();
  const socketPath = await serverWith(async () => {
    throw new TerminalContextRunBlocked(["warming"]);
  }, onOverrun);
  await exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(onOverrun).toHaveBeenCalledWith("failed", "prompt", ["warming"]));
});

it("gives up on a prompt that never settles", async () => {
  const onOverrun = vi.fn();
  const socketPath = await serverWith(() => new Promise(() => undefined), onOverrun, 50);
  void exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(onOverrun).toHaveBeenCalledTimes(1));
  // The hook itself never answered.
  expect(onOverrun).toHaveBeenCalledWith("run_limit", "prompt", ["hook"]);
});

it("removes only the socket it bound, never a newer server's", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "lvctx-"));
  const socketPath = resolve(directory, "context.s");
  const run = async () => answer;
  const older = startTerminalContextServer({
    socketPath,
    runtimeHash,
    environment,
    run,
    now: Date.now,
  });
  await older.ready;
  const newer = startTerminalContextServer({
    socketPath,
    runtimeHash,
    environment,
    run,
    now: Date.now,
  });
  await newer.ready;
  // Every way an older server ends: by hand, as asked by its follower, and closed.
  for (const end of [() => older.releaseSocket(), () => older.finish(), () => older.close()]) {
    await end();
    expect((await stat(socketPath)).isSocket()).toBe(true);
    expect(
      JSON.parse((await exchange(socketPath, JSON.stringify(request()))).slice(1)),
    ).toMatchObject({ ok: true });
  }
  await newer.close();
  await expect(stat(socketPath)).rejects.toThrow();
  await rm(directory, { recursive: true, force: true });
});

it("never takes the socket name once its follower is gone, and leaves nothing behind", async () => {
  const socketPath = await serverWith(async () => answer);
  const held = await stat(socketPath);
  let gone = false;
  const late = startTerminalContextServer({
    socketPath,
    orphaned: () => gone,
    runtimeHash,
    environment,
    run: async () => answer,
    now: Date.now,
  });
  // The follower dies while the server still prepares its socket.
  gone = true;
  await late.ready;
  expect((await stat(socketPath)).ino).toBe(held.ino);
  await late.finish();
  expect((await stat(socketPath)).ino).toBe(held.ino);
  expect(await readdir(dirname(socketPath))).toEqual([basename(socketPath)]);
});

it("waits for work a prompt left running before the next one, and exits if it never settles", async () => {
  let settle: (value: boolean) => void = () => undefined;
  const onOverrun = vi.fn();
  const socketPath = await serverWith(
    async () => ({
      ...answer,
      drain: () =>
        new Promise<boolean>((done) => {
          settle = done;
        }),
    }),
    onOverrun,
  );
  expect(
    JSON.parse((await exchange(socketPath, JSON.stringify(request()))).slice(1)),
  ).toMatchObject({ ok: true });
  // The answer went out; the work it left running still holds the server.
  expect(JSON.parse(await exchange(socketPath, JSON.stringify(request()), false))).toEqual({
    declined: "busy",
  });
  settle(true);
  await vi.waitFor(async () =>
    expect((await exchange(socketPath, JSON.stringify(request()), false)).slice(0, 1)).toBe("A"),
  );
  expect(onOverrun).not.toHaveBeenCalled();
  // The next prompt's work never settles in time: the server exits instead of serving on.
  await exchange(socketPath, JSON.stringify(request()));
  settle(false);
  await vi.waitFor(() => expect(onOverrun).toHaveBeenCalledTimes(1));
  expect(onOverrun).toHaveBeenCalledWith("undrained", "prompt", []);
});

it("compares what each variable means, so a service's explicit defaults still match", () => {
  const unset = terminalContextEnvironment({ HOME: "/Users/owner" });
  const explicit = terminalContextEnvironment({
    HOME: "/Users/owner",
    LERVO_USER_STATE_DIRECTORY: "/Users/owner/Library/Application Support/Lervo",
    CODEX_HOME: "/Users/owner/.codex",
  });
  expect(effectiveTerminalContextEnvironment(unset, "darwin")).toEqual(
    effectiveTerminalContextEnvironment(explicit, "darwin"),
  );
  const elsewhere = terminalContextEnvironment({
    HOME: "/Users/owner",
    LERVO_USER_STATE_DIRECTORY: "/Volumes/other/Lervo",
  });
  expect(effectiveTerminalContextEnvironment(elsewhere, "darwin")).not.toEqual(
    effectiveTerminalContextEnvironment(unset, "darwin"),
  );
  // On Linux the default follows XDG_STATE_HOME.
  expect(
    effectiveTerminalContextEnvironment(
      terminalContextEnvironment({
        HOME: "/home/owner",
        XDG_STATE_HOME: "/home/owner/.local/state",
      }),
      "linux",
    ).LERVO_USER_STATE_DIRECTORY,
  ).toBe("/home/owner/.local/state/lervo");
});

it("reports each outcome", async () => {
  const outcomes: string[] = [];
  const directory = await mkdtemp(resolve(tmpdir(), "lvctx-"));
  const socketPath = resolve(directory, "context.s");
  const server = startTerminalContextServer({
    now: Date.now,
    socketPath,
    runtimeHash,
    environment,
    run: async () => answer,
    onOutcome: (outcome) => outcomes.push(outcome),
  });
  await server.ready;
  await exchange(socketPath, JSON.stringify(request()));
  await exchange(
    socketPath,
    JSON.stringify(request({ runtime: `sha256:${"c".repeat(64)}` })),
    false,
  );
  expect(outcomes).toEqual(["served", "runtime_mismatch"]);
  await server.close();
  await rm(directory, { recursive: true, force: true });
});

const stopInput = '{"hook_event_name":"Stop","session_id":"s"}';

it("times each request kind on its own run limit, so a Stop outlasts a prompt's", async () => {
  const onOverrun = vi.fn();
  const settle: (() => void)[] = [];
  const socketPath = await serverWith(
    () => new Promise((done) => settle.push(() => done(answer))),
    onOverrun,
    (kind) => (kind === "stop" ? 10_000 : 50),
  );
  void exchange(socketPath, JSON.stringify(request({ kind: "stop", input: stopInput })));
  await vi.waitFor(() => expect(settle).toHaveLength(1));
  await new Promise((done) => setTimeout(done, 200));
  expect(onOverrun).not.toHaveBeenCalled();
  settle[0]?.();
});

it("gives a served Stop the launcher's 25-second answer wait and every other hook 20 seconds", () => {
  expect(terminalContextRunLimitMs("stop")).toBe(25_000);
  for (const kind of ["prompt", "tool", "tool_end", "tool_failure"] as const)
    expect(terminalContextRunLimitMs(kind)).toBe(20_000);
});

it("serves a Stop as it serves a prompt, and runs only the hook a request's kind names", async () => {
  const run = vi.fn(async () => ({
    ...answer,
    launches: [{ entry: "/cli/bin.js", args: ["settle-turns"], cwd: "/work", env: {} }],
  }));
  const socketPath = await serverWith(run);
  const stop = request({ kind: "stop", input: stopInput });
  const received = await exchange(socketPath, JSON.stringify(stop));
  // The client, not the server, starts what the hook asked for.
  expect(JSON.parse(received.slice(1))).toMatchObject({
    ok: true,
    launches: [{ entry: "/cli/bin.js", args: ["settle-turns"], cwd: "/work", env: {} }],
  });
  expect(run).toHaveBeenCalledWith(stop, expect.any(Function));
  const claimInput = '{"hook_event_name":"PreToolUse","session_id":"s","tool_name":"Edit"}';
  const claim = request({ kind: "tool", input: claimInput });
  expect(JSON.parse((await exchange(socketPath, JSON.stringify(claim))).slice(1))).toMatchObject({
    ok: true,
  });
  expect(run).toHaveBeenCalledWith(claim, expect.any(Function));
  for (const mismatched of [
    request({ kind: "stop" }),
    request({ kind: "tool" }),
    request({ kind: "tool", input: stopInput }),
    request({ input: claimInput }),
    request({ input: stopInput }),
    { ...request(), kind: "session" },
    request({ input: "not json" }),
  ])
    expect(await exchange(socketPath, JSON.stringify(mismatched))).toBe(
      `${JSON.stringify({ declined: "invalid_request" })}\n`,
    );
  expect(run).toHaveBeenCalledTimes(2);
});

it("accepts only a well-formed session environment and umask", async () => {
  const run = vi.fn(async () => answer);
  const socketPath = await serverWith(run);
  const session = { PATH: "/usr/bin", XDG_RUNTIME_DIR: null, DBUS_SESSION_BUS_ADDRESS: null };
  expect(
    (await exchange(socketPath, JSON.stringify(request({ session, umask: 0o022 })))).slice(0, 1),
  ).toBe("A");
  for (const malformed of [
    { session: { PATH: "/usr/bin" } },
    { session: { ...session, SECRET_TOKEN: "x" } },
    { session: { ...session, GIT_DIR: 7 } },
    { umask: 0o1000 },
    { umask: 1.5 },
  ])
    expect(await exchange(socketPath, JSON.stringify({ ...request(), ...malformed }))).toBe(
      `${JSON.stringify({ declined: "invalid_request" })}\n`,
    );
  expect(run).toHaveBeenCalledTimes(1);
});

it("finishes the hook in flight before it stops, and accepts nothing meanwhile", async () => {
  let release!: () => void;
  const run = vi.fn(
    () => new Promise<TerminalContextAnswer>((done) => (release = () => done(answer))),
  );
  const socketPath = await serverWith(run);
  const inFlight = exchange(
    socketPath,
    JSON.stringify(request({ kind: "stop", input: stopInput })),
  );
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  let finished = false;
  const finishing = current.finish().then(() => (finished = true));
  // The socket is gone at once, so the next hook runs in its own process.
  await expect(stat(socketPath)).rejects.toMatchObject({ code: "ENOENT" });
  await new Promise((done) => setTimeout(done, 50));
  expect(finished).toBe(false);
  release();
  expect(JSON.parse((await inFlight).slice(1))).toMatchObject({ ok: true, stdout: answer.stdout });
  await finishing;
  expect(finished).toBe(true);
});

it("hands a hook to its lanes only while it holds one itself, and finishes with them", async () => {
  let release!: () => void;
  const run = vi.fn(
    () => new Promise<TerminalContextAnswer>((done) => (release = () => done(answer))),
  );
  let free = true;
  let lanesFinished!: () => void;
  const handed: TerminalContextRequest[] = [];
  const lanes: TerminalContextLanes = {
    hand: (socket, handedRequest, rest) => {
      if (!free) return false;
      handed.push(handedRequest);
      // A lane would answer on the connection it was passed, with the bytes sent after the line.
      socket.end(`lane ${rest.toString()}\n`);
      return true;
    },
    busy: () => false,
    finish: () => new Promise<void>((done) => (lanesFinished = done)),
    slots: () => Promise.resolve([]),
    onFree: () => undefined,
  };
  // Each hook the server takes itself, and whether it already counted as busy then.
  const taken: boolean[] = [];
  const socketPath = await serverWith(run, undefined, undefined, lanes, undefined, Date.now, () =>
    taken.push(current.busy()),
  );
  // Free, the server serves the hook itself: its lanes see nothing.
  const own = exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(handed).toEqual([]);
  // While it holds that hook, the next one goes to a lane, with its commit if it came along.
  const stop = request({ kind: "stop", input: stopInput });
  expect(await exchange(socketPath, JSON.stringify(stop), true, true)).toBe("lane G\n");
  expect(handed).toEqual([stop]);
  // With no lane free, it is declined as before.
  free = false;
  expect(await exchange(socketPath, JSON.stringify(request()))).toBe('{"declined":"busy"}\n');
  expect(run).toHaveBeenCalledTimes(1);
  // It took neither the hook a lane served nor the one it declined.
  expect(taken).toEqual([true]);
  // Finishing waits for the server's own hook and for its lanes.
  let finished = false;
  const finishing = current.finish().then(() => (finished = true));
  release();
  expect(JSON.parse((await own).slice(1))).toMatchObject({ ok: true });
  await new Promise((done) => setTimeout(done, 30));
  expect(finished).toBe(false);
  lanesFinished();
  await finishing;
  expect(finished).toBe(true);
});

it("names what held the server and each lane when it declines a hook as busy (ADR-0816)", async () => {
  let answerNow!: () => void;
  let drain!: (drained: boolean) => void;
  const run = vi.fn(
    () =>
      new Promise<TerminalContextAnswer>(
        (done) =>
          (answerNow = () =>
            done({
              ...answer,
              running: () => ["prompt_memory", "claim_record"],
              drain: () => new Promise<boolean>((settle) => (drain = settle)),
            })),
      ),
  );
  const laneSlots: TerminalContextLaneSlot[] = [
    {
      lane: 2,
      state: "holding",
      holding: { kind: "stop", heldMilliseconds: 40, phase: "hook", work: ["hook"] },
    },
    { lane: 3, state: "loading" },
  ];
  // Asked at a decline, the lanes answer a second later, as a busy lane's wait may last; the
  // server's own request may end meanwhile.
  let clock = 1_700_000_000_000;
  let meanwhile = () => Promise.resolve();
  const lanes: TerminalContextLanes = {
    hand: () => false,
    busy: () => true,
    finish: () => Promise.resolve(),
    onFree: () => undefined,
    slots: () => {
      clock += 1_000;
      return meanwhile().then(() => laneSlots);
    },
  };
  const declines: Parameters<TerminalContextBusyDeclineListener>[] = [];
  const socketPath = await serverWith(
    run,
    undefined,
    undefined,
    lanes,
    (...args) => declines.push(args),
    () => clock,
  );
  const held = connect(socketPath);
  let received = "";
  held.on("data", (chunk) => (received += chunk.toString()));
  held.on("connect", () => held.write(`${JSON.stringify(request())}\n`));
  await vi.waitFor(() => expect(received).toBe("A"));
  const declineOnce = async () => {
    const stop = request({ kind: "stop", input: stopInput });
    const declinedAt = clock;
    expect(await exchange(socketPath, JSON.stringify(stop))).toBe('{"declined":"busy"}\n');
    await vi.waitFor(() => expect(declines.length).toBeGreaterThan(0));
    const noted = declines.splice(0);
    // Dated by the server's clock at the decline, not when the lanes answered.
    for (const [, , at] of noted) expect(at).toBe(declinedAt);
    return noted.map(([kind, slots]) => [kind, slots]);
  };
  // The server's own request comes first, as lane 1.
  const holding = (phase: string, work: string[]) => [
    {
      lane: 1,
      state: "holding",
      holding: { kind: "prompt", heldMilliseconds: expect.any(Number), phase, work },
    },
    ...laneSlots,
  ];
  // Accepted but not committed: the hook may still never run.
  expect(await declineOnce()).toEqual([["stop", holding("commit_wait", [])]]);
  held.write("G");
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(await declineOnce()).toEqual([["stop", holding("hook", ["hook"])]]);
  // Answered, the server still holds the slot for what the records left running.
  answerNow();
  await vi.waitFor(() => expect(received.length).toBeGreaterThan(1));
  // The records drain before the lanes answer: the server's slot is what held it at the decline.
  meanwhile = async () => {
    drain(true);
    await vi.waitFor(() => expect(current.busy()).toBe(false));
  };
  expect(await declineOnce()).toEqual([
    ["stop", holding("records", ["claim_record", "prompt_memory"])],
  ]);
});

it("finishes at once when nothing is in flight", async () => {
  await serverWith(vi.fn(async () => answer));
  await current.finish();
});

it("still runs a hook whose client read A but had not sent G when the server began to stop", async () => {
  const run = vi.fn(async () => answer);
  const socketPath = await serverWith(run);
  const received = await new Promise<string>((done) => {
    const socket = connect(socketPath);
    let text = "";
    socket.on("connect", () =>
      socket.write(`${JSON.stringify(request({ kind: "stop", input: stopInput }))}\n`),
    );
    socket.on("data", (chunk) => {
      text += chunk.toString();
      if (text === "A") {
        // The client already counts as committed and will never fall back.
        void current.finish();
        setTimeout(() => socket.write("G"), 20);
      }
    });
    socket.on("close", () => done(text));
  });
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: answer.stdout });
  expect(run).toHaveBeenCalledTimes(1);
});

it("sends a relaying client the records' launches on a second line once they finish", async () => {
  let release!: () => void;
  const records = new Promise<void>((done) => (release = done));
  const run = vi.fn(async () => ({
    ...answer,
    pending: true,
    drain: async () => {
      await records;
      return true;
    },
    laterLaunches: () => [{ entry: "/cli/bin.js", args: ["settle-turns"], cwd: "/work", env: {} }],
  }));
  const socketPath = await serverWith(run);
  const lines: string[] = [];
  const done = new Promise<void>((finish) => {
    const socket = connect(socketPath);
    let text = "";
    socket.on("connect", () =>
      socket.write(`${JSON.stringify(request({ kind: "stop", input: stopInput, relay: true }))}\n`),
    );
    socket.on("data", (chunk) => {
      text += chunk.toString();
      if (text === "A") {
        text = "";
        socket.write("G");
      }
      while (text.includes("\n")) {
        lines.push(text.slice(0, text.indexOf("\n")));
        text = text.slice(text.indexOf("\n") + 1);
        if (lines.length === 1) release();
      }
    });
    socket.on("close", () => finish());
  });
  await done;
  expect(JSON.parse(lines[0]!)).toMatchObject({ ok: true, pending: true });
  expect(JSON.parse(lines[1]!)).toEqual({
    launches: [{ entry: "/cli/bin.js", args: ["settle-turns"], cwd: "/work", env: {} }],
  });
});

it("ends at the answer for a client that does not relay", async () => {
  const run = vi.fn(async () => ({ ...answer, pending: true, laterLaunches: () => [] }));
  const socketPath = await serverWith(run);
  const received = await exchange(socketPath, JSON.stringify(request()));
  expect(received.slice(1).trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(received.slice(1))).not.toHaveProperty("pending");
});

/** A server that notes each request's whole time, and those notes. */
async function timedServer(
  run: TerminalContextRunner["run"],
  options: Partial<
    Pick<
      Parameters<typeof startTerminalContextServer>[0],
      "admit" | "onOverrun" | "onTimed" | "runLimitMs" | "now"
    >
  > = {},
) {
  const timed: [string, number | null, number?, number?][] = [];
  const directory = await mkdtemp(resolve(tmpdir(), "lvctx-"));
  const socketPath = resolve(directory, "context.s");
  const server = startTerminalContextServer({
    socketPath,
    runtimeHash,
    environment,
    run,
    now: Date.now,
    onTimed: (kind, milliseconds, clientMilliseconds, runMilliseconds) =>
      timed.push(
        [kind, milliseconds, clientMilliseconds, runMilliseconds].filter(
          (part) => part !== undefined,
        ) as (typeof timed)[number],
      ),
    ...options,
  });
  await server.ready;
  cleanups.push(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { socketPath, timed };
}

it("times a served hook from the client's start, so time before the server took it counts", async () => {
  const { socketPath, timed } = await timedServer(async () => answer);
  // The client sent after 5 ms of its own, but started 300 ms ago: a busy server or a slow
  // connection took the rest, and the provider waited for all of it (Orin's probe B on #1717).
  await exchange(socketPath, JSON.stringify(request({ elapsed: 5, startedAt: Date.now() - 300 })));
  await vi.waitFor(() => expect(timed).toHaveLength(1));
  expect(timed[0]![0]).toBe("prompt");
  expect(timed[0]![1]).toBeGreaterThanOrEqual(300);
  expect(timed[0]![1]).toBeLessThan(10_000);
  // The client's part is what it spent before connecting, from its own request.
  expect(timed[0]![2]).toBe(5);
});

it("hands on where the hook's run went with its time, and nothing for an answer without it", async () => {
  const stages = {
    handler: "knowledge",
    runMicroseconds: 900,
    cpuMicroseconds: 800,
    namedMicroseconds: 700,
    steps: {},
  } as const;
  const seen: unknown[] = [];
  const answers = [{ ...answer, stages }, answer];
  const { socketPath } = await timedServer(async () => answers.shift()!, {
    onTimed: (...parts) => seen.push(parts[4]),
  });
  const started = () => JSON.stringify(request({ elapsed: 5, startedAt: Date.now() - 300 }));
  const received = await exchange(socketPath, started());
  await exchange(socketPath, started());
  await vi.waitFor(() => expect(seen).toEqual([stages, undefined]));
  // The client's answer names no step.
  expect(JSON.parse(received.slice(1))).not.toHaveProperty("stages");
});

it("times the hook's run apart from its admission, which is neither the client's part nor the run", async () => {
  const run = vi.fn(async () => answer);
  // Admission holds the hook, as warming does; the provider waits for it, but the hook has not run.
  const { socketPath, timed } = await timedServer(run, {
    admit: () => new Promise((done) => setTimeout(done, 200)),
  });
  await exchange(socketPath, JSON.stringify(request({ elapsed: 5, startedAt: Date.now() - 300 })));
  await vi.waitFor(() => expect(timed).toHaveLength(1));
  const [, whole, client, ran] = timed[0]!;
  expect(client).toBe(5);
  expect(ran).toBeGreaterThanOrEqual(0);
  // The 300 ms before the connection and the 200 ms admission are the wait, not the run.
  expect(whole! - client! - ran!).toBeGreaterThanOrEqual(490);
});

it("runs no hook that admission refused, and times its answer with no run", async () => {
  const run = vi.fn(async () => answer);
  const onOverrun = vi.fn();
  const { socketPath, timed } = await timedServer(run, {
    admit: async () => {
      throw new TerminalContextRunBlocked(["warming"]);
    },
    onOverrun,
  });
  const received = await exchange(
    socketPath,
    JSON.stringify(request({ elapsed: 5, startedAt: Date.now() - 300 })),
  );
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: "" });
  await vi.waitFor(() => expect(onOverrun).toHaveBeenCalledWith("failed", "prompt", ["warming"]));
  expect(run).not.toHaveBeenCalled();
  expect(timed).toHaveLength(1);
  expect(timed[0]).toHaveLength(3);
  expect(timed[0]![2]).toBe(5);
});

it("keeps the client's part and the run within the whole when the client's clock runs ahead", async () => {
  // The hook runs 100 ms, but the client's own clock already claims more than the whole: the run
  // is cut to what is left, so the wait the report derives is never negative (Orin on #1914).
  const { socketPath, timed } = await timedServer(
    () => new Promise((done) => setTimeout(() => done(answer), 100)),
  );
  await exchange(
    socketPath,
    JSON.stringify(request({ elapsed: 900, startedAt: Date.now() - 300 })),
  );
  await vi.waitFor(() => expect(timed).toHaveLength(1));
  const [, whole, client, ran] = timed[0]!;
  expect(client).toBe(whole);
  expect(ran).toBe(0);
  expect(whole! - client! - ran!).toBe(0);
});

it("times a hook whose run failed, since the provider waited for its answer too", async () => {
  const run = vi.fn(async (): Promise<TerminalContextAnswer> => {
    throw new Error("failed");
  });
  const { socketPath, timed } = await timedServer(run);
  // A failed prompt answers with no answer, which the provider waited for.
  const received = await exchange(
    socketPath,
    JSON.stringify(request({ startedAt: Date.now() - 300 })),
  );
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: "" });
  expect(run).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(timed).toHaveLength(1));
  expect(timed[0]![1]).toBeGreaterThanOrEqual(300);
  // The hook was admitted and ran before it failed, so its answer carries the run.
  expect(timed[0]).toHaveLength(4);
  expect(timed[0]![3]).toBeGreaterThanOrEqual(0);
});

it("times a committed client that left before its answer, until it left", async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const { socketPath, timed } = await timedServer(async () => {
    await held;
    return answer;
  });
  await new Promise<void>((done) => {
    const socket = connect(socketPath);
    socket.on("error", () => undefined);
    socket.on("connect", () =>
      socket.write(`${JSON.stringify(request({ startedAt: Date.now() - 300 }))}\nG`),
    );
    socket.on("data", () => socket.destroy());
    socket.on("close", () => done());
  });
  await vi.waitFor(() => expect(timed).toHaveLength(1));
  expect(timed[0]![1]).toBeGreaterThanOrEqual(300);
  release();
  // Its later answer finds no client and notes nothing again.
  await new Promise((done) => setTimeout(done, 20));
  expect(timed).toHaveLength(1);
});

it("tells a run whether the client that asked still waits", async () => {
  let waits!: () => boolean;
  const { socketPath } = await timedServer(async (_request, awaited) => {
    waits = awaited!;
    return new Promise<never>(() => undefined);
  });
  const socket = connect(socketPath);
  socket.on("error", () => undefined);
  socket.on("connect", () => socket.write(`${JSON.stringify(request())}\nG`));
  await vi.waitFor(() => expect(waits).toBeTypeOf("function"));
  expect(waits()).toBe(true);
  // A hook process that is ended closes its connection.
  socket.destroy();
  await vi.waitFor(() => expect(waits()).toBe(false));
});

it("notes an unknown time when the client ran the hook itself, sent no start, or started later", async () => {
  const { socketPath, timed } = await timedServer(async () => answer);
  // Left before committing: the client ran the hook in its own process.
  await exchange(socketPath, JSON.stringify(request({ startedAt: Date.now() - 300 })), false);
  await vi.waitFor(() => expect(timed).toHaveLength(1));
  // An older launcher sends no start.
  await exchange(socketPath, JSON.stringify(request()));
  await vi.waitFor(() => expect(timed).toHaveLength(2));
  // A start after the answer means the clock ran back.
  await exchange(socketPath, JSON.stringify(request({ startedAt: Date.now() + 60_000 })));
  await vi.waitFor(() => expect(timed).toHaveLength(3));
  expect(timed).toEqual([
    ["prompt", null],
    ["prompt", null],
    ["prompt", null],
  ]);
});

it("times a hook it gives up on at its run limit before the caller exits, and only once", async () => {
  // The caller exits at the overrun, which closes the client unanswered: nothing is timed after it
  // (Orin's probe D2 on #1717).
  // The wall clock is the test's: a timer may fire a millisecond before the wall clock shows its
  // delay, so a real clock read 399 once (pli_9755563e). The hook's run moves it 100 ms on.
  let wall = 1_000_000;
  const atOverrun: [string, number | null, number?, number?][][] = [];
  const { socketPath, timed } = await timedServer(
    () => {
      wall += 100;
      return new Promise(() => undefined);
    },
    { runLimitMs: () => 100, onOverrun: () => atOverrun.push([...timed]), now: () => wall },
  );
  void exchange(socketPath, JSON.stringify(request({ startedAt: wall - 300 })));
  await vi.waitFor(() => expect(atOverrun).toHaveLength(1));
  // Timed at the overrun, after the run began: 300 ms before the server took it and 100 in the run,
  // of which the client spent its request's 40 before connecting.
  expect(atOverrun[0]).toEqual([["prompt", 400, 40]]);
  await new Promise((done) => setTimeout(done, 20));
  expect(timed).toHaveLength(1);
});
