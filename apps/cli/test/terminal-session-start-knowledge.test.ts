import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyInitPlan, createInitPlan } from "@lervo/project";

import { watchAbandonedTerminalWork } from "../src/terminal-abandoned-work.js";
import { terminalEpochPath, type TerminalContextEpoch } from "../src/terminal-context-epoch.js";
import { TERMINAL_HOOK_BUDGET_MS } from "../src/terminal-hook-budget.js";
import { answerSessionStart } from "../src/terminal-session-start-hook.js";
import { answerSubagentStart } from "../src/terminal-subagent-start.js";

/** Each port runs the real step until a test holds or fails it. */
type Step = (actual: () => Promise<unknown>) => Promise<unknown>;
const steps = vi.hoisted(() => ({
  roots: null as Step | null,
  room: null as Step | null,
  resume: null as Step | null,
  base: null as Step | null,
  epoch: null as Step | null,
  agent: null as Step | null,
  delivery: null as Step | null,
}));
const through = vi.hoisted(
  () =>
    <A extends unknown[], T>(name: keyof typeof steps, actual: (...args: A) => Promise<T>) =>
    (...args: A) => {
      const step = steps[name];
      return step === null ? actual(...args) : (step(() => actual(...args)) as Promise<T>);
    },
);
vi.mock("../src/terminal-roots.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-roots.js")>();
  return { ...actual, resolveTerminalRoots: through("roots", actual.resolveTerminalRoots) };
});
vi.mock("../src/session-resume-read.js", async (original) => {
  const actual = await original<typeof import("../src/session-resume-read.js")>();
  return { ...actual, readResumeSections: through("resume", actual.readResumeSections) };
});
vi.mock("../src/room-context.js", async (original) => {
  const actual = await original<typeof import("../src/room-context.js")>();
  return { ...actual, roomSections: through("room", actual.roomSections) };
});
vi.mock("../src/terminal-degraded-context.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-degraded-context.js")>();
  return { ...actual, prepareTerminalBaseParts: through("base", actual.prepareTerminalBaseParts) };
});
vi.mock("../src/terminal-context-epoch.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-context-epoch.js")>();
  return {
    ...actual,
    writeTerminalContextEpoch: through("epoch", actual.writeTerminalContextEpoch),
  };
});
vi.mock("../src/memory-session-agent.js", async (original) => {
  const actual = await original<typeof import("../src/memory-session-agent.js")>();
  return { ...actual, memorySessionAgent: through("agent", actual.memorySessionAgent) };
});
vi.mock("../src/terminal-knowledge-delivery.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-knowledge-delivery.js")>();
  return {
    ...actual,
    deliverTerminalKnowledge: through("delivery", actual.deliverTerminalKnowledge),
  };
});

const RULE = "Respond to the owner in Korean.";
const BASE = "Lervo base context for this session resume";
/** The first base line, which a subagent's start carries too. */
const BASE_LINE = "Lervo compact terminal context.";
const NO_BASE = "Lervo could not read the base context at this start (unexpected_error).";
const NOT_DELIVERED =
  "Lervo could not deliver knowledge at this start (hook_deadline_exceeded). Read the owner rules now";
const SESSION = "session-1";

let root: string;
/** What a deadline gave up on in this test, which may still write in its repository. */
const abandoned: Promise<unknown>[] = [];
let endSteps = () => undefined as void;
let testEnded: Promise<never>;
/** A step that gives no answer while the test runs. */
const unanswered = () => testEnded;
beforeEach(async () => {
  testEnded = new Promise((_, reject) => (endSteps = () => reject(new Error("test ended"))));
  testEnded.catch(() => undefined);
  watchAbandonedTerminalWork((work) => void abandoned.push(work));
  root = await mkdtemp(resolve(tmpdir(), "lervo-start-knowledge-"));
  await writeFile(resolve(root, "README.md"), "# Fixture\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_startknowledge" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeFile(
    resolve(root, `docs/instructions/generated/rule_${"b".repeat(24)}.md`),
    `---\nlervo:\n  durableInstruction:\n    weight: required\n---\n\n# Use Korean for owner-facing responses.\n\n${RULE}\n`,
  );
});
afterEach(async () => {
  endSteps();
  await Promise.allSettled(abandoned.splice(0));
  watchAbandonedTerminalWork(null);
  for (const step of Object.keys(steps) as (keyof typeof steps)[]) steps[step] = null;
  await rm(root, { recursive: true, force: true });
});

type Start = (io: { cwd: string; stdout: (text: string) => void }, startedAt: number) => unknown;
const sessionStart: Start = (io, startedAt) =>
  answerSessionStart(
    { ...io, stderr: () => undefined } as Parameters<typeof answerSessionStart>[0],
    "claude",
    { event: "SessionStart", providerSessionId: SESSION, source: "resume" },
    startedAt,
    {},
  );
const subagentStart: Start = (io, startedAt) =>
  answerSubagentStart(
    io,
    "claude",
    {
      event: "SessionStart",
      providerSessionId: SESSION,
      source: "startup",
      subagentId: "subagent-1",
    },
    startedAt,
    {},
  );

/** The start's text when `left` milliseconds of the hook's time remain. */
async function answer(start: Start, left = TERMINAL_HOOK_BUDGET_MS): Promise<string> {
  const output: string[] = [];
  await start(
    { cwd: root, stdout: (text) => void output.push(text) },
    performance.now() - TERMINAL_HOOK_BUDGET_MS + left,
  );
  const text = output.join("").trim();
  if (text === "") return "";
  const parsed = JSON.parse(text) as { hookSpecificOutput?: { additionalContext: string } };
  return parsed.hookSpecificOutput?.additionalContext ?? "";
}

const epoch = () =>
  readFile(terminalEpochPath(root, "claude", SESSION), "utf8").then(
    (text) => JSON.parse(text) as TerminalContextEpoch,
    () => null,
  );

it("carries the base block and the knowledge", async () => {
  const text = await answer(sessionStart);
  expect(text).toContain(BASE);
  expect(text).toContain(RULE);
  expect(text).not.toContain("Lervo could not");
  expect(text).toContain(`(epoch ${(await epoch())!.epochId})`);
});

it("keeps the knowledge it delivered when the base cannot be read", async () => {
  steps.base = () => Promise.reject(new Error("base unavailable"));
  const text = await answer(sessionStart);
  expect(text).not.toContain(BASE);
  expect(text).toContain(RULE);
  expect(text).toContain(NO_BASE);
});

it.each([
  ["a session", sessionStart],
  ["a subagent", subagentStart],
])("says at the start of %s that finding the agent took the time", async (_, start) => {
  steps.agent = unanswered;
  expect(await answer(start, 2_000)).toContain(NOT_DELIVERED);
});

it("replaces an earlier start's epoch though finding the agent takes the time", async () => {
  await answer(sessionStart);
  const earlier = await epoch();
  steps.agent = unanswered;
  await answer(sessionStart, 2_000);
  expect((await epoch())!.epochId).not.toBe(earlier!.epochId);
});

it("says that it could not replace the epoch, and keeps the rest", async () => {
  steps.epoch = () => Promise.reject(new Error("disk full"));
  const text = await answer(sessionStart);
  expect(text).toContain(BASE);
  expect(text).toContain(RULE);
  expect(text).toContain(
    "Lervo could not replace the record of this session's earlier start at this start (unexpected_error).",
  );
});

it("names the epoch, and what waited behind it, when replacing it takes the time", async () => {
  let looked = false;
  steps.epoch = unanswered;
  steps.agent = (actual) => ((looked = true), actual());
  const lines = (await answer(sessionStart, 2_000)).split("\n");
  const missed = (what: string) =>
    lines.filter((line) =>
      line.startsWith(`Lervo could not ${what} at this start (hook_deadline_exceeded).`),
    );
  expect(missed("replace the record of this session's earlier start")).toHaveLength(1);
  expect(missed("find which agent this session runs as")).toHaveLength(1);
  expect(looked).toBe(false);
});

it.each([
  ["a session", sessionStart],
  ["a subagent", subagentStart],
])("says at the start of %s that its repository was not found in time", async (_, start) => {
  let looks = 0;
  // The settlement after the answer looks again.
  steps.roots = (actual) => (looks++ === 0 ? testEnded : actual());
  const text = await answer(start, 1_000);
  expect(text).toContain(
    "Lervo could not find this session's repository at this start (hook_deadline_exceeded).",
  );
  expect(text).toContain("`lervo knowledge rules`");
});

it.each([
  ["a session", sessionStart],
  ["a subagent", subagentStart],
])("says at the start of %s that its agent could not be read", async (_, start) => {
  steps.agent = () => Promise.reject(new Error("unreadable record"));
  const text = await answer(start);
  expect(text).toContain(BASE_LINE);
  expect(text).toContain(RULE);
  expect(text).toContain(
    "Lervo could not find which agent this session runs as at this start (unexpected_error).",
  );
});

it("says that the room and what the session was doing could not be read", async () => {
  steps.agent = () =>
    Promise.resolve({ agentId: `agt_${"a".repeat(24)}`, conversationId: null } as never);
  steps.room = steps.resume = () => Promise.reject(new Error("unreadable"));
  const text = await answer(sessionStart);
  expect(text).toContain("Lervo could not restore what this session was doing at this start");
  expect(text).toContain("Lervo could not read this conversation's room at this start");
});

it.each([
  ["a session", sessionStart],
  ["a subagent", subagentStart],
])("says at the start of %s which base lines could not be read", async (_, start) => {
  await rm(resolve(root, ".lervo/knowledge/policy.yaml"));
  const text = await answer(start);
  expect(text).toContain(BASE_LINE);
  expect(text).toContain("Lervo could not read the repository's publication policy at this start");
});

it("keeps a subagent's knowledge when its base cannot be read, and says so", async () => {
  steps.base = () => Promise.reject(new Error("base unavailable"));
  const text = await answer(subagentStart);
  expect(text).toContain(RULE);
  expect(text).toContain(NO_BASE);
});

it.each([
  ["a session", sessionStart],
  ["a subagent", subagentStart],
])("says at the start of %s that a delivery passed the deadline", async (_, start) => {
  steps.delivery = unanswered;
  expect(await answer(start, 3_000)).toContain(NOT_DELIVERED);
});
