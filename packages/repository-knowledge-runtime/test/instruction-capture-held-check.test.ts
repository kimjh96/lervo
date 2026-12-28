import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  listDurableInstructionCandidates,
  readCitedSection,
  sha256,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  changeKnowledgeRule,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  writeOwnerKnowledgeRule,
} from "../src/index.js";

import { applyDurableInstructionCandidate } from "../src/durable-instruction-apply.js";
import { applyDurableInstructionByRoute } from "../src/durable-instruction-store-apply.js";
import { readRuleSource, recordRuleSource } from "../src/instruction-capture-rule-source.js";
import { enqueueInstructionCapture } from "../src/instruction-capture-queue.js";
import { readHeldCaptures } from "../src/instruction-capture-held-rule.js";
import { readInstructionCaptureState } from "../src/instruction-capture-state.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { checkoutFixture } from "./fixture.js";
import { activateEventWriter } from "./knowledge-store-checkout-fixture.js";
import { migrateRulesToStore } from "./rule-store-fixture.js";
import { ruleSourceCheck, type RuleCheckOccasion } from "../src/index.js";

const agreed = (occasion: RuleCheckOccasion) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: [] },
    new Date("2026-12-01T00:00:00.000Z"),
  );

// ADR-0782: the capture cycle judges each rule a captured statement holds, so a rule the owner's
// words reverse without naming it is superseded with the statement (pli_36da0b0b).
const execute = promisify(execFile);
const fixtureProvider = resolve(
  import.meta.dirname,
  "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
);
const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

const oldRuleId = `rule_${"a".repeat(24)}`;
const oldPath = `docs/instructions/generated/${oldRuleId}.md`;
const oldRule = `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${oldRuleId}\n---\n\n# Restrict work to one host\n\nRun Lervo on the Mac only.\n`;
const ownerTurn = "From now on resolve Mac and WSL conflicts without restricting work to one host.";
const AGAIN = "Once more: Lervo stays on the Mac.";
const messageOf = (turn: string) => `msg_${digest(turn).slice(7, 31)}`;
/** A rule another writer stored from `ownerTurn` in its own words. */
const statedRuleId = `rule_${"b".repeat(24)}`;
const statedRule = oldRule
  .replaceAll(oldRuleId, statedRuleId)
  .replace("Restrict work to one host", "Both hosts count")
  .replace("Run Lervo on the Mac only.", "Settle Mac and WSL conflicts and keep both hosts.");
const statement = "Resolve Mac and WSL conflicts without restricting work to one host.";

const fixtures: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
// Every fixture shares one project ID, so each test gets its own host store: a rule one test
// applies must not be current in the next one's.
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let state = "";
beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-capture-held-state-"));
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await rm(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** What the fixture provider answers for one owner turn. */
function planned(durableInstruction: Record<string, unknown>, coveredBy: string | null = null) {
  return {
    crossCheck: "agree",
    response: {
      schemaVersion: 1,
      captureClass: "durable_instruction",
      durableInstruction: {
        disposition: "canonical",
        speechAct: "directive",
        authority: "explicit_user",
        durability: "repository",
        operation: "replace",
        scope: { kind: "repository", paths: [] },
        title: "Keep both hosts available",
        statement,
        exceptions: [],
        risk: "low",
        conflict: "possible",
        confidence: "high",
        reasonIds: ["owner_stated_repository_rule"],
        replaces: [oldPath],
        ...durableInstruction,
      },
      coveredBy,
      decision: null,
      reasonIds: [],
    },
  };
}

/** A capture fixture whose store holds `oldRule` and `more`, as a migrated checkout's does. */
async function storeCaptureFixture(
  answers: Record<string, unknown> = { [digest(ownerTurn)]: planned({}) },
  more: Record<string, string> = {},
) {
  const base = await checkoutFixture(true, false, false, 0, 4);
  fixtures.push(base);
  const providerDirectory = resolve(base.directory, "capture-provider");
  await mkdir(providerDirectory, { recursive: true });
  const executable = resolve(providerDirectory, "claude");
  await copyFile(fixtureProvider, executable);
  await execute("chmod", ["0700", executable]);
  await activateEventWriter(base.root, 20);
  await migrateRulesToStore(base.root, new Map(Object.entries({ [oldRuleId]: oldRule, ...more })));
  await writeFile(
    resolve(providerDirectory, "instruction-capture-plan.json"),
    JSON.stringify(answers),
  );
  /** Runs before each call of the cycle, as another writer can. */
  let beforeCall = async (): Promise<void> => {};
  const cycle = () =>
    runInstructionCaptureCycle({
      storage: base.storage,
      provider: "claude",
      executable,
      admissionDirectory: base.admissionDirectory,
      signal: new AbortController().signal,
      liveWorkPending: async () => {
        await beforeCall();
        return false;
      },
      now: () => new Date(),
    });
  return {
    ...base,
    cycle,
    onEachCall: (run: () => Promise<void>) => void (beforeCall = run),
    sameWordsAnswer: (value: unknown) =>
      writeFile(resolve(providerDirectory, "same-words-plan.json"), JSON.stringify(value)),
    conflictAnswer: (value: unknown) =>
      writeFile(resolve(providerDirectory, "rule-conflict-plan.json"), JSON.stringify(value)),
    async calls(): Promise<Array<Record<string, unknown>>> {
      return (await readFile(resolve(providerDirectory, "instruction-capture-calls.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    async capture(said: { turn: string; at?: Date } = { turn: ownerTurn }) {
      await enqueueInstructionCapture({
        repositoryRoot: base.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn: said.turn,
        precedingAgentTurn: null,
        conversation: null,
        messageId: messageOf(said.turn),
        ...(said.at === undefined ? {} : { saidAt: said.at }),
        now: new Date(),
      });
      return cycle();
    },
  };
}

describe("capture judges a rule the owner's words reverse without naming it (ADR-0782)", () => {
  it("stores the statement with the held rule the check found reversed, sent without an ID", async () => {
    const f = await storeCaptureFixture();
    await f.conflictAnswer({
      schemaVersion: 2,
      sharedScope: true,
      olderRemains: [],
      relation: "contradict",
      citations: [
        { rule: "older", sentence: "Run Lervo on the Mac only." },
        { rule: "newer", sentence: statement },
      ],
    });
    expect(await f.capture()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate?.checkedSupersedes).toEqual([
      {
        ruleId: oldRuleId,
        olderContentHash: sha256(new TextEncoder().encode(oldRule)),
        reason: "newer_statement",
        evidenceRefs: expect.any(Array),
      },
    ]);
    expect(candidate?.checkedSupersedes?.[0]?.evidenceRefs).toHaveLength(3);
    // One governed call outside the share, and neither rule's ID reached the model.
    expect((await f.calls()).filter((call) => call.task === "owner_rule_conflict_check")).toEqual([
      { task: "owner_rule_conflict_check", ruleIdSent: false },
    ]);
    const usage = f.events
      .list({ limit: 1_000 })
      .filter(
        (event) =>
          event.type === "resource.usage.recorded" &&
          (event.payload as { stage?: unknown }).stage === "owner_rule_conflict_check",
      );
    expect(usage).toHaveLength(1);
  });

  it("forgets the superseded rule's source when the statement is applied to the store", async () => {
    const f = await storeCaptureFixture();
    await f.conflictAnswer({
      schemaVersion: 2,
      sharedScope: true,
      olderRemains: [],
      relation: "contradict",
      citations: [
        { rule: "older", sentence: "Run Lervo on the Mac only." },
        { rule: "newer", sentence: statement },
      ],
    });
    expect(await f.capture()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    // The old rule cites a section, so a later change of it would judge the rule again.
    await recordRuleSource(f.root, {
      ruleId: oldRuleId,
      statement: "Run Lervo on the Mac only.",
      exceptions: [],
      turns: [
        {
          turn: "Run Lervo on the Mac only.",
          precedingAgentTurn: null,
          messageId: null,
          saidAt: "2026-11-30T07:00:00.000Z",
          via: "terminal",
        },
      ],
      quotes: [],
      citedSections: [{ path: "docs/hosts.md", heading: "Hosts", contentHash: sha256("hosts") }],
      check: agreed("registered"),
      now: new Date(),
    });
    const kept = await readRuleSource(f.root, candidate!.ruleId);
    expect(kept).not.toBeNull();
    const applied = await applyDurableInstructionCandidate({
      repositoryRoot: f.root,
      candidateId: candidate!.candidateId,
      now: new Date(),
    });
    expect(applied).toMatchObject({ status: "applied", replacedPaths: [oldPath] });
    // The superseded rule is out of force, so nothing of it is kept; the statement keeps its own.
    expect(await readRuleSource(f.root, oldRuleId)).toBeNull();
    expect(await readRuleSource(f.root, candidate!.ruleId)).toEqual(kept);
  });

  it("stores the statement with why the check kept the held rule, which its version then records", async () => {
    const f = await storeCaptureFixture();
    expect(await f.capture()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate).toBeDefined();
    expect(candidate?.checkedSupersedes).toBeUndefined();
    expect(candidate?.checkedKept).toEqual([{ ruleId: oldRuleId, reason: "unrelated" }]);
    // The apply the resident runs later records the reason in the statement's own version.
    const store = await openKnowledgeStoreStorage(f.root);
    try {
      const applied = await applyDurableInstructionByRoute({
        storage: store,
        repositoryRoot: f.root,
        candidate: candidate!,
        now: new Date(),
      });
      expect(applied).toMatchObject({
        status: "applied",
        heldReplacementKept: [{ ruleId: oldRuleId, reason: "unrelated" }],
      });
      const ledger = readKnowledgeStore(store);
      expect(await readKnowledgeRuleProfile(store, ledger, candidate!.ruleId)).toMatchObject({
        heldKept: [{ ruleId: oldRuleId, reason: "unrelated" }],
      });
      expect(await readKnowledgeRuleProfile(store, ledger, oldRuleId)).toMatchObject({
        state: "active",
      });
    } finally {
      await store.close();
    }
  });

  it("keeps a rule the statement replaces only in part, and marks the replaced sentence", async () => {
    const more = "Report each run.";
    const partRuleId = `rule_${"c".repeat(24)}`;
    const partPath = `docs/instructions/generated/${partRuleId}.md`;
    const partRule = oldRule
      .replaceAll(oldRuleId, partRuleId)
      .replace("Run Lervo on the Mac only.", `Run Lervo on the Mac only. ${more}`);
    const f = await storeCaptureFixture(
      { [digest(ownerTurn)]: planned({ replaces: [partPath] }) },
      { [partRuleId]: partRule },
    );
    await f.conflictAnswer({
      schemaVersion: 2,
      sharedScope: true,
      olderRemains: [more],
      relation: "contradict",
      citations: [
        { rule: "older", sentence: "Run Lervo on the Mac only." },
        { rule: "newer", sentence: statement },
      ],
    });
    expect(await f.capture()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate?.checkedSupersedes).toBeUndefined();
    expect(candidate?.checkedReplacedParts).toEqual([
      {
        ruleId: partRuleId,
        olderContentHash: sha256(new TextEncoder().encode(partRule)),
        sentences: ["Run Lervo on the Mac only."],
        checkRef: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
      },
    ]);
    const store = await openKnowledgeStoreStorage(f.root);
    try {
      const applied = await applyDurableInstructionByRoute({
        storage: store,
        repositoryRoot: f.root,
        candidate: candidate!,
        now: new Date(),
      });
      // It is told as replaced in part, never as a rule the statement ended or left untouched.
      expect(applied).toMatchObject({
        status: "applied",
        partlyReplacedPaths: [partPath],
        replacedPaths: [],
        heldReplacementPaths: [],
      });
      const ledger = readKnowledgeStore(store);
      expect(await readKnowledgeRuleProfile(store, ledger, partRuleId)).toMatchObject({
        state: "active",
        replacedParts: [{ by: candidate!.ruleId, sentences: ["Run Lervo on the Mac only."] }],
      });
    } finally {
      await store.close();
    }
  });

  it("defers the capture, storing no candidate, when the provider cannot answer the check", async () => {
    const f = await storeCaptureFixture();
    await f.conflictAnswer({ quota: true });
    expect(await f.capture()).toMatchObject({
      status: "completed",
      instructionCandidateCount: 0,
      deferred: "knowledge_provider_paused",
    });
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
  });
});

describe("capture of a rule that ends one which had replaced part of another (ADR-1063)", () => {
  const eldestId = `rule_${"d".repeat(24)}`;
  const replaced = "Wait forty seconds.";
  const eldest = oldRule
    .replaceAll(oldRuleId, eldestId)
    .replace("Restrict work to one host", "Wait before a retry")
    .replace("Run Lervo on the Mac only.", `${replaced} Then say why.`);

  /** The statement ends `oldRule` by its title and holds nothing; `oldRule` had replaced a part. */
  async function scene() {
    const f = await storeCaptureFixture(
      { [digest(ownerTurn)]: planned({ title: "Restrict work to one host" }) },
      { [eldestId]: eldest },
    );
    const store = await openKnowledgeStoreStorage(f.root);
    try {
      await writeOwnerKnowledgeRule(store, {
        statementId: "statement-replaces-a-part",
        ruleId: oldRuleId,
        text: `${oldRule}\nWait sixty seconds.\n`,
        supersedes: [],
        checkedReplacedParts: [
          {
            ruleId: eldestId,
            olderContentHash: sha256(new TextEncoder().encode(eldest)),
            sentences: [replaced],
            checkRef: digest("a check"),
          },
        ],
      });
    } finally {
      await store.close();
    }
    return f;
  }

  it("judges the older rule too, and stores the statement with what it replaces there", async () => {
    const f = await scene();
    await f.conflictAnswer({
      schemaVersion: 2,
      sharedScope: true,
      olderRemains: ["Then say why."],
      relation: "contradict",
      citations: [
        { rule: "older", sentence: replaced },
        { rule: "newer", sentence: statement },
      ],
    });
    expect(await f.capture()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate).toMatchObject({
      checkedReplacedParts: [{ ruleId: eldestId, sentences: [replaced] }],
    });
    const store = await openKnowledgeStoreStorage(f.root);
    try {
      const applied = await applyDurableInstructionByRoute({
        storage: store,
        repositoryRoot: f.root,
        candidate: candidate!,
        now: new Date(),
      });
      // The plan holds neither rule, so both are named from what the store recorded.
      expect(applied).toMatchObject({
        status: "applied",
        replacedPaths: [oldPath],
        partlyReplacedPaths: [`docs/instructions/generated/${eldestId}.md`],
        heldReplacementPaths: [],
        returnedParts: [],
      });
    } finally {
      await store.close();
    }
  });

  it("does not judge the older rule when the statement says the later one again", async () => {
    const f = await scene();
    const cited = { path: "docs/hosts.md", heading: "Hosts" };
    await writeFile(resolve(f.root, cited.path), "# Policy\n\n## Hosts\n\nBoth hosts count.\n");
    const section = await readCitedSection(f.root, cited);
    if ("refusal" in section) throw new Error(section.refusal);
    await recordRuleSource(f.root, {
      ruleId: oldRuleId,
      statement: "Run Lervo on the Mac only.",
      exceptions: [],
      turns: [
        {
          turn: ownerTurn,
          precedingAgentTurn: null,
          messageId: null,
          saidAt: "2026-11-30T07:00:00.000Z",
          via: "terminal",
        },
      ],
      quotes: [],
      citedSections: [{ ...cited, contentHash: sha256("hosts") }],
      check: agreed("registered"),
      now: new Date(),
    });
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      citedSections: [section],
      restates: oldRuleId,
      now: new Date(),
    });
    await f.conflictAnswer({ quota: true });
    expect(await f.cycle()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    expect((await f.calls()).map((call) => call.task)).not.toContain("owner_rule_conflict_check");
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect(candidate).toMatchObject({ restates: oldPath });
  });

  it("defers the capture when the provider cannot answer that check", async () => {
    const f = await scene();
    await f.conflictAnswer({ quota: true });
    expect(await f.capture()).toMatchObject({
      instructionCandidateCount: 0,
      deferred: "knowledge_provider_paused",
    });
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
  });
});

describe("a rule from the same message that states one which also ends another (ADR-0979)", () => {
  /** The store holds the stated rule; `say` records that it came from the captured message. */
  async function scene() {
    const saidAt = new Date(Date.now() - 60_000);
    const f = await storeCaptureFixture(undefined, { [statedRuleId]: statedRule });
    await f.sameWordsAnswer({ "Keep both hosts available": { nearest: "Both hosts count" } });
    await f.conflictAnswer({
      schemaVersion: 2,
      sharedScope: true,
      olderRemains: [],
      relation: "repeat",
      citations: [
        { rule: "older", sentence: "Settle Mac and WSL conflicts and keep both hosts." },
        { rule: "newer", sentence: statement },
      ],
    });
    const say = () =>
      recordRuleSource(f.root, {
        ruleId: statedRuleId,
        statement: "Settle Mac and WSL conflicts and keep both hosts.",
        exceptions: [],
        turns: [
          {
            turn: ownerTurn,
            precedingAgentTurn: null,
            messageId: messageOf(ownerTurn),
            saidAt: saidAt.toISOString(),
            via: "app",
          },
        ],
        quotes: [],
        check: agreed("registered"),
        now: new Date(),
      });
    const tasks = async () =>
      (await f.calls())
        .map(({ task }) => task)
        .filter((task) => task !== "instruction_capture_assessment");
    /** The new rule ends the one that states it; the other rule it holds stays. */
    const endsTheStatedRule = async () => {
      const [candidate] = await listDurableInstructionCandidates(f.root);
      expect(candidate?.checkedSupersedes).toMatchObject([
        { ruleId: statedRuleId, reason: "merged" },
      ]);
      expect(candidate?.checkedKept).toMatchObject([{ ruleId: oldRuleId }]);
    };
    const read = () => f.capture({ turn: ownerTurn, at: saidAt });
    return { ...f, say, read, tasks, endsTheStatedRule };
  }

  it("is judged with the rules the statement holds, and ended in its version", async () => {
    const f = await scene();
    await f.say();
    expect(await f.read()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    await f.endsTheStatedRule();
    expect(await f.tasks()).toEqual([
      "durable_instruction_cross_check",
      "owner_rule_same_words_check",
      "owner_rule_conflict_check",
      "owner_rule_conflict_check",
    ]);
  });

  it("is found when another writer stores it while the held rule is judged", async () => {
    const f = await scene();
    let stored = false;
    // The call after the cross-check is the held rule's, so the first look already found nothing.
    f.onEachCall(async () => {
      if (stored || (await f.tasks().catch(() => [])).length === 0) return;
      stored = true;
      await f.say();
    });
    expect(await f.read()).toMatchObject({ instructionCandidateCount: 1, deferred: null });
    await f.endsTheStatedRule();
    expect(await f.tasks()).toEqual([
      "durable_instruction_cross_check",
      "owner_rule_conflict_check",
      "owner_rule_same_words_check",
      "owner_rule_conflict_check",
      "owner_rule_conflict_check",
    ]);
  });
});

describe("capture keeps what the check compared beside the rule (ADR-0959)", () => {
  const compared = (words: string, ruleText: string) => ({
    comparisons: [{ words, ruleText, judgment: "same" }],
  });
  const pairs = (words: string, ruleText: string) => ({
    verdict: "agree",
    comparison: {
      status: "compared",
      pairs: [{ words: { text: words, source: "owner_words" }, ruleText, judgment: "same" }],
    },
  });

  it("keeps it for a rule it stores, and tells no event of the owner's words", async () => {
    const words = "resolve Mac and WSL conflicts";
    const text = "Resolve Mac and WSL conflicts";
    const f = await storeCaptureFixture({
      [digest(ownerTurn)]: { ...planned({}), ...compared(words, text) },
    });
    expect(await f.capture()).toMatchObject({ instructionCandidateCount: 1 });
    const [candidate] = await listDurableInstructionCandidates(f.root);
    expect((await readRuleSource(f.root, candidate!.ruleId))?.checks).toMatchObject([
      { occasion: "registered", ...pairs(words, text) },
    ]);
    expect(JSON.stringify(candidate)).not.toContain(words);
    expect(JSON.stringify(f.storage.events.list())).not.toContain(words);
  });

  it("keeps it for a rule in force that the owner's words state again", async () => {
    const f = await storeCaptureFixture({
      [digest(AGAIN)]: {
        ...planned({ operation: "add", conflict: "covered", replaces: [] }, oldPath),
        ...compared("Lervo stays on the Mac.", "Run Lervo on the Mac only."),
      },
    });
    await f.capture({ turn: AGAIN });
    expect((await readRuleSource(f.root, oldRuleId))?.checks).toMatchObject([
      {
        occasion: "stated_again",
        ...pairs("Lervo stays on the Mac.", "Run Lervo on the Mac only."),
      },
    ]);
  });
});

describe("covered words date the stored rule they state again (ADR-0938)", () => {
  const OLDER = "Run Lervo on the Mac and on one more host.";

  it("takes the new time from the named rule in the store, so an older correction is held", async () => {
    const f = await storeCaptureFixture({
      [digest(AGAIN)]: planned(
        {
          operation: "add",
          title: "Mac only",
          statement: "Lervo stays on the Mac.",
          conflict: "covered",
          replaces: [],
        },
        oldPath,
      ),
      [digest(OLDER)]: planned({ title: "Restrict work to one host", statement: OLDER }),
    });
    expect(await f.capture({ turn: AGAIN })).toMatchObject({
      assessedCount: 1,
      instructionCandidateCount: 0,
    });
    const checks = (await f.calls()).filter(
      ({ task }) => task === "durable_instruction_cross_check",
    );
    expect(checks).toEqual([
      expect.objectContaining({ proposedRuleTitle: "Restrict work to one host" }),
    ]);
    expect((await readRuleSource(f.root, oldRuleId))?.ownerWords).toEqual([AGAIN]);

    const yesterday = new Date(Date.now() - 86_400_000);
    expect(await f.capture({ turn: OLDER, at: yesterday })).toMatchObject({
      instructionCandidateCount: 0,
    });
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await readHeldCaptures(f.root)).toEqual([
      expect.objectContaining({ reasonIds: ["later_owner_words_kept"] }),
    ]);
  });

  it("leaves a dormant rule without a new time", async () => {
    const f = await storeCaptureFixture({
      [digest(AGAIN)]: planned({ operation: "add", conflict: "covered", replaces: [] }, oldPath),
    });
    const store = await openKnowledgeStoreStorage(f.root);
    try {
      await changeKnowledgeRule(store, {
        ruleId: oldRuleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      });
    } finally {
      await store.close();
    }
    expect(await f.capture({ turn: AGAIN })).toMatchObject({ assessedCount: 1 });
    expect((await readInstructionCaptureState(f.root)).assessed.at(-1)?.coveredUnknown).toBe(
      "covered_rule_not_in_force",
    );
    expect(await readRuleSource(f.root, oldRuleId)).toBeNull();
  });
});
