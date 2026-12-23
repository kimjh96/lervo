// ADR-0898: from the prompt's hook to the coverage report, a turn shows the rules its transcript was
// seen to hold and those its agent said it applied.
import * as projectStorage from "@lervo/project-storage";
import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { recordKnowledgeDeliveryObservation } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it, vi } from "vitest";

import { runTerminalCommand } from "../src/terminal-command-runtime.js";
import { promptKnowledge } from "../src/terminal-session-knowledge.js";
import {
  listTerminalTurnSettlements,
  rewriteTerminalTurnSettlement,
} from "../src/terminal-turn-settlement.js";
import { settleTerminalTurns } from "../src/terminal-turn-settlement-worker.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import {
  commitRule,
  hook,
  io,
  pathRule,
  repository,
  required,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

/** What the memory read reports of the store at a prompt; undefined leaves it as it is. */
const memoryRead = vi.hoisted(() => ({
  seqs: undefined as { early?: number; late?: number } | undefined,
}));
vi.mock("@lervo/project-storage", async (original) => {
  const actual = await original<typeof projectStorage>();
  return {
    ...actual,
    openReadOnlyKnowledgeStoreStorage: vi.fn(actual.openReadOnlyKnowledgeStoreStorage),
  };
});
vi.mock("../src/terminal-session-knowledge.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-session-knowledge.js")>();
  return {
    ...actual,
    promptKnowledge: vi.fn(actual.promptKnowledge),
  };
});
vi.mock("../src/terminal-memory-delivery.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-memory-delivery.js")>();
  return {
    ...actual,
    deliverPromptMemory: async (input: Parameters<typeof actual.deliverPromptMemory>[0]) => {
      const seqs = memoryRead.seqs;
      if (seqs === undefined) return actual.deliverPromptMemory(input);
      if (seqs.early !== undefined) input.opened?.(seqs.early);
      // The rules' own delivery is recorded before this read sees the store.
      if (seqs.late !== undefined) {
        await vi.waitFor(() => expect(promptKnowledge).toHaveBeenCalled());
        await vi.mocked(promptKnowledge).mock.results.at(-1)!.value;
        input.opened?.(seqs.late);
      }
      return null;
    },
  };
});
afterEach(() => {
  memoryRead.seqs = undefined;
});

const session = "session-1";
const prompt = (root: string) =>
  hook(root, [], {
    hook_event_name: "UserPromptSubmit",
    prompt: "Edit the CLI module.",
    cwd: root,
  });
const stop = (root: string, held = false) =>
  hook(root, [], {
    hook_event_name: "Stop",
    stop_hook_active: held,
    last_assistant_message: "Done.",
    cwd: root,
  });

const services = {
  createTerminalStageObservation: () => new DisabledTerminalStageObservation(),
};
async function coverage(root: string, ...args: string[]) {
  const output = io(root);
  expect(
    await runTerminalCommand(["coverage", ...args], output.value, services),
    output.stderr.join(""),
  ).toBe(0);
  return output.stdout.join("");
}
const use = async (root: string) =>
  JSON.parse(await coverage(root, "--json")).reports[0].knowledgeUse.rules;

async function turnRecords(root: string) {
  const storage = await openProjectStorage(root);
  try {
    return storage.events.list({ afterSeq: 0, limit: 100, types: ["terminal.turn.observed"] });
  } finally {
    await storage.close();
  }
}
const turnRecord = async (root: string) => (await turnRecords(root)).at(-1)!;

/** The sequence of the first delivery the prompt itself recorded. */
async function promptDeliverySeq(root: string): Promise<number> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return storage.events
      .list({ afterSeq: 0, limit: 100, types: ["knowledge.delivery.recorded"] })
      .find((event) => (event.payload as { trigger?: unknown }).trigger === "prompt")!.seq;
  } finally {
    await storage.close();
  }
}

/** Settles every delivery the store holds, as the observer does once the transcript shows them. */
async function observe(root: string) {
  const recorded = await storeEvents(root, "knowledge.delivery.recorded");
  const storage = await openKnowledgeStoreStorage(root);
  try {
    for (const delivery of recorded)
      recordKnowledgeDeliveryObservation(storage, {
        sessionDigest: delivery.sessionDigest as string,
        turnDigest: delivery.turnDigest as string,
        version: delivery.version as number,
        observedRuleIds: delivery.loadedRuleIds as string[],
        unknownRuleIds: [],
      });
  } finally {
    await storage.close();
  }
}

it("shows a delivered rule as unknown until the observer finds it, then as injected", async () => {
  const root = await repository(32);
  await sessionStart(root, "startup");
  await prompt(root);
  await tool(root, "Edit", { file_path: `${root}/apps/a.ts` });
  await stop(root);
  const record = await turnRecord(root);
  expect(record.schemaVersion).toBe(32);
  expect(record.payload.knowledgeLink).toEqual({
    sessionDigest: sha256(session),
    startSeq: expect.any(Number),
  });
  const before = await use(root);
  expect(before.injected).toMatchObject({ status: "unknown", reason: "not_observed_yet" });
  expect(before.injected.unobservedRuleIds).toContain(pathRule);
  expect(before.used).toEqual({ status: "unknown", reason: "no_acknowledgement" });

  await observe(root);
  const after = await use(root);
  expect(after.injected).toMatchObject({
    status: "observed",
    evidence: "provider_transcript_match",
    unobservedRuleIds: [],
  });
  expect(after.injected.ruleIds).toContain(pathRule);
  // The session's start delivered this rule before the turn, so it is not the turn's.
  expect((await storeEvents(root, "knowledge.delivery.recorded"))[0]!.loadedRuleIds).toContain(
    required,
  );
  expect(await coverage(root)).toMatch(/injected-rules=\d+ \(transcript\); used-rules=unknown/u);
});

it("writes no link below schema 32, and the report says so", async () => {
  const root = await repository(31);
  await sessionStart(root, "startup");
  await prompt(root);
  await stop(root);
  const record = await turnRecord(root);
  expect(record.schemaVersion).toBeLessThan(32);
  expect(record.payload).not.toHaveProperty("knowledgeLink");
  expect((await use(root)).injected).toEqual({ status: "unknown", reason: "no_knowledge_link" });
});

it.each([
  { name: "after the rules were recorded", seqs: { late: 9_999 } },
  { name: "before the rules' delivery opened it", seqs: { early: 9_999 } },
])(
  "starts the turn before the prompt's own rules when memory reads the store $name",
  async ({ seqs }) => {
    memoryRead.seqs = seqs;
    const root = await repository(32);
    await prompt(root);
    await stop(root);
    const link = (await turnRecord(root)).payload.knowledgeLink as { startSeq: number };
    expect(link.startSeq).toBeLessThan(await promptDeliverySeq(root));
    await observe(root);
    expect((await use(root)).injected.ruleIds).toContain(required);
  },
);

it("counts what a held turn received after its Stop, and leaves the next prompt's to the next turn", async () => {
  // After a tool hook, prompts leave the rules to the calls; the memory read still names the start.
  memoryRead.seqs = { early: 0 };
  const root = await repository(32);
  await sessionStart(root, "startup");
  await tool(root, "Bash", { command: "ls" });
  await prompt(root);
  await stop(root);
  // The turn goes on after a hold, and its second Stop records no turn.
  await tool(root, "Edit", { file_path: `${root}/apps/a.ts` });
  await stop(root, true);
  expect(await turnRecords(root)).toHaveLength(1);
  await prompt(root);
  await tool(root, "Bash", { command: "git commit -m test" });
  await stop(root);
  await observe(root);
  const [second, first] = JSON.parse(await coverage(root, "--json")).reports.map(
    (report: { knowledgeUse: { rules: { injected: { ruleIds: string[] } } } }) =>
      report.knowledgeUse.rules.injected.ruleIds,
  );
  expect([first, second]).toEqual([[pathRule], [commitRule]]);
});

it.each(["compact", "resume"])(
  "leaves the rules of a %s between turns out of the turn that ended",
  async (source) => {
    const root = await repository(32);
    await sessionStart(root, "startup");
    await prompt(root);
    await stop(root);
    await observe(root);
    const ended = await use(root);
    await sessionStart(root, source);
    await observe(root);
    expect(await use(root)).toEqual(ended);
  },
);

/** A turn that received the path rule in a session whose prompts leave the rules to the calls. */
async function openTurn(schema: 31 | 32) {
  memoryRead.seqs = { early: 0 };
  const root = await repository(schema);
  await sessionStart(root, "startup");
  await tool(root, "Bash", { command: "ls" });
  await prompt(root);
  await tool(root, "Edit", { file_path: `${root}/apps/a.ts` });
  return root;
}
const linked = { sessionDigest: sha256(session), startSeq: 0 };

it("links a turn the next prompt ended, and leaves that prompt's rules to the next turn", async () => {
  const root = await openTurn(32);
  await prompt(root);
  await tool(root, "Bash", { command: "git commit -m test" });
  expect(await settleTerminalTurns(root)).toBe(1);
  expect(await turnRecord(root)).toMatchObject({
    schemaVersion: 32,
    payload: { ending: "next_prompt", knowledgeLink: linked },
  });
  await observe(root);
  const reports = JSON.parse(await coverage(root, "--json")).reports;
  expect(reports.at(-1).knowledgeUse.rules.injected).toMatchObject({
    status: "observed",
    ruleIds: [pathRule],
  });
});

it.each([
  { name: "leaves out that start's rules when nothing followed", goesOn: false },
  { name: "keeps that start's rules when the turn went on", goesOn: true },
])("links a turn a session start ended, and $name", async ({ goesOn }) => {
  const root = await openTurn(32);
  await sessionStart(root, "startup");
  if (goesOn) await tool(root, "Edit", { file_path: `${root}/apps/a.ts` });
  // The worker records the turn after the start's own delivery, so its time is no bound.
  expect(await settleTerminalTurns(root)).toBe(1);
  expect(await turnRecord(root)).toMatchObject({
    schemaVersion: 32,
    payload: { ending: "session_start", knowledgeLink: linked },
  });
  await observe(root);
  expect((await use(root)).injected.ruleIds.toSorted()).toEqual(
    goesOn ? [required, pathRule] : [pathRule],
  );
});

it("counts a compaction's rules in the turn it compacted, which its Stop records", async () => {
  const root = await openTurn(32);
  await sessionStart(root, "compact");
  expect(await settleTerminalTurns(root)).toBe(0);
  await tool(root, "Edit", { file_path: `${root}/apps/a.ts` });
  await stop(root);
  await observe(root);
  expect(await turnRecords(root)).toHaveLength(1);
  expect((await use(root)).injected.ruleIds.toSorted()).toEqual([required, pathRule]);
});

it("records a turn without a link from a request written before it, or below schema 32", async () => {
  const older = await openTurn(32);
  await prompt(older);
  const [request] = await listTerminalTurnSettlements(older);
  expect(request?.knowledgeLink).toEqual(linked);
  const { knowledgeLink: _, ...before } = request!;
  await rewriteTerminalTurnSettlement(older, before);
  const lowWriter = await openTurn(31);
  await prompt(lowWriter);
  for (const root of [older, lowWriter]) {
    expect(await settleTerminalTurns(root)).toBe(1);
    const record = await turnRecord(root);
    expect(record.schemaVersion).toBe(12);
    expect(record.payload).not.toHaveProperty("knowledgeLink");
    const reports = JSON.parse(await coverage(root, "--json")).reports;
    expect(reports.at(-1).knowledgeUse.rules.injected).toEqual({
      status: "unknown",
      reason: "no_knowledge_link",
    });
  }
});

it.each([
  { sessionDigest: "session-1", startSeq: 0 },
  { sessionDigest: sha256(session), startSeq: -1 },
  { sessionDigest: sha256(session) },
])("keeps no settlement request whose link does not read: %j", async (knowledgeLink) => {
  const root = await openTurn(32);
  await prompt(root);
  const [request] = await listTerminalTurnSettlements(root);
  await expect(
    rewriteTerminalTurnSettlement(root, { ...request!, knowledgeLink } as NonNullable<
      typeof request
    >),
  ).rejects.toThrow("The turn settlement request cannot be kept.");
});

it("reports a knowledge store that does not open by its code, with the rest of the report", async () => {
  const root = await repository(32);
  await prompt(root);
  await stop(root);
  vi.mocked(projectStorage.openReadOnlyKnowledgeStoreStorage).mockRejectedValueOnce(
    Object.assign(new Error("store closed"), { code: "SQLITE_CANTOPEN" }),
  );
  const output = io(root);
  expect(await runTerminalCommand(["coverage", "--json"], output.value, services)).toBe(0);
  expect(output.stderr.join("")).toContain("SQLITE_CANTOPEN: store closed");
  expect(JSON.parse(output.stdout.join("")).reports[0].knowledgeUse.rules).toEqual({
    injected: { status: "unknown", reason: "knowledge_store_unreadable" },
    used: { status: "unknown", reason: "knowledge_store_unreadable" },
  });
});
