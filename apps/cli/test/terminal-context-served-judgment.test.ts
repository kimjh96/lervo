// ADR-0799 through a served Stop: its turn judgment holds the slot only while it reads. The hook
// ends with its answer handed on, the drain waits for the judgment's reads, and the provider calls
// run parked while the process serves the next hook.
import { beforeEach, expect, it, vi } from "vitest";

/** What the judgment did, in order. */
const steps: string[] = [];
/** Whether each judgment was told its answer waits for it, which sets its time (ADR-0907). */
const answerWaits: unknown[] = [];
let call: { promise: Promise<void>; resolve: () => void };
let reentered = false;
/** Whether Git does not say which repository the hook runs in. */
let rootsUnknown = false;
/** Whether the judgment finds no earlier turn to hold, as when the session has none (ADR-0845). */
let nothingEarlier = false;

/** A judgment as turn-judgment-stop.ts runs it: reads, then its provider calls, then a reason. */
async function judge(
  input: { answerWaits: boolean },
  ports: { openAsk: (...args: never[]) => Promise<unknown> },
  holdsNothing?: () => void,
) {
  await new Promise((done) => setTimeout(done, 30));
  steps.push("read");
  answerWaits.push(input.answerWaits);
  if (nothingEarlier && holdsNothing !== undefined) {
    holdsNothing();
    // The judgment goes on and records its own turn's break with no hold.
    await ports.openAsk(...(["claude", performance.now() + 22_000] as never[]));
    await call.promise;
    steps.push("judged");
    return null;
  }
  await ports.openAsk(...(["claude", performance.now() + 22_000] as never[]));
  await call.promise;
  steps.push("judged");
  return "Lervo holds this turn: it broke a rule.";
}

vi.mock("../src/turn-judgment-stop.js", () => ({ turnJudgmentAtStop: judge }));
vi.mock("../src/turn-judgment-after-hold.js", () => ({ turnJudgmentAtReenteredStop: judge }));
vi.mock("../src/turn-judgment-ask.js", () => ({
  openTurnJudgmentAsk: async () => {
    steps.push("opened");
    return async () => null;
  },
}));
vi.mock("../src/conversation-turn-reconciliation.js", () => ({
  reconcileAtStop: async () => null,
}));
vi.mock("../src/terminal-cached-base-turn-record.js", () => ({
  recordCachedBaseTurnAtStop: async () => undefined,
}));
vi.mock("../src/terminal-turn-rules-stop.js", () => ({
  endTurnRuleChecksAtStop: async () => undefined,
}));
vi.mock("../src/terminal-turn-observation.js", () => ({
  preparedTerminalTurnExpectation: async () => null,
}));
vi.mock("../src/terminal-freshness-turn-end.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-freshness-turn-end.js")>()),
  settleFreshnessAtReenteredStop: async () => undefined,
}));
vi.mock("../src/terminal-roots.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-roots.js")>()),
  resolveTerminalRoots: async () => ({ evidenceRoot: "/repository", executionRoot: "/repository" }),
  terminalRootsWithin: async () => {
    if (rootsUnknown) throw new Error("coordination_git_unanswered");
    return { evidenceRoot: "/repository", executionRoot: "/repository" };
  },
}));
vi.mock("../src/terminal-stop-decision.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-stop-decision.js")>()),
  stopBlockReason: async () => null,
}));
// The hook command's own dispatch: a first Stop, or one that follows a block in the same turn.
vi.mock("../src/terminal-hook-command.js", () => ({
  runTerminalHookCommand: async (
    _args: string[],
    io: import("../src/types.js").CliIo,
    services: import("../src/terminal-hook-command.js").TerminalHookServices,
  ) => {
    const { answerFirstStop } = await import("../src/terminal-first-stop.js");
    const { answerReenteredStop } = await import("../src/terminal-stop-decision.js");
    const startedAt = performance.now();
    const input = { event: "Stop", providerSessionId: "judged-session" } as never;
    if (reentered)
      return answerReenteredStop(input, "claude", io, startedAt, services.openTurnJudgmentAsk);
    const timing = {
      measure: (_stage: string, operation: () => Promise<unknown>) => operation(),
      observe: (_stage: string, operation: () => Promise<unknown>) => operation(),
      observeChild: (_stage: string, _parent: string, operation: () => Promise<unknown>) =>
        operation(),
    } as never;
    return answerFirstStop({
      io,
      services: { ...services, createTerminalStageObservation: () => timing },
      timing,
      input,
      provider: "claude",
      contractId: "lervo_terminal_hooks_v2",
      root: "/repository",
      executionRoot: "/repository",
      coordinates: { runId: "run_judged_stop1", sessionId: "ses_judged_stop1" } as never,
      occurredAt: "2026-12-09T00:00:00.000Z",
      startedAt,
      stageContext: { observationId: "tobs_judgedstop01" },
      served: { answered: false },
    });
  },
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");
const { parkedTerminalWork } = await import("../src/terminal-parked-work.js");
// Loaded before the timed calls: a first import transforms the whole Stop path.
await import("../src/terminal-first-stop.js");

beforeEach(() => {
  rootsUnknown = false;
  steps.length = 0;
  answerWaits.length = 0;
  nothingEarlier = false;
  let resolve!: () => void;
  call = { promise: new Promise<void>((done) => (resolve = done)), resolve };
});

/** `promise`'s value, or "pending" when it has not settled within `milliseconds`. */
function within<T>(promise: Promise<T>, milliseconds = 1_000): Promise<T | "pending"> {
  return Promise.race([
    promise,
    new Promise<"pending">((done) => setTimeout(() => done("pending"), milliseconds)),
  ]);
}

const stopRequest = {
  version: 1 as const,
  kind: "stop" as const,
  runtime: `sha256:${"a".repeat(64)}`,
  cwd: "/repository",
  args: ["--provider", "claude", "--contract", "2"],
  environment: {} as never,
  elapsed: 5,
  input: '{"hook_event_name":"Stop","session_id":"judged-session"}',
};

it("frees a first Stop's slot while its judgment calls the provider, and answers once it is in", async () => {
  // On 2026-12-08 a judgment's 11.5 to 26 s provider calls held the slot through the drain.
  reentered = false;
  const answer = await within(runServedTerminalHook(stopRequest));
  if (answer === "pending") throw new Error("the hook waited for its judgment's provider calls");
  expect(answer.later).toBeDefined();
  // The drain waits for the judgment's reads, which ran with the session's values applied, and
  // not for its provider calls.
  expect(await within(answer.drain!())).toBe(true);
  expect(steps).toEqual(["read", "opened"]);
  expect(answer.running?.()).toEqual([]);
  expect(parkedTerminalWork()).toEqual(["turn_judgment"]);
  expect(await within(answer.later!, 50)).toBe("pending");
  call.resolve();
  expect(JSON.parse(await answer.later!)).toEqual({
    decision: "block",
    reason: expect.stringContaining("broke a rule"),
  });
  expect(steps).toEqual(["read", "opened", "judged"]);
  await Promise.resolve();
  expect(parkedTerminalWork()).toEqual([]);
});

it("answers a Stop after a block in the same turn before its judgment reads or calls", async () => {
  // On 2026-12-19 installed 0.102.10 ended 11 of its 14 stops over 15 s at a Stop after a block,
  // waiting about 22 s for a judgment that never holds the turn again (ADR-0850).
  reentered = true;
  const answer = await within(runServedTerminalHook(stopRequest));
  if (answer === "pending") throw new Error("the hook waited for its judgment");
  const text = answer.later === undefined ? answer.stdout : await within(answer.later, 0);
  expect(text).toBe("");
  expect(steps).toEqual([]);
  // The judgment still runs, parked, and the drain waits for its reads only.
  expect(await within(answer.drain!())).toBe(true);
  expect(steps).toEqual(["read", "opened"]);
  expect(answerWaits).toEqual([false]);
  expect(parkedTerminalWork()).toEqual(["turn_judgment"]);
  call.resolve();
  await vi.waitFor(() => expect(steps).toEqual(["read", "opened", "judged"]));
  await Promise.resolve();
  expect(parkedTerminalWork()).toEqual([]);
});

it("keeps an in-process Stop after a block waiting for its judgment, on the handler's time", async () => {
  const { answerReenteredStop } = await import("../src/terminal-stop-decision.js");
  call.resolve();
  await answerReenteredStop(
    {
      event: "Stop",
      providerSessionId: "judged-session",
      providerTurnId: null,
      stopHookActive: true,
    },
    "claude",
    { cwd: "/repository", stdout: () => {}, stderr: () => {} },
    performance.now(),
    (async () => async () => null) as never,
  );
  expect(steps).toEqual(["read", "judged"]);
  expect(answerWaits).toEqual([true]);
});

it("says on the error output that a Stop after a block could not be judged, and ends the turn", async () => {
  rootsUnknown = true;
  const { answerReenteredStop } = await import("../src/terminal-stop-decision.js");
  const said: string[] = [];
  const answered: string[] = [];
  const code = await answerReenteredStop(
    {
      event: "Stop",
      providerSessionId: "judged-session",
      providerTurnId: null,
      stopHookActive: true,
    },
    "claude",
    {
      cwd: "/repository",
      stdout: (line) => void answered.push(line),
      stderr: (line) => void said.push(line),
    },
    performance.now(),
    (async () => async () => null) as never,
  );
  expect(code).toBe(0);
  expect(answered).toEqual([""]);
  expect(steps).toEqual([]);
  expect(said.join("")).toContain("after_hold_not_judged");
  expect(said.join("")).toContain("coordination_git_unanswered");
});

it("answers a first Stop with no earlier turn to hold before its judgment's provider calls end", async () => {
  // On 2026-12-19 installed 0.102.7 ended stops at p50 and p95 in the 15-30 s bucket, waiting for
  // the turn's own judgment; its break is held at the session's next Stop instead (ADR-0753).
  reentered = false;
  nothingEarlier = true;
  const answer = await within(runServedTerminalHook(stopRequest));
  if (answer === "pending") throw new Error("the hook waited for its judgment's provider calls");
  expect(await within(answer.drain!())).toBe(true);
  expect(await within(answer.later!, 50)).toBe("");
  expect(parkedTerminalWork()).toEqual(["turn_judgment"]);
  call.resolve();
  await vi.waitFor(() => expect(steps).toEqual(["read", "opened", "judged"]));
  await Promise.resolve();
  expect(parkedTerminalWork()).toEqual([]);
});
