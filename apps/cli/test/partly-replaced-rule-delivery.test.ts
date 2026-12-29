// A rule a later one replaced in part keeps its text, so a session is told apart by the parts it
// was given with (ADR-1063). Every hook that says what a session holds must use that same token:
// the delivery's record, the observer, a launch's evidence, and a start that emptied the context.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleDeliveredToken,
  knowledgeRulePartsNote,
  REPOSITORY_RULE_PART_HANDLERS,
} from "@lervo/repository-knowledge";
import type * as Runtime from "@lervo/repository-knowledge-runtime";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { shownCall } from "./claude-transcript-fixture.js";
import {
  hook,
  pathRule,
  repository,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const parts = [
  {
    by: `rule_${"4".repeat(24)}`,
    sentences: ["Split CLI modules by responsibility."],
    checkRef: `sha256:${"c".repeat(64)}`,
  },
];

// The fixture's rules are files, which nothing replaces in part: the read gives the path rule its
// replaced parts, as the store does.
vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const runtime = await original<typeof Runtime>();
  return {
    ...runtime,
    readDeliverableKnowledgeRules: async (
      ...input: Parameters<typeof runtime.readDeliverableKnowledgeRules>
    ) => {
      const read = await runtime.readDeliverableKnowledgeRules(...input);
      const rules = read.rules.map((rule) =>
        rule.ruleId === pathRule ? { ...rule, replacedParts: parts } : rule,
      );
      return { ...read, rules };
    },
  };
});

const block = `Owner rule ${pathRule}:`;
let providerHome = "";
let transcriptPath = "";
beforeEach(async () => {
  providerHome = await mkdtemp(resolve(tmpdir(), "lervo-partly-replaced-provider-"));
  await mkdir(join(providerHome, "projects"));
  transcriptPath = join(providerHome, "projects", "session-1.jsonl");
  await writeFile(transcriptPath, "{}\n");
  vi.stubEnv("CLAUDE_CONFIG_DIR", providerHome);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(providerHome, { recursive: true, force: true });
});

describe("a session given a rule that was replaced in part", () => {
  it.each([
    ["is observed when the transcript shows the rule with its note", "", true],
    ["stays unknown when the transcript shows the rule without its note", "cut", false],
  ])("%s", async (_name, cut, observed) => {
    const root = await repository();
    const answer = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    const delivered = answer.hookSpecificOutput!.additionalContext!;
    const note = knowledgeRulePartsNote({ replacedParts: parts }).trim();
    expect(delivered).toContain(note);
    await appendFile(
      transcriptPath,
      shownCall(cut === "" ? delivered : delivered.replace(note, "")),
    );
    await observeTerminalKnowledgeDeliveries(root);
    const [event] = await storeEvents(root, "knowledge.delivery.observed");
    const { observedRuleIds } = event as unknown as { observedRuleIds: string[] };
    expect(observedRuleIds.includes(pathRule)).toBe(observed);
  });

  it.each([
    ["is not given it again when its launch carried it with the same parts", parts, false],
    ["is given it when its launch carried it before the parts were replaced", undefined, true],
  ])("%s", async (_name, carried, sent) => {
    const root = await repository();
    const { rules } = await readRules(root);
    const rule = rules.find((candidate) => candidate.ruleId === pathRule)!;
    const { replacedParts: _now, ...before } = rule;
    const launchId = `lch_${"a".repeat(24)}`;
    await writeSessionPromptEvidence({
      evidenceRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      launchId,
      rules: [
        {
          ruleId: pathRule,
          contentHash: knowledgeRuleDeliveredToken(
            carried === undefined ? before : { ...before, replacedParts: carried },
          ),
        },
      ],
      instructionsDigest: "sha256:none",
      now: new Date(),
    });
    const answer = await deliverTerminalKnowledge({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      calls: [{ kind: "read", paths: [join(root, "apps/a.ts")] }],
      characterLimit: 4000,
      occasion: "tool-1",
      agentId: null,
      deadlineMs: Number.POSITIVE_INFINITY,
      now: new Date(),
      environment: { LERVO_LAUNCH_ID: launchId },
    });
    expect(answer.text.includes(block)).toBe(sent);
  });

  it("holds it after a start that emptied the context gave it back", async () => {
    const root = await repository();
    await sessionStart(root, "startup", { transcript_path: transcriptPath });
    const edit = (id: string) =>
      tool(
        root,
        "Edit",
        { file_path: join(root, "apps/a.ts") },
        { tool_use_id: id, transcript_path: transcriptPath },
      );
    // The first try brings the rule and holds the call; the second runs.
    await edit("toolu_1");
    await edit("toolu_2");
    await appendFile(transcriptPath, "{}\n");
    const texts: string[] = [];
    for (let part = 1; part <= REPOSITORY_RULE_PART_HANDLERS; part += 1) {
      const answer = await hook(root, ["--rule-part", String(part)], {
        hook_event_name: "SessionStart",
        source: "compact",
        transcript_path: transcriptPath,
      });
      texts.push(answer.hookSpecificOutput?.additionalContext ?? "");
    }
    await sessionStart(root, "compact", { transcript_path: transcriptPath });
    expect(texts.join("\n")).toContain(block);
    const next = await edit("toolu_3");
    expect(next.hookSpecificOutput?.permissionDecision).not.toBe("deny");
    expect(JSON.stringify(next)).not.toContain(block);
  });
});

async function readRules(root: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await readDeliverableKnowledgeRules(storage, root);
  } finally {
    await storage.close();
  }
}
