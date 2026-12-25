// ADR-0809 with pli_d7c085ae: a judgment of a rule whose cited section changed reads the instruction
// catalog, a walk of the whole repository, only once its governed call is admitted. A call the
// cycle defers reads nothing, so a busy cycle does not walk the repository again for nothing.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  citedSectionHash,
  citedSectionText,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { rejudgeCitedWithinBudget } from "../src/instruction-capture-cited-review.js";
import { recordRuleSource } from "../src/instruction-capture-rule-source.js";
import { emptyInstructionCaptureState } from "../src/instruction-capture-state.js";
import { fixture } from "./fixture.js";
import { ruleSourceCheck, type RuleCheckOccasion } from "../src/instruction-capture-rule-check.js";

const checked = (occasion: RuleCheckOccasion) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: [] },
    new Date("2026-12-01T00:00:00.000Z"),
  );

const opened: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
afterEach(async () => {
  for (const f of opened.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const ruleId = `rule_${"c".repeat(24)}`;
const DOCUMENT = "docs/specs/convention.md";
const HEADING = "Module split";
const OWNER = "Follow the module split section of the convention.";
const convention = (split: string) =>
  `# Convention\n\n## ${HEADING}\n\n${split}\n\n## Naming\n\nName by responsibility.\n`;

describe("judging a rule whose cited section changed (ADR-0809)", () => {
  it("reads no catalog for a judgment the cycle defers", { timeout: 60_000 }, async () => {
    const base = await fixture(true);
    opened.push(base);
    const agreed = "Split a module when it holds two responsibilities.";
    await writeFile(resolve(base.root, DOCUMENT), convention(agreed));
    await mkdir(resolve(base.root, GENERATED_DURABLE_INSTRUCTION_DIRECTORY), { recursive: true });
    await writeFile(
      resolve(base.root, GENERATED_DURABLE_INSTRUCTION_DIRECTORY, `${ruleId}.md`),
      `# Follow the module split convention\n\n${agreed}\n`,
    );
    const now = new Date("2026-12-10T00:00:00.000Z");
    await recordRuleSource(base.root, {
      ruleId,
      statement: agreed,
      exceptions: [],
      turns: [
        {
          turn: OWNER,
          precedingAgentTurn: null,
          messageId: null,
          saidAt: now.toISOString(),
          via: "app",
        },
      ],
      quotes: [OWNER],
      citedSections: [
        {
          path: DOCUMENT,
          heading: HEADING,
          contentHash: citedSectionHash(citedSectionText(convention(agreed), HEADING)!),
        },
      ],
      check: checked("registered"),
      now,
    });
    // The section changes, so the rule waits for a judgment.
    await writeFile(resolve(base.root, DOCUMENT), convention("Split a module by line count."));
    let catalogReads = 0;
    const result = await rejudgeCitedWithinBudget(
      {
        storage: base.storage,
        provider: "claude",
        executable: resolve(base.directory, "no-provider"),
        admissionDirectory: base.admissionDirectory,
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => now,
        // The cycle's call is spent, so this one is deferred before admission.
        providerQuantum: { remaining: 0 },
      },
      emptyInstructionCaptureState(),
      now,
      async () => {
        catalogReads += 1;
        throw new Error("the catalog is read only for an admitted call");
      },
    );
    expect(result).toEqual({ deferred: "knowledge_turn_quantum_spent", judgedCount: 0 });
    expect(catalogReads).toBe(0);
  });
});
