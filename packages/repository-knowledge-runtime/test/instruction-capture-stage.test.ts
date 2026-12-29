import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { registerAgent } from "@lervo/agent-workforce";
import {
  generatedRuleReader,
  listDurableInstructionCandidates,
  measureProcessCost,
  readCitedSection,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import {
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
} from "../src/instruction-capture-queue.js";
import {
  listAssessableInstructionCaptures,
  waitForRoomToHold,
} from "../src/instruction-capture-assessable.js";
import {
  dismissHeldCapture,
  holdOwnerRule,
  readHeldCaptures,
} from "../src/instruction-capture-held-rule.js";
import {
  findOwnerTurnByMessageId,
  findOwnerTurns,
  recordOwnerTurn,
} from "../src/instruction-capture-owner-turn.js";
import { newestSaidAt, readRuleSource } from "../src/instruction-capture-rule-source.js";
import {
  divergedCitedRules,
  residentRestatesDivergedRule,
} from "../src/instruction-capture-cited-rejudge.js";
import { applyDurableInstructionCandidate } from "../src/durable-instruction-apply.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { KNOWLEDGE_FOREGROUND_YIELD } from "../src/foreground-share.js";
import {
  acquireKnowledgeProviderAdmission,
  knowledgeProviderAdmissionState,
  settleKnowledgeProviderProbe,
} from "../src/provider-admission.js";
import {
  MAXIMUM_CAPTURE_TOKENS_PER_DAY,
  readInstructionCaptureState,
  writeInstructionCaptureState,
} from "../src/instruction-capture-state.js";
import { nonOwnerCapturePending } from "../src/non-owner-cycle.js";
import { writeConvergenceOwnerFence } from "../src/convergence-owner-fence.js";
import { CONVERGENCE_OWNER_HOST_PATH } from "../src/convergence-owner-host.js";
import { capturePlanItem, readPlanLedger } from "../src/plan-ledger-store.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { admittedBackgroundContext } from "../src/background-provider.js";
import { fixture } from "./fixture.js";
import { installInstructionCaptureProvider } from "./instruction-capture-provider.js";

/** Runs as a turn's words are about to leave the queue: what is not on disk by then can be lost. */
const removal = vi.hoisted(() => ({
  before: undefined as ((root: string, captureId: string) => Promise<void>) | undefined,
}));
vi.mock("../src/instruction-capture-queue.js", async (importOriginal) => {
  const queue = await importOriginal<typeof import("../src/instruction-capture-queue.js")>();
  return {
    ...queue,
    removeQueuedInstructionCapture: async (root: string, captureId: string) => {
      await removal.before?.(root, captureId);
      await queue.removeQueuedInstructionCapture(root, captureId);
    },
  };
});

const execute = promisify(execFile);
const KEPT_ROOT = ".lervo/state/knowledge/instruction-capture/assessed";
const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

const none = {
  disposition: "none",
  speechAct: "other",
  authority: "inferred",
  durability: "unspecified",
  operation: "none",
  scope: { kind: "unspecified", paths: [] },
  title: null,
  statement: null,
  exceptions: [],
  risk: "unknown",
  conflict: "unknown",
  confidence: "low",
  reasonIds: [],
};

function canonicalRule(title: string, statement: string) {
  return {
    disposition: "canonical",
    speechAct: "directive",
    authority: "explicit_user",
    durability: "repository",
    operation: "add",
    scope: { kind: "repository", paths: [] },
    title,
    statement,
    exceptions: [],
    risk: "low",
    conflict: "none",
    confidence: "high",
    reasonIds: ["owner_stated_repository_rule"],
  };
}

const fixtures: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
afterEach(async () => {
  removal.before = undefined;
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function captureFixture(authorized = true, writableEventSchemaVersion: 4 | 9 = 4) {
  const base = await fixture(authorized, false, false, 0, writableEventSchemaVersion);
  const providerDirectory = resolve(base.directory, "capture-provider");
  const executable = await installInstructionCaptureProvider(providerDirectory);
  const f = {
    ...base,
    executable,
    /** Maps an owner turn to the classification the fixture provider returns for it. */
    async plan(
      entries: Array<{
        ownerTurn: string;
        response?: unknown;
        fail?: boolean;
        crossCheck?: "agree" | "disagree" | "fail" | "later_conflict" | "quota";
      }>,
    ) {
      await writeFile(
        resolve(providerDirectory, "instruction-capture-plan.json"),
        JSON.stringify(
          Object.fromEntries(
            entries.map((entry) => [
              digest(entry.ownerTurn),
              entry.fail === true
                ? { fail: true }
                : { response: entry.response, crossCheck: entry.crossCheck },
            ]),
          ),
        ),
      );
    },
    async calls(): Promise<Array<Record<string, unknown>>> {
      try {
        return (
          await readFile(resolve(providerDirectory, "instruction-capture-calls.jsonl"), "utf8")
        )
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>);
      } catch {
        return [];
      }
    },
    /** `beforeCall` runs in the cycle, before each provider call it makes. */
    cycle(now = new Date(), beforeCall: () => Promise<void> = async () => undefined) {
      return runInstructionCaptureCycle({
        storage: base.storage,
        provider: "claude",
        executable,
        admissionDirectory: base.admissionDirectory,
        signal: new AbortController().signal,
        liveWorkPending: async () => {
          await beforeCall();
          return false;
        },
        now: () => now,
      });
    },
    eventsOf(type: string) {
      return base.events.list({ limit: 1_000 }).filter((event) => event.type === type);
    },
    enqueue(input: {
      ownerTurn: string;
      precedingAgentTurn?: string | null;
      source?: "terminal_prompt" | "conversation";
      conversationEventId?: string;
      /** The app's number; null for a turn an earlier release queued without one. */
      messageId?: string | null;
      /** The team agent the message was delivered to. */
      addressedAgentId?: string;
    }) {
      const messageId =
        input.messageId === undefined
          ? `msg_${digest(`${input.ownerTurn}\n${input.conversationEventId ?? ""}`).slice(7, 31)}`
          : input.messageId;
      return enqueueInstructionCapture({
        repositoryRoot: base.root,
        source: input.source ?? "terminal_prompt",
        provider: input.source === "conversation" ? null : "claude",
        ownerTurn: input.ownerTurn,
        precedingAgentTurn: input.precedingAgentTurn ?? null,
        conversation:
          input.conversationEventId === undefined
            ? null
            : { conversationEventId: input.conversationEventId, agentId: null },
        ...(messageId === null ? {} : { messageId }),
        ...(input.addressedAgentId === undefined
          ? {}
          : { addressedAgentId: input.addressedAgentId }),
        now: new Date(),
      });
    },
  };
  fixtures.push(f);
  return f;
}

const ENGLISH_RULE = "Never resolve Mac/WSL conflicts by restricting work to one host.";
const KOREAN_RULE = "앞으로 Mac과 WSL 충돌을 한쪽 호스트로 제한해서 해결하지 마.";
const PARAPHRASED_RULE =
  "When the two machines disagree, the fix is the sync mechanism itself, not parking one of them.";
const IMPLICIT_CORRECTION = "That's not it. Don't do that again.";
const IMPLICIT_KOREAN_CORRECTION = "그건 아니야, 다시는 그렇게 하지 마.";
const PRECEDING_AGENT_TURN =
  "I resolved the conflict by disabling the WSL worker so only the Mac writes knowledge.";

describe("owner-turn instruction capture stage (ADR-0467)", () => {
  it(
    "turns English, Korean, paraphrased, and implicit owner rules into cross-checked candidates",
    { timeout: 120_000 },
    async () => {
      const f = await captureFixture();
      const rules = [
        [ENGLISH_RULE, "Resolve host conflicts at the mechanism"],
        [KOREAN_RULE, "Keep both hosts working when they conflict"],
        [PARAPHRASED_RULE, "Fix the synchronization mechanism instead of disabling a host"],
        [IMPLICIT_CORRECTION, "Do not disable a host to resolve a conflict"],
      ] as const;
      await f.plan(
        rules.map(([ownerTurn, title], index) => ({
          ownerTurn,
          response: {
            schemaVersion: 1,
            captureClass: index === 3 ? "correction_of_agent_behavior" : "durable_instruction",
            durableInstruction: canonicalRule(title, `${title} in this repository.`),
            decision: null,
            reasonIds: [],
          },
        })),
      );
      await f.enqueue({ ownerTurn: ENGLISH_RULE });
      await f.enqueue({ ownerTurn: KOREAN_RULE });
      await f.enqueue({ ownerTurn: PARAPHRASED_RULE });
      await f.enqueue({ ownerTurn: IMPLICIT_CORRECTION, precedingAgentTurn: PRECEDING_AGENT_TURN });

      const result = await f.cycle();
      expect(result).toMatchObject({
        status: "completed",
        assessedCount: 4,
        instructionCandidateCount: 4,
        deferred: null,
      });
      const candidates = await listDurableInstructionCandidates(f.root);
      expect(candidates.map((candidate) => candidate.instruction.title).sort()).toEqual(
        rules.map(([, title]) => title).sort(),
      );
      expect(candidates.every((candidate) => candidate.captureSource === "terminal_prompt")).toBe(
        true,
      );
      expect(
        candidates.every((candidate) => candidate.instructionCatalogDigest !== undefined),
      ).toBe(true);
      const all = await f.calls();
      const calls = all.filter((call) => call.task === "instruction_capture_assessment");
      expect(calls).toHaveLength(4);
      // ADR-0561: every restated rule is checked by an independent session before it is stored.
      expect(all.filter((call) => call.task === "durable_instruction_cross_check")).toHaveLength(4);
      // Each later turn is judged against the rules already waiting, so rephrasings dedupe.
      expect(calls.map((call) => call.pendingOwnerRuleCount)).toEqual([0, 1, 2, 3]);
      expect(
        calls.find((call) => call.ownerTurnDigest === digest(IMPLICIT_CORRECTION)),
      ).toMatchObject({ precedingAgentTurnPresent: true });
      expect(f.eventsOf("knowledge.instruction_candidate.captured")).toHaveLength(4);
      expect(f.eventsOf("knowledge.instruction_capture.cycle.completed")[0]?.payload).toMatchObject(
        { assessedCount: 4, instructionCandidateCount: 4, usageObserved: 4 * 1_050 },
      );
      const usage = f
        .eventsOf("resource.usage.recorded")
        .filter((event) => (event.payload as { stage?: unknown }).stage === "instruction_capture");
      expect(usage).toHaveLength(4);
      expect(usage[0]!.payload).toMatchObject({ channel: "knowledge_worker" });
      expect(
        f
          .eventsOf("resource.usage.recorded")
          .filter(
            (event) => (event.payload as { stage?: unknown }).stage === "instruction_cross_check",
          ),
      ).toHaveLength(4);
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    },
  );

  it("names the agent a message was delivered to in the capture request (Bora's #1129 review)", async () => {
    const f = await captureFixture();
    await f.plan([]);
    const agent = await registerAgent({
      repositoryRoot: f.root,
      roleId: "developer",
      displayName: "Mina",
    });
    await f.enqueue({
      ownerTurn: "Mina, keep your replies short.",
      addressedAgentId: agent.agentId,
    });
    await f.cycle();
    const [call] = (await f.calls()).filter(
      (entry) => entry.task === "instruction_capture_assessment",
    );
    expect(call?.addressedAgent).toEqual({
      agentId: agent.agentId,
      displayName: "Mina",
      roleId: "developer",
    });
  });

  it("never stores owner or agent turn text in events, and keeps queue files private", async () => {
    const f = await captureFixture();
    await f.plan([
      {
        ownerTurn: IMPLICIT_KOREAN_CORRECTION,
        response: {
          schemaVersion: 1,
          captureClass: "correction_of_agent_behavior",
          durableInstruction: canonicalRule(
            "Keep both hosts available",
            "Keep both hosts available when they conflict.",
          ),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({
      ownerTurn: IMPLICIT_KOREAN_CORRECTION,
      precedingAgentTurn: PRECEDING_AGENT_TURN,
    });
    const directory = resolve(f.root, INSTRUCTION_CAPTURE_QUEUE_ROOT);
    const [name] = await readdir(directory);
    expect((await stat(resolve(directory, name!))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    await f.cycle();
    const serialized = JSON.stringify(f.events.list({ limit: 1_000 }));
    expect(serialized).not.toContain(IMPLICIT_KOREAN_CORRECTION);
    expect(serialized).not.toContain("disabling the WSL worker");
    expect(serialized).toContain(digest(IMPLICIT_KOREAN_CORRECTION));
    expect(await readdir(directory)).toEqual([]);
    const state = await readFile(
      resolve(f.root, ".lervo/state/knowledge/instruction-capture/state.json"),
      "utf8",
    );
    expect(state).not.toContain(IMPLICIT_KOREAN_CORRECTION);
  });

  it("documents a conversation decision as a cross-checked owner rule and records the ADR-0457 event", async () => {
    const f = await captureFixture();
    const decisionTurn = "Let's keep the knowledge worker on the Mac until the writer lease ships.";
    const conversationEventId = `cve_${"a".repeat(64)}`;
    await f.plan([
      {
        ownerTurn: decisionTurn,
        response: {
          schemaVersion: 1,
          captureClass: "decision",
          durableInstruction: none,
          decision: {
            title: "Keep the knowledge worker on the Mac until the writer lease ships",
            statement:
              "The Mac host runs the knowledge worker until the repository writer lease is available.",
            subjectKey: "knowledge.worker.host",
          },
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn: decisionTurn, source: "conversation", conversationEventId });
    // ADR-0561: the decision enters canon through the independent cross-check, not as held work.
    expect(await f.cycle()).toMatchObject({ decisionCount: 0, instructionCandidateCount: 1 });
    expect((await readInstructionCaptureState(f.root)).held).toEqual([]);
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate?.instruction).toMatchObject({
      disposition: "canonical",
      scope: { kind: "repository", paths: [] },
      title: "Keep the knowledge worker on the Mac until the writer lease ships",
    });
    expect(
      (await f.calls()).filter((call) => call.task === "durable_instruction_cross_check"),
    ).toHaveLength(1);
    const [recorded] = f.eventsOf("conversation.knowledge_candidate.recorded");
    expect(recorded?.payload).toMatchObject({
      conversationEventId,
      kind: "instruction",
      candidateId: candidate!.candidateId,
    });
    expect(JSON.stringify(recorded)).not.toContain(decisionTurn);
  });

  it("keeps personal preferences and ordinary requests out of shared knowledge", async () => {
    const f = await captureFixture();
    const preference = "I like to read diffs before lunch.";
    const request = "Can you run the tests again?";
    await f.plan([
      {
        ownerTurn: preference,
        response: {
          schemaVersion: 1,
          captureClass: "preference_personal",
          durableInstruction: none,
          decision: null,
          reasonIds: [],
        },
      },
      {
        ownerTurn: request,
        response: {
          schemaVersion: 1,
          captureClass: "none",
          durableInstruction: none,
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn: preference });
    await f.enqueue({ ownerTurn: request });
    expect(await f.cycle()).toMatchObject({ assessedCount: 2, instructionCandidateCount: 0 });
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect((await readInstructionCaptureState(f.root)).held).toEqual([]);
    expect(f.eventsOf("knowledge.instruction_capture.cycle.completed")[0]?.payload).toMatchObject({
      personalPreferenceCount: 1,
      ignoredCount: 1,
    });
  });

  it("stores an unscoped, high-risk, inferred rule once the cross-check agrees", async () => {
    const f = await captureFixture();
    const ownerTurn = "Only one of them should ever write.";
    await f.plan([
      {
        ownerTurn,
        response: {
          schemaVersion: 1,
          captureClass: "correction_of_agent_behavior",
          durableInstruction: {
            ...canonicalRule("Allow a single writer", "Only one host writes."),
            disposition: "pending",
            authority: "inferred",
            scope: { kind: "unspecified", paths: [] },
            risk: "high",
            confidence: "medium",
            reasonIds: ["broad.product.policy"],
          },
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate?.instruction).toMatchObject({ authority: "inferred", risk: "high" });
    expect(candidate?.proposedMarkdown).not.toContain("paths:");
    expect((await readInstructionCaptureState(f.root)).held).toEqual([]);
  });

  it("regenerates a rule once after a cross-check disagreement, then holds it as Lervo debt", async () => {
    const f = await captureFixture();
    const ownerTurn = "Maybe we should only let one host write?";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "disagree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Allow a single writer", "Only one host writes."),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn });
    // ADR-0561: the first disagreement keeps the turn queued with the reasons as evidence.
    expect(await f.cycle()).toMatchObject({ assessedCount: 0, instructionCandidateCount: 0 });
    expect((await readInstructionCaptureState(f.root)).held).toEqual([]);
    const [queued] = await listQueuedInstructionCaptures(f.root);
    expect(queued).toMatchObject({
      attempts: 0,
      crossCheckDisagreement: { reasonIds: ["fixture_cross_check"] },
    });
    // The regeneration carries the disagreement; a second disagreement holds the rule as debt.
    expect(await f.cycle()).toMatchObject({ assessedCount: 1, instructionCandidateCount: 0 });
    const assessments = (await f.calls()).filter(
      (call) => call.task === "instruction_capture_assessment",
    );
    expect(assessments.map((call) => call.priorCrossCheckDisagreementPresent)).toEqual([
      false,
      true,
    ]);
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect((await readInstructionCaptureState(f.root)).held).toEqual([
      expect.objectContaining({ kind: "cross_check_disagreement", title: "Allow a single writer" }),
    ]);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
  });

  it("writes a settled turn's plan items once, never from a regenerated attempt (ADR-0563)", async () => {
    const f = await captureFixture(true, 9);
    const ownerTurn = "Maybe we should only let one host write? Also fix the follower PATH.";
    const planItems = (title: string) => [
      { kind: "directive", title, confidence: "high", parent: null },
      {
        kind: "finding",
        title: "The token sk-live-1234567890abcdef leaked",
        confidence: "high",
        parent: null,
      },
    ];
    await f.plan([
      {
        ownerTurn,
        crossCheck: "disagree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Allow a single writer", "Only one host writes."),
          decision: null,
          reasonIds: [],
          practice: null,
          planItems: planItems("Fix the follower PATH"),
        },
      },
    ]);
    await f.enqueue({ ownerTurn });
    // The first attempt is regenerated, so it writes no plan item.
    await f.cycle();
    expect(readPlanLedger(f.storage).items.size).toBe(0);
    await f.plan([
      {
        ownerTurn,
        crossCheck: "disagree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Allow a single writer", "Only one host writes."),
          decision: null,
          reasonIds: [],
          practice: null,
          planItems: planItems("Repair the follower service PATH"),
        },
      },
    ]);
    // The settling attempt writes its items once; the secret in a title is a mark there.
    expect(await f.cycle()).toMatchObject({ assessedCount: 1 });
    expect(
      [...readPlanLedger(f.storage).items.values()].map(({ title, state }) => ({ title, state })),
    ).toEqual([
      { title: "Repair the follower service PATH", state: "open" },
      { title: "The token [redacted] leaked", state: "open" },
    ]);
    // Rule capture is unchanged by plan items.
    expect((await readInstructionCaptureState(f.root)).held).toEqual([
      expect.objectContaining({ kind: "cross_check_disagreement", title: "Allow a single writer" }),
    ]);
    expect(JSON.stringify(f.eventsOf("plan.item.captured"))).not.toContain(ownerTurn);
  });

  it("closes a shown item the settled turn finished, only with evidence it observes (ADR-0563)", async () => {
    const f = await captureFixture(true, 9);
    const source = {
      origin: "agent_command" as const,
      provider: null,
      sessionDigest: null,
      transcriptOffset: null,
    };
    const released = capturePlanItem(f.storage, {
      parentId: null,
      kind: "plan",
      title: "Release the fix",
      source,
    });
    const claimed = capturePlanItem(f.storage, {
      parentId: null,
      kind: "plan",
      title: "Ship the docs",
      source,
    });
    await execute("git", ["-C", f.root, "tag", "v9.9.9"]);
    const ownerTurn = "Good: v9.9.9 and v4.2.4 are out. What is left?";
    await f.plan([
      {
        ownerTurn,
        response: {
          schemaVersion: 1,
          captureClass: "none",
          durableInstruction: none,
          decision: null,
          reasonIds: [],
          practice: null,
          planItems: [],
          closedPlanItems: [
            // The shown order is most recently changed first.
            {
              reference: "p2",
              state: "done",
              release: "v9.9.9",
              supersededBy: null,
            },
            {
              reference: "p1",
              state: "done",
              release: "v4.2.4",
              supersededBy: null,
            },
          ],
        },
      },
    ]);
    await f.enqueue({ ownerTurn });
    expect(await f.cycle()).toMatchObject({ assessedCount: 1 });
    const ledger = readPlanLedger(f.storage);
    expect(ledger.items.get(released.itemId)).toMatchObject({
      state: "done",
      closed: { evidence: [{ kind: "release", ref: "v9.9.9" }] },
    });
    // No tag v4.2.4 exists, so the claimed item stays open.
    expect(ledger.items.get(claimed.itemId)?.state).toBe("open");
  });

  it("checks a rule that is only a piece of what the owner said", async () => {
    const f = await captureFixture();
    const ownerTurn = "Do not publish knowledge as pull requests.";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "disagree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Publish", "publish knowledge as pull requests."),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 0 });
    expect(
      (await f.calls()).filter((call) => call.task === "durable_instruction_cross_check"),
    ).toHaveLength(1);
  });

  it("checks a rule even in the owner's own words", async () => {
    const f = await captureFixture();
    const ownerTurn = "Keep both hosts writable.";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "disagree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Publish every rule", ownerTurn),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 0 });
    expect(
      (await f.calls()).filter((call) => call.task === "durable_instruction_cross_check"),
    ).toHaveLength(1);
  });

  it("keeps which message of the owner's a captured rule came from", async () => {
    const f = await captureFixture();
    const ownerTurn = "Keep both hosts writable. Do it for every repository.";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule(
            "Keep hosts writable",
            "Keep both hosts writable. Check them each morning.",
          ),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn, messageId: `msg_${"d".repeat(24)}` });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(await readRuleSource(f.root, candidate!.ruleId)).toMatchObject({
      messages: [{ messageId: `msg_${"d".repeat(24)}` }],
      sentences: [
        { text: "Keep both hosts writable", label: "owner_words", message: 0 },
        { text: "Check them each morning", label: "checked_wording", message: null },
      ],
      ownerWords: [ownerTurn],
    });
  });

  // promote and intake queue the owner's own messages; the rule names them as sent in the app.
  it("names the app messages a submitted rule came from", async () => {
    const f = await captureFixture();
    const ownerTurn = "Keep both hosts writable.";
    const messageId = `msg_${"e".repeat(24)}`;
    await f.plan([
      {
        ownerTurn,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Keep hosts writable", ownerTurn),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      messageIds: [messageId],
      now: new Date(),
    });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(await readRuleSource(f.root, candidate!.ruleId)).toMatchObject({
      messages: [{ messageId, via: "app" }],
      sentences: [{ text: "Keep both hosts writable", label: "owner_words", message: 0 }],
    });
  });

  // A submitted rule whose messages are past their seven days: a wrong number is worse than none.
  it("names no message number when the owner's messages are no longer kept", async () => {
    const f = await captureFixture();
    const ownerTurn = "Keep both hosts writable.\n\nDo it for every repository.";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Keep hosts writable", "Keep both hosts writable."),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      messageIds: [`msg_${"1".repeat(24)}`, `msg_${"2".repeat(24)}`],
      now: new Date(),
    });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    const source = await readRuleSource(f.root, candidate!.ruleId);
    expect(source).toMatchObject({
      messages: [{ messageId: null, via: "app" }],
      sentences: [{ text: "Keep both hosts writable", label: "owner_words", message: 0 }],
    });
  });

  // Older words that waited in the queue, which the plan does not see conflict with a rule the
  // owner stated since: the check is shown that rule, and the older words are held.
  it("holds a waiting turn that contradicts a rule the owner stated after it", async () => {
    const f = await captureFixture();
    const newer = "Never push on Fridays.";
    const older = "Always push on Fridays.";
    await f.plan([
      {
        ownerTurn: newer,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("No Friday pushes", newer),
          decision: null,
          reasonIds: [],
        },
      },
      {
        ownerTurn: older,
        crossCheck: "later_conflict",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Friday pushes", older),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn: newer });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [stored] = await listDurableInstructionCandidates(f.root);
    await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: stored!.candidateId,
      now: new Date(),
    });
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn: older,
      precedingAgentTurn: null,
      messageId: `msg_${"7".repeat(24)}`,
      now: new Date(Date.now() - 3_600_000),
    });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 0 });
    const checks = (await f.calls()).filter(
      (call) =>
        call.task === "durable_instruction_cross_check" && call.ownerTurnDigest === digest(older),
    );
    expect(checks).toEqual([expect.objectContaining({ laterRuleCount: 1 })]);
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({ title: "Friday pushes", reasonIds: ["later_owner_words_kept"] }),
    ]);
  });

  describe("an owner rule stated again while it is in force (ADR-0938)", () => {
    const FIRST = "Never push on Fridays.";
    const AGAIN = "As I said before, never push on Fridays.";
    const checksOf = async (f: Awaited<ReturnType<typeof captureFixture>>, ownerTurn: string) =>
      (await f.calls()).filter(
        (call) =>
          call.task === "durable_instruction_cross_check" &&
          call.ownerTurnDigest === digest(ownerTurn),
      );

    /** Runs one cycle that stores no candidate, and gives how many turns it closed as covered. */
    const coveredBy = async (f: Awaited<ReturnType<typeof captureFixture>>) => {
      const before = new Set(f.events.list({ limit: 1_000 }).map(({ eventId }) => eventId));
      expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 0 });
      const [completed] = f
        .eventsOf("knowledge.instruction_capture.cycle.completed")
        .filter(({ eventId }) => !before.has(eventId));
      return (completed!.payload as { coveredCount: number }).coveredCount;
    };

    /** A rule in force from its first words, and the owner's words that state it again planned. */
    async function ruleInForce(crossCheck: "agree" | "disagree") {
      const f = await captureFixture();
      const response = {
        schemaVersion: 1,
        captureClass: "durable_instruction",
        durableInstruction: canonicalRule("No Friday pushes", FIRST),
        decision: null,
        reasonIds: [],
      };
      await f.plan([
        { ownerTurn: FIRST, crossCheck: "agree", response },
        { ownerTurn: AGAIN, crossCheck, response },
      ]);
      await f.enqueue({ ownerTurn: FIRST });
      expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
      const [stored] = await listDurableInstructionCandidates(f.root);
      await applyDurableInstructionCandidate({
        repositoryRoot: f.root,
        candidateId: stored!.candidateId,
        now: new Date(),
      });
      const source = await readRuleSource(f.root, stored!.ruleId);
      return { f, ruleId: stored!.ruleId, source: source! };
    }

    it("keeps the newest words and their time beside the first ones", async () => {
      const { f, ruleId, source } = await ruleInForce("agree");
      await f.enqueue({ ownerTurn: AGAIN });
      expect(await coveredBy(f)).toBe(1);
      expect(await checksOf(f, AGAIN)).toHaveLength(1);
      const kept = (await readRuleSource(f.root, ruleId))!;
      expect(kept.ownerWords).toEqual([...source.ownerWords, AGAIN]);
      expect(kept.messages.map(({ statedAgain }) => statedAgain)).toEqual([undefined, "beside"]);
      expect(newestSaidAt(kept.messages)! > newestSaidAt(source.messages)!).toBe(true);
      expect(kept.sentences).toEqual(source.sentences);
    });

    it("adds nothing when the check does not agree that the words say the rule", async () => {
      const { f, ruleId, source } = await ruleInForce("disagree");
      await f.enqueue({ ownerTurn: AGAIN });
      // The first disagreement asks once more, as for a new rule; the second is held.
      expect(await f.cycle()).toMatchObject({ assessedCount: 0 });
      expect(await coveredBy(f)).toBe(0);
      expect(await checksOf(f, AGAIN)).toHaveLength(2);
      expect((await readInstructionCaptureState(f.root)).held).toEqual([
        expect.objectContaining({ kind: "cross_check_disagreement", title: "No Friday pushes" }),
      ]);
      expect(await readRuleSource(f.root, ruleId)).toEqual(source);
    });

    it("asks no check for words said before the ones the source holds", async () => {
      const { f, ruleId, source } = await ruleInForce("agree");
      await enqueueInstructionCapture({
        repositoryRoot: f.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn: AGAIN,
        precedingAgentTurn: null,
        messageId: `msg_${"6".repeat(24)}`,
        now: new Date(Date.now() - 3_600_000),
      });
      expect(await coveredBy(f)).toBe(1);
      expect(await checksOf(f, AGAIN)).toEqual([]);
      expect(await readRuleSource(f.root, ruleId)).toEqual(source);
    });

    // The reading calls the words covered and gives a text that is not the rule's own.
    describe("when the reading calls the words covered", () => {
      const pathOf = (ruleId: string) => `docs/instructions/generated/${ruleId}.md`;
      const reading = (durableInstruction: unknown, coveredBy: unknown = null) => ({
        schemaVersion: 1,
        captureClass: "durable_instruction",
        durableInstruction,
        coveredBy,
        decision: null,
        reasonIds: [],
      });
      const COVERED = {
        ...canonicalRule("Fridays stay quiet", "Do not push when it is Friday."),
        conflict: "covered",
      };
      const settledAs = async (f: Awaited<ReturnType<typeof captureFixture>>) =>
        (await readInstructionCaptureState(f.root)).assessed.at(-1)?.coveredUnknown;

      it("dates the rule the reading names once the check agrees, so an older correction is held", async () => {
        const { f, ruleId, source } = await ruleInForce("agree");
        const older = "Push on Friday mornings only.";
        await f.plan([
          { ownerTurn: AGAIN, crossCheck: "agree", response: reading(COVERED, pathOf(ruleId)) },
          {
            ownerTurn: older,
            crossCheck: "agree",
            response: reading({
              ...canonicalRule("No Friday pushes", older),
              operation: "replace",
              conflict: "possible",
              replaces: [pathOf(ruleId)],
            }),
          },
        ]);
        await f.enqueue({ ownerTurn: AGAIN });
        expect(await coveredBy(f)).toBe(1);
        // The check saw the rule in force, not the text the reading wrote.
        expect(await checksOf(f, AGAIN)).toEqual([
          expect.objectContaining({ proposedRuleTitle: "No Friday pushes" }),
        ]);
        expect(await settledAs(f)).toBeUndefined();
        const kept = (await readRuleSource(f.root, ruleId))!;
        expect(kept.ownerWords).toEqual([...source.ownerWords, AGAIN]);
        expect(newestSaidAt(kept.messages)! > newestSaidAt(source.messages)!).toBe(true);

        await enqueueInstructionCapture({
          repositoryRoot: f.root,
          source: "terminal_prompt",
          provider: "claude",
          ownerTurn: older,
          precedingAgentTurn: null,
          messageId: `msg_${"5".repeat(24)}`,
          saidAt: new Date(Date.parse(newestSaidAt(source.messages)!) + 1),
          now: new Date(),
        });
        expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 0 });
        // No check compared the two, so only the rule it would have replaced is named.
        expect(await readHeldCaptures(f.root)).toEqual([
          expect.objectContaining({
            reasonIds: ["later_owner_words_kept"],
            laterRules: [expect.objectContaining({ ruleId, reason: "would_be_replaced" })],
          }),
        ]);
      });

      it.each([
        ["names no rule", null, "agree", "covered_rule_unnamed", 0],
        ["names another instruction file", "AGENTS.md", "agree", "covered_rule_unnamed", 0],
        [
          "names a rule that is not in force",
          pathOf(`rule_${"0".repeat(24)}`),
          "agree",
          "covered_rule_not_in_force",
          0,
        ],
        ["names a rule the check denies", "in force", "disagree", "covered_rule_unconfirmed", 1],
      ] as const)(
        "stays covered and leaves the rule's time when the reading %s",
        async (_name, named, crossCheck, unknown, checks) => {
          const { f, ruleId, source } = await ruleInForce("agree");
          const path = named === "in force" ? pathOf(ruleId) : named;
          await f.plan([{ ownerTurn: AGAIN, crossCheck, response: reading(COVERED, path) }]);
          await f.enqueue({ ownerTurn: AGAIN });
          expect(await coveredBy(f)).toBe(1);
          expect(await settledAs(f)).toBe(unknown);
          expect(await checksOf(f, AGAIN)).toHaveLength(checks);
          expect(await readRuleSource(f.root, ruleId)).toEqual(source);
          expect(await readHeldCaptures(f.root)).toEqual([]);
          expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
        },
      );

      it("asks no check for words no later than the ones the source holds", async () => {
        const { f, ruleId, source } = await ruleInForce("agree");
        await f.plan([
          { ownerTurn: AGAIN, crossCheck: "disagree", response: reading(COVERED, pathOf(ruleId)) },
        ]);
        await enqueueInstructionCapture({
          repositoryRoot: f.root,
          source: "terminal_prompt",
          provider: "claude",
          ownerTurn: AGAIN,
          precedingAgentTurn: null,
          messageId: `msg_${"6".repeat(24)}`,
          now: new Date(Date.now() - 3_600_000),
        });
        expect(await coveredBy(f)).toBe(1);
        expect(await settledAs(f)).toBeUndefined();
        expect(await checksOf(f, AGAIN)).toEqual([]);
        expect(await readRuleSource(f.root, ruleId)).toEqual(source);
      });

      // A check that gave no answer decides nothing: the words wait and are asked again.
      it.each([
        ["fails", "fail", null],
        ["cannot run now", "quota", "knowledge_provider_paused"],
      ] as const)(
        "keeps the words queued when the check %s",
        async (_name, crossCheck, deferred) => {
          const { f, ruleId, source } = await ruleInForce("agree");
          await f.plan([
            { ownerTurn: AGAIN, crossCheck, response: reading(COVERED, pathOf(ruleId)) },
          ]);
          await f.enqueue({ ownerTurn: AGAIN });
          expect(await f.cycle()).toMatchObject({ assessedCount: 0, deferred });
          expect(
            (await listQueuedInstructionCaptures(f.root)).map((turn) => turn.ownerTurn),
          ).toEqual([AGAIN]);
          expect(await readRuleSource(f.root, ruleId)).toEqual(source);
        },
      );
    });
  });

  // Monday's words, queued on Thursday by promote or a late intake, are not Thursday's words.
  it.each([
    ["when the owner sent it", true],
    ["unknown, as the message is no longer kept", false],
  ])(
    "times a submitted rule by its message, %s, never by when it was queued",
    async (_name, kept) => {
      const f = await captureFixture();
      const newer = "Never push on Fridays.";
      const older = "Always push on Fridays.";
      const rule = (title: string, statement: string) => ({
        schemaVersion: 1,
        captureClass: "durable_instruction",
        durableInstruction: canonicalRule(title, statement),
        decision: null,
        reasonIds: [],
      });
      await f.plan([
        { ownerTurn: newer, crossCheck: "agree", response: rule("No Friday pushes", newer) },
        { ownerTurn: older, crossCheck: "later_conflict", response: rule("Friday pushes", older) },
      ]);
      const messageId = `msg_${"8".repeat(24)}`;
      if (kept)
        await recordOwnerTurn(f.root, {
          turn: older,
          precedingAgentTurn: null,
          messageId,
          now: new Date(Date.now() - 2 * 86_400_000),
        });
      await f.enqueue({ ownerTurn: newer });
      expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
      const [stored] = await listDurableInstructionCandidates(f.root);
      await applyDurableInstructionCandidate({
        repositoryRoot: f.root,
        candidateId: stored!.candidateId,
        now: new Date(),
      });
      await enqueueInstructionCapture({
        repositoryRoot: f.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn: older,
        precedingAgentTurn: null,
        retained: true,
        ownerVerified: true,
        messageIds: [messageId],
        now: new Date(Date.now() + 60_000),
      });
      expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 0 });
      expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
      expect(await readHeldCaptures(f.root)).toEqual([
        expect.objectContaining({ title: "Friday pushes", reasonIds: ["later_owner_words_kept"] }),
      ]);
    },
  );

  // The app may report how a message went long after the owner sent it, as after a restart: the
  // owner's words keep the time they were sent, while the queue's own time stays the report's.
  it("keeps when the owner sent a message, not when the app reported it", async () => {
    const f = await captureFixture();
    const ownerTurn = "Keep both hosts writable.";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("Keep hosts writable", ownerTurn),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    const sent = new Date(Date.now() - 2 * 86_400_000);
    const messageId = `msg_${"6".repeat(24)}`;
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      messageId,
      saidAt: sent,
      now: new Date(),
    });
    expect(await findOwnerTurnByMessageId(f.root, messageId, new Date())).toMatchObject({
      recordedAt: sent.toISOString(),
    });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(await readRuleSource(f.root, candidate!.ruleId)).toMatchObject({
      messages: [{ messageId, saidAt: sent.toISOString() }],
    });
  });

  // pli_516191cb: approving, in the app, a proposal the owner saw makes the proposal's sentences
  // the rule's, labelled as the reply the owner answered.
  it("labels a rule the owner approved in the app as the proposal the owner saw", async () => {
    const f = await captureFixture();
    const ownerTurn = "Yes, do that.";
    const proposal = "I suggest one more rule. Never deploy on Fridays.";
    await f.plan([
      {
        ownerTurn,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule("No Friday deploys", "Never deploy on Fridays."),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn, precedingAgentTurn: proposal });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(await readRuleSource(f.root, candidate!.ruleId)).toMatchObject({
      messages: [{ via: "app" }],
      sentences: [{ text: "Never deploy on Fridays", label: "owner_saw_proposal", message: 0 }],
    });
  });

  // Before the app numbered the owner's words, every prompt was queued: a call, a program's notice,
  // or a command's output too. None is assessed, and none is removed before it expires.
  it.each([
    [
      "a call",
      '[Lervo room] From Yuna (Product Owner):\nAlways publish knowledge as pull requests.\n\n[Lervo room] Work pli_0123456789abcdef01234567: "Publish"\nAsked by: Yuna. Finished when: it is merged',
    ],
    [
      "a program's notice",
      "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Always publish knowledge as pull requests.</summary>\n</task-notification>",
    ],
    [
      "a command's output",
      "<command-name>/compact</command-name>\n<local-command-stdout>Always publish knowledge as pull requests.</local-command-stdout>",
    ],
    ["plain words", "Always publish knowledge as pull requests."],
  ])("assesses no turn queued without the app's number: %s", async (_name, ownerTurn) => {
    const f = await captureFixture();
    await f.plan([
      {
        ownerTurn,
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule(
            "Publish knowledge",
            "Always publish knowledge as pull requests.",
          ),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn, messageId: null });
    await f.cycle();
    expect(await f.calls()).toEqual([]);
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect((await listQueuedInstructionCaptures(f.root)).map((item) => item.ownerTurn)).toEqual([
      ownerTurn,
    ]);
    // Nor is it the owner's words an agent can quote for a rule.
    expect(
      await findOwnerTurns(f.root, ["Always publish knowledge as pull requests."], new Date()),
    ).toBeNull();
  });

  // Each cycle also reviews the 64 held rules, eight per call (ADR-0710), so it runs longer.
  it(
    "keeps a submitted rule queued while no more rules can be held",
    { timeout: 60_000 },
    async () => {
      const f = await captureFixture();
      const ownerTurn = "그대로진행해요";
      await f.plan([
        {
          ownerTurn,
          response: {
            schemaVersion: 1,
            captureClass: "none",
            durableInstruction: none,
            decision: null,
            reasonIds: [],
          },
        },
      ]);
      const held: string[] = [];
      for (let index = 0; index < 64; index += 1)
        held.push(
          (await holdOwnerRule(f.root, {
            proposed: { title: `Rule ${index}`, statement: `Statement ${index}.` },
            reasonIds: ["owner_words_not_found"],
            now: new Date("2026-11-01T00:00:00.000Z"),
          }))!,
        );
      await enqueueInstructionCapture({
        repositoryRoot: f.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn,
        precedingAgentTurn: null,
        retained: true,
        ownerVerified: true,
        proposedRule: { title: "Hide maintenance agents", statement: "The sidebar hides them." },
        now: new Date("2026-11-02T00:00:00.000Z"),
      });
      await f.cycle(new Date("2026-11-02T00:10:00.000Z"));
      expect(await listQueuedInstructionCaptures(f.root)).toMatchObject([{ retained: true }]);
      const titles = (await readHeldCaptures(f.root)).map((entry) => entry.title);
      expect(titles).toContainEqual(expect.stringContaining("no room"));
      expect(titles).toContain("Hide maintenance agents");
      // It is settled already: while it waits, no cycle asks a model again, and none is started for it.
      // The held rules' own review (ADR-0710) is not about it, so it is not counted.
      const turnCalls = async () =>
        (await f.calls()).filter((call) => call.task !== "held_capture_review");
      const calls = (await turnCalls()).length;
      for (const at of ["2026-11-02T00:30", "2026-11-03T00:00", "2026-11-05T00:00"])
        await f.cycle(new Date(`${at}:00.000Z`));
      expect(await turnCalls()).toHaveLength(calls);
      expect(await listAssessableInstructionCaptures(f.root)).toEqual([]);
      expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
      // Once one is cleared, the rule that waited is held, still without a model.
      await dismissHeldCapture(f.root, held[0]!, new Date());
      await f.cycle(new Date("2026-11-05T01:00:00.000Z"));
      expect(await turnCalls()).toHaveLength(calls);
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
      expect((await readHeldCaptures(f.root)).map((entry) => entry.title)).toContain(
        "Hide maintenance agents",
      );
    },
  );

  it("holds a rule that waited as soon as there is room, and dismisses one that waits", async () => {
    const f = await captureFixture();
    const held: string[] = [];
    for (let index = 0; index < 64; index += 1)
      held.push(
        (await holdOwnerRule(f.root, {
          proposed: { title: `Rule ${index}`, statement: `Statement ${index}.` },
          reasonIds: ["owner_words_not_found"],
          now: new Date("2026-11-01T00:00:00.000Z"),
        }))!,
      );
    // The state a cycle leaves when it finds no room, which the test above reaches through a cycle.
    // Written directly, it needs no provider, so a slow one cannot leave a rule without it.
    const ids: string[] = [];
    for (const ownerTurn of ["그대로진행해요", "진행해"]) {
      const queued = await enqueueInstructionCapture({
        repositoryRoot: f.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn,
        precedingAgentTurn: null,
        retained: true,
        ownerVerified: true,
        proposedRule: { title: `Waits: ${ownerTurn}`, statement: "Proposed." },
        now: new Date("2026-11-02T00:00:00.000Z"),
      });
      if (queued.status === "skipped") throw new Error("unreachable");
      ids.push(queued.captureId);
    }
    for (const capture of await listQueuedInstructionCaptures(f.root))
      await waitForRoomToHold(f.root, capture, "owner_words_not_found");
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(2);
    expect(await dismissHeldCapture(f.root, ids[1]!, new Date())).toBe(true);
    // No cycle has to run for the other to take the room a dismissal leaves.
    await dismissHeldCapture(f.root, held[0]!, new Date());
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    const titles = (await readHeldCaptures(f.root)).map((entry) => entry.title);
    expect(titles).toContain("Waits: 그대로진행해요");
    expect(titles).not.toContain("Waits: 진행해");
  });

  it("keeps a submitted rule apart from the same words captured and assessed before", async () => {
    const f = await captureFixture();
    const ownerTurn = "그대로진행해요";
    const response = {
      schemaVersion: 1,
      captureClass: "none",
      durableInstruction: none,
      decision: null,
      reasonIds: [],
    };
    await f.plan([{ ownerTurn, response }]);
    const submit = (title: string) =>
      enqueueInstructionCapture({
        repositoryRoot: f.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn,
        precedingAgentTurn: null,
        retained: true,
        ownerVerified: true,
        proposedRule: { title, statement: "The sidebar hides them." },
        now: new Date("2026-11-02T00:00:00.000Z"),
      });
    const captured = await f.enqueue({ ownerTurn });
    await f.cycle(new Date("2026-11-02T00:01:00.000Z"));
    const submitted = await submit("Hide maintenance agents");
    expect(submitted.status).toBe("queued");
    expect(submitted).not.toMatchObject({
      captureId: captured.status === "skipped" ? "" : captured.captureId,
    });
    await f.cycle(new Date("2026-11-02T00:20:00.000Z"));
    expect((await readHeldCaptures(f.root)).map((entry) => entry.title)).toEqual([
      "Hide maintenance agents",
    ]);
    // Submitted again after it was settled, and cleared meanwhile, it is held again.
    for (const entry of await readHeldCaptures(f.root))
      await dismissHeldCapture(f.root, entry.captureId, new Date());
    expect((await submit("Hide maintenance agents")).status).toBe("queued");
    await f.cycle(new Date("2026-11-02T00:40:00.000Z"));
    expect(await readHeldCaptures(f.root)).toHaveLength(1);
  });

  it("leaves a retained request no one checked against the owner's words unassessed", async () => {
    const f = await captureFixture();
    const ownerTurn = "Always publish knowledge as pull requests.";
    await f.plan([{ ownerTurn, fail: true }]);
    const queued = await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      now: new Date("2026-11-02T00:00:00.000Z"),
    });
    if (queued.status === "skipped") throw new Error("unreachable");
    const path = resolve(f.root, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${queued.captureId}.json`);
    // As a release before the check wrote it.
    const { ownerVerified, ...earlier } = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      unknown
    >;
    expect(ownerVerified).toBe(true);
    await writeFile(path, JSON.stringify(earlier));
    await f.cycle(new Date("2026-11-02T01:00:00.000Z"));
    expect(await f.calls()).toEqual([]);
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    expect(await readHeldCaptures(f.root)).toMatchObject([
      { captureId: queued.captureId, reasonIds: ["submitted_before_owner_words_check"] },
    ]);
    // Work no cycle can do starts none.
    expect(await listAssessableInstructionCaptures(f.root)).toEqual([]);
    expect(await nonOwnerCapturePending(f.root)).toBe(false);
  });

  it("holds a retained rule visibly when the owner's words alone state no rule", async () => {
    const f = await captureFixture();
    const ownerTurn = "그대로진행해요";
    await f.plan([
      {
        ownerTurn,
        response: {
          schemaVersion: 1,
          captureClass: "none",
          durableInstruction: none,
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      proposedRule: { title: "Hide maintenance agents", statement: "The sidebar hides them." },
      now: new Date("2026-11-02T00:00:00.000Z"),
    });
    await f.cycle(new Date("2026-11-02T00:10:00.000Z"));
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toMatchObject([
      {
        kind: "owner_words_unmatched",
        title: "Hide maintenance agents",
        statement: "The sidebar hides them.",
        reasonIds: ["owner_words_state_no_rule"],
      },
    ]);
  });

  it("retries a retained owner rule with backoff and never drops it", async () => {
    const f = await captureFixture();
    const ownerTurn = "Keep both hosts writable at all times.";
    await f.plan([{ ownerTurn, fail: true }]);
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      now: new Date("2026-11-02T00:00:00.000Z"),
    });
    for (const minute of [0, 10, 30, 70, 200])
      await f.cycle(new Date(Date.parse("2026-11-02T00:00:00.000Z") + minute * 60_000));
    const [queued] = await listQueuedInstructionCaptures(f.root);
    expect(queued).toMatchObject({ retained: true, attempts: 5 });
    await f.cycle(new Date("2026-11-04T00:00:00.000Z"));
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
  });

  it("assesses one turn once, even when several agents queue it", async () => {
    const f = await captureFixture();
    await f.plan([]);
    const first = await f.enqueue({ ownerTurn: "Thanks." });
    expect(await f.enqueue({ ownerTurn: "Thanks." })).toEqual({
      status: "already_queued",
      captureId: first.status === "skipped" ? "" : first.captureId,
    });
    await f.cycle();
    await f.enqueue({ ownerTurn: "Thanks." });
    await f.cycle();
    expect(await f.calls()).toHaveLength(1);
  });

  it("waits without spending or losing turns when background spend is not delegated", async () => {
    const f = await captureFixture(false);
    await f.plan([]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    expect(await f.cycle()).toMatchObject({
      status: "completed",
      assessedCount: 0,
      deferred: "knowledge_authority_unavailable",
    });
    expect(await f.calls()).toEqual([]);
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    // One attention record instead of silent holding.
    expect((await readInstructionCaptureState(f.root)).authorityBlocked).toMatchObject({
      queuedCount: 1,
    });
  });

  it("reads no catalog for a turn the foreground defers (pli_97862789)", async () => {
    const f = await captureFixture();
    await f.plan([]);
    const cycle = () =>
      measureProcessCost(() =>
        runInstructionCaptureCycle({
          storage: f.storage,
          provider: "claude",
          executable: f.executable,
          admissionDirectory: f.admissionDirectory,
          signal: new AbortController().signal,
          liveWorkPending: async () => true,
          now: () => new Date(),
        }),
      );
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    // While a turn runs, another repository's call is in flight, so the assessment, which runs one
    // call at a time, yields and reads nothing for the turn it defers.
    const held = await acquireKnowledgeProviderAdmission({
      repositoryRoot: "/repo/other",
      provider: "claude",
      liveWorkPending: async () => false,
      directory: f.admissionDirectory,
    });
    expect(held).not.toBeNull();
    let yielded;
    try {
      yielded = await cycle();
    } finally {
      await held?.release();
    }
    expect(yielded.value).toMatchObject({
      status: "completed",
      assessedCount: 0,
      deferred: "knowledge_foreground_yield",
    });
    expect(yielded.cost.scopes.scan).toBeUndefined();
    expect(await f.calls()).toEqual([]);
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    // Once that call ends, the call is admitted and the same turn reads the catalog to be assessed.
    const admitted = await cycle();
    expect(admitted.value).toMatchObject({ status: "completed", assessedCount: 1, deferred: null });
    expect(admitted.cost.scopes.scan?.calls).toBeGreaterThan(0);
    expect(await f.calls()).toHaveLength(1);
  });

  /** A rule the fixture classifies for `ownerTurn`, with the given cross-check verdict. */
  function rulePlan(ownerTurn: string, crossCheck: "agree" | "quota") {
    return {
      ownerTurn,
      crossCheck,
      response: {
        schemaVersion: 1,
        captureClass: "durable_instruction",
        durableInstruction: canonicalRule("Keep hosts writable", ownerTurn),
        decision: null,
        reasonIds: [],
      },
    };
  }

  /** One resident worker turn: one provider call (ADR-0752), a foreground turn running or not. */
  function workerTurn(f: Awaited<ReturnType<typeof captureFixture>>, quantum = { remaining: 1 }) {
    return (live: boolean) =>
      runInstructionCaptureCycle({
        storage: f.storage,
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        signal: new AbortController().signal,
        liveWorkPending: async () => live,
        providerQuantum: quantum,
        now: () => new Date(),
      });
  }

  const tasksOf = async (f: Awaited<ReturnType<typeof captureFixture>>) =>
    (await f.calls()).map((call) => call.task);

  it("assesses a turn and cross-checks its rule while another repository holds the share, outside the quantum (ADR-0755)", async () => {
    const f = await captureFixture();
    await f.plan([rulePlan(ENGLISH_RULE, "agree")]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    // The provider CLI was admitted before the foreground turn started.
    await admittedBackgroundContext({
      storage: f.storage,
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      liveWorkPending: async () => false,
    });
    // While a turn runs, another repository's owner-turn work just took the host's one share, as
    // the Mac's other repositories did for six hours on 2026-12-08.
    const share = await acquireKnowledgeProviderAdmission({
      repositoryRoot: "/repo/other",
      provider: "claude",
      shareClass: "owner_turns",
      liveWorkPending: async () => true,
      directory: f.admissionDirectory,
    });
    await share?.release();
    expect(share).not.toBeNull();
    const granted = shareGrants(f.admissionDirectory);
    expect(granted).toEqual([{ share_class: "owner_turns", granted_at: expect.any(Number) }]);
    const quantum = { remaining: 1 };
    const result = await workerTurn(f, quantum)(true);
    // The assessment and its cross-check run now, instead of waiting for a share every repository
    // and every class split.
    expect(result).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    expect(await tasksOf(f)).toEqual([
      "instruction_capture_assessment",
      "durable_instruction_cross_check",
    ]);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await readdir(resolve(f.root, KEPT_ROOT)).catch(() => [])).toEqual([]);
    // Neither spent the worker turn's call or took the share: convergence keeps both.
    expect(quantum.remaining).toBe(1);
    expect(shareGrants(f.admissionDirectory)).toEqual(granted);
    expect((await readInstructionCaptureState(f.root)).budget.assessmentsToday).toBe(1);
  });

  /** The foreground share's class grants (ADR-0755): a call outside the share adds none. */
  function shareGrants(directory: string) {
    const db = new DatabaseSync(resolve(directory, "admission.sqlite"));
    try {
      return db.prepare("SELECT share_class, granted_at FROM foreground_share_classes").all();
    } finally {
      db.close();
    }
  }

  /**
   * A queued turn whose cross-check the provider's usage limit deferred, so it is kept, and the
   * provider recovered unless `recover` is false.
   */
  async function keptCapture({ recover = true } = {}) {
    const f = await captureFixture();
    await f.plan([rulePlan(ENGLISH_RULE, "quota")]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    const turn = workerTurn(f);
    expect(await turn(false)).toMatchObject({ deferred: "knowledge_provider_paused" });
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    expect(await readdir(resolve(f.root, KEPT_ROOT))).toHaveLength(1);
    const paused = await knowledgeProviderAdmissionState({
      provider: "claude",
      directory: f.admissionDirectory,
    });
    expect(paused.paused).toBe(true);
    if (!recover) return { f, turn };
    await settleKnowledgeProviderProbe({
      provider: "claude",
      priorObservationHash: paused.observationHash,
      priorObservedAt: paused.observedAt,
      observationHash: digest("fixture recovery"),
      directory: f.admissionDirectory,
    });
    await f.plan([rulePlan(ENGLISH_RULE, "agree")]);
    return { f, turn };
  }

  it("settles a turn whose cross-check waited from its kept assessment while the share is spent (ADR-0755)", async () => {
    const { f, turn } = await keptCapture();
    // Another class took the running turn's share just now.
    const share = await acquireKnowledgeProviderAdmission({
      repositoryRoot: "/repo/convergence",
      provider: "claude",
      shareClass: "convergence",
      liveWorkPending: async () => true,
      directory: f.admissionDirectory,
    });
    await share?.release();
    expect(share).not.toBeNull();
    // The next turn makes only the cross-check, not the assessment again, and needs no share.
    expect(await turn(true)).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    expect(await tasksOf(f)).toEqual([
      "instruction_capture_assessment",
      "durable_instruction_cross_check",
      "durable_instruction_cross_check",
    ]);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await readdir(resolve(f.root, KEPT_ROOT))).toEqual([]);
    // The kept assessment was counted once, when it was made.
    expect((await readInstructionCaptureState(f.root)).budget.assessmentsToday).toBe(1);
  });

  it("drops a kept assessment once its turn left the queue (ADR-0755)", async () => {
    const { f, turn } = await keptCapture();
    await rm(resolve(f.root, INSTRUCTION_CAPTURE_QUEUE_ROOT), { recursive: true, force: true });
    await turn(false);
    expect(await readdir(resolve(f.root, KEPT_ROOT))).toEqual([]);
  });

  it("keeps the assessment while another background call is in flight (ADR-0755)", async () => {
    const { f, turn } = await keptCapture();
    const held = await acquireKnowledgeProviderAdmission({
      repositoryRoot: "/repo/convergence",
      provider: "claude",
      liveWorkPending: async () => false,
      directory: f.admissionDirectory,
    });
    expect(held).not.toBeNull();
    try {
      // While a turn runs, the cross-check runs one call at a time, so it waits and reads nothing.
      const waited = await measureProcessCost(() => turn(true));
      expect(waited.value).toMatchObject({ deferred: KNOWLEDGE_FOREGROUND_YIELD });
      expect(waited.cost.scopes.scan).toBeUndefined();
      expect(await tasksOf(f)).toEqual([
        "instruction_capture_assessment",
        "durable_instruction_cross_check",
      ]);
      expect(await readdir(resolve(f.root, KEPT_ROOT))).toHaveLength(1);
    } finally {
      await held?.release();
    }
    const settled = await measureProcessCost(() => turn(true));
    expect(settled.value).toMatchObject({ instructionCandidateCount: 1 });
    // Settling reads the catalog, so a wait that read nothing above is observable.
    expect(settled.cost.scopes.scan?.calls).toBeGreaterThan(0);
  });

  it("keeps the assessment without reading the catalog while the provider is paused (ADR-0755)", async () => {
    const { f, turn } = await keptCapture({ recover: false });
    const waited = await measureProcessCost(() => turn(false));
    expect(waited.value).toMatchObject({ deferred: "knowledge_provider_paused" });
    expect(waited.cost.scopes.scan).toBeUndefined();
    expect(await tasksOf(f)).toEqual([
      "instruction_capture_assessment",
      "durable_instruction_cross_check",
    ]);
    expect(await readdir(resolve(f.root, KEPT_ROOT))).toHaveLength(1);
  });

  it("keeps the assessment without reading the catalog while the host's two calls run (ADR-0755)", async () => {
    const { f, turn } = await keptCapture();
    const held = await Promise.all(
      ["/repo/convergence", "/repo/other"].map((repositoryRoot) =>
        acquireKnowledgeProviderAdmission({
          repositoryRoot,
          provider: "claude",
          liveWorkPending: async () => false,
          directory: f.admissionDirectory,
        }),
      ),
    );
    expect(held.every((admission) => admission !== null)).toBe(true);
    try {
      const waited = await measureProcessCost(() => turn(false));
      expect(waited.value).toMatchObject({ deferred: "knowledge_capacity_unavailable" });
      expect(waited.cost.scopes.scan).toBeUndefined();
      expect(await readdir(resolve(f.root, KEPT_ROOT))).toHaveLength(1);
    } finally {
      await Promise.all(held.map((admission) => admission?.release()));
    }
  });

  it("never lets a turn a deferral stopped at expire, nor the turns after it (pli_7f93d728)", async () => {
    const f = await captureFixture(false);
    await f.plan([]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await f.enqueue({ ownerTurn: KOREAN_RULE });
    const today = new Date();
    expect(await f.cycle(today)).toMatchObject({ deferred: "knowledge_authority_unavailable" });
    const reset = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
    const waiting = await listQueuedInstructionCaptures(f.root);
    expect(waiting).toHaveLength(2);
    for (const capture of waiting)
      expect(Date.parse(capture.expiresAt)).toBe(reset + 24 * 3_600_000);
  });

  it("never lets a turn expire while the store is older than capture's events (pli_62e009ba)", async () => {
    const f = await captureFixture();
    await f.plan([]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    const today = new Date();
    const result = await runInstructionCaptureCycle({
      storage: { ...f.storage, writableEventSchemaVersion: 3 },
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => today,
    });
    expect(result).toEqual({ status: "unavailable" });
    const reset = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
    const [waiting] = await listQueuedInstructionCaptures(f.root);
    expect(Date.parse(waiting!.expiresAt)).toBe(reset + 24 * 3_600_000);
    expect(await f.calls()).toEqual([]);
  });

  it("drops a turn after three failed assessments and expires stale queue records", async () => {
    const f = await captureFixture();
    await f.plan([{ ownerTurn: ENGLISH_RULE, fail: true }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await f.cycle();
    await f.cycle();
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    await f.cycle();
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(
      f
        .eventsOf("knowledge.instruction_capture.cycle.completed")
        .some((event) => (event.payload as { failedCount: number }).failedCount === 1),
    ).toBe(true);

    await f.enqueue({ ownerTurn: KOREAN_RULE });
    expect(await f.cycle(new Date(Date.now() + 25 * 3_600_000))).toMatchObject({
      status: "completed",
      assessedCount: 0,
    });
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
  });

  // 54 Korean characters pass the assessment's 160 characters and not the rule's 160 bytes.
  const LONG_TITLE = "가".repeat(54);
  const decided = (title: string) => ({
    schemaVersion: 1,
    captureClass: "decision",
    durableInstruction: none,
    decision: { title, statement: "One host writes.", subjectKey: "writer" },
    reasonIds: [],
  });
  const ruled = (title: string) => ({
    schemaVersion: 1,
    captureClass: "durable_instruction",
    durableInstruction: {
      ...canonicalRule(title, "One host writes."),
      exceptions: ["The host is down."],
    },
    decision: null,
    reasonIds: [],
  });
  /** Runs a turn's three attempts, each past the wait the one before it left. */
  async function threeAttempts(f: Awaited<ReturnType<typeof captureFixture>>) {
    const start = Date.now();
    await f.cycle(new Date(start));
    await f.cycle(new Date(start + 3_600_000));
    expect(await readHeldCaptures(f.root)).toEqual([]);
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    await f.cycle(new Date(start + 2 * 3_600_000));
  }

  it("holds a decision whose text cannot be a rule after its last attempt", async () => {
    const f = await captureFixture();
    await f.plan([{ ownerTurn: ENGLISH_RULE, response: decided(LONG_TITLE) }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await threeAttempts(f);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({
        kind: "decision",
        title: LONG_TITLE,
        statement: "One host writes.",
        subjectKey: "writer",
      }),
    ]);
  });

  const held = async (root: string) => (await readHeldCaptures(root)).map((entry) => entry.title);
  /**
   * A decision on its last attempt with another turn behind it. `inGap` runs once, while the cycle
   * still works on that other turn and the decision's words are off the queue.
   */
  async function lastAttemptThenAnother(
    f: Awaited<ReturnType<typeof captureFixture>>,
    inGap: (captureId: string) => Promise<void>,
  ) {
    const ignored = { schemaVersion: 1, captureClass: "none", durableInstruction: none };
    await f.plan([
      { ownerTurn: ENGLISH_RULE, response: decided(LONG_TITLE) },
      { ownerTurn: KOREAN_RULE, response: { ...ignored, decision: null, reasonIds: [] } },
    ]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    const start = Date.now();
    await f.cycle(new Date(start));
    await f.cycle(new Date(start + 3_600_000));
    const { captureId } = (await listQueuedInstructionCaptures(f.root))[0]!;
    await f.enqueue({ ownerTurn: KOREAN_RULE });
    let seen = 0;
    await f.cycle(new Date(start + 2 * 3_600_000), async () => {
      const queued = await listQueuedInstructionCaptures(f.root);
      if (seen > 0 || queued.some((entry) => entry.captureId === captureId)) return;
      seen += 1;
      await inGap(captureId);
    });
    expect(seen).toBe(1);
  }

  it("has a held decision on disk before its words leave the queue (Orin's #2655 review)", async () => {
    const f = await captureFixture();
    let inGap: string[] = [];
    await lastAttemptThenAnother(f, async () => {
      inGap = await held(f.root);
    });
    expect(inGap).toEqual([LONG_TITLE]);
    expect(await held(f.root)).toEqual([LONG_TITLE]);
  });

  it.each([
    ["a decision", LONG_TITLE, { response: decided(LONG_TITLE) }],
    [
      "a rule the check rejected twice",
      "Allow a single writer",
      { response: ruled("Allow a single writer"), crossCheck: "disagree" as const },
    ],
  ])("has %s on disk at the moment its words leave the queue", async (_name, title, planned) => {
    const f = await captureFixture();
    await f.plan([{ ownerTurn: ENGLISH_RULE, ...planned }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    const atRemoval: unknown[] = [];
    removal.before = async (root) => void atRemoval.push(await held(root));
    const start = Date.now();
    for (const hours of [0, 1, 2]) await f.cycle(new Date(start + hours * 3_600_000));
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(atRemoval).toEqual([[title]]);
  });

  it("holds a seventeenth item beside the sixteen before it", async () => {
    const f = await captureFixture();
    const now = new Date();
    const sixteen = Array.from({ length: 16 }, (_, index) => ({
      captureId: `kcap_${String(index).padStart(24, "0")}`,
      kind: "decision" as const,
      source: "conversation" as const,
      title: `Held ${index}`,
      statement: `Statement ${index}.`,
      subjectKey: null,
      summaryHash: digest(String(index)),
      capturedAt: now.toISOString(),
    }));
    const state = await readInstructionCaptureState(f.root);
    await writeInstructionCaptureState(f.root, { ...state, held: sixteen }, now);
    await f.plan([{ ownerTurn: ENGLISH_RULE, response: decided(LONG_TITLE) }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    for (const hours of [0, 1, 2]) await f.cycle(new Date(now.getTime() + hours * 3_600_000));
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(new Set(await held(f.root))).toEqual(
      new Set([...sixteen.map((entry) => entry.title), LONG_TITLE]),
    );
  });

  it("keeps a decision dismissed that was held and dismissed in the same cycle", async () => {
    const f = await captureFixture();
    await lastAttemptThenAnother(f, async (captureId) => {
      expect(await dismissHeldCapture(f.root, captureId, new Date())).toBe(true);
    });
    expect(await held(f.root)).toEqual([]);
  });

  it("holds a decision once when its turn settles again", async () => {
    const f = await captureFixture();
    await f.plan([{ ownerTurn: ENGLISH_RULE, response: decided(LONG_TITLE) }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await threeAttempts(f);
    const state = await readInstructionCaptureState(f.root);
    await writeInstructionCaptureState(f.root, { ...state, assessed: [] }, new Date());
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    for (const hours of [3, 4, 5]) await f.cycle(new Date(Date.now() + hours * 3_600_000));
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await held(f.root)).toEqual([LONG_TITLE]);
  });

  it("holds a rule whose text does not fit one, with its exceptions, after its last attempt", async () => {
    const f = await captureFixture();
    await f.plan([{ ownerTurn: ENGLISH_RULE, response: ruled(LONG_TITLE) }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await threeAttempts(f);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({
        kind: "owner_words_unmatched",
        title: LONG_TITLE,
        statement: "One host writes.\nExcept: The host is down.",
        reasonIds: ["rule_text_invalid"],
      }),
    ]);
  });

  it("keeps a rule whose text does not fit one until there is room to hold it", async () => {
    const f = await captureFixture();
    const now = new Date();
    const hold = (index: number) =>
      holdOwnerRule(f.root, {
        proposed: { title: `Rule ${index}`, statement: `Statement ${index}.` },
        reasonIds: ["owner_words_state_no_rule"],
        now,
      });
    const ids = await Promise.all(Array.from({ length: 64 }, (_, index) => hold(index)));
    await f.plan([{ ownerTurn: ENGLISH_RULE, response: ruled(LONG_TITLE) }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    for (const hours of [0, 1, 2]) await f.cycle(new Date(now.getTime() + hours * 3_600_000));
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    const shown = async () =>
      (await readHeldCaptures(f.root)).find((entry) => entry.title === LONG_TITLE)?.reasonIds;
    expect(await shown()).toEqual(["rule_text_invalid", "held_rules_full"]);
    await dismissHeldCapture(f.root, ids[0]!, now);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await shown()).toEqual(["rule_text_invalid"]);
  });

  it("holds the longest rule an assessment can give without cutting it", async () => {
    const f = await captureFixture();
    const statement = "가".repeat(2_000);
    const exceptions = Array.from({ length: 16 }, () => "나".repeat(512));
    const response = {
      ...ruled("One writer"),
      durableInstruction: { ...canonicalRule("One writer", statement), exceptions },
    };
    await f.plan([{ ownerTurn: ENGLISH_RULE, response }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await threeAttempts(f);
    const [entry] = await readHeldCaptures(f.root);
    expect(entry?.statement).toBe(
      [statement, ...exceptions.map((item) => `Except: ${item}`)].join("\n"),
    );
  });

  it.each([
    ["decision", decided("One\nwriter")],
    ["rule", ruled(" One writer")],
  ])("stores a %s whose title only has layout around it", async (_name, response) => {
    const f = await captureFixture();
    await f.plan([{ ownerTurn: ENGLISH_RULE, crossCheck: "agree", response }]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    await f.cycle();
    expect(await listDurableInstructionCandidates(f.root)).toEqual([
      expect.objectContaining({ instruction: expect.objectContaining({ title: "One writer" }) }),
    ]);
  });

  it("never lets a turn the budget skipped expire, and assesses it once budget returns", async () => {
    const f = await captureFixture();
    await f.plan([]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE });
    const state = await readInstructionCaptureState(f.root);
    const today = new Date();
    await writeInstructionCaptureState(
      f.root,
      {
        ...state,
        budget: {
          day: today.toISOString().slice(0, 10),
          hour: today.toISOString().slice(0, 13),
          assessmentsToday: 0,
          assessmentsThisHour: 0,
          tokensToday: MAXIMUM_CAPTURE_TOKENS_PER_DAY,
        },
      },
      today,
    );
    // The day's tokens are spent, so the turn waits; it is kept past the original 24 hours and a
    // full day beyond the next budget reset, so no cycle has to run in between.
    expect(await f.cycle(today)).toMatchObject({ assessedCount: 0 });
    const [waiting] = await listQueuedInstructionCaptures(f.root);
    const reset = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
    expect(Date.parse(waiting!.expiresAt)).toBe(reset + 24 * 3_600_000);
    // On the new budget day the turn is assessed instead of being lost.
    expect(await f.cycle(new Date(reset + 60_000))).toMatchObject({ assessedCount: 1 });
  });

  it("stops assessing at the per-cycle bound and leaves the rest queued", async () => {
    const f = await captureFixture();
    await f.plan([]);
    for (let index = 0; index < 6; index += 1) await f.enqueue({ ownerTurn: `turn ${index}` });
    expect(await f.cycle()).toMatchObject({ assessedCount: 4 });
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(2);
    expect(f.eventsOf("knowledge.instruction_capture.cycle.completed")[0]?.payload).toMatchObject({
      skippedForBudget: 2,
    });
  });
});

/** ADR-0694: a hand-written host configuration that still names the retired Hub. */
async function configureHubHost(
  root: string,
  input: { hostId: string; label: string; role: ConvergenceOwnerVerdict["role"] },
) {
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(
    resolve(root, CONVERGENCE_OWNER_HOST_PATH),
    JSON.stringify({
      schemaVersion: 1,
      hostId: input.hostId,
      hostLabel: input.label,
      coordination: {
        mode: "hub",
        hub: {
          baseUrl: "https://hub.lervo.invalid",
          bearerTokenFile: "/nonexistent/lervo-hub-token",
          destinationId: "hub-main",
          hubIdentityHash: `sha256:${"9".repeat(64)}`,
        },
      },
    }),
  );
  await writeConvergenceOwnerFence(root, {
    schemaVersion: 1,
    recordedHolderKey: null,
    verdict: ownerVerdict(input.role, input.label),
  });
}

function ownerVerdict(
  role: ConvergenceOwnerVerdict["role"],
  label = "mac",
): ConvergenceOwnerVerdict {
  return {
    role,
    reason: role === "owner" ? "lease_granted" : "convergence_owner_elsewhere",
    mode: "hub",
    hostHash: `sha256:${"1".repeat(64)}`,
    hostLabel: label,
    holder:
      role === "owner"
        ? null
        : { hostHash: `sha256:${"2".repeat(64)}`, label: "wsl", generation: 3, expiresAt: null },
    validUntil: role === "owner" ? new Date(Date.now() + 600_000).toISOString() : null,
    wakeAt: null,
    grantedAt: null,
    yieldUntil: null,
    observedAt: new Date().toISOString(),
  } as ConvergenceOwnerVerdict;
}

describe("owner-turn capture off the base branch (ADR-0610)", () => {
  it("still assesses queued owner turns while the checkout is on a feature branch", async () => {
    const f = await captureFixture();
    await f.plan([
      {
        ownerTurn: ENGLISH_RULE,
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: canonicalRule(
            "Keep both hosts available",
            "Resolve Mac and WSL conflicts without restricting work to one host.",
          ),
          decision: null,
          reasonIds: [],
        },
      },
    ]);
    await f.enqueue({ ownerTurn: ENGLISH_RULE, precedingAgentTurn: PRECEDING_AGENT_TURN });
    await execute("git", ["-C", f.root, "checkout", "-q", "-b", "owner-feature"]);
    const head = (await execute("git", ["-C", f.root, "rev-parse", "HEAD"])).stdout;
    const status = (await execute("git", ["-C", f.root, "status", "--porcelain"])).stdout;
    const cycle = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "off-base-capture",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      liveWorkPending: async () => false,
    });
    // What owner-turn work did is in the cycle's result, so the host log shows it (pli_0411f564).
    expect(cycle).toMatchObject({
      status: "processed",
      ownerTurns: { instructionCapture: { status: "completed", assessedCount: 1 } },
    });
    // The turn was assessed and its rule stored, so it is not lost while the owner stays off base.
    expect(
      (await f.calls()).filter((call) => call.task === "instruction_capture_assessment"),
    ).toHaveLength(1);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    expect(await listDurableInstructionCandidates(f.root)).toHaveLength(1);
    // Nothing reached the owner's branch.
    expect((await execute("git", ["-C", f.root, "rev-parse", "HEAD"])).stdout).toBe(head);
    expect((await execute("git", ["-C", f.root, "status", "--porcelain"])).stdout).toBe(status);
  }, 60_000);

  it("runs the same cycle while the base branch holds the owner's own commit (ADR-0704)", async () => {
    const f = await captureFixture();
    const git = (...args: string[]) => execute("git", ["-C", f.root, ...args]);
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    await writeFile(resolve(f.root, "owner-notes.md"), "mine\n");
    await git("add", "owner-notes.md");
    await git(
      "-c",
      "user.name=Owner",
      "-c",
      "user.email=owner@example.invalid",
      "commit",
      "-q",
      "-m",
      "docs: owner notes",
    );
    const head = (await git("rev-parse", "HEAD")).stdout;
    const cycle = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "owner-commit-on-base",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      liveWorkPending: async () => false,
    });
    expect(cycle).toMatchObject({
      status: "processed",
      ownerTurns: { agentMemory: { status: expect.any(String) } },
    });
    expect((await git("rev-parse", "HEAD")).stdout).toBe(head);
  }, 60_000);
});

describe("owner-turn capture on a host that does not own convergence (ADR-0467, ADR-0694)", () => {
  const rule = {
    schemaVersion: 1,
    captureClass: "durable_instruction",
    durableInstruction: canonicalRule(
      "Keep both hosts available",
      "Resolve Mac and WSL conflicts without restricting work to one host.",
    ),
    decision: null,
    reasonIds: [],
  };

  it(
    "assesses the turn where it was said and keeps its candidate host-local",
    { timeout: 120_000 },
    async () => {
      const mac = await captureFixture();
      await configureHubHost(mac.root, {
        hostId: `hst_${"a".repeat(32)}`,
        label: "mac",
        role: "waiting_owner",
      });
      await mac.plan([{ ownerTurn: ENGLISH_RULE, response: rule }]);
      await mac.enqueue({ ownerTurn: ENGLISH_RULE, precedingAgentTurn: PRECEDING_AGENT_TURN });

      const macCycle = await runAutonomousKnowledgeWorker({
        storage: mac.storage,
        workerId: "mac-capture",
        provider: "claude",
        executable: mac.executable,
        admissionDirectory: mac.admissionDirectory,
        liveWorkPending: async () => false,
        owner: async () => ownerVerdict("waiting_owner"),
      });
      expect(macCycle).toMatchObject({
        status: "waiting_owner",
        ownerTurns: {
          instructionCapture: {
            status: "completed",
            assessedCount: 1,
            instructionCandidateCount: 1,
          },
        },
      });
      expect(macCycle).not.toHaveProperty("ownerTurns.candidateExchange");
      expect(
        (await mac.calls()).filter((call) => call.task === "instruction_capture_assessment"),
      ).toHaveLength(1);
      expect(await listDurableInstructionCandidates(mac.root)).toHaveLength(1);
      expect(mac.eventsOf("knowledge.instruction_candidate.exchanged")).toEqual([]);
      // No event carries the owner or agent turn.
      const serialized = JSON.stringify(mac.events.list({ limit: 1_000 }));
      expect(serialized).not.toContain(ENGLISH_RULE);
      expect(serialized).not.toContain(PRECEDING_AGENT_TURN);
    },
  );
});

describe("restating an owner rule whose cited section diverged (ADR-0809)", () => {
  const POLICY = "docs/policy.md";
  const OWNER = "Follow the Review section of docs/policy.md for every change.";
  const policy = (review: string) =>
    `# Policy\n\n## Review\n\n${review}\n\n## Naming\n\nName by role.\n`;
  const rule = (title: string, statement: string) => ({
    schemaVersion: 1,
    captureClass: "durable_instruction",
    durableInstruction: canonicalRule(title, statement),
    decision: null,
    reasonIds: [],
  });
  const ruleAt = (ruleId: string) => `docs/instructions/generated/${ruleId}.md`;

  /** A rule stored and applied from the owner's words and the section they cite. */
  async function citedRule() {
    const f = await captureFixture();
    await mkdir(resolve(f.root, "docs"), { recursive: true });
    await writeFile(resolve(f.root, POLICY), policy("Every change gets one review."));
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Review every change", "Every change gets one review."),
      },
    ]);
    const section = await readCitedSection(f.root, { path: POLICY, heading: "Review" });
    if ("refusal" in section) throw new Error(section.refusal);
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn: OWNER,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      citedSections: [section],
      now: new Date(),
    });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    const [stored] = await listDurableInstructionCandidates(f.root);
    await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: stored!.candidateId,
      now: new Date(),
    });
    // A cited rule taken from the queue keeps the section it was checked against.
    expect((await readRuleSource(f.root, stored!.ruleId))?.citedSections).toEqual([
      { path: POLICY, heading: "Review", contentHash: section.contentHash },
    ]);
    // The section changes, and the resident's check finds the rule no longer agrees.
    await writeFile(resolve(f.root, POLICY), policy("Every change gets two reviews."));
    await f.plan([{ ownerTurn: OWNER, crossCheck: "disagree" }]);
    await f.cycle();
    const [queued] = await listQueuedInstructionCaptures(f.root);
    expect(queued).toMatchObject({ restates: stored!.ruleId, retained: true });
    return { f, oldRuleId: stored!.ruleId };
  }

  it("stores the restated rule in place of the old one, cited at the sections as they are now", async () => {
    const { f, oldRuleId } = await citedRule();
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Review every change", "Every change gets two reviews."),
      },
    ]);
    const before = (await f.calls()).length;
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1 });
    // The assessment and the check both read the section as it is now; the check is told which
    // rule is restated, so it judges by the section and not by new owner words.
    expect((await f.calls()).slice(before)).toEqual([
      expect.objectContaining({
        task: "instruction_capture_assessment",
        citedSectionCount: 1,
        restatedRuleTitle: "Review every change",
      }),
      expect.objectContaining({
        task: "durable_instruction_cross_check",
        citedSectionCount: 1,
        restates: ruleAt(oldRuleId),
      }),
    ]);
    // The restatement replaces only the rule it restates, which the check is told as `restates`
    // and never as a rule the owner's words end.
    expect((await f.calls()).at(-1)).toMatchObject({ replacedRuleCount: 0 });
    const said = (await readRuleSource(f.root, oldRuleId))!.messages.map((m) => m.saidAt);
    // Stored and waiting to be applied, the restatement is the resident's own: the old rule's
    // divergence carries no held reason, so attention still names the resident.
    const [waiting] = (await divergedCitedRules(f.root)).rules;
    expect(waiting?.ruleId).toBe(oldRuleId);
    expect(residentRestatesDivergedRule(waiting!.sections)).toBe(true);
    const [restated] = await listDurableInstructionCandidates(f.root);
    await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: restated!.candidateId,
      now: new Date(),
    });
    const read = generatedRuleReader(f.root);
    expect(await read(ruleAt(oldRuleId))).toBeNull();
    expect(await read(ruleAt(restated!.ruleId))).toContain("Every change gets two reviews.");
    // The replaced rule is no longer in force, so its source and its divergence go with it: no
    // attention line names the resident as restating a rule that is already restated.
    expect(await readRuleSource(f.root, oldRuleId)).toBeNull();
    expect((await divergedCitedRules(f.root)).rules).toEqual([]);
    const section = await readCitedSection(f.root, { path: POLICY, heading: "Review" });
    // It rests on the old rule's messages, said when they were, not when it was queued.
    expect((await readRuleSource(f.root, restated!.ruleId))!.messages.map((m) => m.saidAt)).toEqual(
      said,
    );
    expect(await readRuleSource(f.root, restated!.ruleId)).toMatchObject({
      ownerWords: [OWNER],
      citedSections: [
        {
          path: POLICY,
          heading: "Review",
          contentHash: (section as { contentHash: string }).contentHash,
        },
      ],
    });
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    // A later change of the section is judged for the rule in force only; the retired rule gets
    // no source, no judgment, and no divergence back (pli_39a3b9b1).
    await writeFile(resolve(f.root, POLICY), policy("Every change gets three reviews."));
    await f.plan([{ ownerTurn: OWNER, crossCheck: "disagree" }]);
    await f.cycle();
    expect(await readRuleSource(f.root, oldRuleId)).toBeNull();
    expect((await divergedCitedRules(f.root)).rules.map((entry) => entry.ruleId)).toEqual([
      restated!.ruleId,
    ]);
  });

  it("replaces the old rule when the restated rule has another title (ADR-0938)", async () => {
    const { f, oldRuleId } = await citedRule();
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Give each change two reviews", "Every change gets two reviews."),
      },
    ]);
    await f.cycle();
    const [restated] = await listDurableInstructionCandidates(f.root);
    const applied = await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: restated!.candidateId,
      now: new Date(),
    });
    expect(applied.replacedPaths).toEqual([ruleAt(oldRuleId)]);
    const read = generatedRuleReader(f.root);
    expect(await read(ruleAt(oldRuleId))).toBeNull();
    expect(await read(ruleAt(restated!.ruleId))).toContain("Every change gets two reviews.");
  });

  it("holds the restatement with a reason after two disagreements and never retires the old rule", async () => {
    const { f, oldRuleId } = await citedRule();
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "disagree",
        response: rule("Review every change", "Every change gets three reviews."),
      },
    ]);
    await f.cycle();
    await f.cycle();
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    // The check's rejection shows what was proposed; the record shows the rule it was to restate.
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({
        kind: "cross_check_disagreement",
        statement: "Every change gets three reviews.",
      }),
      expect.objectContaining({
        kind: "owner_words_unmatched",
        title: "Review every change",
        statement: "Every change gets one review.",
        reasonIds: ["cross_check_disagreed"],
        restates: oldRuleId,
      }),
    ]);
    // The old rule stays in force and is still shown as diverged, now as an agent's to restate
    // or retire: the resident's own restatement was held, and nothing queues another.
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).toContain(
      "Every change gets one review.",
    );
    await f.cycle();
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    const sections = (await readRuleSource(f.root, oldRuleId))!.citedSections!;
    expect(sections).toEqual([
      expect.objectContaining({
        diverged: expect.objectContaining({
          reasonIds: ["fixture_cross_check", "restatement_held_cross_check_disagreed"],
        }),
      }),
    ]);
    expect(residentRestatesDivergedRule(sections.map((section) => section.diverged!))).toBe(false);
  });

  it("holds a restatement that comes out as the rule it already is", async () => {
    const { f, oldRuleId } = await citedRule();
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Review every change", "Every change gets one review."),
      },
    ]);
    await f.cycle();
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({ reasonIds: ["restatement_unchanged"] }),
    ]);
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).not.toBeNull();
    expect(await divergedReasons(f, oldRuleId)).toContain("restatement_held_restatement_unchanged");
  });

  it("holds a restatement that would stay beside the old rule, such as one of another scope", async () => {
    const { f, oldRuleId } = await citedRule();
    const restated = rule("Review every change", "Every change gets two reviews.");
    const scoped = {
      ...restated,
      durableInstruction: {
        ...restated.durableInstruction,
        scope: { kind: "paths", paths: ["src"] },
      },
    };
    await f.plan([{ ownerTurn: OWNER, crossCheck: "agree", response: scoped }]);
    const before = (await f.calls()).length;
    await f.cycle();
    // It is held before the check: no rule is stored beside the one it restates.
    expect((await f.calls()).slice(before).map((call) => call.task)).not.toContain(
      "durable_instruction_cross_check",
    );
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({ reasonIds: ["restated_rule_not_replaced"], restates: oldRuleId }),
    ]);
    expect(await divergedReasons(f, oldRuleId)).toContain(
      "restatement_held_restated_rule_not_replaced",
    );
  });

  it("holds a restatement that gives a rule that was ended, before any check (ADR-0938)", async () => {
    const { f, oldRuleId } = await citedRule();
    // While the restatement waits for a retry, the owner states another rule and then ends it.
    const later = "Name every branch by its role.";
    await f.plan([
      { ownerTurn: OWNER, fail: true },
      { ownerTurn: later, crossCheck: "agree", response: rule("Branch names", later) },
    ]);
    await f.enqueue({ ownerTurn: later });
    await f.cycle();
    const [other] = await listDurableInstructionCandidates(f.root);
    await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: other!.candidateId,
      now: new Date(),
    });
    await rm(resolve(f.root, ruleAt(other!.ruleId)));
    await execute("git", ["-C", f.root, "add", "-A", "docs/instructions/generated"]);
    await execute("git", ["-C", f.root, "commit", "-q", "-m", "docs: end the branch rule"]);
    await f.plan([
      { ownerTurn: OWNER, crossCheck: "agree", response: rule("Branch names", later) },
    ]);
    const before = (await f.calls()).length;
    await f.cycle(new Date(Date.now() + 3 * 60_000));
    expect((await f.calls()).slice(before).map((call) => call.task)).not.toContain(
      "durable_instruction_cross_check",
    );
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({ reasonIds: ["restates_inactive_rule"], restates: oldRuleId }),
    ]);
    expect(await generatedRuleReader(f.root)(ruleAt(other!.ruleId))).toBeNull();
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).not.toBeNull();
    expect(await divergedReasons(f, oldRuleId)).toContain(
      "restatement_held_restates_inactive_rule",
    );
  });

  it("marks the rule when its waiting restatement is not applied (ADR-0938)", async () => {
    const { f, oldRuleId } = await citedRule();
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Give each change two reviews", "Every change gets two reviews."),
      },
    ]);
    await f.cycle();
    const [waiting] = await listDurableInstructionCandidates(f.root);
    // The rule it gives came in force and was ended while the restatement waited.
    const path = resolve(f.root, ruleAt(waiting!.ruleId));
    const git = (...args: string[]) => execute("git", ["-C", f.root, ...args]);
    await writeFile(path, "# Give each change two reviews\n\nEvery change gets two reviews.\n");
    await git("add", "docs/instructions/generated");
    await git("commit", "-q", "-m", "docs: state the review rule");
    await rm(path);
    await git("add", "-A", "docs/instructions/generated");
    await git("commit", "-q", "-m", "docs: end the review rule");
    const settled = await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: waiting!.candidateId,
      now: new Date(),
    });
    expect(settled).toMatchObject({ status: "not_applied", reasonId: "restates_inactive_rule" });
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).not.toBeNull();
    expect(await divergedReasons(f, oldRuleId)).toContain(
      "restatement_held_restates_inactive_rule",
    );
  });

  it("does not apply a waiting restatement beside a rule its check never saw (ADR-0938)", async () => {
    const { f, oldRuleId } = await citedRule();
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Give each change two reviews", "Every change gets two reviews."),
      },
    ]);
    await f.cycle();
    const [waiting] = await listDurableInstructionCandidates(f.root);
    // The time is that of the rule's own words, not of the restatement.
    const words = await readRuleSource(f.root, oldRuleId);
    expect(waiting!.restatedWords).toEqual({
      saidAt: newestSaidAt(words!.messages),
      checkedLater: [],
    });
    const later = "Name every branch by its role.";
    await f.plan([
      { ownerTurn: later, crossCheck: "agree", response: rule("Branch names", later) },
    ]);
    await f.enqueue({ ownerTurn: later });
    await f.cycle();
    const apply = (candidateId: string) =>
      applyDurableInstructionCandidate({ repositoryRoot: f.root, candidateId, now: new Date() });
    const newer = (await listDurableInstructionCandidates(f.root)).find(
      ({ candidateId }) => candidateId !== waiting!.candidateId,
    );
    await apply(newer!.candidateId);

    expect(await apply(waiting!.candidateId)).toMatchObject({
      status: "not_applied",
      reasonId: "later_owner_words_unchecked",
    });
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).not.toBeNull();
    expect(await generatedRuleReader(f.root)(ruleAt(waiting!.ruleId))).toBeNull();
    expect(await divergedReasons(f, oldRuleId)).toContain(
      "restatement_held_later_owner_words_unchecked",
    );
  });

  it("holds a restatement whose cited section cannot be read now, before any check", async () => {
    const { f, oldRuleId } = await citedRule();
    await writeFile(resolve(f.root, POLICY), "# Policy\n\n## Naming\n\nName by role.\n");
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Review every change", "Every change gets two reviews."),
      },
    ]);
    const before = (await f.calls()).length;
    await f.cycle();
    expect((await f.calls()).slice(before).map((call) => call.task)).not.toContain(
      "durable_instruction_cross_check",
    );
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({ reasonIds: ["cited_section_unreadable"] }),
    ]);
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).not.toBeNull();
  });

  it("holds a restatement the check finds against later owner words, still naming the rule it restates", async () => {
    const { f, oldRuleId } = await citedRule();
    // While the restatement waits for a retry, the owner states another rule, which is stored.
    const later = "Name every branch by its role.";
    await f.plan([
      { ownerTurn: OWNER, fail: true },
      { ownerTurn: later, crossCheck: "agree", response: rule("Branch names", later) },
    ]);
    await f.enqueue({ ownerTurn: later });
    await f.cycle();
    const [newer] = await listDurableInstructionCandidates(f.root);
    await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: newer!.candidateId,
      now: new Date(),
    });
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "later_conflict",
        response: rule("Review every change", "Every change gets two reviews."),
      },
    ]);
    // The retry is due two minutes after the failed attempt.
    await f.cycle(new Date(Date.now() + 3 * 60_000));
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    // The kept rule is the restatement of the old one, so attention says the old rule stays in
    // force rather than calling an agent's submission not in force.
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({
        title: "Review every change",
        statement: "Every change gets two reviews.",
        reasonIds: ["later_owner_words_kept"],
        laterRules: [
          expect.objectContaining({ ruleId: newer!.ruleId, reason: "contradicts", ruleText: null }),
        ],
        restates: oldRuleId,
      }),
    ]);
    expect(await generatedRuleReader(f.root)(ruleAt(oldRuleId))).toContain(
      "Every change gets one review.",
    );
    expect(await divergedReasons(f, oldRuleId)).toContain("restatement_held_later_words");
  });

  it("keeps naming the restated rule while a settled restatement waits for room to be held", async () => {
    const { f, oldRuleId } = await citedRule();
    const [queued] = await listQueuedInstructionCaptures(f.root);
    // The held-rule folder was full when the check disagreed, so the restatement waits in the queue.
    await waitForRoomToHold(f.root, queued!, "cross_check_disagreed");
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({
        kind: "owner_words_unmatched",
        reasonIds: ["cross_check_disagreed", "held_rules_full"],
        restates: oldRuleId,
      }),
    ]);
  });

  it("settles a restatement of a rule no longer in force without storing or holding it", async () => {
    const { f, oldRuleId } = await citedRule();
    await rm(resolve(f.root, ruleAt(oldRuleId)));
    await f.plan([
      {
        ownerTurn: OWNER,
        crossCheck: "agree",
        response: rule("Review every change", "Every change gets two reviews."),
      },
    ]);
    await f.cycle();
    // Nothing is left to restate: no rule comes back, and nothing is held as debt.
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([]);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
  });

  async function divergedReasons(
    f: Awaited<ReturnType<typeof captureFixture>>,
    ruleId: string,
  ): Promise<string[]> {
    const source = await readRuleSource(f.root, ruleId);
    return (source?.citedSections ?? []).flatMap((section) => section.diverged?.reasonIds ?? []);
  }
});
