import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  readDeliverableKnowledgeRules,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  recordKnowledgeRuleScopes,
  runKnowledgeRuleScopeCycle,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleScopeAsk,
  type KnowledgeRuleScopeRepository,
} from "@lervo/repository-knowledge-runtime";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_RULE_SCOPE_GONE,
  selectKnowledgeDelivery,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runKnowledgeRules } from "../src/knowledge-store-command.js";
import { formatRuleScope } from "../src/knowledge-store-format.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-rule-scope-state-"));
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
const craft = `${header}# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard. Write these as rules in the ADE design system.\n`;
const korean = `${header}# Use Korean for owner-facing responses.\n\nRespond to the owner in Korean.\n`;
const designSystem = "docs/specifications/execution/product-surfaces/ade-design-system.md";

const map: KnowledgeRuleScopeRepository = {
  map: {
    areas: [
      { path: "apps/ade/", name: "@lervo/ade", description: null, files: [], filesGrouped: false },
    ],
    documents: [{ path: designSystem, title: "ADE design system" }],
  },
  trackedPaths: ["apps/ade/src/app.tsx", "apps/cli/src/bin.ts", designSystem],
  head: "0".repeat(40),
  findTexts: async () => [],
};

/** A provider that proposes by rule and agrees, and counts its calls. */
function provider(calls: string[]): (rule: { ruleId: string }) => KnowledgeRuleScopeAsk {
  return (rule) =>
    async ({ stage }) => {
      calls.push(`${rule.ruleId.slice(5, 8)}:${stage}`);
      if (stage === "check")
        return {
          status: "answered",
          value: { schemaVersion: 1, verdict: "agree", reasonIds: [], missedPaths: [] },
        };
      const everyReply = rule.ruleId === koreanId;
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          reach: everyReply ? "every_reply" : "narrower",
          paths: everyReply ? [] : [{ glob: "apps/ade/**", quote: "every Lervo ADE surface" }],
          actions: [],
          documents: everyReply ? [] : [{ path: designSystem, quote: "the ADE design system" }],
          language: everyReply ? { tag: "ko", quote: "Respond to the owner in Korean" } : null,
          confidence: "high",
          probes: everyReply ? [] : ["ADE surface"],
        },
      };
    };
}

async function cycle(
  root: string,
  ask: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk,
  at: { now?: string; repository?: KnowledgeRuleScopeRepository } = {},
) {
  const storage = await openProjectStorage(root);
  try {
    return await runKnowledgeRuleScopeCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => new Date(at.now ?? "2026-12-04T00:00:00.000Z"),
      },
      {
        openStore: (where) => openKnowledgeStoreStorage(where, { home: stateDirectory }),
        readRepository: async () => at.repository ?? map,
        ask,
      },
    );
  } finally {
    await storage.close();
  }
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

const searchFailed = "Lervo could not search the repository for a rule's scope.";
const findTexts: KnowledgeRuleScopeRepository["findTexts"] = async () => {
  throw new Error("git stopped");
};

/** Path rules whose search fails, one for each digit, and a last rule that needs no search. */
async function searchFailingFor(digits: string[]) {
  const root = await storeCommandRepository(roots, craft);
  await migrateRulesToStore(
    root,
    new Map([
      ...digits.map((digit) => [`rule_${digit.repeat(24)}`, craft] as const),
      [koreanId, korean] as const,
    ]),
    stateDirectory,
  );
  return { root, failing: { ...map, findTexts } };
}

/** The repository after one more commit that added a document. */
const afterCommit = (commit: number): KnowledgeRuleScopeRepository => {
  const path = `docs/specifications/note-${commit}.md`;
  return {
    ...map,
    map: { ...map.map, documents: [...map.map.documents, { path, title: `Note ${commit}` }] },
    trackedPaths: [...map.trackedPaths, path],
  };
};

/** Answers each proposal and defers each check, so a proposal is held. */
const deferringChecks =
  (calls: string[]): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
  (rule) =>
  async (call) =>
    call.stage === "check" ? { status: "deferred" } : provider(calls)(rule)(call);

const profileOf = (root: string, ruleId: string) =>
  store(root, (storage) => readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId));

describe("deriving owner rule scope in the store (rule lifecycle, Deriving scope)", () => {
  it("derives every rule once, in one version, and delivers the path rule only on its paths", async () => {
    const root = await stored();
    const calls: string[] = [];
    const before = await store(root, async (storage) => readKnowledgeStore(storage).version);
    expect(await cycle(root, provider(calls))).toMatchObject({
      status: "completed",
      derived: 2,
      unsure: 0,
      waiting: 0,
      version: before + 1,
    });
    // Every proposal needs its check, every_reply included (ADR-0729).
    expect(calls.sort()).toEqual(["aaa:check", "aaa:derive", "bbb:check", "bbb:derive"]);
    const rules = await store(root, (storage) => readDeliverableKnowledgeRules(storage, root));
    const ade = rules.rules.find((rule) => rule.ruleId === craftId)!;
    expect(ade.scope.paths).toEqual(["apps/ade/**"]);
    expect(ade.documents).toEqual([designSystem]);
    // The rule's text and ID never change.
    expect(ade.text).toBe(craft);
    const language = rules.rules.find((rule) => rule.ruleId === koreanId)!;
    expect(language).toMatchObject({ everyReply: true, fixedLanguage: "ko" });
    expect(ade.everyReply).toBe(false);
    const placed = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), koreanId),
    );
    expect(placed.scopeDerivation).toMatchObject({ reachScheme: 2, reach: "every_reply" });
    const placedShown = storeCommandIo(root);
    expect(await runKnowledgeRules(["show", koreanId], placedShown.value)).toBe(0);
    expect(placedShown.stdout.join("")).toContain(
      "Scope: every action, and every reply: placed in every_reply, so it ends each prompt and tool answer.",
    );
    expect(placedShown.stdout.join("")).toContain('language:ko: "Respond to the owner in Korean"');
    // Nothing is due again for the same texts.
    expect(await cycle(root, provider(calls))).toEqual({ status: "idle" });

    const shown = storeCommandIo(root);
    expect(await runKnowledgeRules(["show", craftId], shown.value)).toBe(0);
    const text = shown.stdout.join("");
    expect(text).toContain("Scope: paths apps/ade/**.");
    expect(text).toContain(`Documents it names: ${designSystem}`);
    expect(text).toContain('apps/ade/**: "every Lervo ADE surface"');
    expect(text).toContain(`undo: \`lervo knowledge rules restore ${craftId} --scope\``);
  });

  it("keeps repository scope with a visible notice when the check disagrees", async () => {
    const root = await stored();
    const disagree: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk = (rule) => async (call) =>
      call.stage === "check"
        ? {
            status: "answered",
            value: {
              schemaVersion: 1,
              verdict: "disagree",
              reasonIds: ["misses_governed_work"],
              missedPaths: [],
            },
          }
        : provider([])(rule)(call);
    expect(await cycle(root, disagree)).toMatchObject({ derived: 0, unsure: 2 });
    const profile = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
    );
    expect(profile.scope.paths).toEqual([]);
    expect(profile.documents).toEqual([]);
    expect(profile.scopeDerivation).toMatchObject({
      outcome: "unsure",
      reasonIds: ["check_disagreed", "check_misses_governed_work"],
    });
    const shown = storeCommandIo(root);
    expect(await runKnowledgeRules(["show", craftId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toContain(
      "Notice: the derivation was unsure (check_disagreed, check_misses_governed_work), so the rule keeps the scope its text names.",
    );
  });

  it("stores nothing for a deferred call, and waits", async () => {
    const root = await stored();
    const before = await store(root, async (storage) => readKnowledgeStore(storage).version);
    expect(await cycle(root, () => async () => ({ status: "deferred" }))).toMatchObject({
      status: "completed",
      derived: 0,
      unsure: 0,
      waiting: 2,
      version: null,
    });
    expect(await store(root, async (storage) => readKnowledgeStore(storage).version)).toBe(before);
  });

  it("counts a decision the store dropped, because its rule changed during the check, apart from unchanged ones", async () => {
    const root = await stored();
    const rewritten = korean.replace("in Korean.", "in Korean, always.");
    const calls: string[] = [];
    const racing = (rule: { ruleId: string }): KnowledgeRuleScopeAsk => {
      const ask = provider(calls)(rule);
      return async (call) => {
        if (rule.ruleId === koreanId && call.stage === "check")
          await store(root, (storage) =>
            writeOwnerKnowledgeRule(storage, {
              statementId: "kcan_cycle_race",
              ruleId: koreanId,
              text: rewritten,
              supersedes: [],
            }),
          );
        return ask(call);
      };
    };
    expect(await cycle(root, racing)).toMatchObject({
      status: "completed",
      derived: 1,
      unchanged: 0,
      dropped: 1,
    });
    const profile = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), koreanId),
    );
    expect(profile.scopeDerivation).toBeUndefined();
  });

  it("takes a derived scope back with restore --scope and does not derive that text again", async () => {
    const root = await stored();
    await cycle(root, provider([]));
    const restored = storeCommandIo(root);
    expect(
      await runKnowledgeRules(
        ["restore", craftId, "--scope", "--evidence", `sha256:${"e".repeat(64)}`],
        restored.value,
      ),
    ).toBe(0);
    expect(restored.stdout.join("")).toContain("derived scope");
    const profile = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
    );
    expect(profile.scope.paths).toEqual([]);
    expect(profile.scopeDerivation).toMatchObject({ outcome: "withdrawn", by: "lervo" });
    const shown = storeCommandIo(root);
    expect(await runKnowledgeRules(["show", craftId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toContain(
      `Decide it again with lervo knowledge rules derive ${craftId} --provider <codex|claude>.`,
    );
    expect(
      formatRuleScope(craftId, {
        ...profile,
        scopeDerivation: { ...profile.scopeDerivation!, by: "owner" },
      }),
    ).toContain("the owner took a derived scope back; this text is not derived again.");
    expect(await cycle(root, provider([]))).toEqual({ status: "idle" });
  });

  it("keeps the derived scope when the owner states the same text again, and derives a new text", async () => {
    const root = await stored();
    await cycle(root, provider([]));
    await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_same",
        ruleId: craftId,
        text: craft,
        supersedes: [],
      }),
    );
    const same = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
    );
    expect(same.scope.paths).toEqual(["apps/ade/**"]);
    const rewritten = craft.replace("one craft standard.", "one finished craft standard.");
    await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_new",
        ruleId: craftId,
        text: rewritten,
        supersedes: [],
      }),
    );
    const calls: string[] = [];
    expect(await cycle(root, provider(calls))).toMatchObject({ derived: 1 });
    expect(calls).toContain("aaa:derive");
  });

  it("falls back to every action when a derived scope's files are gone, then derives it again (review of #1060, B1)", async () => {
    const root = await stored();
    await cycle(root, provider([]));
    const moved: KnowledgeRuleScopeRepository = {
      ...map,
      trackedPaths: ["apps/studio/src/app.tsx", "apps/cli/src/bin.ts", designSystem],
      head: "1".repeat(40),
    };
    // The provider is not reachable this cycle; the rule still applies everywhere at once.
    expect(
      await cycle(root, () => async () => ({ status: "deferred" }), { repository: moved }),
    ).toMatchObject({ unsure: 1 });
    const fallback = await store(root, (storage) => readDeliverableKnowledgeRules(storage, root));
    const ade = fallback.rules.find((rule) => rule.ruleId === craftId)!;
    expect(ade.scope.paths).toEqual([]);
    expect(
      selectKnowledgeDelivery({
        header: "v",
        rules: [ade],
        trigger: { kind: "write", paths: ["apps/studio/src/app.tsx"] },
        actor: { role: null, phase: null },
        session: EMPTY_KNOWLEDGE_DELIVERY_SESSION,
        characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      }).loadedRuleIds,
    ).toEqual([craftId]);
    const shown = storeCommandIo(root);
    expect(await runKnowledgeRules(["show", craftId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toContain("scope_paths_gone");
    // The next cycle derives it again on the moved files.
    const calls: string[] = [];
    await cycle(root, provider(calls), { repository: moved });
    expect(calls).toContain("aaa:derive");
  });

  it("derives an unsure judgment again only on new inputs after 7 days, and publishes nothing unchanged (review of #1060, B2)", async () => {
    const root = await stored();
    const disagree: (calls: string[]) => (rule: { ruleId: string }) => KnowledgeRuleScopeAsk =
      (calls) => (rule) => async (call) =>
        call.stage === "check"
          ? {
              status: "answered",
              value: {
                schemaVersion: 1,
                verdict: "disagree",
                reasonIds: ["misses_governed_work"],
                missedPaths: [],
              },
            }
          : provider(calls)(rule)(call);
    await cycle(root, disagree([]));
    const digest = async () =>
      store(
        root,
        async (storage) => (await readDeliverableKnowledgeRules(storage, root)).deliverySetDigest,
      );
    const before = await digest();
    // Eight days later, on the same repository: the judgment stands and nothing is asked.
    const calls: string[] = [];
    expect(await cycle(root, disagree(calls), { now: "2026-12-12T00:00:00.000Z" })).toEqual({
      status: "idle",
    });
    expect(calls).toEqual([]);
    // A new document the same day is a new input, but a judgment waits 7 days since its last
    // attempt, so the repository's daily document changes do not draw it again.
    const grown: KnowledgeRuleScopeRepository = {
      ...map,
      map: { ...map.map, documents: [...map.map.documents, { path: "docs/new.md", title: "New" }] },
      trackedPaths: [...map.trackedPaths, "docs/new.md"],
    };
    expect(await cycle(root, disagree(calls), { repository: grown })).toEqual({ status: "idle" });
    expect(calls).toEqual([]);
    // Eight days later on the new inputs, it is derived again, and the same answer publishes no
    // version, so no session is asked to acknowledge again.
    const later = { repository: grown, now: "2026-12-12T00:00:00.000Z" };
    expect(await cycle(root, disagree(calls), later)).toMatchObject({
      unsure: 0,
      unchanged: 2,
      version: null,
    });
    expect(calls).toContain("aaa:derive");
    expect(await digest()).toBe(before);
    // Its attempt is recorded, so the same inputs are not asked again.
    expect(await cycle(root, disagree([]), { ...later, now: "2026-12-21T00:00:00.000Z" })).toEqual({
      status: "idle",
    });
  });

  it("publishes no version when a decision derived again differs only in who answered", async () => {
    const root = await stored();
    const version = (cliVersion: string) => ({
      provider: "claude",
      models: [cliVersion],
      cliVersion,
    });
    const disagreeing =
      (cliVersion: string): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
      (rule) =>
      async (call) => {
        const answer: Awaited<ReturnType<KnowledgeRuleScopeAsk>> =
          call.stage === "check"
            ? {
                status: "answered",
                value: {
                  schemaVersion: 1,
                  verdict: "disagree",
                  reasonIds: ["misses_governed_work"],
                  missedPaths: [],
                },
              }
            : await provider([])(rule)(call);
        return answer.status === "answered" ? { ...answer, source: version(cliVersion) } : answer;
      };
    expect(await cycle(root, disagreeing("1.0.0"))).toMatchObject({ unsure: 2 });
    const later = {
      repository: {
        ...map,
        map: {
          ...map.map,
          documents: [...map.map.documents, { path: "docs/new.md", title: "New" }],
        },
        trackedPaths: [...map.trackedPaths, "docs/new.md"],
      },
      now: "2026-12-12T00:00:00.000Z",
    };
    expect(await cycle(root, disagreeing("2.0.0"), later)).toMatchObject({
      status: "completed",
      unsure: 0,
      unchanged: 2,
      version: null,
    });
    // The record still names who answered the decision the store holds.
    const profile = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
    );
    expect(profile.scopeDerivation?.answeredBy).toEqual([
      { stage: "derive", ...version("1.0.0") },
      { stage: "check", ...version("1.0.0") },
    ]);
  });

  it("derives an unsure judgment made on the old map again at once, and stores it with the map scheme (ADR-0729)", async () => {
    const root = await stored();
    const disagree: (calls: string[]) => (rule: { ruleId: string }) => KnowledgeRuleScopeAsk =
      (calls) => (rule) => async (call) =>
        call.stage === "check"
          ? {
              status: "answered",
              value: {
                schemaVersion: 1,
                verdict: "disagree",
                reasonIds: ["misses_governed_work"],
                missedPaths: [],
              },
            }
          : provider(calls)(rule)(call);
    await cycle(root, disagree([]));
    const profile = () =>
      store(root, async (storage) =>
        readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
      );
    // The same decision made on a map that listed no area's files differs from the stored one only
    // in its map scheme, and is stored as a new version (Bora's review of #1290).
    const current = await profile();
    const { mapScheme: _oldMap, ...onOldMap } = current.scopeDerivation!;
    const old = await store(root, (storage) =>
      recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId: craftId,
            scope: current.scope,
            documents: current.documents ?? [],
            derivation: onOldMap,
          },
        ],
        new Date("2026-12-04T00:00:00.000Z"),
      ),
    );
    expect(old.version).not.toBeNull();
    // The same day: no 7-day wait, because the map now shows where work lives.
    const calls: string[] = [];
    expect(await cycle(root, disagree(calls))).toMatchObject({ status: "completed" });
    expect(calls).toContain("aaa:derive");
    expect((await profile()).scopeDerivation).toMatchObject({ outcome: "unsure", mapScheme: 2 });
    // Decided on the new map, the judgment waits for new inputs again.
    expect(await cycle(root, disagree([]))).toEqual({ status: "idle" });
  });

  it("derives a scope that names actions under their old meaning again at once, and stores the action scheme (ADR-0856)", async () => {
    const root = await stored();
    await cycle(root, provider([]));
    const profile = () =>
      store(root, async (storage) =>
        readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
      );
    const current = await profile();
    expect(current.scopeDerivation).toMatchObject({ outcome: "derived", actionScheme: 2 });
    // A derived release scope decided before ADR-0856 never covered the assign that decides it.
    const { actionScheme: _old, ...beforeActions } = current.scopeDerivation!;
    await store(root, (storage) =>
      recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId: craftId,
            scope: { paths: [], roles: [], phases: [], actions: ["release"] },
            documents: [],
            derivation: beforeActions,
          },
        ],
        new Date("2026-12-04T00:00:00.000Z"),
      ),
    );
    const calls: string[] = [];
    expect(await cycle(root, provider(calls))).toMatchObject({ status: "completed" });
    expect(calls).toContain("aaa:derive");
    expect((await profile()).scopeDerivation).toMatchObject({
      outcome: "derived",
      actionScheme: 2,
    });
    // Decided under the new meaning, it is not derived again.
    expect(await cycle(root, provider([]))).toEqual({ status: "idle" });
  });

  /**
   * A provider that scopes the Korean rule to the release act and, with `unsure`, has the check
   * disagree with the craft rule's proposal; otherwise `provider`.
   */
  const releaseScoped =
    (calls: string[], unsure = false): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
    (rule) =>
    async (call) => {
      if (unsure && rule.ruleId === craftId && call.stage === "check") {
        calls.push("aaa:check");
        return {
          status: "answered",
          value: {
            schemaVersion: 1,
            verdict: "disagree",
            reasonIds: ["misses_governed_work"],
            missedPaths: [],
          },
        };
      }
      if (rule.ruleId !== koreanId || call.stage !== "derive") return provider(calls)(rule)(call);
      calls.push("bbb:derive");
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          reach: "narrower",
          paths: [],
          actions: [{ action: "release", quote: "Respond to the owner in Korean" }],
          documents: [],
          language: null,
          confidence: "high",
          probes: [],
        },
      };
    };

  /** Stores the Korean rule's decision again as one made before ADR-0856: no action scheme. */
  async function beforeActionScheme(root: string) {
    const current = await store(root, async (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), koreanId),
    );
    expect(current.scope.actions.length).toBeGreaterThan(0);
    const { actionScheme: _old, ...derivation } = current.scopeDerivation!;
    const old = await store(root, (storage) =>
      recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId: koreanId,
            scope: current.scope,
            documents: current.documents ?? [],
            derivation,
          },
        ],
        new Date("2026-12-04T00:00:00.000Z"),
      ),
    );
    expect(old.version).not.toBeNull();
  }

  it("stores the action scheme when the action scope derived again is the same, and then idles (ADR-0856)", async () => {
    const root = await stored();
    await cycle(root, releaseScoped([]));
    await beforeActionScheme(root);
    const calls: string[] = [];
    expect(await cycle(root, releaseScoped(calls))).toMatchObject({ status: "completed" });
    expect(calls).toContain("bbb:derive");
    const after = await store(root, async (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), koreanId),
    );
    // The scope is the one stored before; only the scheme it was decided under is new.
    expect(after.scopeDerivation).toMatchObject({ outcome: "derived", actionScheme: 2 });
    expect(await cycle(root, releaseScoped([]))).toEqual({ status: "idle" });
  });

  it("derives an action scope decided under the old meaning before a retry (ADR-0856)", async () => {
    const root = await stored();
    await cycle(root, releaseScoped([], true));
    await beforeActionScheme(root);
    // Eight days later on new inputs, the craft rule's unsure judgment is due as a retry too.
    const grown: KnowledgeRuleScopeRepository = {
      ...map,
      map: { ...map.map, documents: [...map.map.documents, { path: "docs/new.md", title: "New" }] },
      trackedPaths: [...map.trackedPaths, "docs/new.md"],
    };
    const calls: string[] = [];
    await cycle(root, releaseScoped(calls, true), {
      repository: grown,
      now: "2026-12-12T00:00:00.000Z",
    });
    // The Korean rule sorts after the craft rule, so only the due order puts its derivation first.
    expect(calls.filter((call) => call.endsWith(":derive"))).toEqual(["bbb:derive", "aaa:derive"]);
  });

  it("holds a proposal whose check could not run, and checks it on the next call without proposing again", async () => {
    // The resident gives a cycle one provider call: the proposal takes it, and the check waits.
    const root = await stored();
    const calls: string[] = [];
    // One call for the whole cycle, whichever rule spends it.
    const oneCall = (): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) => {
      let spent = false;
      return (rule) => async (call) => {
        if (spent) return { status: "deferred" };
        spent = true;
        return provider(calls)(rule)(call);
      };
    };
    const first = await cycle(root, oneCall());
    expect(first).toMatchObject({ status: "completed", derived: 0, version: null });
    expect(calls).toEqual(["aaa:derive"]);
    const second = await cycle(root, oneCall());
    // The held proposal's check took this cycle's call; the rule is derived, not proposed again.
    expect(calls).toEqual(["aaa:derive", "aaa:check"]);
    expect(second).toMatchObject({ derived: 1 });
    const profile = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
    );
    expect(profile.scope.paths).toEqual(["apps/ade/**"]);
    expect(profile.scopeDerivation?.evidenceRefs).toHaveLength(2);
    // The next rule, placed in every_reply, needs its check too (ADR-0729): two more cycles.
    await cycle(root, oneCall());
    await cycle(root, oneCall());
    expect(calls).toEqual(["aaa:derive", "aaa:check", "bbb:derive", "bbb:check"]);
    expect(await cycle(root, oneCall())).toEqual({ status: "idle" });
  });

  /** The craft rule's proposal names a text; its check adds the area where the text was found. */
  const probing =
    (calls: string[], sent: unknown[]): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
    (rule) =>
    async (call) => {
      if (rule.ruleId !== craftId) return { status: "deferred" };
      const answer = await provider(calls)(rule)(call);
      if (answer.status !== "answered") return answer;
      if (call.stage === "derive")
        return { ...answer, value: { ...(answer.value as object), probes: ["surface("] } };
      sent.push(call.request.probeHits);
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          verdict: "disagree",
          reasonIds: ["misses_governed_work"],
          missedPaths: [{ glob: "apps/cli/**", quote: "every Lervo ADE surface" }],
        },
      };
    };

  it("shows the check where the proposal's texts occur outside its scope, and takes the area it names (ADR-1010)", async () => {
    const root = await stored();
    const sent: unknown[] = [];
    const searched: (readonly string[])[] = [];
    const repository: KnowledgeRuleScopeRepository = {
      ...map,
      findTexts: async (texts) => {
        searched.push(texts);
        return [
          { text: "surface(", path: "apps/ade/src/app.tsx", lines: 4 },
          { text: "surface(", path: "apps/cli/src/bin.ts", lines: 2 },
        ];
      },
    };
    await cycle(root, probing([], sent), { repository });
    expect(searched).toEqual([["surface("]]);
    expect(sent).toEqual([
      [
        {
          area: "(top level)",
          text: "surface(",
          lines: 2,
          fileCount: 1,
          files: ["apps/cli/src/bin.ts"],
        },
      ],
    ]);
    const profile = await store(root, async (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
    );
    expect(profile.scope.paths).toEqual(["apps/ade/**", "apps/cli/**"]);
    expect(profile.scopeDerivation).toMatchObject({ outcome: "derived", probeScheme: 2 });
  });

  it("searches nothing for a scope that has no paths (ADR-1010)", async () => {
    const root = await stored();
    const searched: (readonly string[])[] = [];
    const sent: unknown[] = [];
    const repository: KnowledgeRuleScopeRepository = {
      ...map,
      findTexts: async (texts) => {
        searched.push(texts);
        return [{ text: "surface(", path: "apps/cli/src/bin.ts", lines: 2 }];
      },
    };
    await cycle(
      root,
      (rule) => async (call) => {
        const answer = await provider([])(rule)(call);
        if (rule.ruleId === craftId) return answer;
        if (call.stage === "check") sent.push(call.request.probeHits);
        if (answer.status !== "answered" || call.stage === "check") return answer;
        return { ...answer, value: { ...(answer.value as object), probes: ["surface("] } };
      },
      { repository },
    );
    expect(sent).toEqual([[]]);
    // Only the craft rule has paths, so only its text is searched.
    expect(searched).toEqual([["ADE surface"]]);
  });

  it("keeps a scope whose proposal named nothing to search for, says so, and derives it again after 7 days (ADR-1010)", async () => {
    const root = await stored();
    const sent: unknown[] = [];
    const naming =
      (calls: string[], probes: string[]): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
      (rule) =>
      async (call) => {
        const answer = await provider(calls)(rule)(call);
        if (rule.ruleId !== craftId) return answer;
        if (call.stage === "check") sent.push(call.request.probeHits);
        if (answer.status !== "answered" || call.stage === "check") return answer;
        return { ...answer, value: { ...(answer.value as object), probes } };
      };
    const profile = () =>
      store(root, async (storage) =>
        readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
      );
    const calls: string[] = [];
    const derivations = () => calls.filter((call) => call === "aaa:derive").length;
    // The only text is too long to search, so nothing is searched and the proposal still stands.
    await cycle(root, naming(calls, ["x".repeat(81)]), { now: "2026-12-04T00:00:00.000Z" });
    expect(sent).toEqual([null]);
    const unsearched = await profile();
    expect(unsearched.scope.paths).toEqual(["apps/ade/**"]);
    expect(unsearched.scopeDerivation).toMatchObject({
      outcome: "derived",
      leftOutUnsearched: true,
    });
    const notice = "whether this rule also governs files outside these paths is unknown";
    expect(formatRuleScope(craftId, unsearched)).toContain(notice);

    await cycle(root, naming(calls, []), { now: "2026-12-10T23:59:00.000Z" });
    expect(derivations()).toBe(1);
    // The same decision again stores no version, and still waits 7 days before the next.
    await cycle(root, naming(calls, []), { now: "2026-12-11T00:00:00.000Z" });
    expect(derivations()).toBe(2);
    await cycle(root, naming(calls, []), { now: "2026-12-11T00:01:00.000Z" });
    expect(derivations()).toBe(2);
    await cycle(root, naming(calls, ["ADE surface"]), { now: "2026-12-18T00:00:00.000Z" });
    expect(derivations()).toBe(3);
    // Searched and found nowhere: a list with nothing in it, and no notice.
    expect(sent).toEqual([null, null, []]);
    const searched = await profile();
    expect(searched.scopeDerivation?.leftOutUnsearched).toBeUndefined();
    expect(formatRuleScope(craftId, searched)).not.toContain(notice);
    await cycle(root, naming(calls, []), { now: "2027-01-18T00:00:00.000Z" });
    expect(derivations()).toBe(3);
  });

  it("stores the probe scheme when a scope derived again is the same, and then idles (ADR-1010)", async () => {
    const root = await stored();
    await cycle(root, provider([]));
    const profile = () =>
      store(root, async (storage) =>
        readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), craftId),
      );
    const current = await profile();
    const { probeScheme: _searched, ...derivation } = current.scopeDerivation!;
    await store(root, (storage) =>
      recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId: craftId,
            scope: current.scope,
            documents: current.documents ?? [],
            derivation,
          },
        ],
        new Date("2026-12-04T00:00:00.000Z"),
      ),
    );
    expect((await profile()).scopeDerivation?.probeScheme).toBeUndefined();
    const calls: string[] = [];
    expect(await cycle(root, provider(calls))).toMatchObject({ status: "completed", derived: 1 });
    expect(calls).toEqual(["aaa:derive", "aaa:check"]);
    expect((await profile()).scopeDerivation?.probeScheme).toBe(2);
    expect(await cycle(root, provider([]))).toEqual({ status: "idle" });
  });

  it("reports a failed search, keeps the proposal, and runs only the check once the search works (ADR-1010)", async () => {
    const root = await stored();
    const calls: string[] = [];
    const failing: KnowledgeRuleScopeRepository = {
      ...map,
      findTexts: async () => {
        throw new Error("git stopped");
      },
    };
    await expect(cycle(root, probing(calls, []), { repository: failing })).rejects.toThrow(
      "Lervo could not search the repository for a rule's scope.",
    );
    // No check ran on a search that did not finish, and nothing was decided.
    expect(calls).toEqual(["aaa:derive"]);
    // The rule that was not asked yet goes first; the held one then needs only its check.
    await cycle(root, provider(calls));
    expect(calls).toEqual(["aaa:derive", "bbb:derive", "bbb:check", "aaa:check"]);
  });

  it("decides the other rules while one rule's search keeps failing, and asks for its proposal once (ADR-1010)", async () => {
    const root = await stored();
    const calls: string[] = [];
    const failing: KnowledgeRuleScopeRepository = {
      ...map,
      findTexts: async () => {
        throw new Error("git stopped");
      },
    };
    const failure = "Lervo could not search the repository for a rule's scope.";
    await expect(cycle(root, provider(calls), { repository: failing })).rejects.toThrow(failure);
    expect(calls).toEqual(["aaa:derive", "bbb:derive", "bbb:check"]);
    const placed = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), koreanId),
    );
    expect(placed.scopeDerivation?.outcome).toBe("derived");
    await expect(cycle(root, provider(calls), { repository: failing })).rejects.toThrow(failure);
    expect(calls).toHaveLength(3);
  });

  it("decides a rule that needs no search however many others wait for one that fails, and asks for each proposal once (ADR-1010)", async () => {
    const { root, failing } = await searchFailingFor(["0", "1", "2", "3", "a"]);
    const calls: string[] = [];
    for (let turn = 0; turn < 3; turn += 1)
      await expect(cycle(root, provider(calls), { repository: failing })).rejects.toThrow(
        searchFailed,
      );
    const proposals = ["000", "111", "222", "333", "aaa", "bbb"].map((id) => `${id}:derive`);
    expect([...calls].sort()).toEqual([...proposals, "bbb:check"].sort());
    expect((await profileOf(root, koreanId)).scopeDerivation?.outcome).toBe("derived");
    // Once the search works, each held one runs only its check.
    calls.length = 0;
    for (let turn = 0; turn < 2; turn += 1) await cycle(root, provider(calls));
    expect([...calls].sort()).toEqual(
      ["000", "111", "222", "333", "aaa"].map((id) => `${id}:check`),
    );
  });

  it("tries each failed search again in turn, the one tried longest ago first (ADR-1010)", async () => {
    const digits = ["0", "1", "2", "3", "4", "a"];
    const { root, failing } = await searchFailingFor(digits);
    const searched: string[] = [];
    const naming: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk = (rule) => async (call) => {
      const answer = await provider([])(rule)(call);
      if (answer.status !== "answered" || rule.ruleId === koreanId) return answer;
      return { ...answer, value: { ...(answer.value as object), probes: [rule.ruleId] } };
    };
    const repository: KnowledgeRuleScopeRepository = {
      ...failing,
      findTexts: async (texts) => {
        searched.push(...texts);
        return failing.findTexts(texts);
      },
    };
    for (const hour of ["00", "01", "02", "03"])
      await expect(
        cycle(root, naming, { repository, now: `2026-12-04T${hour}:00:00.000Z` }),
      ).rejects.toThrow(searchFailed);
    for (const digit of digits)
      expect(
        searched.filter((text) => text === `rule_${digit.repeat(24)}`).length,
        digit,
      ).toBeGreaterThanOrEqual(2);
  });

  it("keeps a held proposal while commits change the repository's files, a failed search or not (ADR-1010)", async () => {
    const root = await stored();
    const calls: string[] = [];
    /** One answered call in each cycle; the provider defers the rest. */
    const once = (): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) => {
      let left = 1;
      return (rule) => async (call) => {
        if (left === 0) return { status: "deferred" };
        left -= 1;
        return provider(calls)(rule)(call);
      };
    };
    for (let commit = 0; commit < 6; commit += 1)
      await cycle(root, once(), { repository: { ...afterCommit(commit), findTexts } }).catch(
        (error: Error) => expect(error.message).toBe(searchFailed),
      );
    expect(calls).toEqual(["aaa:derive", "bbb:derive", "bbb:check"]);

    // The search works again, and commits keep arriving while the check waits for a call.
    for (let commit = 6; commit < 9; commit += 1)
      await cycle(root, deferringChecks(calls), { repository: afterCommit(commit) });
    expect(calls).toHaveLength(3);
    await cycle(root, provider(calls), { repository: afterCommit(9) });
    expect(calls.slice(3)).toEqual(["aaa:check"]);
    expect((await profileOf(root, craftId)).scope.paths).toEqual(["apps/ade/**"]);
  });

  it("proposes again when the files a held proposal names are gone, and does not call the rule unsure (ADR-1010)", async () => {
    const root = await stored();
    const calls: string[] = [];
    await cycle(root, deferringChecks(calls));
    expect(calls).toEqual(["aaa:derive"]);
    const moved: KnowledgeRuleScopeRepository = {
      ...map,
      trackedPaths: ["apps/desk/src/app.tsx", "apps/cli/src/bin.ts", designSystem],
    };
    await cycle(
      root,
      (rule) => async (call) => {
        const answer = await provider(calls)(rule)(call);
        if (rule.ruleId !== craftId || call.stage === "check" || answer.status !== "answered")
          return answer;
        const paths = [{ glob: "apps/desk/**", quote: "every Lervo ADE surface" }];
        return { ...answer, value: { ...(answer.value as object), paths } };
      },
      { repository: moved },
    );
    expect(calls.slice(1, 3)).toEqual(["aaa:derive", "aaa:check"]);
    const profile = await profileOf(root, craftId);
    expect(profile.scopeDerivation?.outcome).toBe("derived");
    expect(profile.scope.paths).toEqual(["apps/desk/**"]);
  });

  it("widens a stale scope while its held proposal waits for a call (ADR-1010)", async () => {
    const root = await stored();
    await cycle(root, provider([]));
    const { probeScheme: _searched, ...derivation } = (await profileOf(root, craftId))
      .scopeDerivation!;
    const { scope, documents } = await profileOf(root, craftId);
    await store(root, (storage) =>
      recordKnowledgeRuleScopes(
        storage,
        [{ ruleId: craftId, scope, documents: documents ?? [], derivation }],
        new Date("2026-12-04T00:00:00.000Z"),
      ),
    );
    await cycle(root, deferringChecks([]));
    await cycle(root, () => async () => ({ status: "deferred" }), {
      repository: { ...map, trackedPaths: ["apps/cli/src/bin.ts", designSystem] },
    });
    const profile = await profileOf(root, craftId);
    expect(profile.scope.paths).toEqual([]);
    expect(profile.scopeDerivation).toMatchObject({
      outcome: "unsure",
      reasonIds: [KNOWLEDGE_RULE_SCOPE_GONE],
    });
  });

  it.each([
    ["made on other instructions", { instructionsDigest: `sha256:${"0".repeat(64)}` }],
    ["an older version held", { instructionsDigest: undefined, inputsDigest: "sha256:0" }],
  ])("drops a held proposal %s, and proposes again (ADR-1010)", async (_name, changed) => {
    const root = await stored();
    const calls: string[] = [];
    await cycle(root, deferringChecks(calls));
    const path = resolve(root, ".lervo/state/knowledge/rule-scope-attempts.json");
    const state = JSON.parse(await readFile(path, "utf8")) as { held: Record<string, object> };
    Object.assign(state.held[craftId]!, changed);
    await writeFile(path, JSON.stringify(state));
    await cycle(root, provider(calls));
    expect(calls.slice(1)).toEqual(["aaa:derive", "aaa:check", "bbb:derive", "bbb:check"]);
  });

  it("records who proposed a held scope and who checked it later, and unknown where a call did not say", async () => {
    const root = await stored();
    const version = (cliVersion: string) => ({
      provider: "claude",
      models: [cliVersion],
      cliVersion,
    });
    // The proposal's call ran on one version and its check, a cycle later, on another.
    const told =
      (
        cliVersion: string,
        defer: "derive" | "check",
      ): ((rule: { ruleId: string }) => KnowledgeRuleScopeAsk) =>
      (rule) =>
      async (call) => {
        if (call.stage === defer || rule.ruleId !== craftId) return { status: "deferred" };
        const answer = await provider([])(rule)(call);
        return answer.status === "answered" ? { ...answer, source: version(cliVersion) } : answer;
      };
    await cycle(root, told("1.0.0", "check"));
    await cycle(root, told("2.0.0", "derive"));
    const answeredBy = async (ruleId: string) =>
      (
        await store(root, (storage) =>
          readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId),
        )
      ).scopeDerivation?.answeredBy;
    expect(await answeredBy(craftId)).toEqual([
      { stage: "derive", ...version("1.0.0") },
      { stage: "check", ...version("2.0.0") },
    ]);
    const lines = async (ruleId: string) => {
      const shown = storeCommandIo(root);
      expect(await runKnowledgeRules(["show", ruleId], shown.value)).toBe(0);
      return shown.stdout.join("");
    };
    expect(await lines(craftId)).toContain(
      "  Proposed by: provider claude, model 1.0.0, CLI version 1.0.0\n  Checked by: provider claude, model 2.0.0, CLI version 2.0.0\n",
    );
    await cycle(root, provider([]));
    expect(await lines(koreanId)).toContain(
      "  Proposed by: provider unknown, model unknown, CLI version unknown\n",
    );
    const unknown = { provider: null, models: [], cliVersion: null };
    expect(await answeredBy(koreanId)).toEqual([
      { stage: "derive", ...unknown },
      { stage: "check", ...unknown },
    ]);
  });

  it("drops a held proposal whose source does not read, and proposes again", async () => {
    const root = await stored();
    const calls: string[] = [];
    const deferCheck: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk =
      (rule) => async (call) =>
        call.stage === "check" ? { status: "deferred" } : provider(calls)(rule)(call);
    await cycle(root, deferCheck);
    expect(calls).toEqual(["aaa:derive"]);
    const path = resolve(root, ".lervo/state/knowledge/rule-scope-attempts.json");
    const state = JSON.parse(await readFile(path, "utf8")) as {
      held: Record<string, { source?: unknown }>;
    };
    state.held[craftId]!.source = { provider: "claude", models: "1.0.0", cliVersion: null };
    await writeFile(path, JSON.stringify(state));
    await cycle(root, provider(calls));
    expect(calls.slice(1)).toEqual(["aaa:derive", "aaa:check", "bbb:derive", "bbb:check"]);
  });

  it("drops a held proposal once the rule's text changes, and proposes again", async () => {
    const root = await stored();
    const calls: string[] = [];
    const deferCheck: (rule: { ruleId: string }) => KnowledgeRuleScopeAsk =
      (rule) => async (call) =>
        call.stage === "check" ? { status: "deferred" } : provider(calls)(rule)(call);
    await cycle(root, deferCheck);
    expect(calls).toEqual(["aaa:derive"]);
    await store(root, (storage) =>
      writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_rewrite",
        ruleId: craftId,
        text: craft.replace("one craft standard.", "one finished craft standard."),
        supersedes: [],
      }),
    );
    await cycle(root, provider(calls));
    expect(calls.slice(1)).toEqual(["aaa:derive", "aaa:check", "bbb:derive", "bbb:check"]);
  });

  it("derives a decision made under the old repository reach at once, and keeps an old narrower one (ADR-0729)", async () => {
    const root = await stored();
    const decidedAt = "2026-12-04T00:00:00.000Z";
    const scheme1 = (ruleId: string, paths: string[]) => ({
      ruleId,
      scope: { paths, roles: [], phases: [], actions: [] },
      documents: [],
      derivation: {
        basedOn: "",
        outcome: "derived" as const,
        reasonIds: [],
        grounds: [],
        evidenceRefs: [],
        by: "lervo" as const,
        decidedAt,
      },
    });
    await store(root, async (storage) => {
      const ledger = readKnowledgeStore(storage);
      const hash = (ruleId: string) => ledger.items.get(ruleId)!.contentHash;
      const writes = [scheme1(koreanId, []), scheme1(craftId, ["apps/ade/**"])].map((write) => ({
        ...write,
        // Only the reach is old: the narrower scope's check already saw the search (ADR-1010).
        derivation: { ...write.derivation, basedOn: hash(write.ruleId), probeScheme: 2 as const },
      }));
      await recordKnowledgeRuleScopes(storage, writes, new Date(decidedAt));
    });
    const calls: string[] = [];
    // The same day: no 7-day wait applies to the new judgment.
    expect(await cycle(root, provider(calls), { now: decidedAt })).toMatchObject({
      status: "completed",
      derived: 1,
    });
    expect(calls).toEqual(["bbb:derive", "bbb:check"]);
    const placed = await store(root, (storage) =>
      readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), koreanId),
    );
    expect(placed.scopeDerivation).toMatchObject({ reachScheme: 2, reach: "every_reply" });
    expect(await cycle(root, provider(calls), { now: decidedAt })).toEqual({ status: "idle" });
  });
});
