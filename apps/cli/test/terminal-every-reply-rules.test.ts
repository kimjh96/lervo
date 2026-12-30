// ADR-0728: every prompt answer and every covered tool answer ends with the owner rules placed in
// `every_reply` (ADR-0729), after all other Lervo context; the second `PreToolUse` group prints
// only those rules. ADR-0822: a prompt answer carries them in full, a tool answer by title.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { knowledgeStoreDirectoryOf, openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  EVERY_REPLY_RULE_TITLES_HEADING,
  EVERY_REPLY_RULES_HEADING,
  sha256,
  updateDocumentFreshnessSuspicionSets,
} from "@lervo/repository-knowledge";
import { listKnowledgeRules, writeOwnerKnowledgeRule } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { keepTerminalCachedBase } from "../src/terminal-cached-base.js";
import {
  everyReplyEndingFor,
  everyReplyEndingInTime,
  readEveryReplyEnding,
} from "../src/terminal-every-reply-rules.js";
import { terminalContextEnvironment } from "../src/terminal-context-request.js";
import { terminalProviderSessionDigest } from "../src/terminal-event-coordinates.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { recordTurnGovernance } from "../src/turn-governance.js";
import { everyReplyCheckout } from "./every-reply-fixture.js";
import { storeGoverningIndex } from "./governing-index-fixture.js";
import { limitedTo } from "./hook-delivery-fixture.js";
import { deliveries, selectWriter } from "./knowledge-delivery-fixture.js";
import { ruleId } from "./knowledge-store-fixture.js";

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
const NOTICE =
  '<task-notification>\n<task-id>b6dsi18su</task-id>\n<status>completed</status>\n<summary>Background command "Read README.md" completed (exit code 0)</summary>\n</task-notification>';
const TOOL_ENDING = `${EVERY_REPLY_RULE_TITLES_HEADING}\n- Keep replies short`;

describe("the endings of every prompt and tool answer (ADR-0728)", () => {
  it("ends the answer of a file tool, Bash, WebFetch, and an MCP tool with every placed rule's title", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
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

  // ADR-1112: a subagent gets only the titles, and finds a rule by its title in the list of rules.
  it("titles a rule in the ending exactly as the list the heading names does", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    const storage = await openKnowledgeStoreStorage(root);
    const listed = await listKnowledgeRules(storage, root).finally(() => storage.close());
    const title = listed.rules.find((rule) => rule.ruleId === ruleId)?.title;
    const ending = await hook(root, ["--every-reply"], tool("WebFetch", { url: "https://x" }));
    expect(ending?.split("\n").slice(1)).toEqual([`- ${title}`]);
    expect(ending).toContain("`lervo knowledge rules`");
  });

  it("ends a deny with the placed rules' titles, after the rules that held the call", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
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
    const root = await everyReplyCheckout(roots, [ruleId]);
    // The fixture's stray lineage file fails a prompt's knowledge inspection, so it goes first.
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    const prompt = await hook(root, [], {
      hook_event_name: "UserPromptSubmit",
      prompt: "Go on.",
    });
    expect(prompt).not.toContain("Lervo context degraded");
    expect(prompt?.endsWith(ENDING)).toBe(true);
    expect(prompt?.indexOf(EVERY_REPLY_RULES_HEADING)).toBe(prompt!.length - ENDING.length);
  });

  it("answers the provider's own notice of an ended task as a tool is, with the titles alone (ADR-1112)", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    // Once a tool hook ran, tool calls bring the session's rules and its prompts carry none.
    await hook(root, ["--knowledge"], tool("Bash", { command: "ls" }));
    const say = (prompt: string) => hook(root, [], { hook_event_name: "UserPromptSubmit", prompt });
    expect(await say(NOTICE)).toBe(TOOL_ENDING);
    expect(await say(`${NOTICE}\n${NOTICE}`)).toBe(TOOL_ENDING);
    // Words beside a notice are somebody's, so they are answered in full.
    const words = await say(`${NOTICE}\nGo on with README.md.`);
    expect(words).toContain("Lervo compact terminal context.");
    expect(words?.endsWith(ENDING)).toBe(true);
  });

  it("tells the check of the session's last turn with a notice, whose own turn replaces it (ADR-1112)", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    await hook(root, ["--knowledge"], tool("Bash", { command: "ls" }));
    const code = "apps/cli/src/upgrade.ts";
    const canon = "docs/decisions/0001-upgrade.md";
    await storeGoverningIndex(root, { [canon]: [code] });
    const ended = (turnKey: string, path: string, selectedPaths: string[]) =>
      recordTurnGovernance({
        root,
        session: terminalProviderSessionDigest("claude", "session-1"),
        turnKey,
        changes: { told: [{ checkout: root, paths: [path] }], untold: [] },
        selectedPaths,
        steps: { status: "observed", steps: [], unjudged: [] },
        query: "ran",
        at: new Date().toISOString(),
      });
    const say = (prompt: string) => hook(root, [], { hook_event_name: "UserPromptSubmit", prompt });
    await ended("evt_1", code, [canon]);
    const told = await say(NOTICE);
    expect(told).toContain(`Lervo check: an earlier turn of this session changed ${code}`);
    expect(told).toContain(canon);
    expect(told?.endsWith(`\n\n${TOOL_ENDING}`)).toBe(true);
    expect(told).not.toContain("Lervo compact terminal context.");
    // The notice's turn changes another file; what it was told is neither lost nor told again.
    await ended("evt_2", "README.md", []);
    expect(await say("Go on.")).not.toContain("Lervo check:");
  });

  /** A session whose turns end one after the other, each leaving what it found. */
  async function endingTurns() {
    const root = await everyReplyCheckout(roots, [ruleId]);
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    await hook(root, ["--knowledge"], tool("Bash", { command: "ls" }));
    const ended = (digit: string, at: number, summaryNotice?: string, checkout = root) =>
      updateDocumentFreshnessSuspicionSets(root, new Date(), (sets) => [
        ...sets,
        {
          schemaVersion: 1,
          suspicionSetId: `kfsus_${digit.repeat(24)}`,
          enforcementPoint: "turn_end",
          changeDigest: sha256(digit),
          baseRevision: null,
          headRevision: null,
          workId: null,
          occurredAt: new Date(at).toISOString(),
          documents: [],
          truncatedCount: 0,
          sessionDigest: sha256("session-1"),
          checkoutDigest: sha256(checkout),
          checkedCommits: [],
          ...(summaryNotice === undefined ? {} : { summaryNotice }),
        },
      ]);
    const prompt = (text: string) =>
      hook(root, [], { hook_event_name: "UserPromptSubmit", prompt: text });
    return { root, ended, prompt };
  }

  it("tells the summary change of the session's last turn with a notice, whose own turn leaves a newer set (ADR-1112)", async () => {
    const { ended, prompt } = await endingTurns();
    const line = "Lervo: README.md leaves the summary set (3 areas, needs 4).";
    await ended("1", Date.now() - 60_000, line);
    expect(await prompt("What changed?")).toContain(line);
    expect(await prompt(NOTICE)).toContain(line);
    await ended("2", Date.now());
    expect(await prompt("Go on.")).not.toContain(line);
  });

  it.each([200, 800, 1200])(
    "shows the summary changes of two checkouts, %i characters each, or says that it left them out",
    async (size) => {
      const { root, ended, prompt } = await endingTurns();
      const at = Date.now() - 60_000;
      const changes = ["1", "2"].map((digit) =>
        `Lervo: docs/${digit}.md leaves the summary set (3 areas, needs 4). `.padEnd(size, digit),
      );
      await ended("1", at, changes[0]);
      await ended("2", at, changes[1], `${root}-other`);
      const told = await prompt("What changed?");
      const shown = changes.filter((change) => told!.includes(change)).length;
      if (size === 200) expect(shown).toBe(2);
      if (size === 1200) expect(shown).toBeLessThan(2);
      const leftOut = told!.split("\n").filter((line) => line.startsWith("Lervo left lines out"));
      expect(leftOut.some((line) => line.includes("`lervo knowledge freshness status`"))).toBe(
        shown < 2,
      );
    },
  );

  // The turn this prompt opens replaces the check as it ends, so a check left out is never told.
  it("tells the last turn's document check and names what waits, however long the other lines are", async () => {
    const { root, ended, prompt } = await endingTurns();
    const code = "apps/cli/src/upgrade.ts";
    const canon = Array.from(
      { length: 5 },
      (_, index) => `docs/decisions/000${index}-${"upgrade-".repeat(20)}.md`,
    );
    await storeGoverningIndex(root, Object.fromEntries(canon.map((path) => [path, [code]])));
    await recordTurnGovernance({
      root,
      session: terminalProviderSessionDigest("claude", "session-1"),
      turnKey: "evt_ended",
      changes: { told: [{ checkout: root, paths: [code] }], untold: [] },
      selectedPaths: canon,
      steps: { status: "observed", steps: [], unjudged: [] },
      query: "ran",
      at: new Date().toISOString(),
    });
    await ended("1", Date.now() - 60_000, "Lervo: a summary change. ".repeat(130));
    const told = (await prompt("What changed?"))!;
    for (const path of canon) expect(told).toContain(path);
    expect(told).toContain("Lervo left lines out");
    expect(told).toContain("`lervo knowledge freshness status`");
  });

  it("says with a notice that a damaged store could not be read, which the notice's own turn sets aside", async () => {
    const { root, ended, prompt } = await endingTurns();
    await ended("1", Date.now() - 60_000);
    await writeFile(
      join(root, ".lervo/state/knowledge/freshness-suspicions/sets.json"),
      "{ damaged",
    );
    const unread = "freshness_turn_delta_unread";
    expect(await prompt(NOTICE)).toContain(unread);
    expect(await prompt("What is left?")).toContain(unread);
    await ended("2", Date.now());
    expect(await prompt("Go on.")).not.toContain(unread);
  });

  it("records each prompt and tool answer's ending with its form and what the call does (ADR-0853)", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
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

  it("records an ending again after an answer the busy store did not record (ADR-0855)", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    await selectWriter(root, 31);
    const titles = async () =>
      (await deliveries(root)).filter(({ ruleForms }) =>
        (ruleForms as { form: string }[] | undefined)?.some(({ form }) => form === "title"),
      );
    const read = () => hook(root, ["--knowledge"], tool("Read", { file_path: "README.md" }));
    expect(await titles()).toEqual([]);
    const path = resolve(await knowledgeStoreDirectoryOf(root), "events.sqlite");
    const writer = new DatabaseSync(path);
    writer.exec("BEGIN IMMEDIATE");
    try {
      expect(await read()).toContain("knowledge_delivery_unrecorded");
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
    expect(await titles()).toEqual([]);
    expect(await read()).not.toContain("knowledge_delivery_unrecorded");
    expect(await titles()).toHaveLength(1);
  });

  it("ends nothing with a rule that is not placed in every_reply", async () => {
    const root = await everyReplyCheckout(roots, []);
    expect(await hook(root, ["--every-reply"], tool("WebFetch", { url: "https://x" }))).toBeNull();
    const bash = await hook(root, ["--knowledge"], tool("Bash", { command: "ls" }));
    expect(bash ?? "").not.toContain(EVERY_REPLY_RULE_TITLES_HEADING);
  });

  it("ends a prompt whose context could not be prepared with the whole placed rules", async () => {
    // Its stray lineage file fails the knowledge inspection.
    const root = await everyReplyCheckout(roots, [ruleId]);
    const context = await hook(root, [], {
      hook_event_name: "UserPromptSubmit",
      prompt: "Fix the README",
    });
    expect(context).toContain("Lervo context degraded (knowledge_inspection_failed)");
    expect(context).toContain("this prompt's answer ends with the rules for every reply in full");
    expect(context?.endsWith(ENDING)).toBe(true);
    // A notice ends with the titles, and says so.
    const notice = await hook(root, [], { hook_event_name: "UserPromptSubmit", prompt: NOTICE });
    expect(notice).toContain("Lervo context degraded (knowledge_inspection_failed)");
    expect(notice).toContain("ends with the rules for every reply by title");
    expect(notice?.endsWith(`\n\n${TOOL_ENDING}`)).toBe(true);
  });

  it("gives a session whose tool hook never ran its rules with a notice, once (ADR-1112)", async () => {
    const root = await everyReplyCheckout(roots, []);
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    const say = (prompt: string) => hook(root, [], { hook_event_name: "UserPromptSubmit", prompt });
    expect(await say(NOTICE)).toContain("Reply in two sentences.");
    expect(await say("Go on.")).not.toContain("Reply in two sentences.");
  });

  it("reads a prompt's rules until the hook's deadline, and makes a ready answer wait its limit at most", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    limitedTo({ everyReplyEnding: 50 });
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const slow = {
      storeDirectory: async (evidenceRoot: string) => {
        await held;
        return knowledgeStoreDirectoryOf(evidenceRoot);
      },
      openStore: openKnowledgeStoreStorage,
    };
    const reading = everyReplyEndingFor(
      {
        evidenceRoot: root,
        executionRoot: root,
        hook: "prompt",
        form: "full",
        now: new Date(),
        deadline: performance.now() + 60_000,
      },
      slow,
    );
    expect(await everyReplyEndingInTime(reading)).toBeNull();
    release();
    expect((await reading)?.text).toBe(ENDING);
  });

  it("tells a set that cannot be read apart from one that places no rule for every reply", async () => {
    const root = await everyReplyCheckout(roots, []);
    const input = {
      evidenceRoot: root,
      executionRoot: root,
      hook: "prompt",
      form: "full" as const,
      now: new Date(),
    };
    expect(await readEveryReplyEnding(input)).toBeNull();
    const unreadable = {
      storeDirectory: () => Promise.reject(new Error("no store")),
      openStore: () => Promise.reject(new Error("no store")),
    };
    await expect(readEveryReplyEnding(input, unreadable)).rejects.toThrow("could not be read");
    expect(await everyReplyEndingFor(input, unreadable)).toBeNull();
  });

  it("ends the cached base a real preparation gives with the whole placed rules", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    const store = await mkdtemp(resolve(tmpdir(), "lervo-every-reply-base-"));
    roots.push(store);
    const kept = await keepTerminalCachedBase({
      store,
      cwd: root,
      args: ["--provider", "claude", "--contract", "2"],
      environment: terminalContextEnvironment(process.env),
      ports: { claimed: async () => false },
    });
    expect(kept.refreshed).toBe(true);
    const base = join(store, "base");
    const name = (await readdir(base)).find((each) => each.endsWith(".json"))!;
    const answer = JSON.parse(await readFile(join(base, name), "utf8")) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(answer.hookSpecificOutput.additionalContext).toContain("Lervo cached base context");
    expect(answer.hookSpecificOutput.additionalContext.endsWith(ENDING)).toBe(true);
  });
});
