// ADR-0900: every delivery of a hook ends with a record of its own, whenever the observer runs, in
// whichever transcript its call is recorded, and whatever happens to the file it waits in.
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { expect, it, onTestFinished } from "vitest";

import {
  keepKnowledgeObserverStep,
  readKnowledgeObserverFailures,
} from "../src/knowledge-observer-failures.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { leaveForObservation } from "../src/terminal-knowledge-observation-wait.js";
import {
  keepPendingKnowledgeObservation,
  listPendingKnowledgeObservations,
  removePendingKnowledgeObservations,
} from "../src/terminal-knowledge-pending-observations.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";
import {
  contextRecord,
  heldCallRecord,
  otherRecord,
  shownCall,
  transcript,
} from "./claude-transcript-fixture.js";
import {
  commitRule,
  hook,
  pathRule,
  repository,
  required,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const observe = observeTerminalKnowledgeDeliveries;
const waitingIn = async (root: string) => (await listPendingKnowledgeObservations(root)).waiting;
const observations = (root: string) => storeEvents(root, "knowledge.delivery.observed");
const failedSteps = async (root: string) => {
  const reading = await readKnowledgeObserverFailures(root);
  return reading.status === "read" ? reading.failures.map(({ step }) => step) : reading.status;
};
const readCall = async (root: string, transcriptPath: string, file = "apps/a.ts") =>
  (
    await tool(
      root,
      "Read",
      { file_path: resolve(root, file) },
      { transcript_path: transcriptPath },
    )
  ).hookSpecificOutput?.additionalContext ?? "";
/** A commit as the call `id`, and what the hook answered: `deny` with its reason, or `allow`. */
const commit = async (root: string, transcriptPath: string, id: string, extra = {}) => {
  const answer = await tool(
    root,
    "Bash",
    { command: "git commit -m x" },
    { transcript_path: transcriptPath, tool_use_id: id, ...extra },
  );
  return {
    decision: answer.hookSpecificOutput?.permissionDecision ?? "allow",
    reason: answer.hookSpecificOutput?.permissionDecisionReason ?? "",
  };
};

it("records two deliveries of one answer and one rule apart, whichever run settles each", async () => {
  const root = await repository();
  const path = await transcript();
  const text = await readCall(root, path);
  const [first] = await waitingIn(root);
  const { name, pending, ...target } = first!;
  const { toolUseId: _call, ...given } = pending;
  await removePendingKnowledgeObservations(root, [name]);
  await keepPendingKnowledgeObservation(root, target, given);
  await appendFile(path, otherRecord);
  const transcriptOffset = Buffer.byteLength(otherRecord);
  await keepPendingKnowledgeObservation(root, target, { ...given, transcriptOffset });
  expect(await observe(root)).toBe(1);
  await appendFile(path, contextRecord(text));
  expect(await observe(root)).toBe(1);
  expect(await observations(root)).toMatchObject([
    { turnDigest: given.turnDigest, unknownRuleIds: [required, pathRule] },
    { turnDigest: given.turnDigest, observedRuleIds: [required, pathRule] },
  ]);
  expect(await waitingIn(root)).toEqual([]);
});

it("observes a read's rule although a run before its context settled the session start's", async () => {
  // A start's parts leave evidence only for a transcript under the provider's own directory.
  const home = await mkdtemp(resolve(tmpdir(), "lervo-observe-home-"));
  const before = process.env.HOME;
  process.env.HOME = home;
  onTestFinished(async () => {
    process.env.HOME = before;
    await rm(home, { recursive: true, force: true });
  });
  const path = resolve(home, ".claude/projects/fixture/session-1.jsonl");
  await mkdir(dirname(path), { recursive: true });
  const root = await repository();
  await mkdir(resolve(root, ".claude"), { recursive: true });
  const command = (part: number) =>
    `node "$(git rev-parse --show-toplevel)/.lervo/generated/terminal-hooks/runtime-v2.mjs" --provider claude --contract 2 --rule-part ${part}`;
  await writeFile(
    resolve(root, ".claude/settings.json"),
    JSON.stringify({
      hooks: {
        SessionStart: [
          {
            matcher: "startup|clear|compact",
            hooks: [1, 2, 3, 4].map((part) => ({ type: "command", command: command(part) })),
          },
        ],
      },
    }),
  );
  await appendFile(path, otherRecord);
  await sessionStart(root, "startup", { transcript_path: path });
  await hook(root, ["--rule-part", "1"], {
    hook_event_name: "SessionStart",
    source: "startup",
    transcript_path: path,
  });
  const file = resolve(root, `docs/instructions/generated/${required}.md`);
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace("Respond in Korean.", "Respond in Korean, briefly."));
  await appendFile(path, otherRecord);
  const given = await readCall(root, path, "README.md");
  expect(given).toContain("Respond in Korean, briefly.");
  // The part's text was given at the start, not for the read that records it.
  expect((await waitingIn(root)).map(({ pending }) => pending.toolUseId)).toEqual(
    expect.arrayContaining([undefined, "toolu_Read"]),
  );
  // The read's call is still running, so only the start's deliveries settle.
  expect(await observe(root)).toBeGreaterThan(0);
  expect(await waitingIn(root)).toMatchObject([{ pending: { toolUseId: "toolu_Read" } }]);
  await appendFile(path, shownCall(given));
  expect(await observe(root)).toBe(1);
  expect((await observations(root)).at(-1)).toMatchObject({ observedRuleIds: [required] });
  const carried = (await storeEvents(root, "knowledge.delivery.recorded")).filter(
    ({ loadedRuleIds }) => (loadedRuleIds as string[]).length > 0,
  );
  expect(await observations(root)).toHaveLength(carried.length);
});

it("holds a commit once although the observer runs before its reason is recorded", async () => {
  const root = await repository();
  const path = await transcript();
  const decisions: string[] = [];
  for (const id of ["toolu_1", "toolu_2", "toolu_3"]) {
    const { decision, reason } = await commit(root, path, id);
    decisions.push(decision);
    // Another call of the same message ends first.
    await appendFile(path, otherRecord);
    await observe(root);
    if (reason !== "") await appendFile(path, heldCallRecord(reason, id));
  }
  await observe(root);
  expect(decisions).toEqual(["deny", "allow", "allow"]);
  const [observed] = await observations(root);
  expect(observed!.observedRuleIds).toContain(commitRule);
});

it("observes a subagent's held call in the subagent's transcript, and holds it once", async () => {
  const root = await repository();
  const path = await transcript();
  const subagent = { agent_id: "sub1" };
  const { decision, reason } = await commit(root, path, "toolu_1", subagent);
  expect(decision).toBe("deny");
  // The session's own transcript grows, and never holds the subagent's call.
  await appendFile(path, otherRecord);
  expect(await observe(root)).toBe(0);
  expect((await commit(root, path, "toolu_2", subagent)).decision).toBe("allow");
  const own = resolve(path.replace(/\.jsonl$/u, ""), "subagents/agent-sub1.jsonl");
  await mkdir(dirname(own), { recursive: true });
  await writeFile(own, heldCallRecord(reason, "toolu_1"));
  expect(await observe(root)).toBeGreaterThan(0);
  const [observed] = await observations(root);
  expect(observed!.observedRuleIds).toContain(commitRule);
  expect((await commit(root, path, "toolu_3", subagent)).decision).toBe("allow");
});

it("observes the session's and its subagent's deliveries, each in its own transcript", async () => {
  const root = await repository();
  const path = await transcript();
  const given = await readCall(root, path);
  await appendFile(path, shownCall(given));
  const { reason } = await commit(root, path, "toolu_1", { agent_id: "sub1" });
  const own = resolve(path.replace(/\.jsonl$/u, ""), "subagents/agent-sub1.jsonl");
  await mkdir(dirname(own), { recursive: true });
  await writeFile(own, heldCallRecord(reason, "toolu_1"));
  await observe(root);
  expect(await waitingIn(root)).toEqual([]);
  const observed = (await observations(root)).flatMap((event) => event.observedRuleIds);
  expect(observed).toEqual(expect.arrayContaining([pathRule, commitRule]));
});

it("settles by growth when the provider's reading does not tell which calls have a result", async () => {
  const { answeredCalls } = claudeKnowledge;
  Object.assign(claudeKnowledge, { answeredCalls: undefined });
  onTestFinished(() => void Object.assign(claudeKnowledge, { answeredCalls }));
  const root = await repository();
  const path = await transcript();
  const given = await readCall(root, path);
  await appendFile(path, contextRecord(given));
  expect(await observe(root)).toBe(1);
  expect((await observations(root))[0]!.observedRuleIds).toContain(pathRule);
});

it.each(["cannot be written", "is a file"])(
  "gives and records a delivery when the waiting folder %s, and keeps that failure",
  async (state) => {
    const root = await repository();
    const path = await transcript();
    const folder = resolve((await knowledgeDeliveryStateDirectory(root, true))!, "pending");
    if (state === "is a file") await writeFile(folder, "x");
    else await mkdir(folder, { mode: 0o500 });
    onTestFinished(async () => {
      await chmod(folder, 0o700).catch(() => undefined);
    });
    const held = await commit(root, path, "toolu_1");
    expect(held).toMatchObject({ decision: "deny", reason: expect.stringContaining(commitRule) });
    expect((await commit(root, path, "toolu_2")).decision).toBe("allow");
    expect(await storeEvents(root, "knowledge.delivery.recorded")).not.toEqual([]);
    expect(await failedSteps(root)).toEqual(["delivery"]);
    await chmod(folder, 0o700);
    await rm(folder, { recursive: true });
    // A run that finds nothing waiting is no sign that a delivery can be left.
    expect(await observe(root)).toBe(0);
    expect(await failedSteps(root)).toEqual(["delivery"]);
    expect(await readCall(root, path)).toContain(`Owner rule ${pathRule}:`);
    expect(await waitingIn(root)).toHaveLength(1);
    expect(await failedSteps(root)).toEqual([]);
  },
);

it("still holds the call when neither its delivery nor that failure can be kept", async () => {
  const root = await repository();
  const path = await transcript();
  const folder = resolve((await knowledgeDeliveryStateDirectory(root, true))!, "pending");
  const kept = resolve(root, ".lervo/state/knowledge");
  await mkdir(folder, { mode: 0o500 });
  await mkdir(kept, { recursive: true });
  await chmod(kept, 0o500);
  let held;
  try {
    held = await commit(root, path, "toolu_1");
  } finally {
    await chmod(kept, 0o700);
    await chmod(folder, 0o700);
  }
  expect(held).toMatchObject({ decision: "deny", reason: expect.stringContaining(commitRule) });
  expect(await storeEvents(root, "knowledge.delivery.recorded")).not.toEqual([]);
  expect(await failedSteps(root)).toEqual([]);
});

it("keeps the failure when a delivery had nothing to leave", async () => {
  const root = await repository();
  const now = new Date("2026-12-22T00:00:00.000Z");
  await keepKnowledgeObserverStep(root, "delivery", "EACCES", now);
  await leaveForObservation(
    root,
    { provider: "claude", providerSessionId: "session-1", transcriptPath: "/session-1.jsonl" },
    {
      turnDigest: "sha256:a",
      version: 1,
      deliveredAt: now.toISOString(),
      transcriptOffset: 0,
      rules: [],
    },
    now,
  );
  expect(await failedSteps(root)).toEqual(["delivery"]);
});
