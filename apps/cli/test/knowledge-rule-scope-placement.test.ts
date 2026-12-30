import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_RULE_SCOPE_GONE,
  knowledgeRuleEveryReply,
  sha256,
  type DurableInstructionPlan,
} from "@lervo/repository-knowledge";
import {
  deriveKnowledgeRuleScopeNow,
  placeKnowledgeRuleScopeAtWrite,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  recordKnowledgeRuleScopes,
  runKnowledgeRuleScopeCycle,
  withdrawKnowledgeRuleScope,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleScopeAsk,
  type KnowledgeRuleScopeNotPlacedReason,
  type KnowledgeRuleScopeRepository,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  markKnowledgeRuleTextForPlacement,
  readKnowledgeRuleScopeState,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-rule-scope-attempts.js";

import { runOwnerTurnCaptureWork } from "../../../packages/repository-knowledge-runtime/src/owner-turn-capture-work.js";
import { acquireKnowledgeProviderAdmission } from "../../../packages/repository-knowledge-runtime/src/provider-admission.js";

import { placeIntakeRuleScope } from "../src/durable-instruction-scope.js";
import { runKnowledgeCommand } from "../src/knowledge-command.js";
import { describeKnowledgeRuleScopeNotPlaced } from "../src/knowledge-rule-scope-not-placed.js";
import { runKnowledgeRules } from "../src/knowledge-store-command.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandIo,
  storeCommandRepository,
  whileGitCannotSearch,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-rule-scope-placement-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const craftId = STORE_COMMAND_RULE_ID;
const koreanId = `rule_${"b".repeat(24)}`;
const header =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    classification:\n      - repository-scope\n---\n\n";
const craft = `${header}# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard.\n`;
const korean = `${header}# Conversation language is Korean\n\nAll language in the conversation is Korean.\n`;

const map: KnowledgeRuleScopeRepository = {
  map: {
    areas: [
      { path: "apps/ade/", name: "@lervo/ade", description: null, files: [], filesGrouped: false },
    ],
    documents: [],
  },
  trackedPaths: ["apps/ade/src/app.tsx", "apps/cli/src/bin.ts"],
  head: "0".repeat(40),
  findTexts: async () => [],
};

/** Proposes `every_reply` with Korean, or the answer given, and counts each call's stage. */
function every(calls: string[], answer: "agree" | "low" | "fail" = "agree"): KnowledgeRuleScopeAsk {
  return async ({ stage }) => {
    calls.push(stage);
    if (answer === "fail") return { status: "failed" };
    if (stage === "check")
      return {
        status: "answered",
        value: { schemaVersion: 1, verdict: "agree", reasonIds: [], missedPaths: [] },
      };
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        reach: "every_reply",
        paths: [],
        actions: [],
        documents: [],
        language: { tag: "ko", quote: "All language in the conversation is Korean" },
        confidence: answer === "low" ? "low" : "high",
        probes: [],
      },
    };
  };
}

async function store<T>(
  root: string,
  read: (storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>) => Promise<T>,
) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await read(storage);
  } finally {
    await storage.close();
  }
}

const profileOf = (root: string, ruleId: string) =>
  store(root, (storage) => readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId));

async function stored() {
  const root = await storeCommandRepository(roots, craft);
  await migrateRulesToStore(
    root,
    new Map([
      [craftId, craft],
      [koreanId, korean],
    ]),
    stateDirectory,
  );
  return root;
}

describe("placing an owner rule's scope where it is written (ADR-0732)", () => {
  it("publishes a rule's text and the scope derived for it in one version, and leaves out a decision for another text", async () => {
    const root = await stored();
    const rewritten = korean.replace("is Korean.", "is Korean, without exception.");
    const calls: string[] = [];
    const placement = await placeKnowledgeRuleScopeAtWrite({
      repositoryRoot: root,
      ruleId: koreanId,
      text: rewritten,
      ask: every(calls),
      now: new Date("2026-12-06T00:00:00.000Z"),
      readRepository: async () => map,
    });
    expect(calls).toEqual(["derive", "check"]);
    if (placement?.status !== "placed") throw new Error(`not placed: ${placement?.status}`);
    const before = await store(root, async (storage) => readKnowledgeStore(storage).version);
    const decision = await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_placed",
        ruleId: koreanId,
        text: rewritten,
        supersedes: [],
        scope: placement.write,
      }),
    );
    expect(decision).toMatchObject({ outcome: "publish", version: before + 1 });
    const placed = await profileOf(root, koreanId);
    expect(placed.basedOn).toBe(sha256(new TextEncoder().encode(rewritten)));
    expect(placed.scopeDerivation).toMatchObject({ reachScheme: 2, reach: "every_reply" });
    expect(knowledgeRuleEveryReply(placed)).toBe(true);

    // A decision made for another text is never published with this one.
    const again = rewritten.replace("without exception", "with no exception");
    await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_other",
        ruleId: koreanId,
        text: again,
        supersedes: [],
        scope: placement.write,
      }),
    );
    expect((await profileOf(root, koreanId)).scopeDerivation).toBeUndefined();
  });

  it("leaves a rule not placed with the reason when Git cannot search or list the repository (ADR-1010)", async () => {
    const root = await stored();
    const calls: string[] = [];
    const ask: KnowledgeRuleScopeAsk = async (call) => {
      calls.push(call.stage);
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          reach: "narrower",
          paths: [{ glob: "apps/ade/**", quote: "every Lervo ADE surface" }],
          actions: [],
          documents: [],
          language: null,
          confidence: "high",
          probes: ["surface("],
        },
      };
    };
    const failing = async (): Promise<never> => {
      throw new Error("git stopped");
    };
    const placedWith = (readRepository: () => Promise<KnowledgeRuleScopeRepository>) =>
      placeKnowledgeRuleScopeAtWrite({
        repositoryRoot: root,
        ruleId: craftId,
        text: craft,
        ask,
        now: new Date("2026-12-06T00:00:00.000Z"),
        readRepository,
      });
    expect(await placedWith(failing)).toEqual({
      status: "not_placed",
      reason: "repository_unreadable",
    });
    expect(calls).toEqual([]);
    expect(await placedWith(async () => ({ ...map, findTexts: failing }))).toEqual({
      status: "not_placed",
      reason: "search_failed",
    });
    expect(calls).toEqual(["derive"]);
  });

  it("`rules derive` says a search failed, stores nothing, and names who derives the rule next (ADR-1010)", async () => {
    const root = await stored();
    await mkdir(resolve(root, "apps/ade"), { recursive: true });
    await writeFile(resolve(root, "apps/ade/app.ts"), "export {};\n");
    const git = (...words: string[]) =>
      promisify(execFile)("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...words,
      ]);
    await git("add", "apps");
    await git("commit", "-q", "-m", "fixture");
    const ask: KnowledgeRuleScopeAsk = async () => ({
      status: "answered",
      value: {
        schemaVersion: 1,
        reach: "narrower",
        paths: [{ glob: "apps/ade/**", quote: "every Lervo ADE surface" }],
        actions: [],
        documents: [],
        language: null,
        confidence: "high",
        probes: ["ADE surface"],
      },
    });
    const io = storeCommandIo(root);
    const exitCode = await whileGitCannotSearch(roots, () =>
      runKnowledgeCommand(["rules", "derive", craftId, "--provider", "claude"], io.value, {
        askKnowledgeRuleScope: () => ask,
      }),
    );
    expect(exitCode).toBe(1);
    expect(io.stdout.join("")).toBe(
      `search_failed: Lervo could not search the repository for what the scope of owner rule ${craftId} leaves out. Nothing changed; the knowledge resident derives it.\n`,
    );
    expect((await profileOf(root, craftId)).scopeDerivation).toBeUndefined();
  });

  it("`rules derive` starts each reason it stored nothing with that reason's code, in its own words", () => {
    const reasons: Record<KnowledgeRuleScopeNotPlacedReason, true> = {
      no_answer: true,
      search_failed: true,
      repository_unreadable: true,
      rule_changed: true,
      scope_taken_back: true,
      not_applied: true,
    };
    const said = Object.keys(reasons).map((reason) => {
      const text = describeKnowledgeRuleScopeNotPlaced(
        reason as KnowledgeRuleScopeNotPlacedReason,
        craftId,
      );
      expect(text.startsWith(`${reason}: `)).toBe(true);
      expect(text).toContain(craftId);
      return text.slice(reason.length);
    });
    expect(new Set(said).size).toBe(said.length);
  });

  it("derives only a text with no current decision, and reports an unsure or unanswered derivation", async () => {
    const root = await stored();
    const at = (text: string, ask: KnowledgeRuleScopeAsk, ruleId = koreanId) =>
      placeKnowledgeRuleScopeAtWrite({
        repositoryRoot: root,
        ruleId,
        text,
        ask,
        now: new Date("2026-12-06T00:00:00.000Z"),
        readRepository: async () => map,
      });
    const calls: string[] = [];
    // A text that names its own scope is never derived.
    const scoped = craft.replace(
      "      - repository-scope\n",
      "      - repository-scope\n    scope:\n      paths:\n        - apps/ade/**\n",
    );
    expect(await at(scoped, every(calls), craftId)).toEqual({ status: "stated" });
    expect(calls).toEqual([]);

    // An unsure judgment is a decision, stored as the resident stores one.
    const unsure = await at(korean, every(calls, "low"));
    expect(unsure).toMatchObject({
      status: "placed",
      write: { derivation: { outcome: "unsure", reasonIds: ["low_confidence"] } },
    });
    // No answer decides nothing; the rule is written without a scope and the resident derives it.
    expect(await at(korean, every([], "fail"))).toEqual({
      status: "not_placed",
      reason: "no_answer",
    });

    // The same text stated again keeps its current decision, with no call.
    const placed = await at(korean, every([]));
    if (placed?.status !== "placed") throw new Error("not placed");
    await store(root, (storage) =>
      recordKnowledgeRuleScopes(storage, [placed.write], new Date("2026-12-06T00:00:00.000Z")),
    );
    const none: string[] = [];
    expect(await at(korean, every(none))).toEqual({ status: "kept", due: null });
    expect(none).toEqual([]);
  });

  it("`rules derive` places a rule decided under the old reach now, and changes nothing for a rule not due", async () => {
    const root = await stored();
    const decidedAt = "2026-12-05T11:35:00.000Z";
    await store(root, async (storage) => {
      const hash = readKnowledgeStore(storage).items.get(koreanId)!.contentHash;
      await recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId: koreanId,
            scope: { paths: [], roles: [], phases: [], actions: [] },
            documents: [],
            derivation: {
              basedOn: hash,
              outcome: "derived",
              reasonIds: [],
              grounds: [],
              evidenceRefs: [],
              by: "lervo",
              decidedAt,
            },
          },
        ],
        new Date(decidedAt),
      );
    });
    expect(knowledgeRuleEveryReply(await profileOf(root, koreanId))).toBe(false);

    const derive = (
      args: string[],
      io: ReturnType<typeof storeCommandIo>,
      ask: () => KnowledgeRuleScopeAsk,
    ) =>
      runKnowledgeCommand(["rules", "derive", koreanId, ...args], io.value, {
        askKnowledgeRuleScope: ask,
      });
    const missing = storeCommandIo(root);
    expect(await derive([], missing, () => every([]))).toBe(1);
    expect(missing.stderr.join("")).toContain("--provider");

    const calls: string[] = [];
    const ask = () => every(calls);
    const derived = storeCommandIo(root);
    expect(await derive(["--provider", "claude"], derived, ask)).toBe(0);
    expect(derived.stdout.join("")).toContain(`Placed owner rule ${koreanId} in every_reply`);
    expect(calls).toEqual(["derive", "check"]);
    const placed = await profileOf(root, koreanId);
    expect(placed.scopeDerivation).toMatchObject({ reachScheme: 2, reach: "every_reply" });
    expect(knowledgeRuleEveryReply(placed)).toBe(true);

    const shown = storeCommandIo(root);
    expect(await runKnowledgeRules(["show", koreanId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toContain("placed in every_reply");

    // Placed now: nothing is due, so nothing is called or changed.
    const again = storeCommandIo(root);
    expect(await derive(["--provider", "claude", "--json"], again, ask)).toBe(0);
    expect(JSON.parse(again.stdout.join(""))).toMatchObject({
      ruleId: koreanId,
      version: null,
      scope: { status: "kept" },
      due: null,
    });
    expect(calls).toEqual(["derive", "check"]);
  });

  it("never reports a placement the store dropped because the rule changed while it was derived (Bora, F1)", async () => {
    const root = await stored();
    const changed = korean.replace("is Korean.", "is Korean, without exception.");
    // The rule's text changes while its check runs, as a second intake could within the calls.
    const racing: KnowledgeRuleScopeAsk = async (call) => {
      if (call.stage === "check")
        await store(root, (storage) =>
          writeOwnerKnowledgeRule(storage, {
            statementId: "kcan_race",
            ruleId: koreanId,
            text: changed,
            supersedes: [],
          }),
        );
      return every([])(call);
    };
    const io = storeCommandIo(root);
    expect(
      await runKnowledgeCommand(
        ["rules", "derive", koreanId, "--provider", "claude", "--json"],
        io.value,
        { askKnowledgeRuleScope: () => racing },
      ),
    ).toBe(1);
    const printed = io.stdout.join("");
    expect(printed).not.toContain("Placed");
    expect(JSON.parse(printed)).toMatchObject({
      version: null,
      scope: { status: "not_placed", reasonIds: ["rule_changed"] },
    });
    const profile = await profileOf(root, koreanId);
    expect(profile.basedOn).toBe(sha256(new TextEncoder().encode(changed)));
    expect(profile.scopeDerivation).toBeUndefined();
    expect(knowledgeRuleEveryReply(profile)).toBe(false);
  });

  it("applies a captured rule before the scope cycle, which places it only with an admitted call (Bora, F2)", async () => {
    const root = await stored();
    const changed = korean.replace("is Korean.", "is Korean, without exception.");
    const storage = await openProjectStorage(root);
    let work;
    try {
      work = await runOwnerTurnCaptureWork({
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => true,
        // No provider can be admitted: every background call this cycle is deferred.
        executable: resolve(root, "no-provider"),
        applyOwnerStatedInstructions: async () => {
          await store(root, (knowledge) =>
            writeOwnerKnowledgeRule(knowledge, {
              statementId: "kcan_captured",
              ruleId: koreanId,
              text: changed,
              supersedes: [],
            }),
          );
        },
      });
    } finally {
      await storage.close();
    }
    // The applied rule is in the store, due for derivation, and waits for an admitted call.
    expect(work.ruleScope).toMatchObject({ status: "completed", derived: 0, unsure: 0 });
    expect((work.ruleScope as { waiting: number }).waiting).toBeGreaterThanOrEqual(1);
    const profile = await profileOf(root, koreanId);
    expect(profile.basedOn).toBe(sha256(new TextEncoder().encode(changed)));
    expect(profile.state).toBe("active");
    expect(profile.scopeDerivation).toBeUndefined();
  });

  it("derives no scope in an intake that leaves the apply to another host's resident (Orin, finding 2)", async () => {
    const root = await stored();
    const calls: string[] = [];
    const plan = {
      ruleId: koreanId,
      operations: [{ content: korean.replace("is Korean.", "is Korean, always.") }],
    } as unknown as DurableInstructionPlan;
    const args = {
      repositoryRoot: root,
      provider: "claude" as const,
      plan,
      now: new Date("2026-12-06T00:00:00.000Z"),
      ask: () => every(calls),
    };
    expect(await placeIntakeRuleScope({ ...args, applies: false })).toBeNull();
    expect(calls).toEqual([]);
    expect(await placeIntakeRuleScope({ ...args, applies: true })).toMatchObject({
      status: "placed",
    });
    expect(calls).toEqual(["derive", "check"]);
  });

  it("places a just-captured rule within one cycle while a turn runs and the share goes to another class (ADR-0733, ADR-0810)", async () => {
    const root = await stored();
    const admissionDirectory = await mkdtemp(resolve(tmpdir(), "lervo-placement-admission-"));
    roots.push(admissionDirectory);
    const cycleAt = (ask: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
      withProject(root, (storage) =>
        runKnowledgeRuleScopeCycle(
          {
            storage,
            provider: "claude",
            signal: new AbortController().signal,
            liveWorkPending: async () => true,
            now: () => new Date("2026-12-06T09:00:00.000Z"),
          },
          { readRepository: async () => map, ask },
        ),
      );
    // Both rules were placed before; the owner now restates one, as capture stores it.
    await cycleAt(() => every([]));
    const captured = korean.replace("is Korean.", "is Korean, without exception.");
    await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_captured_now",
        ruleId: koreanId,
        text: captured,
        supersedes: [],
      }),
    );
    // Applying the captured statement without a scope marks its text for placement.
    await markKnowledgeRuleTextForPlacement(
      root,
      koreanId,
      sha256(new TextEncoder().encode(captured)),
    );
    // Two minutes ago capture took the share while owner-turn work in another repository asked and
    // was refused; that work now waits between retries, so no request is queued, yet the open share
    // goes to its class first (ADR-0810) and a call that is not a placement yields to it.
    const asked = new Date(Date.now() - 2 * 60_000);
    const spent = await acquireKnowledgeProviderAdmission({
      repositoryRoot: root,
      provider: "claude",
      liveWorkPending: async () => true,
      directory: admissionDirectory,
      now: () => asked,
    });
    await expect(
      acquireKnowledgeProviderAdmission({
        repositoryRoot: `${root}-other`,
        provider: "claude",
        liveWorkPending: async () => true,
        directory: admissionDirectory,
        shareClass: "owner_turns",
        now: () => asked,
      }),
    ).rejects.toMatchObject({ code: "knowledge_foreground_yield" });
    await spent!.release();
    await expect(
      acquireKnowledgeProviderAdmission({
        repositoryRoot: root,
        provider: "claude",
        liveWorkPending: async () => true,
        directory: admissionDirectory,
      }),
    ).rejects.toMatchObject({ code: "knowledge_foreground_yield" });
    const calls: string[] = [];
    // Each call goes through the host's real admission, as the resident's governed call does.
    const admitted = (): KnowledgeRuleScopeAsk => async (call) => {
      const admission = await acquireKnowledgeProviderAdmission({
        repositoryRoot: root,
        provider: "claude",
        liveWorkPending: async () => true,
        directory: admissionDirectory,
        ...(call.placement === true ? { purpose: "owner_rule_placement" as const } : {}),
      }).catch((error: { code?: string }) => {
        if (error.code === "knowledge_foreground_yield") return null;
        throw error;
      });
      if (admission === null) return { status: "deferred" };
      try {
        calls.push(`${call.stage}${call.placement === true ? ":placement" : ""}`);
        return await every([])(call);
      } finally {
        await admission.release();
      }
    };
    expect(await cycleAt(admitted)).toMatchObject({ status: "completed", derived: 1 });
    expect(calls).toEqual(["derive:placement", "check:placement"]);
    const placed = await profileOf(root, koreanId);
    expect(placed.basedOn).toBe(sha256(new TextEncoder().encode(captured)));
    expect(knowledgeRuleEveryReply(placed)).toBe(true);
  });

  it("makes at most two calls outside the share for one marked rule text (ADR-0733)", async () => {
    const root = await stored();
    await markCurrentTexts(root, [craftId, koreanId]);
    const placements: boolean[] = [];
    const failing = (): KnowledgeRuleScopeAsk => async (call) => {
      placements.push(call.placement === true);
      return { status: "failed" };
    };
    // A failed proposal ends its cycle, so each cycle makes one call.
    for (let cycle = 0; cycle < 5; cycle += 1) await scopeCycle(root, failing);
    // Two rules, each with two calls outside the share; every later call takes the share.
    expect(placements).toEqual([true, true, true, true, false]);
  });

  it("places outside the share only a text an applied statement marked, never a stale scope or an old rule (Bora, F1)", async () => {
    const root = await stored();
    // The Korean rule's scope went stale: it was decided once, so it is not new.
    await store(root, async (storage) => {
      const hash = readKnowledgeStore(storage).items.get(koreanId)!.contentHash;
      await recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId: koreanId,
            scope: { paths: [], roles: [], phases: [], actions: [] },
            documents: [],
            derivation: {
              basedOn: hash,
              outcome: "unsure",
              reachScheme: 2,
              reasonIds: [KNOWLEDGE_RULE_SCOPE_GONE],
              grounds: [],
              evidenceRefs: [],
              by: "lervo",
              decidedAt: "2026-12-05T00:00:00.000Z",
            },
          },
        ],
        new Date("2026-12-05T00:00:00.000Z"),
      );
    });
    // Even marked, a text with a decision is no placement; the craft rule is old and unmarked.
    await markCurrentTexts(root, [koreanId]);
    const seen: string[] = [];
    const record =
      (rule: { ruleId: string }): KnowledgeRuleScopeAsk =>
      async (call) => {
        seen.push(`${rule.ruleId.slice(5, 8)}:${call.stage}:${call.placement === true}`);
        return { status: "deferred" };
      };
    await scopeCycle(root, record);
    expect(seen).toEqual(["aaa:derive:false"]);
    // A text the owner just stated, and its statement marked, is placed outside the share.
    const stated = craft.replace("craft standard.", "finished craft standard.");
    await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_stated",
        ruleId: craftId,
        text: stated,
        supersedes: [],
      }),
    );
    await markCurrentTexts(root, [craftId]);
    seen.length = 0;
    await scopeCycle(root, record);
    expect(seen).toEqual(["aaa:derive:true"]);
  });

  it("counts a placement call only when it ran: a deferral that never started costs nothing (Bora, F3)", async () => {
    const root = await stored();
    await markCurrentTexts(root, [koreanId]);
    const onlyKorean = (ask: KnowledgeRuleScopeAsk) => (rule: { ruleId: string }) =>
      rule.ruleId === koreanId ? ask : async () => ({ status: "deferred" as const });
    const placements: boolean[] = [];
    const deferred = onlyKorean(async (call) => {
      placements.push(call.placement === true);
      return { status: "deferred" };
    });
    for (let cycle = 0; cycle < 3; cycle += 1) await scopeCycle(root, deferred);
    expect(placements).toEqual([true, true, true]);
    expect((await readKnowledgeRuleScopeState(root)).placements[koreanId]?.calls).toBe(0);
    const attempted = onlyKorean(async () => ({ status: "deferred", attempted: true }));
    await scopeCycle(root, attempted);
    expect((await readKnowledgeRuleScopeState(root)).placements[koreanId]?.calls).toBe(1);
  });

  it("keeps the count of placement calls spent in a cycle that failed (Bora, F4)", async () => {
    const root = await stored();
    await markCurrentTexts(root, [koreanId]);
    const breaking =
      (rule: { ruleId: string }): KnowledgeRuleScopeAsk =>
      async (call) => {
        if (rule.ruleId !== koreanId) return { status: "deferred" };
        if (call.stage === "check") throw new Error("the host stopped");
        return every([])(call);
      };
    await expect(scopeCycle(root, breaking)).rejects.toThrow("the host stopped");
    expect((await readKnowledgeRuleScopeState(root)).placements[koreanId]?.calls).toBe(2);
    // A placement would go first; now the rules go in their usual order, through the share.
    const first: string[] = [];
    await scopeCycle(root, (rule) => async (call) => {
      first.push(`${rule.ruleId.slice(5, 8)}:${call.placement === true}`);
      return { status: "deferred" };
    });
    expect(first).toEqual(["aaa:false"]);
  });

  describe("a derived scope taken back (ADR-0994)", () => {
    const derive = (root: string, calls: string[], answer?: "agree" | "low" | "fail") =>
      deriveKnowledgeRuleScopeNow({
        repositoryRoot: root,
        ruleId: koreanId,
        ask: every(calls, answer),
        now: new Date("2026-12-26T09:00:00.000Z"),
        readRepository: async () => map,
      });
    async function takenBack(by: "lervo" | "owner") {
      const root = await stored();
      await derive(root, []);
      await store(root, (storage) =>
        withdrawKnowledgeRuleScope(storage, {
          ruleId: koreanId,
          restorer: by === "lervo" ? { by, evidenceRefs: [`sha256:${"e".repeat(64)}`] } : { by },
        }),
      );
      expect((await profileOf(root, koreanId)).scopeDerivation?.outcome).toBe("withdrawn");
      return root;
    }

    it("is decided again by rules derive when Lervo took it back, never by the resident", async () => {
      const root = await takenBack("lervo");
      const asked: string[] = [];
      await scopeCycle(root, (rule) => async (call) => {
        asked.push(rule.ruleId);
        return every([])(call);
      });
      expect(asked).not.toContain(koreanId);
      const calls: string[] = [];
      const { placement, version } = await derive(root, calls);
      expect(placement.status).toBe("placed");
      expect(version).not.toBeNull();
      expect(calls).toEqual(["derive", "check"]);
      const profile = await profileOf(root, koreanId);
      expect(profile.scopeDerivation).toMatchObject({ outcome: "derived", by: "lervo" });
      expect(knowledgeRuleEveryReply(profile)).toBe(true);
      // The decision is current now, so asking once more changes nothing.
      expect((await derive(root, calls)).placement).toEqual({ status: "kept", due: null });
      expect(calls).toHaveLength(2);
    });

    it("stays taken back when the derivation gives no answer", async () => {
      const root = await takenBack("lervo");
      const { placement } = await derive(root, [], "fail");
      expect(placement).toEqual({ status: "not_placed", reason: "no_answer" });
      expect((await profileOf(root, koreanId)).scopeDerivation?.outcome).toBe("withdrawn");
    });

    it("stays the owner's decision when the owner took it back", async () => {
      const root = await takenBack("owner");
      const calls: string[] = [];
      expect((await derive(root, calls)).placement).toEqual({ status: "kept", due: null });
      expect(calls).toEqual([]);
      expect((await profileOf(root, koreanId)).scopeDerivation).toMatchObject({
        outcome: "withdrawn",
        by: "owner",
      });
    });

    const takeBack = (root: string, by: "lervo" | "owner") =>
      store(root, (storage) =>
        withdrawKnowledgeRuleScope(storage, {
          ruleId: koreanId,
          restorer: by === "lervo" ? { by, evidenceRefs: [`sha256:${"f".repeat(64)}`] } : { by },
        }),
      );
    /** Answers like `every`, after `meanwhile` ran once while the check was asked. */
    const during =
      (meanwhile: () => Promise<unknown>): KnowledgeRuleScopeAsk =>
      async (call) => {
        if (call.stage === "check") await meanwhile();
        return every([])(call);
      };

    it("becomes the owner's decision when the owner takes back what Lervo did, and Lervo never takes it over (Bora, A)", async () => {
      const root = await takenBack("lervo");
      expect((await takeBack(root, "owner"))?.version).toEqual(expect.any(Number));
      const owners = (await profileOf(root, koreanId)).scopeDerivation;
      expect(owners).toMatchObject({ outcome: "withdrawn", by: "owner" });
      expect(await takeBack(root, "owner")).toBeNull();
      expect(await takeBack(root, "lervo")).toBeNull();
      const calls: string[] = [];
      expect((await derive(root, calls)).placement).toEqual({ status: "kept", due: null });
      expect(calls).toEqual([]);
      expect((await profileOf(root, koreanId)).scopeDerivation).toEqual(owners);
    });

    it("stands over a decision rules derive was still making when it was taken back (Bora, B)", async () => {
      const root = await takenBack("lervo");
      const attempt = (await readKnowledgeRuleScopeState(root)).attempts[koreanId];
      const io = storeCommandIo(root);
      expect(
        await runKnowledgeCommand(["rules", "derive", koreanId, "--provider", "claude"], io.value, {
          askKnowledgeRuleScope: () => during(() => takeBack(root, "owner")),
        }),
      ).toBe(1);
      expect(io.stdout.join("")).toContain("was taken back while it was derived");
      const profile = await profileOf(root, koreanId);
      expect(profile.scopeDerivation).toMatchObject({ outcome: "withdrawn", by: "owner" });
      expect(profile.documents).toEqual([]);
      // Nothing was stored, so no attempt is recorded for the decision that was left out.
      expect((await readKnowledgeRuleScopeState(root)).attempts[koreanId]).toEqual(attempt);
    });

    it.each(["owner", "lervo"] as const)(
      "stands over a decision the resident was still making when the %s took it back",
      async (by) => {
        const root = await stored();
        let raced = false;
        const racing = (rule: { ruleId: string }) =>
          rule.ruleId === koreanId
            ? during(async () => {
                raced = true;
                await derive(root, []);
                await takeBack(root, by);
              })
            : every([]);
        const result = await scopeCycle(root, racing);
        expect(raced).toBe(true);
        expect(result).toMatchObject({ status: "completed", dropped: 1 });
        expect((await profileOf(root, koreanId)).scopeDerivation).toMatchObject({
          outcome: "withdrawn",
          by,
        });
      },
    );
  });

  it("keeps a mark for a rule stored while rules derive read the store (Bora, #1260 at 3754ddf99)", async () => {
    const root = await stored();
    const newId = `rule_${"c".repeat(24)}`;
    const newText = korean.replace("# Conversation language is Korean", "# Replies stay in Korean");
    const result = await deriveKnowledgeRuleScopeNow({
      repositoryRoot: root,
      ruleId: koreanId,
      ask: every([]),
      now: new Date("2026-12-06T09:00:00.000Z"),
      // Between its read of the store and of the attempt record, intake stores and marks a rule.
      readRepository: async () => {
        await store(root, (storage) =>
          writeOwnerKnowledgeRule(storage, {
            statementId: "kcan_during_derive",
            ruleId: newId,
            text: newText,
            supersedes: [],
          }),
        );
        await markCurrentTexts(root, [newId]);
        return map;
      },
    });
    expect(result.placement.status).toBe("placed");
    expect((await readKnowledgeRuleScopeState(root)).placements[newId]).toEqual({
      contentHash: sha256(new TextEncoder().encode(newText)),
      calls: 0,
    });
  });

  it("keeps a newer mark for a rule restated in new words while a cycle ran (Orin, #1260)", async () => {
    const root = await stored();
    await markCurrentTexts(root, [koreanId]);
    const restated = korean.replace("is Korean.", "is Korean in every reply.");
    let wrote = false;
    // The cycle's first call is the marked rule's; intake restates it and marks the new text then.
    const restating = (): KnowledgeRuleScopeAsk => async () => {
      if (!wrote) {
        wrote = true;
        await store(root, (storage) =>
          writeOwnerKnowledgeRule(storage, {
            statementId: "kcan_restated",
            ruleId: koreanId,
            text: restated,
            supersedes: [],
          }),
        );
        await markCurrentTexts(root, [koreanId]);
      }
      return { status: "failed" };
    };
    await scopeCycle(root, restating);
    // The failed call counted against the old text, never the new one, whose mark stays whole.
    expect((await readKnowledgeRuleScopeState(root)).placements[koreanId]).toEqual({
      contentHash: sha256(new TextEncoder().encode(restated)),
      calls: 0,
    });
  });

  it("keeps a mark intake left for a new rule while a cycle or rules derive ran (Orin, #1260)", async () => {
    const root = await stored();
    const newId = `rule_${"c".repeat(24)}`;
    const newText = korean.replace("# Conversation language is Korean", "# Replies stay in Korean");
    // Intake stores a new rule and marks it while the resident's cycle is in its first call.
    let wrote = false;
    const intakeDuringCall = (): KnowledgeRuleScopeAsk => async () => {
      if (!wrote) {
        wrote = true;
        await store(root, (storage) =>
          writeOwnerKnowledgeRule(storage, {
            statementId: "kcan_new_rule",
            ruleId: newId,
            text: newText,
            supersedes: [],
          }),
        );
        await markCurrentTexts(root, [newId]);
      }
      return { status: "deferred" };
    };
    await scopeCycle(root, intakeDuringCall);
    expect((await readKnowledgeRuleScopeState(root)).placements[newId]?.calls).toBe(0);
    // The next cycle places it first, outside the share.
    const first: string[] = [];
    await scopeCycle(root, (rule) => async (call) => {
      first.push(`${rule.ruleId.slice(5, 8)}:${call.placement === true}`);
      return { status: "deferred" };
    });
    expect(first).toEqual(["ccc:true"]);
    // rules derive, run while intake marks another new rule, keeps that mark too.
    const otherId = `rule_${"d".repeat(24)}`;
    const marking = (): KnowledgeRuleScopeAsk => async (call) => {
      if (call.stage === "derive") {
        await store(root, (storage) =>
          writeOwnerKnowledgeRule(storage, {
            statementId: "kcan_other_rule",
            ruleId: otherId,
            text: newText.replace("Replies stay", "Answers stay"),
            supersedes: [],
          }),
        );
        await markCurrentTexts(root, [otherId]);
      }
      return every([])(call);
    };
    const io = storeCommandIo(root);
    expect(
      await runKnowledgeCommand(["rules", "derive", newId, "--provider", "claude"], io.value, {
        askKnowledgeRuleScope: marking,
      }),
    ).toBe(0);
    expect((await readKnowledgeRuleScopeState(root)).placements[otherId]?.calls).toBe(0);
  });
});

async function withProject<T>(
  root: string,
  use: (storage: Awaited<ReturnType<typeof openProjectStorage>>) => Promise<T>,
): Promise<T> {
  const storage = await openProjectStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

function scopeCycle(root: string, ask: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk) {
  return withProject(root, (storage) =>
    runKnowledgeRuleScopeCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => true,
        now: () => new Date("2026-12-06T09:00:00.000Z"),
      },
      { readRepository: async () => map, ask },
    ),
  );
}

/** Marks each rule's current text, as applying the owner's statement of it does. */
async function markCurrentTexts(root: string, ruleIds: string[]): Promise<void> {
  const hashes = await store(root, async (storage) => {
    const ledger = readKnowledgeStore(storage);
    return ruleIds.map((ruleId) => [ruleId, ledger.items.get(ruleId)!.contentHash] as const);
  });
  for (const [ruleId, hash] of hashes) await markKnowledgeRuleTextForPlacement(root, ruleId, hash);
}
