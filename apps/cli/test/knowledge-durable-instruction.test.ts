import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  durableInstructionCrossCheckRequest,
  listDurableInstructionCandidates,
  queryRepositoryKnowledge,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import {
  enqueueInstructionCapture,
  holdOwnerRule,
  listQueuedInstructionCaptures,
  pruneHeldOwnerRules,
  readHeldCaptures,
  readRuleSource,
  recordOwnerTurn,
  runInstructionCaptureCycle,
  UNREAD_OWNER_TURNS_PATH,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  AMENDED_STATEMENT,
  CRAFT_STANDARD_RULE_ID,
  CRAFT_STANDARD_STATEMENT,
  CRAFT_STANDARD_TITLE,
  OVERREACHING_STATEMENT,
  OWNER_AMENDMENT_WORDS,
  SHADOW_CLAUSE_AFTER,
  SHADOW_CLAUSE_BEFORE,
} from "../../../packages/repository-knowledge/test/fixtures/craft-standard-amendment.js";
import { installInstructionCaptureProvider } from "../../../packages/repository-knowledge-runtime/test/instruction-capture-provider.js";

import { DURABLE_INSTRUCTION_GROUNDING_TIMEOUT_MS } from "../src/durable-instruction-grounding.js";
import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
} from "../src/instruction-capture-attention.js";
import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import type { DurableInstructionIntakeResult } from "../src/durable-instruction-intake.js";
import { onboardKnowledgeContinuity } from "../src/knowledge-continuity-onboarding.js";
import { formatIntake } from "../src/durable-instruction-intake-format.js";
import { runCli } from "../src/main.js";
import { GroundProductionRequestError } from "../src/semantic-grounding.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-instruction-intake-"));
  roots.push(root);
  const messages: string[] = [];
  expect(
    await runCli(["init"], {
      cwd: root,
      stdout: (message) => messages.push(message),
      stderr: (message) => messages.push(message),
    }),
  ).toBe(0);
  return root;
}

/** Holds unconfirmed rules until the repository refuses another. */
async function holdUntilFull(root: string): Promise<void> {
  let held: string | null;
  let index = 0;
  do {
    held = await holdOwnerRule(root, {
      proposed: { title: `Rule ${index}`, statement: `Statement ${index}.` },
      reasonIds: ["owner_words_not_found"],
      now: new Date(),
    });
    index += 1;
  } while (held !== null);
}

/**
 * Runs one background capture cycle on the repository. Its fixture provider reads no rule in any
 * owner turn, so a turn settles as stating none.
 */
async function captureCycle(root: string) {
  const upkeep = await onboardKnowledgeContinuity({
    repositoryRoot: root,
    register: true,
    hostService: async () => ({ code: "host_service_installed", installed: true }),
  });
  expect(upkeep).toMatchObject({ delegation: "active" });
  const providerDirectory = await mkdtemp(resolve(tmpdir(), "lervo-instruction-capture-cycle-"));
  roots.push(providerDirectory);
  const storage = await openProjectStorage(root);
  try {
    return await runInstructionCaptureCycle({
      storage,
      provider: "claude",
      executable: await installInstructionCaptureProvider(providerDirectory),
      admissionDirectory: resolve(providerDirectory, "admission"),
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => new Date(),
    });
  } finally {
    await storage.close();
  }
}

const canonicalInstruction: GroundedDurableInstruction = {
  disposition: "canonical",
  speechAct: "directive",
  authority: "explicit_user",
  durability: "repository",
  operation: "add",
  scope: { kind: "repository", paths: [] },
  title: "Conventional commit messages",
  statement: "Use Conventional Commits for every repository commit.",
  exceptions: [],
  risk: "low",
  conflict: "none",
  confidence: "high",
  reasonIds: ["explicit_repository_rule"],
};

function grounding(instruction: GroundedDurableInstruction = canonicalInstruction) {
  return async (input: { request: string; provider: "codex" | "claude" }) => ({
    proposal: {
      schemaVersion: 1,
      requestDigest: `sha256:${"a".repeat(64)}`,
      resolver: {
        kind: "provider_adapter",
        providerId: input.provider,
        resultDigest: `sha256:${"b".repeat(64)}`,
      },
      ambiguityReasons: [],
      durableInstruction: instruction,
    } as never,
    decision: {
      schemaVersion: 1,
      status: "ready",
      workflowId: "knowledge.instruction.intake",
      effectIds: ["repository.change"],
      capabilityIds: [],
      providerIds: [input.provider],
      authority: "repository_write",
      sourceClasses: ["repository_state"],
      subjectIds: [],
      retrievalQueries: [],
      reasons: [],
    } as never,
  });
}

async function intake(
  root: string,
  request: string,
  instruction: GroundedDurableInstruction = canonicalInstruction,
  crossCheck: (input: { ownerText: string }) => Promise<{
    verdict: "agree" | "disagree" | "unclear";
    reasonIds: string[];
  }> = async () => ({ verdict: "agree", reasonIds: [] }),
  /** What the owner said and what the agent quotes of it; by default the request itself. */
  owner: { turns: string[]; quotes: string[] | null } = { turns: [request], quotes: [request] },
) {
  for (const turn of owner.turns)
    await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: new Date() });
  const stdout: string[] = [];
  const stderr: string[] = [];
  const checks: string[] = [];
  const replaced: unknown[] = [];
  const exitCode = await runCli(
    ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
    {
      cwd: root,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
      stdin: async () =>
        JSON.stringify({
          schemaVersion: 1,
          request,
          ...(owner.quotes === null ? {} : { ownerWords: owner.quotes }),
        }),
    },
    {
      groundProductionRequest: grounding(instruction),
      crossCheckDurableInstruction: async (input) => {
        checks.push(input.ownerText);
        if (input.replaces !== undefined && input.replaces.length > 0)
          replaced.push(input.replaces);
        return crossCheck(input);
      },
    },
  );
  return {
    exitCode,
    stdout: stdout.join(""),
    stderr: stderr.join(""),
    checks,
    replaced,
    result: (stdout.length === 0 ? null : JSON.parse(stdout.join(""))) as {
      status: string;
      reasonIds: string[];
      ruleId: string | null;
      targetPath: string | null;
      replacedPaths: string[];
      fidelity: string | null;
      captureId: string | null;
      candidate: unknown;
    } | null,
  };
}

/** The owner asks, in the app, to retire a rule; the retire command quotes it (ADR-0700). */
const RETIRE_WORDS = "Retire that rule.";
async function ownerRetires(root: string): Promise<string[]> {
  await recordOwnerTurn(root, {
    turn: RETIRE_WORDS,
    precedingAgentTurn: null,
    messageId: `msg_${"e".repeat(24)}`,
    now: new Date(),
  });
  return ["--provider", "codex", "--owner-words", RETIRE_WORDS];
}
const retireAgrees = {
  crossCheckDurableInstruction: async () => ({ verdict: "agree" as const, reasonIds: [] }),
};

/** The titles attention shows as rules Lervo holds and has not stored. */
async function heldTitles(root: string): Promise<string[]> {
  return instructionCaptureAttentionItems(await readInstructionCaptureAttention(root)).flatMap(
    (item) => (item.kind === "captured_decision" ? [item.title] : []),
  );
}

async function captureReport(root: string): Promise<string> {
  const stdout: string[] = [];
  await runCli(["knowledge", "instruction", "capture"], {
    cwd: root,
    stdout: (message) => stdout.push(message),
    stderr: () => undefined,
  });
  return stdout.join("");
}

/** The two explicit owner rules the former intake gate dropped on 2026-11-02. */
const STRENGTHEN_THE_CORE =
  "Strengthen the core before widening it; remove unused or unnecessary parts.";
const DECIDE_WITHOUT_THE_OWNER =
  "Lervo decides and proceeds on its own; the owner is never a review or approval step; replace every owner approval gate with an independent cross-check, a reversible or backed-up effect, and a notice after the fact.";

describe("explicit durable-instruction intake (ADR-0561)", () => {
  it("stores and applies the two owner rules the former gate dropped", async () => {
    const root = await repository();
    const broad = await intake(root, STRENGTHEN_THE_CORE, {
      ...canonicalInstruction,
      disposition: "pending",
      operation: "remove",
      scope: { kind: "unspecified", paths: [] },
      title: "Strengthen the core before widening it",
      statement: STRENGTHEN_THE_CORE,
      risk: "high",
      conflict: "unknown",
      confidence: "medium",
      reasonIds: ["broad.product.policy"],
    });
    expect(broad.exitCode, broad.stderr).toBe(0);
    expect(broad.result).toMatchObject({ status: "applied", fidelity: "cross_checked" });
    const authority = await intake(root, DECIDE_WITHOUT_THE_OWNER, {
      ...canonicalInstruction,
      operation: "replace",
      title: "Decide without the owner",
      statement: DECIDE_WITHOUT_THE_OWNER,
      risk: "high",
      conflict: "possible",
      confidence: "high",
      reasonIds: ["authority.change", "broad.product.policy"],
    });
    expect(authority.result).toMatchObject({ status: "applied", fidelity: "cross_checked" });
    // Even the owner's own wording is checked: the title and the exceptions are not the owner's.
    expect([...broad.checks, ...authority.checks]).toEqual([
      STRENGTHEN_THE_CORE,
      DECIDE_WITHOUT_THE_OWNER,
    ]);
    for (const [stored, statement] of [
      [broad, STRENGTHEN_THE_CORE],
      [authority, DECIDE_WITHOUT_THE_OWNER],
    ] as const) {
      expect(JSON.stringify(stored.result)).not.toContain("automatic_gate_not_satisfied");
      expect(await readFile(resolve(root, stored.result!.targetPath!), "utf8")).toContain(
        statement,
      );
    }
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
    const storage = await openProjectStorage(root);
    try {
      expect(
        storage.events
          .list()
          .filter(
            (event) =>
              event.type === "knowledge.materialization.applied" &&
              event.payload.operation === "durable_instruction_intake",
          ),
      ).toHaveLength(2);
    } finally {
      await storage.close();
    }

    const migration = await createKnowledgeMigrationPlan({
      repositoryRoot: root,
      mode: "migrate",
    });
    await applyKnowledgeMigrationPlan(migration, new Date(), () => undefined);
    const query = await queryRepositoryKnowledge({
      repositoryRoot: root,
      query: "owner approval gate cross-check",
    });
    expect(query.hits.some((hit) => hit.path === authority.result!.targetPath)).toBe(true);
  });

  it("labels each sentence of a stored rule by who said it, and shows that only from this Mac", async () => {
    const root = await repository();
    const messageId = `msg_${"c".repeat(24)}`;
    await recordOwnerTurn(root, {
      turn: "좋아요. Never push on Fridays.",
      precedingAgentTurn: "I suggest one more rule. Run the tests before every push.",
      messageId,
      now: new Date(),
    });
    const stored = await intake(
      root,
      "Record the owner's push rules.",
      {
        ...canonicalInstruction,
        title: "Pushing",
        statement:
          "Never push on Fridays. Run the tests before every push. Tell the team when a push waits.",
      },
      undefined,
      { turns: [], quotes: ["Never push on Fridays."] },
    );
    expect(stored.result, stored.stderr).toMatchObject({ status: "applied" });
    const ruleId = stored.result!.ruleId!;
    const source = await readRuleSource(root, ruleId);
    expect(source).toMatchObject({
      messages: [{ messageId }],
      sentences: [
        { text: "Never push on Fridays", label: "owner_words", message: 0 },
        { text: "Run the tests before every push", label: "owner_saw_proposal", message: 0 },
        { text: "Tell the team when a push waits", label: "checked_wording", message: null },
      ],
      ownerWords: ["Never push on Fridays."],
    });
    const shown: string[] = [];
    expect(
      await runCli(["knowledge", "rules", "show", ruleId], {
        cwd: root,
        stdout: (message) => shown.push(message),
        stderr: () => undefined,
      }),
    ).toBe(0);
    const text = shown.join("");
    expect(text).toContain(`- The owner's words (sent in the app, `);
    expect(text).toContain(`${messageId}): "Never push on Fridays"`);
    expect(text).toContain(`- From the reply the owner answered (sent in the app, `);
    expect(text).toContain(
      `- An agent's wording, checked against the owner's words: "Tell the team when a push waits"`,
    );
    // The owner's words stay in a private, Git-ignored file; the rule file carries no source.
    expect(await readFile(resolve(root, stored.result!.targetPath!), "utf8")).not.toContain(
      messageId,
    );
    expect(
      (
        await stat(
          resolve(root, `.lervo/state/knowledge/instruction-capture/rule-sources/${ruleId}.json`),
        )
      ).mode & 0o077,
    ).toBe(0);
  });

  it("never lets older owner words replace a rule the owner stated since", async () => {
    const root = await repository();
    const hour = 3_600_000;
    // The owner said "always" first and "never" an hour later; the newer rule is stored first.
    await recordOwnerTurn(root, {
      turn: "Always push on Fridays.",
      precedingAgentTurn: null,
      messageId: `msg_${"1".repeat(24)}`,
      now: new Date(Date.now() - hour),
    });
    await recordOwnerTurn(root, {
      turn: "Never push on Fridays.",
      precedingAgentTurn: null,
      messageId: `msg_${"2".repeat(24)}`,
      now: new Date(),
    });
    const newer = await intake(
      root,
      "Never push on Fridays.",
      { ...canonicalInstruction, title: "No Friday pushes", statement: "Never push on Fridays." },
      undefined,
      { turns: [], quotes: ["Never push on Fridays."] },
    );
    expect(newer.result).toMatchObject({ status: "applied" });
    const older = await intake(
      root,
      "Always push on Fridays.",
      {
        ...canonicalInstruction,
        operation: "replace",
        title: "Friday pushes",
        statement: "Always push on Fridays.",
        conflict: "possible",
        replaces: [newer.result!.targetPath!],
      },
      undefined,
      { turns: [], quotes: ["Always push on Fridays."] },
    );
    // ADR-1084: the result and the kept record name the rule the owner stated since.
    const laterRules = [
      {
        ruleId: newer.result!.ruleId,
        saidAt: expect.any(String),
        reason: "would_be_replaced",
        laterText: null,
        ruleText: null,
      },
    ];
    expect(older.result).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["later_owner_words_kept"]),
      laterRules,
    });
    expect(await readHeldCaptures(root)).toEqual([expect.objectContaining({ laterRules })]);
    await expect(access(resolve(root, newer.result!.targetPath!))).resolves.toBeUndefined();
    expect(await heldTitles(root)).toEqual(["Friday pushes"]);
  });

  it("holds older owner words that would sit in force beside a rule the owner stated since", async () => {
    const root = await repository();
    const hour = 3_600_000;
    await recordOwnerTurn(root, {
      turn: "Always push on Fridays.",
      precedingAgentTurn: null,
      messageId: `msg_${"3".repeat(24)}`,
      now: new Date(Date.now() - hour),
    });
    await recordOwnerTurn(root, {
      turn: "Never push on Fridays.",
      precedingAgentTurn: null,
      messageId: `msg_${"4".repeat(24)}`,
      now: new Date(),
    });
    const newer = await intake(
      root,
      "Never push on Fridays.",
      { ...canonicalInstruction, title: "No Friday pushes", statement: "Never push on Fridays." },
      undefined,
      { turns: [], quotes: ["Never push on Fridays."] },
    );
    expect(newer.result).toMatchObject({ status: "applied" });
    // The plan does not see that they conflict, so the older rule replaces nothing; the check
    // is shown the rule the owner stated since, and finds that the older words contradict it.
    const shown: unknown[] = [];
    const older = await intake(
      root,
      "Always push on Fridays.",
      { ...canonicalInstruction, title: "Friday pushes", statement: "Always push on Fridays." },
      async (input) => {
        const later = (input as { laterRules?: { text: string | null }[] }).laterRules ?? [];
        shown.push(...later);
        return later.some((rule) => rule.text?.includes("Never push on Fridays") === true)
          ? {
              verdict: "disagree",
              reasonIds: ["later_owner_words_conflict"],
              laterConflicts: [
                {
                  path: newer.result!.targetPath!,
                  laterText: "Never push on Fridays.",
                  ruleText: "Always push on Fridays.",
                },
              ],
            }
          : { verdict: "agree", reasonIds: [] };
      },
      { turns: [], quotes: ["Always push on Fridays."] },
    );
    expect(shown).toHaveLength(1);
    // ADR-1084: which later rule, and the text of both that conflicts.
    const laterRules = [
      {
        ruleId: newer.result!.ruleId,
        saidAt: expect.any(String),
        reason: "contradicts",
        laterText: "Never push on Fridays.",
        ruleText: "Always push on Fridays.",
      },
    ];
    expect(older.result).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["later_owner_words_kept"]),
      laterRules,
    });
    expect(await readHeldCaptures(root)).toEqual([expect.objectContaining({ laterRules })]);
    await expect(access(resolve(root, newer.result!.targetPath!))).resolves.toBeUndefined();
    expect(await heldTitles(root)).toEqual(["Friday pushes"]);
  });

  it("never returns pending for any classification of an explicit owner rule", async () => {
    const root = await repository();
    const statuses: string[] = [];
    for (const [index, variant] of [
      { risk: "unknown", confidence: "low", conflict: "unknown" },
      { authority: "inferred", speechAct: "other", durability: "unspecified" },
      { scope: { kind: "unspecified", paths: [] }, disposition: "pending" },
    ].entries()) {
      const request = `Rule ${index}: use Conventional Commits for every repository commit.`;
      const stored = await intake(root, request, {
        ...canonicalInstruction,
        statement: request,
        ...(variant as Partial<GroundedDurableInstruction>),
      });
      statuses.push(stored.result!.status);
      expect(stored.result!.reasonIds).not.toContain("automatic_gate_not_satisfied");
    }
    expect(statuses).toEqual(["applied", "applied", "applied"]);
  });

  it("cross-checks a restated rule, and holds it, visible, on disagreement", async () => {
    const root = await repository();
    const request =
      "Keep this private preface out of storage. From now on, use Conventional Commits for every repository commit.";
    const restated = { ...canonicalInstruction, statement: "Use Conventional Commits always." };
    const agreed = await intake(root, request, restated);
    expect(agreed.checks).toEqual([request]);
    expect(agreed.result).toMatchObject({ status: "applied", fidelity: "cross_checked" });
    const content = await readFile(resolve(root, agreed.result!.targetPath!), "utf8");
    expect(content).toContain("Use Conventional Commits always.");
    expect(content).not.toContain("private preface");

    const other = await repository();
    const disagreed = await intake(other, request, restated, async () => ({
      verdict: "disagree",
      reasonIds: ["obligation_changed"],
    }));
    expect(disagreed.exitCode).toBe(1);
    expect(disagreed.result).toMatchObject({
      status: "held",
      // The check's own reason stays with the refusal (pli_63203b82).
      reasonIds: expect.arrayContaining([
        "cross_check_disagreed",
        "cross_check.obligation_changed",
      ]),
    });
    expect(await heldTitles(other)).toEqual([restated.title]);
    expect(await captureReport(other)).toContain("cross_check.obligation_changed");
    await expect(access(resolve(other, "docs/instructions/generated"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("classifies and writes the rule from the owner's quoted words and the reply they answered (pli_63203b82)", async () => {
    const root = await repository();
    // Synthetic words: the owner answers a reply and names no actor for the obligation.
    const owner = "Make sure minor review notes are not just waved through.";
    const reply = "A minor note is the mark a reviewer puts on a finding that may wait.";
    await recordOwnerTurn(root, { turn: owner, precedingAgentTurn: reply, now: new Date() });
    const grounded: Array<{ request: string; priorTurns: unknown }> = [];
    const ground = grounding({
      ...canonicalInstruction,
      title: "Minor review notes are not waved through",
      statement: "Do not just wave minor review notes through.",
    });
    const stdout: string[] = [];
    await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({
            schemaVersion: 1,
            // The agent's report of the owner's words, which was refused as a description.
            request: "The owner wants reviewers to stop waving minor notes through.",
            ownerWords: [owner],
          }),
      },
      {
        groundProductionRequest: async (input) => {
          grounded.push({
            request: input.request,
            priorTurns: input.resolutionContext.priorTurns,
          });
          return ground(input);
        },
        crossCheckDurableInstruction: async () => ({ verdict: "agree", reasonIds: [] }),
      },
    );
    expect(grounded).toEqual([
      { request: owner, priorTurns: [{ role: "assistant", text: reply }] },
    ]);
    expect(JSON.parse(stdout.join(""))).toMatchObject({ status: "applied" });
  });

  it("gives the writer and the check what the owner said earlier in the same conversation (ADR-0953)", async () => {
    const root = await repository();
    const agent = `agt_${"a".repeat(24)}`;
    const owner = "From now on, show it to me before you call it done.";
    const said = async (n: number, turn: string, reply: string | null, to: string) =>
      recordOwnerTurn(root, {
        turn,
        precedingAgentTurn: reply,
        messageId: `msg_${String(n).repeat(24)}`,
        addressedAgentId: to,
        now: new Date(Date.now() - (10 - n) * 60_000),
      });
    await said(1, "The report page is still slow.", "I changed the report page.", agent);
    await said(2, "Rename the export button.", null, `agt_${"b".repeat(24)}`);
    await said(3, owner, "The report page is fast now.", agent);
    const seen: { prior?: unknown; checked?: unknown } = {};
    const ground = grounding({
      ...canonicalInstruction,
      title: "The owner sees report page work before it is done",
      statement: "Show the owner report page work before calling it done.",
    });
    await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: () => undefined,
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({ schemaVersion: 1, request: owner, ownerWords: [owner] }),
      },
      {
        groundProductionRequest: async (input) => {
          seen.prior = input.resolutionContext.priorTurns;
          return ground(input);
        },
        crossCheckDurableInstruction: async (input) => {
          seen.checked = input.earlierTurns;
          return { verdict: "agree", reasonIds: [] };
        },
      },
    );
    expect(seen).toEqual({
      prior: [
        { role: "assistant", text: "I changed the report page." },
        { role: "user", text: "The report page is still slow." },
        { role: "assistant", text: "The report page is fast now." },
      ],
      checked: [
        {
          ownerTurn: "The report page is still slow.",
          precedingAgentTurn: "I changed the report page.",
        },
      ],
    });
  });

  it("restates the owner's words once more, told why, when the check refuses the first restatement", async () => {
    const root = await repository();
    const owner = "Make sure minor review notes are not just waved through.";
    await recordOwnerTurn(root, { turn: owner, precedingAgentTurn: null, now: new Date() });
    const statements = [
      "Each minor note is triaged and its fix assigned.",
      "Do not just wave minor review notes through.",
    ];
    const grounded: unknown[][] = [];
    const checked: string[] = [];
    const stdout: string[] = [];
    await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({ schemaVersion: 1, request: "A rule.", ownerWords: [owner] }),
      },
      {
        groundProductionRequest: async (input) => {
          grounded.push(input.resolutionContext.priorTurns);
          const statement = statements[grounded.length - 1]!;
          return grounding({ ...canonicalInstruction, title: "Minor review notes", statement })(
            input,
          );
        },
        crossCheckDurableInstruction: async (input) => {
          checked.push(input.instruction.statement ?? "");
          return checked.length === 1
            ? { verdict: "disagree", reasonIds: ["rule_adds_obligations_not_stated_by_owner"] }
            : { verdict: "agree", reasonIds: [] };
        },
      },
    );
    expect(checked).toEqual(statements);
    expect(grounded[0]).toEqual([]);
    expect(JSON.stringify(grounded[1])).toContain("rule_adds_obligations_not_stated_by_owner");
    expect(JSON.parse(stdout.join(""))).toMatchObject({ status: "applied" });
  });

  it("holds the rule with the second refusal's reasons when the second restatement is refused too", async () => {
    const root = await repository();
    const owner = "Use Conventional Commits for every repository commit.";
    await recordOwnerTurn(root, { turn: owner, precedingAgentTurn: null, now: new Date() });
    let grounded = 0;
    let checks = 0;
    const stdout: string[] = [];
    await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({ schemaVersion: 1, request: "A rule.", ownerWords: [owner] }),
      },
      {
        groundProductionRequest: async (input) => {
          grounded += 1;
          const statement = `Use Conventional Commits, version ${grounded}.`;
          return grounding({ ...canonicalInstruction, statement })(input);
        },
        crossCheckDurableInstruction: async () => {
          checks += 1;
          return {
            verdict: "disagree",
            reasonIds: [checks === 1 ? "first_reason" : "second_reason"],
          };
        },
      },
    );
    expect([grounded, checks]).toEqual([2, 2]);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["cross_check_disagreed", "cross_check.second_reason"]),
    });
  });

  it("holds the rule, never drops it, when the second grounding calls the words no rule", async () => {
    const root = await repository();
    const owner = "Use Conventional Commits for every repository commit.";
    await recordOwnerTurn(root, { turn: owner, precedingAgentTurn: null, now: new Date() });
    let grounded = 0;
    const stdout: string[] = [];
    await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({ schemaVersion: 1, request: "A rule.", ownerWords: [owner] }),
      },
      {
        groundProductionRequest: async (input) => {
          grounded += 1;
          return grounding(
            grounded === 1
              ? canonicalInstruction
              : { ...canonicalInstruction, disposition: "none", title: null, statement: null },
          )(input);
        },
        crossCheckDurableInstruction: async () => ({
          verdict: "disagree",
          reasonIds: ["added_obligation_not_stated"],
        }),
      },
    );
    expect(grounded).toBe(2);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["cross_check.added_obligation_not_stated"]),
    });
    expect(await heldTitles(root)).toEqual([canonicalInstruction.title]);
  });

  it("holds the rule at once when the check says the words state no rule", async () => {
    const root = await repository();
    let checks = 0;
    const held = await intake(
      root,
      "Use Conventional Commits for every repository commit.",
      canonicalInstruction,
      async () => {
        checks += 1;
        return {
          verdict: "disagree",
          reasonIds: ["feature_decision_not_rule"],
          statesNoRule: true,
        };
      },
    );
    // No second grounding pushed to write a rule the check says is none.
    expect(checks).toBe(1);
    expect(held.result).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["cross_check.feature_decision_not_rule"]),
    });
  });

  it("decides on the check's statesNoRule field, never on the words of its reason IDs", async () => {
    const root = await repository();
    const owner = "Use Conventional Commits for every repository commit.";
    await recordOwnerTurn(root, { turn: owner, precedingAgentTurn: null, now: new Date() });
    let grounded = 0;
    let checks = 0;
    await runCli(
      ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
      {
        cwd: root,
        stdout: () => undefined,
        stderr: () => undefined,
        stdin: async () =>
          JSON.stringify({ schemaVersion: 1, request: "A rule.", ownerWords: [owner] }),
      },
      {
        groundProductionRequest: async (input) => {
          grounded += 1;
          const statement = `Use Conventional Commits, version ${grounded}.`;
          return grounding({ ...canonicalInstruction, statement })(input);
        },
        crossCheckDurableInstruction: async () => {
          checks += 1;
          // A reason ID that reads like "no rule" while the field says the words do state one.
          return {
            verdict: "disagree",
            reasonIds: ["owner_words_state_no_rule"],
            statesNoRule: false,
          };
        },
      },
    );
    expect([grounded, checks]).toEqual([2, 2]);
  });

  it("holds the rule without a second check when the restatement comes back the same", async () => {
    const root = await repository();
    let calls = 0;
    const held = await intake(
      root,
      "Use Conventional Commits for every repository commit.",
      canonicalInstruction,
      async () => {
        calls += 1;
        return { verdict: "disagree", reasonIds: ["first_reason"] };
      },
    );
    expect(calls).toBe(1);
    expect(held.result).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["cross_check_disagreed", "cross_check.first_reason"]),
    });
  });

  it("keeps a rule the owner only approved visible when the check does not confirm it", async () => {
    const root = await repository();
    const proposed = {
      ...canonicalInstruction,
      title: "Hide maintenance agents",
      statement: "The sidebar hides Lervo's maintenance agents.",
    };
    const held = await intake(
      root,
      "The owner approved hiding Lervo's maintenance agents.",
      proposed,
      async () => ({ verdict: "disagree", reasonIds: ["owner_text_states_no_rule"] }),
      { turns: ["그대로진행해요"], quotes: ["그대로진행해요"] },
    );
    expect(held.result).toMatchObject({ status: "held", ruleId: null });
    // Never left to a background assessment that sees two words and drops them.
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    expect(await heldTitles(root)).toEqual(["Hide maintenance agents"]);
    const report = await captureReport(root);
    expect(report).toContain("owner_words_unmatched");
    expect(report).toContain("The sidebar hides Lervo's maintenance agents.");
    expect(report).toContain("cross_check_disagreed");
    // A cycle that runs meanwhile writes its own state and loses nothing held here.
    await enqueueInstructionCapture({
      repositoryRoot: root,
      source: "conversation",
      provider: "claude",
      ownerTurn: "고마워요",
      precedingAgentTurn: null,
      messageId: `msg_${"1".repeat(24)}`,
      now: new Date(),
    });
    expect(await captureCycle(root)).toMatchObject({ status: "completed", assessedCount: 1 });
    expect(await heldTitles(root)).toEqual(["Hide maintenance agents"]);
    // Once the owner states it, the stored rule clears the item.
    await intake(root, proposed.statement, proposed);
    expect(await heldTitles(root)).toEqual([]);
  });

  it.each([
    [
      "Do not publish knowledge as pull requests.",
      "publish knowledge as pull requests.",
      "Do not publish knowledge as pull requests.",
    ],
    [
      "회의록이 왜 아직도 공유되지 않았죠?",
      "회의록이 왜 아직도",
      "회의록이 왜 아직도 공유되지 않았죠?",
    ],
    ["Use spaces. Ignore that, use tabs.", "Use spaces.", "Use spaces."],
  ])(
    "never skips the check for a piece of what the owner said: %s",
    async (turn, statement, quote) => {
      const root = await repository();
      const piece = await intake(
        root,
        statement,
        { ...canonicalInstruction, statement },
        async () => ({ verdict: "disagree", reasonIds: ["meaning_reversed"] }),
        { turns: [turn], quotes: [quote] },
      );
      expect(piece.checks).toEqual([turn]);
      expect(piece.result).toMatchObject({ status: "held", fidelity: null });
    },
  );

  it.each([
    [
      "a title the owner never said",
      "Use Korean.",
      { title: "Publish all knowledge as pull requests", statement: "Use Korean." },
    ],
    [
      "a prohibition turned into an exception",
      "Never push to main. Never force push.",
      { statement: "Never push to main.", exceptions: ["Never force push."] },
    ],
    ["a question", "회의록을 공유해요?", { statement: "회의록을 공유해요?" }],
  ])("checks %s even when every word is the owner's", async (_name, turn, parts) => {
    const root = await repository();
    const refused = await intake(
      root,
      turn,
      { ...canonicalInstruction, ...parts },
      async () => ({ verdict: "disagree", reasonIds: ["not_what_the_owner_said"] }),
      { turns: [turn], quotes: [turn] },
    );
    expect(refused.checks).toEqual([turn]);
    expect(refused.result).toMatchObject({ status: "held", fidelity: null });
  });

  it.each([
    [".", "owner_words_not_found"],
    ["Do not", "owner_words_partial"],
    ["publish knowledge as pull requests.", "owner_words_partial"],
  ])("takes %j for no quote of the owner's (%s)", async (quote, reason) => {
    const root = await repository();
    const refused = await intake(root, "Anything.", canonicalInstruction, undefined, {
      turns: ["Do not publish knowledge as pull requests.", "알겠어. 계속해."],
      quotes: [quote],
    });
    expect(refused.result).toMatchObject({ status: "held", reasonIds: [reason] });
    expect(refused.checks).toEqual([]);
    const said = formatIntake(refused.result as DurableInstructionIntakeResult, null);
    expect(said.includes("Quote the whole sentence")).toBe(reason === "owner_words_partial");
  });

  it("checks that the owner meant to replace a rule, even in the owner's own wording", async () => {
    const root = await repository();
    const older = await intake(root, "Answer in Korean.", {
      ...canonicalInstruction,
      title: "Answer in Korean",
      statement: "Answer in Korean.",
    });
    const newer = {
      ...canonicalInstruction,
      operation: "replace" as const,
      title: `Short replies; replaces ${older.result!.ruleId}`,
      statement: "Keep replies short.",
      replaces: [older.result!.targetPath!],
    };
    const refused = await intake(root, newer.statement, newer, async () => ({
      verdict: "disagree",
      reasonIds: ["replacement_not_stated"],
    }));
    expect(refused.replaced).toEqual([
      [{ path: older.result!.targetPath, text: expect.stringContaining("Answer in Korean.") }],
    ]);
    expect(refused.result).toMatchObject({ status: "held" });
    expect(await readFile(resolve(root, older.result!.targetPath!), "utf8")).toContain("Korean");
  });

  it("asks again with the whole turn when what was left out could change the meaning", async () => {
    const root = await repository();
    const filler = "Unrelated words about another matter. ".repeat(40).trim();
    const quote = "Publish knowledge as pull requests.";
    const turn = ["Start.", "None of what follows is a rule.", filler, filler, "Lead.", quote].join(
      "\n\n",
    );
    const asked = await intake(
      root,
      quote,
      { ...canonicalInstruction, statement: quote },
      async ({ ownerText }) =>
        ownerText.includes("None of what follows is a rule.")
          ? { verdict: "disagree", reasonIds: ["not_a_rule"] }
          : { verdict: "unclear", reasonIds: ["left_out_text_decides"] },
      { turns: [turn], quotes: [quote] },
    );
    expect(asked.checks).toHaveLength(2);
    expect(asked.checks[0]).not.toContain("None of what follows");
    expect(asked.checks[1]).toBe(turn);
    expect(asked.result).toMatchObject({ status: "held" });
  });

  it("stores a rule quoted from a 64 KiB owner turn (pli_422610ee)", async () => {
    const root = await repository();
    const quote = "Use Conventional Commits for every repository commit.";
    const filler = "이 문단은 규칙과 상관없는 배경 설명이에요. ".repeat(40);
    const half = Array.from({ length: 40 }, () => filler).join("\n\n");
    const turn = [half, quote, half].join("\n\n");
    expect(Buffer.byteLength(turn)).toBeGreaterThanOrEqual(64 * 1024);
    const stored = await intake(root, quote, canonicalInstruction, undefined, {
      turns: [turn],
      quotes: [quote],
    });
    expect(stored.result).toMatchObject({ status: "applied", fidelity: "cross_checked" });
    expect(stored.checks).toHaveLength(1);
    expect(stored.checks[0]).toContain(quote);
  });

  it("shows how many owner turns were too long to keep, and how long, never their words", async () => {
    const root = await repository();
    const turn = "길어요. ".repeat(40 * 1024);
    expect(await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: new Date() })).toBe(
      "too_long",
    );
    const items = instructionCaptureAttentionItems(await readInstructionCaptureAttention(root));
    const item = items.find((entry) => entry.kind === "owner_turns_too_long");
    expect(item).toMatchObject({
      state: "informational",
      unkept: { count: 1, largestBytes: Buffer.byteLength(turn) },
      unassessed: null,
    });
    expect(JSON.stringify(items)).not.toContain("길어요");
  });

  it("shows how many owner messages left the full queue unread, never their words", async () => {
    const root = await repository();
    const start = Date.now();
    const said = 300;
    for (let index = 0; index < said; index += 1)
      await enqueueInstructionCapture({
        repositoryRoot: root,
        source: "conversation",
        provider: "claude",
        ownerTurn: `말씀 ${index}이에요.`,
        precedingAgentTurn: null,
        messageId: `msg_${index.toString(16).padStart(24, "0")}`,
        now: new Date(start + index),
      });
    const items = instructionCaptureAttentionItems(await readInstructionCaptureAttention(root));
    expect(items.find((entry) => entry.kind === "owner_turns_unread")).toMatchObject({
      state: "informational",
      // Every message either still waits or is counted.
      count: said - (await listQueuedInstructionCaptures(root)).length,
      requiresUserAction: false,
    });
    expect(JSON.stringify(items)).not.toContain("말씀 0이에요");
  });

  it("shows an unknown number, never none, when the unread count cannot be opened", async () => {
    const root = await repository();
    const path = resolve(root, UNREAD_OWNER_TURNS_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{}", { mode: 0o000 });
    const items = instructionCaptureAttentionItems(await readInstructionCaptureAttention(root));
    expect(items.find((entry) => entry.kind === "owner_turns_unread")).toMatchObject({
      count: null,
      since: null,
      instruction: expect.stringContaining("unread_owner_turns_unreadable") as string,
    });
  });

  it("names no unconfirmed rule in an agent's prompt, only how many there are", async () => {
    const root = await repository();
    await intake(
      root,
      "Approved.",
      { ...canonicalInstruction, title: "Publish knowledge as pull requests" },
      async () => ({ verdict: "disagree", reasonIds: [] }),
      { turns: ["그대로진행해요"], quotes: ["그대로진행해요"] },
    );
    const lines = instructionCaptureCompactLines(await readInstructionCaptureAttention(root)).join(
      "\n",
    );
    expect(lines).toContain("1 held");
    expect(lines).not.toContain("Publish knowledge");
  });

  it("clears a held rule only by one that says the same, and only once that one is stored", async () => {
    const root = await repository();
    const refuse = async () => ({ verdict: "disagree" as const, reasonIds: [] });
    const owner = { turns: ["그대로진행해요"], quotes: ["그대로진행해요"] };
    const heldRule = { ...canonicalInstruction, title: "Commits", statement: "Sign every commit." };
    await intake(root, "Approved.", heldRule, refuse, owner);
    // The same title on another rule leaves it.
    const other = { ...heldRule, statement: "Write commits in English." };
    expect((await intake(root, other.statement, other)).result).toMatchObject({
      status: "applied",
    });
    expect(await heldTitles(root)).toEqual(["Commits"]);
    // The same rule, whose storing fails, leaves it too.
    const candidates = resolve(root, ".lervo/state/knowledge/durable-instruction-candidates");
    await rm(candidates, { recursive: true, force: true });
    await writeFile(candidates, "not a directory");
    const failed = await intake(root, heldRule.statement, heldRule);
    expect(failed.result?.status ?? "failed").not.toBe("applied");
    expect(await heldTitles(root)).toEqual(["Commits"]);
    await rm(candidates);
    expect((await intake(root, heldRule.statement, heldRule)).result).toMatchObject({
      status: "applied",
    });
    expect(await heldTitles(root)).toEqual([]);
  });

  it("shows where the owner sees it that a held rule is about to go", async () => {
    const root = await repository();
    const now = new Date();
    await holdOwnerRule(root, {
      proposed: { title: "Hide maintenance agents", statement: "The sidebar hides them." },
      reasonIds: ["cross_check_disagreed"],
      now: new Date(now.getTime() - 25 * 86_400_000),
    });
    await pruneHeldOwnerRules(root, now);
    const goes = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
    expect(await captureReport(root)).toContain(`removed on ${goes}`);
    const attention = await readInstructionCaptureAttention(root);
    expect(instructionCaptureAttentionItems(attention)[0]!.instruction).toContain(
      `removed on ${goes}`,
    );
    const lines = instructionCaptureCompactLines(attention).join("\n");
    expect(lines).toContain("1 removed within seven days");
    expect(lines).not.toContain("Hide maintenance agents");
  });

  it("says so when no more rules can be held, and drops none", async () => {
    const root = await repository();
    await holdUntilFull(root);
    const refused = await intake(
      root,
      "Approved.",
      canonicalInstruction,
      async () => ({ verdict: "disagree", reasonIds: [] }),
      { turns: ["그대로진행해요"], quotes: ["그대로진행해요"] },
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.result).toMatchObject({
      status: "not_stored",
      reasonIds: expect.arrayContaining(["held_rules_full"]),
    });
    const titles = await heldTitles(root);
    expect(titles).toHaveLength(65);
    expect(titles.some((title) => title.includes("no room"))).toBe(true);
  });

  it("says that a rule submitted again only waits for room, not that it is retried", async () => {
    const root = await repository();
    const proposed = {
      title: canonicalInstruction.title!,
      statement: canonicalInstruction.statement!,
    };
    const unavailable = async () => {
      throw new Error("no provider");
    };
    const owner = { turns: ["그대로진행해요"], quotes: ["그대로진행해요"] };
    const first = await intake(root, "Approved.", canonicalInstruction, unavailable, owner);
    expect(first.result).toMatchObject({ status: "queued" });
    expect(formatIntake(first.result as DurableInstructionIntakeResult, null)).toContain(
      "retries it until it is stored",
    );
    const [queued] = await listQueuedInstructionCaptures(root);
    expect(queued).toMatchObject({ proposedRule: proposed });
    await holdUntilFull(root);
    // The background reads the turn, finds no rule in it, and has no room to hold the submitted one.
    expect(await captureCycle(root)).toMatchObject({ status: "completed", assessedCount: 1 });
    const again = await intake(root, "Approved.", canonicalInstruction, unavailable, owner);
    expect(again.result).toMatchObject({
      status: "queued",
      captureId: queued!.captureId,
      reasonIds: expect.arrayContaining(["held_rules_full"]),
    });
    const said = formatIntake(again.result as DurableInstructionIntakeResult, null);
    expect(said).toContain("waits for room");
    expect(said).not.toContain("retries it");
  });

  it("dismisses a held rule, and holds one submitted twice once", async () => {
    const root = await repository();
    const refuse = async () => ({ verdict: "disagree" as const, reasonIds: [] });
    const owner = { turns: ["그대로진행해요"], quotes: ["그대로진행해요"] };
    const first = await intake(root, "Approved.", canonicalInstruction, refuse, owner);
    const second = await intake(root, "Approved.", canonicalInstruction, refuse, owner);
    expect(second.result!.captureId).toBe(first.result!.captureId);
    expect(await heldTitles(root)).toHaveLength(1);
    expect(
      await runCli(["knowledge", "instruction", "capture", "--dismiss", first.result!.captureId!], {
        cwd: root,
        stdout: () => undefined,
        stderr: () => undefined,
      }),
    ).toBe(0);
    expect(await heldTitles(root)).toEqual([]);
  });

  it("compares the rule with the owner's own turn, not with what the agent wrote", async () => {
    const root = await repository();
    const ownerTurn = "예전 서버는 치워도 돼요. 지금은 노트북에서만 일해요.";
    // The agent's request states a clause the owner never said, so the request alone would pass.
    const request = "The Hub is retired. Knowledge is still published as pull requests.";
    const added = await intake(
      root,
      request,
      { ...canonicalInstruction, title: "The Hub is retired", statement: request },
      async () => ({ verdict: "disagree", reasonIds: ["obligation_added"] }),
      { turns: [ownerTurn, "Unrelated."], quotes: ["지금은 노트북에서만  일해요."] },
    );
    expect(added.checks).toEqual([ownerTurn]);
    expect(added.result).toMatchObject({ status: "held", ruleId: null });
    expect(await heldTitles(root)).toEqual(["The Hub is retired"]);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it.each([
    ["no owner words", null, "owner_words_missing", 0],
    [
      "words the owner never said",
      ["Publish knowledge as pull requests."],
      "owner_words_not_found",
      1,
    ],
    [
      "one of two quotes the owner never said",
      ["Use Conventional Commits.", "Always."],
      "owner_words_not_found",
      1,
    ],
    [
      "part of a sentence the owner said (pli_c1eaebe1)",
      ["Conventional Commits."],
      "owner_words_partial",
      1,
    ],
  ])("stores no owner rule from %s", async (_name, quotes, reason, heldCount) => {
    const root = await repository();
    const refused = await intake(
      root,
      canonicalInstruction.statement!,
      canonicalInstruction,
      undefined,
      {
        turns: ["Use Conventional Commits."],
        quotes,
      },
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.result).toMatchObject({
      status: heldCount === 0 ? "not_stored" : "held",
      reasonIds: [reason],
      ruleId: null,
    });
    expect(refused.checks).toEqual([]);
    expect(await heldTitles(root)).toHaveLength(heldCount);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("keeps an older rule the new one lists as replaced but does not name (issue #830)", async () => {
    const root = await repository();
    const older = await intake(root, "Use Conventional Commits for every repository commit.", {
      ...canonicalInstruction,
      statement: "Use Conventional Commits for every repository commit.",
    });
    const request = "Exactly two lanes run on the machine; every other session holds.";
    const newer = await intake(root, request, {
      ...canonicalInstruction,
      title: "Two lanes",
      statement: request,
      conflict: "possible",
      replaces: [older.result!.targetPath!],
    });
    expect(newer.result).toMatchObject({
      status: "applied",
      replacedPaths: [],
      heldReplacementPaths: [older.result!.targetPath],
    });
    expect(newer.result!.reasonIds).toContain("replacement_not_declared");
    await expect(access(resolve(root, older.result!.targetPath!))).resolves.toBeUndefined();
  });

  it("commits a retirement, and refuses one off the base branch instead of leaving a deletion (issue #834)", async () => {
    const root = await repository();
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args],
        {
          encoding: "utf8",
        },
      );
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "chore: start");
    const rule = await intake(root, "Use Conventional Commits for every repository commit.");
    expect(rule.result).toMatchObject({ status: "applied" });
    const path = rule.result!.targetPath!;
    expect(git("status", "--porcelain")).toBe("");
    const retire = async () => {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const code = await runCli(
        [
          "knowledge",
          "instruction",
          "retire",
          rule.result!.ruleId!,
          "--json",
          ...(await ownerRetires(root)),
        ],
        {
          cwd: root,
          stdout: (message) => stdout.push(message),
          stderr: (message) => stderr.push(message),
        },
        retireAgrees,
      );
      return { code, stdout: stdout.join(""), stderr: stderr.join("") };
    };
    // Off the base branch Lervo commits nothing, so it deletes nothing either.
    git("checkout", "-q", "-b", "feature");
    expect((await retire()).code).not.toBe(0);
    await expect(access(resolve(root, path))).resolves.toBeUndefined();
    expect(git("status", "--porcelain")).toBe("");
    // On the base branch the deletion lands in its own commit, never only in the working tree.
    git("checkout", "-q", "main");
    const retired = await retire();
    expect(retired.code, retired.stderr).toBe(0);
    expect(JSON.parse(retired.stdout)).toMatchObject({
      status: "retired",
      commitHash: expect.any(String),
    });
    await expect(access(resolve(root, path))).rejects.toMatchObject({ code: "ENOENT" });
    expect(git("status", "--porcelain")).toBe("");
    expect(git("log", "-1", "--format=%s")).toBe("docs: retire an owner rule\n");
  });

  it("keeps a rule whose retirement commit fails after staging the deletion (issue #834)", async () => {
    const root = await repository();
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args],
        { encoding: "utf8" },
      );
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "chore: start");
    const rule = await intake(root, "Use Conventional Commits for every repository commit.");
    const path = rule.result!.targetPath!;
    const before = await readFile(resolve(root, path), "utf8");
    // Signing fails, so `git commit` fails after Lervo staged the deletion.
    git("config", "commit.gpgsign", "true");
    git("config", "gpg.program", "false");
    const stderr: string[] = [];
    expect(
      await runCli(
        [
          "knowledge",
          "instruction",
          "retire",
          rule.result!.ruleId!,
          "--json",
          ...(await ownerRetires(root)),
        ],
        {
          cwd: root,
          stdout: () => undefined,
          stderr: (message) => stderr.push(message),
        },
        retireAgrees,
      ),
    ).not.toBe(0);
    expect(stderr.join("")).toContain("could not be committed; the rule is kept");
    expect(await readFile(resolve(root, path), "utf8")).toBe(before);
    expect(git("status", "--porcelain")).toBe("");
  });

  describe("an owner's amendment of one clause of a rule (ADR-0707)", () => {
    /** The clause changes each owner sentence states, as the independent check would read them. */
    const STATED = new Map([[OWNER_AMENDMENT_WORDS, [SHADOW_CLAUSE_BEFORE, SHADOW_CLAUSE_AFTER]]]);
    const shown: { amends?: { changedClauses: { before: string[]; after: string[] }[] } }[] = [];

    /**
     * Stands for the independent check. It is shown what the real request shows it: without an
     * amendment, the whole rule must be the owner's new words, which state one change only, so it
     * disagrees as it did on 2026-12-03; with one, it agrees only when the new words state every
     * changed clause.
     */
    const check = async (input: Parameters<typeof durableInstructionCrossCheckRequest>[0]) => {
      const request = durableInstructionCrossCheckRequest(input) as (typeof shown)[number];
      shown.push(request);
      if (request.amends === undefined)
        return { verdict: "disagree" as const, reasonIds: ["owner_words_unmatched"] };
      const [before, after] = STATED.get(input.ownerText) ?? [];
      const stated = request.amends.changedClauses.every(
        (change) => change.before.join("\n") === before && change.after.join("\n") === after,
      );
      return stated
        ? { verdict: "agree" as const, reasonIds: [] }
        : { verdict: "disagree" as const, reasonIds: ["amendment_change_unstated"] };
    };

    /** A rule as the owner, or an agent, stated it, then the owner's words amending it. */
    async function amend(
      statement: string,
      earlier: Partial<GroundedDurableInstruction> = {},
      words = OWNER_AMENDMENT_WORDS,
      exceptions: string[] = [],
    ) {
      shown.length = 0;
      const root = await repository();
      const before = {
        ...canonicalInstruction,
        title: CRAFT_STANDARD_TITLE,
        statement: CRAFT_STANDARD_STATEMENT,
        ...earlier,
      };
      const craft = await intake(root, before.statement!, before);
      expect(craft.result).toMatchObject({ status: "applied" });
      const earlierBytes = (await readFile(resolve(root, craft.result!.targetPath!))).byteLength;
      const amended = await intake(
        root,
        statement,
        {
          ...canonicalInstruction,
          operation: "replace",
          // The rule keeps its title and names no rule ID, as the held amendment did.
          title: before.title,
          statement,
          exceptions,
          conflict: "possible",
          replaces: [craft.result!.targetPath!],
        },
        check as never,
        { turns: [words], quotes: [words] },
      );
      return { root, craft: craft.result!, earlierBytes, amended };
    }

    it("replaces rule_63422dba with only the window-shadow clause changed", async () => {
      const { root, craft, amended } = await amend(AMENDED_STATEMENT);
      expect(craft.ruleId).toBe(CRAFT_STANDARD_RULE_ID);
      expect(amended.result).toMatchObject({
        status: "applied",
        fidelity: "cross_checked",
        replacedPaths: [craft.targetPath],
        heldReplacementPaths: [],
      });
      await expect(access(resolve(root, craft.targetPath!))).rejects.toMatchObject({
        code: "ENOENT",
      });
      const stored = await readFile(resolve(root, amended.result!.targetPath!), "utf8");
      expect(stored).toContain(`    replaces:\n      - ${CRAFT_STANDARD_RULE_ID}`);
      expect(stored).toContain(`# ${CRAFT_STANDARD_TITLE}\n\n${AMENDED_STATEMENT}\n`);
      expect(await heldTitles(root)).toEqual([]);
    });

    it("holds an amendment that also changes a clause the owner did not mention", async () => {
      const { root, craft, amended } = await amend(OVERREACHING_STATEMENT);
      expect(amended.result).toMatchObject({
        status: "held",
        reasonIds: expect.arrayContaining(["cross_check_disagreed"]),
      });
      await expect(access(resolve(root, craft.targetPath!))).resolves.toBeUndefined();
      expect(await heldTitles(root)).toEqual([CRAFT_STANDARD_TITLE]);
    });

    it("never takes an inferred rule's clauses as the owner's earlier words", async () => {
      const { root, craft, amended } = await amend(AMENDED_STATEMENT, { authority: "inferred" });
      expect(await readFile(resolve(root, craft.targetPath!), "utf8")).toContain(
        "authority: inferred",
      );
      // The title names the rule, so the check is asked, but with nothing the earlier rule backs.
      expect(shown).toHaveLength(1);
      expect(shown[0]).not.toHaveProperty("amends");
      expect(amended.result).toMatchObject({
        status: "held",
        reasonIds: expect.arrayContaining(["cross_check_disagreed"]),
      });
      await expect(access(resolve(root, craft.targetPath!))).resolves.toBeUndefined();
    });

    it("compares a rule longer than the catalog excerpt with all of its text", async () => {
      const clause = (index: number) =>
        `${index}번째 표면은 같은 높이와 모서리와 글꼴과 여백을 써요`;
      const clauses = Array.from({ length: 25 }, (_, index) => clause(index + 1));
      const statement = `${clauses.join("; ")}.`;
      const exceptions = ["시스템이 그리는 창은 이 기준의 예외예요."];
      const changed = "3번째 표면은 메뉴 그림자를 써요";
      const words = "3번째 표면에는 메뉴 그림자를 써 주세요";
      STATED.set(words, [clause(3), changed]);
      const { root, craft, earlierBytes, amended } = await amend(
        statement.replace(`${clause(3)};`, `${changed};`),
        { title: "모든 표면을 하나의 공예 기준에 맞춰요", statement, exceptions },
        words,
        exceptions,
      );
      // The catalog cuts the rule at 2,048 bytes; its tail would otherwise show as added clauses.
      expect(earlierBytes).toBeGreaterThan(2_048);
      expect(shown[0]!.amends!.changedClauses).toEqual([
        { part: "statement", before: [clause(3)], after: [changed] },
      ]);
      expect(amended.result).toMatchObject({
        status: "applied",
        replacedPaths: [craft.targetPath],
      });
      await expect(access(resolve(root, craft.targetPath!))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  });

  it("replaces a conflicting older rule, and retire undoes the newer one", async () => {
    const root = await repository();
    const older = await intake(root, "Use Conventional Commits for every repository commit.", {
      ...canonicalInstruction,
      statement: "Use Conventional Commits for every repository commit.",
    });
    const newerRequest = `Use Conventional Commits with a package scope for every commit, instead of ${older.result!.ruleId}.`;
    const newer = await intake(root, newerRequest, {
      ...canonicalInstruction,
      operation: "replace",
      title: "Scoped conventional commits",
      statement: newerRequest,
      conflict: "possible",
      replaces: [older.result!.targetPath!],
    });
    expect(newer.result).toMatchObject({
      status: "applied",
      replacedPaths: [older.result!.targetPath],
    });
    await expect(access(resolve(root, older.result!.targetPath!))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(resolve(root, newer.result!.targetPath!), "utf8")).toContain(
      `    replaces:\n      - ${older.result!.ruleId}`,
    );

    // Only the owner's words retire a rule: none, a quote of nothing the owner sent, or words the
    // check does not agree end it, and the rule stays in force.
    const ruleId = newer.result!.ruleId!;
    const attempt = async (extra: string[], verdict: "agree" | "disagree" = "agree") => {
      const out: string[] = [];
      const code = await runCli(
        ["knowledge", "instruction", "retire", ruleId, "--json", ...extra],
        { cwd: root, stdout: (message) => out.push(message), stderr: () => undefined },
        { crossCheckDurableInstruction: async () => ({ verdict, reasonIds: [] }) },
      );
      return { code, error: code === 0 ? null : JSON.parse(out.join("")).error?.code };
    };
    expect(await attempt([])).toEqual({ code: 1, error: "owner_words_missing" });
    expect(
      await attempt(["--provider", "codex", "--owner-words", "Retire the scoped commit rule."]),
    ).toEqual({ code: 1, error: "owner_words_not_found" });
    expect(await attempt(["--provider", "codex", "--owner-words", "with a package scope"])).toEqual(
      { code: 1, error: "owner_words_partial" },
    );
    const words = await ownerRetires(root);
    expect(await attempt(words, "disagree")).toEqual({ code: 1, error: "cross_check_disagreed" });
    await expect(access(resolve(root, newer.result!.targetPath!))).resolves.toBeUndefined();
    expect(await readRuleSource(root, ruleId)).not.toBeNull();
    const stdout: string[] = [];
    const stderr: string[] = [];
    expect(
      await runCli(
        ["knowledge", "instruction", "retire", ruleId, "--json", ...words],
        {
          cwd: root,
          stdout: (message) => stdout.push(message),
          stderr: (message) => stderr.push(message),
        },
        retireAgrees,
      ),
      stderr.join(""),
    ).toBe(0);
    // A retired rule's source is kept no longer.
    expect(await readRuleSource(root, ruleId)).toBeNull();
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      status: "retired",
      ruleId: newer.result!.ruleId,
    });
    await expect(access(resolve(root, newer.result!.targetPath!))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("removes the owner review command", async () => {
    const root = await repository();
    const stderr: string[] = [];
    expect(
      await runCli(
        ["knowledge", "instruction", "review", "kinstruction_x", "--decision", "apply"],
        { cwd: root, stdout: () => undefined, stderr: (message) => stderr.push(message) },
      ),
    ).toBe(1);
    expect(stderr.join("")).toContain("intake, status, retire, withdraw, capture, and bridge");
  });

  it("queues the request for background retry when semantic resolution fails", async () => {
    const root = await repository();
    await recordOwnerTurn(root, {
      turn: "Never restrict work to one host.",
      precedingAgentTurn: null,
      messageId: `msg_${"9".repeat(24)}`,
      now: new Date(),
    });
    let observedTimeout: number | undefined;
    const stdout: string[] = [];
    expect(
      await runCli(
        ["knowledge", "instruction", "intake", "--provider", "claude", "--stdin", "--json"],
        {
          cwd: root,
          stdout: (message) => stdout.push(message),
          stderr: () => undefined,
          stdin: async () =>
            JSON.stringify({
              schemaVersion: 1,
              request: "Never restrict work to one host.",
              ownerWords: ["Never restrict work to one host."],
            }),
        },
        {
          groundProductionRequest: async (input) => {
            observedTimeout = input.timeoutMs;
            throw new GroundProductionRequestError(
              Object.assign(new Error("The provider JSON runner did not complete (timed_out)."), {
                code: "knowledge_compile_failed",
                processStatus: "timed_out",
              }),
            );
          },
        },
      ),
    ).toBe(0);
    expect(observedTimeout).toBe(DURABLE_INSTRUCTION_GROUNDING_TIMEOUT_MS);
    expect(DURABLE_INSTRUCTION_GROUNDING_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      status: "queued",
      reasonIds: ["semantic_resolution_failed", "semantic_resolution_provider_timed_out"],
      candidate: null,
    });
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        retained: true,
        ownerTurn: "Never restrict work to one host.",
        // The app's number of the owner's message goes with it, for the rule's source.
        messageIds: [`msg_${"9".repeat(24)}`],
      }),
    ]);
  });
});
