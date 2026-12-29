// ADR-0728: hooks of a session whose launch carried the session block, and whose environment names
// that launch, neither print nor send again the rules the block holds at their current content.
// They record them as loaded at the launch, send a changed rule in full, and tell a rule that no
// longer applies once, then in one line.
import { chmod, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { noLongerApplies, retiredNotice } from "../src/terminal-launch-carried-rules.js";
import { loadRepositoryRuleSet } from "../src/terminal-repository-rule-set.js";
import { listPendingKnowledgeObservations } from "../src/terminal-knowledge-pending-observations.js";
import { answerRulePart, withoutLaunchCarried } from "../src/terminal-rule-part-hook.js";
import {
  commitFile,
  deliveries,
  pathRule,
  repository,
  required,
  sessionStart,
  storeEvents,
} from "./knowledge-delivery-fixture.js";
import { FakeForge, git, ruleId, rulePath, storeRepository } from "./knowledge-store-fixture.js";

const launchId = `lch_${"a".repeat(24)}`;
const launched = { LERVO_LAUNCH_ID: launchId };
const laterLaunchId = `lch_${"b".repeat(24)}`;
const relaunched = { LERVO_LAUNCH_ID: laterLaunchId };
const gone = `rule_${"9".repeat(24)}`;

async function carriedHash(root: string, id: string): Promise<string> {
  const loaded = await loadRepositoryRuleSet({
    evidenceRoot: root,
    executionRoot: root,
    hook: "test",
    now: new Date(),
  });
  return loaded.set!.rules.find((rule) => rule.ruleId === id)!.contentHash;
}

async function launch(
  root: string,
  session: string,
  rules: { ruleId: string; contentHash: string }[],
  id = launchId,
): Promise<void> {
  await writeSessionPromptEvidence({
    evidenceRoot: root,
    provider: "claude",
    providerSessionId: session,
    launchId: id,
    rules,
    instructionsDigest: "sha256:none",
    now: new Date(),
  });
}

function deliver(
  root: string,
  session: string,
  environment: NodeJS.ProcessEnv,
  at: string,
  transcriptPath?: string,
  paths: string[] = [],
) {
  return deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: session,
    calls: [paths.length === 0 ? { kind: "read", paths } : { kind: "write", paths }],
    characterLimit: 1500,
    occasion: at,
    agentId: null,
    deadlineMs: Number.POSITIVE_INFINITY,
    now: new Date(),
    environment,
    ...(transcriptPath === undefined ? {} : { transcriptPath }),
  });
}

async function part(root: string, session: string, environment: NodeJS.ProcessEnv) {
  const stdout: string[] = [];
  await answerRulePart(
    { cwd: root, stdout: (message) => stdout.push(message) },
    "claude",
    { providerSessionId: session, source: "startup" },
    1,
    new Date(),
    environment,
  );
  const text = stdout.join("");
  if (text === "") return null;
  const answer = JSON.parse(text) as {
    hookSpecificOutput?: { additionalContext: string };
  };
  return answer.hookSpecificOutput?.additionalContext ?? null;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("hooks of a launch that carried the session block (ADR-0728)", () => {
  it("print none of its rules at a session start, only with the launch ID", async () => {
    const root = await repository();
    await launch(root, "session-part", [
      { ruleId: required, contentHash: await carriedHash(root, required) },
    ]);
    expect(await part(root, "session-part", {})).toContain(`Owner rule ${required}:`);
    // Every rule of the set is in the system prompt, so the part has nothing to print.
    expect(await part(root, "session-part", launched)).toBeNull();
    // Another launch's ID names no evidence of this session.
    expect(
      await part(root, "session-part", { LERVO_LAUNCH_ID: `lch_${"b".repeat(24)}` }),
    ).toContain(`Owner rule ${required}:`);
  });

  it("keep a changed rule in the set", async () => {
    const root = await repository();
    const loaded = await loadRepositoryRuleSet({
      evidenceRoot: root,
      executionRoot: root,
      hook: "test",
      now: new Date(),
    });
    const kept = withoutLaunchCarried(loaded, [{ ruleId: required, contentHash: "sha256:old" }]);
    expect(kept.set?.rules.map((rule) => rule.ruleId)).toContain(required);
  });

  it("record its rules as loaded at the launch instead of sending them, and send a changed one", async () => {
    const root = await repository();
    const hash = await carriedHash(root, required);
    await launch(root, "session-tool", [{ ruleId: required, contentHash: hash }]);
    const answer = await deliver(root, "session-tool", launched, "tool-1");
    expect(answer.text).not.toContain(`Owner rule ${required}:`);
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-tool")).delivered[required],
    ).toBe(hash);
    expect(await storeEvents(root, "knowledge.delivery.recorded")).toContainEqual(
      expect.objectContaining({ trigger: "session_start", loadedRuleIds: [required] }),
    );
    // Below schema 23 the record keeps the session start's trigger.
    expect(await storeEvents(root, "knowledge.delivery.recorded")).not.toContainEqual(
      expect.objectContaining({ trigger: "launch" }),
    );
    // Without the launch ID the session is one a terminal reopened: every rule goes in full.
    expect((await deliver(root, "session-terminal", {}, "tool-2")).text).toContain(
      `Owner rule ${required}:`,
    );
    // A rule that changed since the launch goes in full at its new hash.
    await launch(root, "session-changed", [{ ruleId: required, contentHash: "sha256:old" }]);
    expect((await deliver(root, "session-changed", launched, "tool-3")).text).toContain(
      `Owner rule ${required}:`,
    );
  });

  it("record them with the launch trigger at schema 23, apart from a session start", async () => {
    const root = await repository(23);
    await launch(root, "session-launch", [
      { ruleId: required, contentHash: await carriedHash(root, required) },
    ]);
    await deliver(root, "session-launch", launched, "tool-1");
    const recorded = await storeEvents(root, "knowledge.delivery.recorded");
    expect(recorded).toContainEqual(
      expect.objectContaining({ trigger: "launch", loadedRuleIds: [required] }),
    );
    expect(recorded).not.toContainEqual(
      expect.objectContaining({ trigger: "session_start", loadedRuleIds: [required] }),
    );
  });

  it("send a rule again once a relaunch no longer carries it, and record what it dropped", async () => {
    const root = await repository(31);
    const session = "session-relaunch";
    const hash = await carriedHash(root, required);
    await launch(root, session, [{ ruleId: required, contentHash: hash }]);
    expect((await deliver(root, session, launched, "tool-1")).text).not.toContain(
      `Owner rule ${required}:`,
    );
    await launch(root, session, [], laterLaunchId);
    expect((await deliver(root, session, relaunched, "tool-2")).text).toContain(
      `Owner rule ${required}:`,
    );
    expect(await storeEvents(root, "knowledge.delivery.recorded")).toContainEqual(
      expect.objectContaining({
        trigger: "launch",
        loadedRuleIds: [],
        omittedRules: [{ itemId: required, reason: "not_applicable" }],
      }),
    );
    // Sent into the conversation, it is held whatever the next launch carries.
    expect((await deliver(root, session, launched, "tool-3")).text).not.toContain(
      `Owner rule ${required}:`,
    );
  });

  it("send its rules again in a session a terminal reopened, or whose relaunch left no evidence", async () => {
    const root = await repository(31);
    const hash = await carriedHash(root, required);
    for (const [session, environment] of [
      ["session-reopened", {}],
      ["session-unproven", relaunched],
    ] as const) {
      await launch(root, session, [{ ruleId: required, contentHash: hash }]);
      await deliver(root, session, launched, "tool-1");
      expect((await deliver(root, session, environment, "tool-2")).text).toContain(
        `Owner rule ${required}:`,
      );
    }
  });

  it("keep a rule the relaunch carries too, and one whose own launch's evidence is gone", async () => {
    const root = await repository(31);
    const carried = [{ ruleId: required, contentHash: await carriedHash(root, required) }];
    await launch(root, "session-kept", carried);
    await deliver(root, "session-kept", launched, "tool-1");
    await launch(root, "session-kept", carried, laterLaunchId);
    expect((await deliver(root, "session-kept", relaunched, "tool-2")).text).not.toContain(
      `Owner rule ${required}:`,
    );
    const evidence = resolve(root, ".lervo/state/terminal-integration/session-prompt");
    for (const name of await readdir(evidence)) await rm(join(evidence, name));
    expect((await deliver(root, "session-kept", relaunched, "tool-3")).text).not.toContain(
      `Owner rule ${required}:`,
    );
  });

  it("count a rule narrowed since the launch, whose text the system prompt still holds", async () => {
    const root = await repository(31);
    const terminal = await deliver(root, "session-terminal", {}, "tool-0", undefined, [
      resolve(root, "apps/a.ts"),
    ]);
    expect(terminal.text).toContain(`Owner rule ${pathRule}:`);
    const { delivered } = await readTerminalKnowledgeSession(root, "claude", "session-terminal");
    await launch(root, "session-narrowed", [
      { ruleId: pathRule, contentHash: delivered[pathRule]! },
    ]);
    const answer = await deliver(root, "session-narrowed", launched, "tool-1", undefined, [
      resolve(root, "apps/a.ts"),
    ]);
    expect(answer.text).not.toContain(`Owner rule ${pathRule}:`);
  });

  it("wait for no transcript to show what the system prompt carried (ADR-0900)", async () => {
    const root = await repository(23);
    const transcriptPath = join(root, "session.jsonl");
    await writeFile(transcriptPath, "");
    const hash = await carriedHash(root, required);
    await launch(root, "session-carried", [{ ruleId: required, contentHash: hash }]);
    await deliver(root, "session-carried", launched, "tool-1", transcriptPath);
    await deliver(root, "session-sent", {}, "tool-2", transcriptPath);
    const { waiting } = await listPendingKnowledgeObservations(root);
    const waitsFor = (session: string) =>
      waiting
        .filter((item) => item.providerSessionId === session)
        .flatMap((item) => item.pending.rules.map((rule) => rule.ruleId));
    expect(waitsFor("session-carried")).not.toContain(required);
    // The same rule sent by the hook itself does wait.
    expect(waitsFor("session-sent")).toContain(required);
  });

  it("tell a rule whose file is gone once, then name it in one line", async () => {
    const root = await repository();
    await launch(root, "session-gone", [
      { ruleId: required, contentHash: await carriedHash(root, required) },
      { ruleId: gone, contentHash: "sha256:gone" },
    ]);
    const first = await deliver(root, "session-gone", launched, "tool-1");
    expect(first.text).toContain(
      `Owner rule ${gone} in this session's system prompt no longer applies; do not follow it.`,
    );
    const second = await deliver(root, "session-gone", launched, "tool-2");
    expect(second.text).toContain(`No longer applies: ${gone}`);
    expect(second.text).not.toContain("do not follow it");
  });

  it("keep the knowledge section beside a notice of ten ended rules, and defer a rule that then has no room (ADR-0919)", async () => {
    const root = await repository();
    // First by ID, so the start would pack it before any other. It fits the start's limit alone,
    // and does not fit beside the notice.
    const long = `rule_${"0".repeat(24)}`;
    await commitFile(
      root,
      `docs/instructions/generated/${long}.md`,
      `---\nlervo:\n  durableInstruction:\n    ruleId: ${long}\n    weight: required\n---\n\n# Long rule\n\n${"long ".repeat(1_400).trim()}\n`,
    );
    const ended = Array.from({ length: 10 }, (_, index) => ({
      ruleId: `rule_${String(900 + index).padStart(24, "0")}`,
      contentHash: `sha256:${"1".repeat(64)}`,
    }));
    await launch(root, "session-1", ended);
    vi.stubEnv("LERVO_LAUNCH_ID", launchId);
    const start = (await sessionStart(root, "resume")).hookSpecificOutput!.additionalContext!;
    for (const rule of ended) expect(start).toContain(rule.ruleId);
    expect(start).toContain("Lervo knowledge v");
    expect(start).not.toContain("long long");
    const loaded = (await deliveries(root)).flatMap(
      (delivery) => (delivery.loadedRuleIds as string[] | undefined) ?? [],
    );
    expect(loaded).not.toContain(long);
    const session = await readTerminalKnowledgeSession(root, "claude", "session-1");
    expect(session.delivered[long]).toBeUndefined();
  });

  it("never call a rule they could not read retired, nor count it as loaded", async () => {
    const root = await repository();
    const hash = await carriedHash(root, required);
    await launch(root, "session-unread", [{ ruleId: required, contentHash: hash }]);
    const file = resolve(root, `docs/instructions/generated/${required}.md`);
    await chmod(file, 0o000);
    try {
      const answer = await deliver(root, "session-unread", launched, "tool-1");
      expect(answer.text).not.toContain("do not follow");
      expect(answer.text).not.toContain("No longer applies");
      expect(
        (await readTerminalKnowledgeSession(root, "claude", "session-unread")).delivered[required],
      ).toBeUndefined();
      expect(await storeEvents(root, "knowledge.delivery.recorded")).not.toContainEqual(
        expect.objectContaining({ loadedRuleIds: [required] }),
      );
    } finally {
      await chmod(file, 0o644);
    }
  });

  it("treat only a retired, superseded, or truly absent rule as no longer applying", () => {
    const rule = (state: "active" | "retired" | "superseded") =>
      ({ ruleId: "rule_a", state }) as Parameters<typeof noLongerApplies>[0]["rules"][number];
    const read = { unreadable: [], emptyHost: false };
    expect(noLongerApplies({ ...read, rules: [rule("active")] }, "rule_a")).toBe(false);
    expect(noLongerApplies({ ...read, rules: [rule("retired")] }, "rule_a")).toBe(true);
    expect(noLongerApplies({ ...read, rules: [rule("superseded")] }, "rule_a")).toBe(true);
    expect(noLongerApplies({ ...read, rules: [] }, "rule_a")).toBe(true);
    // Unread, or on a host that holds no knowledge yet: not retired.
    expect(noLongerApplies({ rules: [], unreadable: ["rule_a"], emptyHost: false }, "rule_a")).toBe(
      false,
    );
    expect(noLongerApplies({ rules: [], unreadable: [], emptyHost: true }, "rule_a")).toBe(false);
  });

  it("name the successor of a superseded rule", async () => {
    const root = await moved();
    const successor = `rule_${"d".repeat(24)}`;
    const storage = await openKnowledgeStoreStorage(root);
    const hash = (await loadRepositoryRuleSet({
      evidenceRoot: root,
      executionRoot: root,
      hook: "test",
      now: new Date(),
    }).then((loaded) => loaded.set?.rules[0]?.contentHash))!;
    try {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "statement-successor",
        ruleId: successor,
        text: `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${successor}\n    authority: explicit_user\n---\n\n# Keep replies to one sentence\n\nReply in one sentence.\n`,
        supersedes: [ruleId],
      });
    } finally {
      await storage.close();
    }
    await launch(root, "session-superseded", [{ ruleId, contentHash: hash }]);
    const answer = await deliver(root, "session-superseded", launched, "tool-1");
    expect(answer.text).toContain(
      `Owner rule ${ruleId} in this session's system prompt no longer applies; do not follow it. ${successor} replaces it`,
    );
    // The successor itself was never in the block, so it arrives in full.
    expect(answer.text).toContain("Reply in one sentence.");
  });

  it("word the notice in full, with a successor, and in one line once told", () => {
    expect(
      retiredNotice(
        [{ ruleId: "rule_a" }, { ruleId: "rule_b" }],
        { told: ["rule_b"] },
        new Map([["rule_a", "rule_c"]]),
      ),
    ).toBe(
      "Owner rule rule_a in this session's system prompt no longer applies; do not follow it. rule_c replaces it; read it with `lervo knowledge rules show rule_c`.\nNo longer applies: rule_b",
    );
  });
});

const storeRoots: string[] = [];

/** A checkout whose rule moved to the store, as the rule part tests build it. */
async function moved(): Promise<string> {
  const root = await storeRepository(storeRoots);
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
  } finally {
    await storage.close();
  }
  const policy = join(root, ".lervo/knowledge/policy.yaml");
  await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
  git(root, "rm", "--quiet", rulePath);
  git(root, "commit", "--quiet", "-am", "chore: move Lervo knowledge to the Lervo store");
  return root;
}
