// ADR-0931: a rule for every reply that an answer carried in full is looked for in the transcript
// as any other delivered rule is, on each path that carries it: a prompt, a tool answer, and a
// session start.
import { appendFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  EVERY_REPLY_RULE_TITLES_HEADING,
  EVERY_REPLY_RULES_HEADING,
  knowledgeRuleDeliveredText,
} from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it, vi } from "vitest";

import { runKnowledgeRules } from "../src/knowledge-store-command.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { listPendingKnowledgeObservations } from "../src/terminal-knowledge-pending-observations.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { recordPromptRuleForms } from "../src/terminal-prompt-rule-forms.js";
import {
  contextRecord,
  otherRecord,
  resultRecord,
  shownCall,
  transcript,
} from "./claude-transcript-fixture.js";
import { everyReplyCheckout } from "./every-reply-fixture.js";
import {
  deliveries,
  hook,
  io,
  selectWriter,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";
import { ruleId } from "./knowledge-store-fixture.js";

/** What happens just before the observer next reads a transcript. */
const duringRead = vi.hoisted(() => ({ next: null as (() => Promise<void>) | null }));
vi.mock("../src/terminal-knowledge-transcript.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-knowledge-transcript.js")>();
  const readTranscriptContexts: typeof actual.readTranscriptContexts = async (...input) => {
    const happens = duringRead.next;
    duringRead.next = null;
    await happens?.();
    return actual.readTranscriptContexts(...input);
  };
  return { ...actual, readTranscriptContexts };
});

const roots: string[] = [];
afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function checkout(placed: readonly string[]): Promise<string> {
  const root = await everyReplyCheckout(roots, placed);
  // The fixture's stray lineage file degrades a prompt's context, which then carries no owner rule.
  await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
  await selectWriter(root, 31);
  return root;
}

/** The rule as the store holds it now: its text as delivered and its content hash. */
async function storedRule(root: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const { rules } = await readDeliverableKnowledgeRules(storage, root);
    const { contentHash, text } = rules.find((rule) => rule.ruleId === ruleId)!;
    return { contentHash, text: knowledgeRuleDeliveredText(text).trim() };
  } finally {
    await storage.close();
  }
}

const prompt = async (root: string, transcriptPath: string, session = {}): Promise<string> =>
  (
    await hook(root, [], {
      hook_event_name: "UserPromptSubmit",
      prompt: "Go on.",
      cwd: root,
      transcript_path: transcriptPath,
      ...session,
    })
  ).hookSpecificOutput!.additionalContext!;
const waiting = async (root: string) =>
  (await listPendingKnowledgeObservations(root)).waiting.map(({ pending }) => pending);
const observed = async (root: string) =>
  (await storeEvents(root, "knowledge.delivery.observed")).map(
    ({ turnDigest, observedRuleIds, unknownRuleIds }) => ({
      turnDigest,
      observedRuleIds,
      unknownRuleIds,
    }),
  );
/** The turn digest of the prompt ending recorded last, which its observation must name. */
const endingDigest = async (root: string) =>
  (await deliveries(root))
    .filter(
      ({ trigger, loadedRuleIds }) =>
        trigger === "prompt" && (loadedRuleIds as string[]).length === 0,
    )
    .at(-1)!.turnDigest;

it("observes the rules that end a prompt, once the transcript shows a context after it", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  const first = await prompt(root, path);
  expect(first).toContain(EVERY_REPLY_RULES_HEADING);
  await appendFile(path, `${otherRecord}${contextRecord(first)}`);
  await observeTerminalKnowledgeDeliveries(root);
  const before = (await observed(root)).length;

  // A second prompt of the session: only its ending carries the rule, and the first one's text is
  // already in the transcript.
  const second = await prompt(root, path);
  const digest = await endingDigest(root);
  expect(await waiting(root)).toEqual([
    expect.objectContaining({
      turnDigest: digest,
      rules: [],
      endingRules: [{ ruleId, contentHash: expect.any(String) }],
    }),
  ]);
  // The provider writes the prompt's own line first; an observer that runs then settles nothing.
  await appendFile(path, otherRecord);
  expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
  await appendFile(path, contextRecord(second));
  expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
  expect((await observed(root)).slice(before)).toEqual([
    { turnDigest: digest, observedRuleIds: [ruleId], unknownRuleIds: [] },
  ]);
  expect(await waiting(root)).toEqual([]);
});

it("records a prompt's rule the context cut off as unknown, and sends nothing again for it", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  const held = (await readTerminalKnowledgeSession(root, "claude", "session-1")).delivered;
  expect(held).toHaveProperty(ruleId);
  const text = await prompt(root, path);
  await appendFile(path, `${otherRecord}${contextRecord(text.slice(0, -10))}`);
  await observeTerminalKnowledgeDeliveries(root);
  expect(await observed(root)).toContainEqual({
    turnDigest: await endingDigest(root),
    observedRuleIds: [],
    unknownRuleIds: [ruleId],
  });
  // The session start gave the rule, and the next prompt carries it whole in any case.
  expect((await readTerminalKnowledgeSession(root, "claude", "session-1")).delivered).toEqual(held);
});

it("takes nothing of the next prompt's context for a prompt whose own never came", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  await prompt(root, path);
  const lost = await endingDigest(root);
  await appendFile(path, `${otherRecord}${otherRecord}`);
  await observeTerminalKnowledgeDeliveries(root);
  expect((await waiting(root)).map(({ turnDigest }) => turnDigest)).toContain(lost);

  const next = await prompt(root, path);
  const digest = await endingDigest(root);
  await appendFile(path, `${otherRecord}${contextRecord(next)}`);
  await observeTerminalKnowledgeDeliveries(root);
  const found = await observed(root);
  expect(found).toContainEqual({ turnDigest: lost, observedRuleIds: [], unknownRuleIds: [ruleId] });
  expect(found).toContainEqual({
    turnDigest: digest,
    observedRuleIds: [ruleId],
    unknownRuleIds: [],
  });
  expect(await waiting(root)).toEqual([]);
});

it("reads the prompts after the transcript, so one that came meanwhile ends the last", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  await prompt(root, path);
  const lost = await endingDigest(root);
  await appendFile(path, otherRecord);
  // The next prompt's hook answers between the observer's list and its read of the transcript.
  duringRead.next = async () => {
    await appendFile(path, `${otherRecord}${contextRecord(await prompt(root, path))}`);
  };
  await observeTerminalKnowledgeDeliveries(root);
  expect(duringRead.next).toBeNull();
  expect((await observed(root)).filter(({ turnDigest }) => turnDigest === lost)).toEqual([
    { turnDigest: lost, observedRuleIds: [], unknownRuleIds: [ruleId] },
  ]);
  // The one that came meanwhile waits for the next run.
  expect(await waiting(root)).toHaveLength(1);
});

it("ends a prompt's context at no other session's prompt", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  await appendFile(path, otherRecord);
  const text = await prompt(root, path);
  const digest = await endingDigest(root);
  await appendFile(path, `${otherRecord}${contextRecord(text)}`);
  // Another session's later prompt, whose own transcript is shorter.
  await prompt(root, await transcript(), { session_id: "session-2" });
  await observeTerminalKnowledgeDeliveries(root);
  expect(await observed(root)).toContainEqual({
    turnDigest: digest,
    observedRuleIds: [ruleId],
    unknownRuleIds: [],
  });
});

/**
 * One tool call's answer that ends with the rule in full. A tool answer names a rule by title, and
 * carries whole only a rule without one, which the store no longer takes.
 */
async function toolAnswer(root: string, transcriptPath: string): Promise<string> {
  const { contentHash, text } = await storedRule(root);
  const block = `Owner rule ${ruleId}:\n${text}`;
  await deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: "session-1",
    calls: [{ kind: "read", paths: [] }],
    characterLimit: 9_000,
    occasion: "toolu_Read",
    agentId: null,
    deadlineMs: Number.POSITIVE_INFINITY,
    now: new Date(),
    transcriptPath,
    observedCall: { toolUseId: "toolu_Read", transcriptPath },
    toolAnswer: {
      classified: true,
      ending: {
        text: block,
        version: 1,
        ruleForms: [{ ruleId, form: "full" }],
        fullRules: [{ ruleId, contentHash }],
      },
    },
  });
  return block;
}

it("observes a rule a tool answer ended with in full, at the call's result", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  const text = await toolAnswer(root, path);
  expect(await waiting(root)).toEqual([
    expect.objectContaining({
      toolUseId: "toolu_Read",
      rules: [],
      endingRules: [{ ruleId, contentHash: expect.any(String) }],
    }),
  ]);
  await appendFile(path, shownCall(text));
  expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
  expect(await observed(root)).toEqual([
    expect.objectContaining({ observedRuleIds: [ruleId], unknownRuleIds: [] }),
  ]);
});

it("records a tool answer's rule as unknown when the call's result came without it", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  await toolAnswer(root, path);
  await appendFile(path, resultRecord());
  expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
  expect(await observed(root)).toEqual([
    expect.objectContaining({ observedRuleIds: [], unknownRuleIds: [ruleId] }),
  ]);
});

it("leaves a tool answer that only named the rule out of what is observed", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  const answer = await tool(root, "Read", { file_path: "README.md" }, { transcript_path: path });
  expect(answer.hookSpecificOutput!.additionalContext).toContain(EVERY_REPLY_RULE_TITLES_HEADING);
  expect(await waiting(root)).toEqual([]);
});

it("observes the rules a session start carried", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  const start = await sessionStart(root, "startup", { transcript_path: path });
  await appendFile(path, contextRecord(start.hookSpecificOutput!.additionalContext!));
  await observeTerminalKnowledgeDeliveries(root);
  const found = (await observed(root)).flatMap(({ observedRuleIds }) => observedRuleIds);
  expect(found).toEqual([ruleId]);
  expect((await observed(root)).flatMap(({ unknownRuleIds }) => unknownRuleIds)).toEqual([]);
});

it("leaves the rule usage counts as they were when an ending is observed", async () => {
  const root = await checkout([ruleId]);
  const path = await transcript();
  await sessionStart(root, "startup");
  await prompt(root, path);
  const usage = async () => {
    const output = io(root);
    expect(await runKnowledgeRules(["usage", "--json"], output.value)).toBe(0);
    const { repository, byRule } = JSON.parse(output.stdout.join(""));
    return { repository, byRule };
  };
  const before = await usage();
  expect(before.byRule).toHaveProperty(ruleId);
  await appendFile(path, `${otherRecord}${contextRecord(await prompt(root, path))}`);
  expect(await observeTerminalKnowledgeDeliveries(root)).toBeGreaterThan(0);
  expect(await usage()).toEqual(before);
});

it("leaves nothing to observe where no transcript can show it", async () => {
  const root = await checkout([ruleId]);
  const ending = {
    text: "whole",
    version: 1,
    ruleForms: [{ ruleId, form: "full" as const }],
    fullRules: [{ ruleId, contentHash: "sha256:a" }],
  };
  const record = (provider: "claude" | "codex", path: string | null) =>
    recordPromptRuleForms({
      evidenceRoot: root,
      provider,
      providerSessionId: "session-2",
      agentId: null,
      ending,
      occurredAt: "2026-12-22T00:00:00.000Z",
      transcript: path === null ? null : { path, offset: 0 },
    });
  await record("codex", await transcript());
  await record("claude", null);
  expect(await waiting(root)).toEqual([]);
  await record("claude", await transcript());
  expect(await waiting(root)).toHaveLength(1);
});
