// ADR-0728: every prompt answer and every covered tool answer ends with the owner rules placed in
// `every_reply` (ADR-0729), after all other Lervo context; the second `PreToolUse` group prints
// only those rules. ADR-0822: a prompt answer carries them in full, a tool answer by title.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  EVERY_REPLY_RULE_TITLES_HEADING,
  EVERY_REPLY_RULES_HEADING,
  withPolicyKnowledgeAuthority,
} from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  recordKnowledgeRuleScopes,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { formatTerminalCachedBase } from "../src/terminal-cached-base.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { deliveries, selectWriter } from "./knowledge-delivery-fixture.js";
import { FakeForge, git, ruleId, rulePath, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-every-reply-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A checkout whose one rule moved to the store, placed in `every_reply` when `placed`. */
async function checkout(placed: boolean): Promise<string> {
  const root = await storeRepository(roots);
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
    if (placed) {
      const basedOn = readKnowledgeStore(storage).items.get(ruleId)!.contentHash;
      await recordKnowledgeRuleScopes(
        storage,
        [
          {
            ruleId,
            scope: { paths: [], roles: [], phases: [], actions: [] },
            documents: [],
            derivation: {
              basedOn,
              outcome: "derived",
              reachScheme: 2,
              reach: "every_reply",
              reasonIds: [],
              grounds: [],
              evidenceRefs: ["sha256:proposal", "sha256:check"],
              by: "lervo",
              decidedAt: "2026-12-06T00:00:00.000Z",
            },
          },
        ],
        new Date("2026-12-06T00:00:00.000Z"),
      );
    }
  } finally {
    await storage.close();
  }
  const policy = join(root, ".lervo/knowledge/policy.yaml");
  await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
  git(root, "rm", "--quiet", rulePath);
  git(root, "commit", "--quiet", "-am", "chore: move Lervo knowledge to the Lervo store");
  return root;
}

/** The permission decision of the last hook answer, when it made one. */
let lastDecision: string | null = null;

async function hook(root: string, flag: string[], input: Record<string, unknown>) {
  const stdout: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2", ...flag],
    {
      cwd: root,
      stdin: async () => JSON.stringify({ session_id: "session-1", cwd: root, ...input }),
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
    },
    { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
  );
  expect(code).toBe(0);
  const text = stdout.join("");
  if (text === "") {
    lastDecision = null;
    return null;
  }
  const answer = JSON.parse(text) as {
    hookSpecificOutput?: {
      additionalContext?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
  };
  lastDecision = answer.hookSpecificOutput?.permissionDecision ?? null;
  // A deny's reason is what the model reads in place of the context.
  return (
    answer.hookSpecificOutput?.additionalContext ??
    answer.hookSpecificOutput?.permissionDecisionReason ??
    null
  );
}

const tool = (name: string, toolInput: Record<string, unknown>) => ({
  hook_event_name: "PreToolUse",
  tool_name: name,
  tool_input: toolInput,
  tool_use_id: `toolu_${name}`,
});

const ENDING = `${EVERY_REPLY_RULES_HEADING}\n\nOwner rule ${ruleId}:\n# Keep replies short\n\nReply in two sentences.`;
const TOOL_ENDING = `${EVERY_REPLY_RULE_TITLES_HEADING}\n- ${ruleId}: Keep replies short`;

describe("the endings of every prompt and tool answer (ADR-0728)", () => {
  it("ends the answer of a file tool, Bash, WebFetch, and an MCP tool with every placed rule's title", async () => {
    const root = await checkout(true);
    const read = await hook(root, ["--knowledge"], tool("Read", { file_path: "README.md" }));
    expect(read?.endsWith(TOOL_ENDING)).toBe(true);
    const bash = await hook(root, ["--knowledge"], tool("Bash", { command: "ls" }));
    expect(bash?.endsWith(TOOL_ENDING)).toBe(true);
    // ADR-0822: the body came with the prompt and the session's set, not with each tool answer.
    expect(bash).not.toContain("Reply in two sentences.");
    // The second group carries nothing but the rules.
    expect(await hook(root, ["--every-reply"], tool("WebFetch", { url: "https://x" }))).toBe(
      TOOL_ENDING,
    );
    expect(await hook(root, ["--every-reply"], tool("mcp__docs__read", {}))).toBe(TOOL_ENDING);
  });

  it("ends a deny with the placed rules' titles, after the rules that held the call", async () => {
    const root = await checkout(true);
    const commitRuleId = `rule_${"d".repeat(24)}`;
    const storage = await openKnowledgeStoreStorage(root);
    try {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kcan_commit_rule",
        ruleId: commitRuleId,
        text: `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${commitRuleId}\n    authority: explicit_user\n    scope:\n      actions: [commit]\n---\n\n# Sign commits\n\nSign every commit.\n`,
        supersedes: [],
      });
    } finally {
      await storage.close();
    }
    const denied = await hook(root, ["--knowledge"], tool("Bash", { command: "git commit -m x" }));
    expect(lastDecision).toBe("deny");
    expect(denied).toContain("Sign every commit.");
    expect(denied?.endsWith(TOOL_ENDING)).toBe(true);
  });

  it("ends a prompt answer with the placed rules in full, after all other context", async () => {
    const root = await checkout(true);
    // The fixture's stray lineage file degrades a prompt's knowledge inspection; a degraded
    // answer carries no owner rule (ADR-0719), so it goes first.
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    const prompt = await hook(root, [], {
      hook_event_name: "UserPromptSubmit",
      prompt: "Go on.",
    });
    expect(prompt).not.toContain("Lervo context degraded");
    expect(prompt?.endsWith(ENDING)).toBe(true);
    expect(prompt?.indexOf(EVERY_REPLY_RULES_HEADING)).toBe(prompt!.length - ENDING.length);
  });

  it("records each prompt and tool answer's ending with its form and what the call does (ADR-0853)", async () => {
    const root = await checkout(true);
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    await selectWriter(root, 31);
    await hook(root, [], { hook_event_name: "UserPromptSubmit", prompt: "Go on." });
    await hook(root, ["--knowledge"], tool("Read", { file_path: "README.md" }));
    // The same titles again: a record would only repeat the last one.
    await hook(root, ["--knowledge"], tool("Grep", { pattern: "x" }));
    // The first prompt also carries the rule set, which has its own record.
    const recorded = (await deliveries(root)).filter(
      ({ loadedRuleIds }) => (loadedRuleIds as string[]).length === 0,
    );
    expect(
      recorded.map(({ trigger, ruleForms, callKinds }) => [trigger, ruleForms, callKinds]),
    ).toEqual([
      ["prompt", [{ ruleId, form: "full" }], undefined],
      ["tool_call", [{ ruleId, form: "title" }], ["read"]],
    ]);
  });

  it("ends nothing with a rule that is not placed in every_reply", async () => {
    const root = await checkout(false);
    expect(await hook(root, ["--every-reply"], tool("WebFetch", { url: "https://x" }))).toBeNull();
    const bash = await hook(root, ["--knowledge"], tool("Bash", { command: "ls" }));
    expect(bash ?? "").not.toContain(EVERY_REPLY_RULE_TITLES_HEADING);
  });

  it("ends no cached base: a base up to 30 minutes old could carry a retired rule (ADR-0719)", () => {
    const answer = (
      JSON.parse(formatTerminalCachedBase(["pointer", "x".repeat(400)], new Date(0)))
        .hookSpecificOutput as { additionalContext: string }
    ).additionalContext;
    expect(answer).toContain("carries none rather than part of them");
    expect(answer).not.toContain(EVERY_REPLY_RULES_HEADING);
  });
});
