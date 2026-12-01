import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  observeTerminalKnowledgeDeliveries,
  settleKnowledgeObservations,
} from "../src/terminal-knowledge-observation.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { pathRule, repository, required, storeEvents, tool } from "./knowledge-delivery-fixture.js";

/** A Claude Code transcript record of the context a hook added, as the model received it. */
function contextRecord(content: string): string {
  return `${JSON.stringify({
    type: "attachment",
    attachment: { type: "hook_additional_context", hookEvent: "PreToolUse", content: [content] },
  })}\n`;
}

describe("observing which delivered rules reached the model (ADR-0687)", () => {
  it("records observed only for rule text found whole in context the model received", () => {
    const pending = {
      turnDigest: `sha256:${"a".repeat(64)}`,
      version: 2,
      transcriptOffset: 10,
      rules: [
        { ruleId: "rule_a", contentHash: "sha256:a" },
        { ruleId: "rule_b", contentHash: "sha256:b" },
        { ruleId: "rule_c", contentHash: "sha256:old" },
      ],
    };
    const currentRules = new Map([
      ["rule_a", { contentHash: "sha256:a", text: "# A\n\nAlpha body.\n" }],
      ["rule_b", { contentHash: "sha256:b", text: "# B\n\nBeta body.\n" }],
      ["rule_c", { contentHash: "sha256:new", text: "# C\n\nGamma body.\n" }],
    ]);
    const contexts = [
      "Owner rule rule_a:\n# A\n\nAlpha body.\n\nOwner rule rule_c:\n# C\n\nGamma body.",
    ];
    expect(
      settleKnowledgeObservations({
        pending: [pending],
        transcriptSize: 99,
        contexts,
        currentRules,
      }),
    ).toEqual([{ pending, observed: ["rule_a"], unknown: ["rule_b", "rule_c"] }]);
    // Nothing was written after the delivery yet, so it stays pending.
    expect(
      settleKnowledgeObservations({
        pending: [pending],
        transcriptSize: 10,
        contexts,
        currentRules,
      }),
    ).toEqual([]);
  });

  it("observes a pre-tool delivery from the session's transcript, once", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, `${JSON.stringify({ type: "user", message: "hi" })}\n`);
    const read = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    const delivered = read.hookSpecificOutput!.additionalContext!;
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).observation?.pending,
    ).toHaveLength(1);

    // The provider writes the context it gave the model after the hook answered.
    await appendFile(transcriptPath, contextRecord(delivered));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [observed] = await storeEvents(root, "knowledge.delivery.observed");
    // With no session start, the first read brings the required rule beside the path rule.
    expect(observed).toMatchObject({
      observedRuleIds: [required, pathRule],
      unknownRuleIds: [],
      evidence: "provider_transcript_match",
    });
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).observation?.pending,
    ).toEqual([]);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
  });

  it("leaves a rule unknown when the transcript shows it cut short", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, "");
    const read = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    const delivered = read.hookSpecificOutput!.additionalContext!;
    await appendFile(transcriptPath, contextRecord(delivered.slice(0, delivered.length - 20)));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [observed] = await storeEvents(root, "knowledge.delivery.observed");
    // The cut falls in the last rule delivered; the one before it arrived whole.
    expect(observed).toMatchObject({ observedRuleIds: [required], unknownRuleIds: [pathRule] });
  });
});
