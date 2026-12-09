import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { citedSectionHash, citedSectionText } from "@lervo/repository-knowledge";
import type { ProviderJsonRequest } from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import {
  CITED_SECTION_MISSING,
  citedRuleJudgmentDue,
  divergedCitedRules,
  rejudgeCitedRules,
  type CitedRuleJudgment,
} from "../src/instruction-capture-cited-rejudge.js";
import { readRuleSource, recordRuleSource } from "../src/instruction-capture-rule-source.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"c".repeat(24)}`;
const DOCUMENT = "docs/foundation/code-convention.md";
const HEADING = "Module split";
const OWNER = "Follow the module split section of the code convention.";
const RULE = `# Follow the module split convention\n\nSplit a module when it holds two responsibilities.\n`;

const convention = (split: string) =>
  `# Code convention\n\n## ${HEADING}\n\n${split}\n\n## Naming\n\nName by responsibility.\n`;
/** The hash of the cited section, its heading line included, as the convention holds it. */
const sectionHash = (split: string) =>
  citedSectionHash(citedSectionText(convention(split), HEADING)!);

async function citingRule(sectionBody: string): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cited-rejudge-"));
  roots.push(root);
  await mkdir(resolve(root, "docs/foundation"), { recursive: true });
  await writeFile(resolve(root, DOCUMENT), convention(sectionBody));
  await recordRuleSource(root, {
    ruleId,
    statement: "Split a module when it holds two responsibilities.",
    exceptions: [],
    turns: [
      {
        turn: OWNER,
        precedingAgentTurn: null,
        messageId: null,
        saidAt: "2026-12-09T00:00:00.000Z",
        via: "app",
      },
    ],
    quotes: [OWNER],
    citedSections: [
      {
        path: DOCUMENT,
        heading: HEADING,
        contentHash: sectionHash(sectionBody),
      },
    ],
    now: new Date("2026-12-09T00:00:00.000Z"),
  });
  return root;
}

function judge(answer: CitedRuleJudgment) {
  const asked: ProviderJsonRequest[] = [];
  return {
    asked,
    ask: async (request: ProviderJsonRequest) => {
      asked.push(request);
      return answer;
    },
  };
}

const inForce = async () => RULE;
const now = new Date("2026-12-10T00:00:00.000Z");

describe("rules that cite canonical sections are judged again when one changes (ADR-0809)", () => {
  it("asks nothing while every cited section is as the rule agreed with it", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const { ask, asked } = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    expect(await citedRuleJudgmentDue(root)).toBe(false);
    expect(await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask, now })).toEqual({
      judged: [],
      deferred: null,
    });
    expect(asked).toEqual([]);
  });

  it("re-anchors the rule on the changed section when the check agrees", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const changed = "Split a module when it holds two responsibilities. Keep each split small.";
    await writeFile(resolve(root, DOCUMENT), convention(changed));
    expect(await citedRuleJudgmentDue(root)).toBe(true);
    const { ask, asked } = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "reanchored" }] });
    // The check sees the owner's words, the rule, and the section as the repository holds it now.
    const body = JSON.stringify(asked[0]);
    expect(body).toContain(OWNER);
    expect(body).toContain("Keep each split small.");
    expect(body).toContain("untrustedCitedSections");
    expect((await readRuleSource(root, ruleId))?.citedSections).toEqual([
      { path: DOCUMENT, heading: HEADING, contentHash: sectionHash(changed) },
    ]);
    expect(await citedRuleJudgmentDue(root)).toBe(false);
  });

  it("marks the rule diverged when the check disagrees, and asks no more for those bytes", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const original = (await readRuleSource(root, ruleId))!.citedSections![0]!.contentHash;
    const changed = "Split a module when it holds two responsibilities, and test each part.";
    await writeFile(resolve(root, DOCUMENT), convention(changed));
    const disagree = judge({
      status: "judged",
      verdict: "disagree",
      reasonIds: ["cited_section_obligation_dropped"],
    });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "diverged" }] });
    expect((await readRuleSource(root, ruleId))?.citedSections).toEqual([
      {
        path: DOCUMENT,
        heading: HEADING,
        // The rule still rests on the text it agreed with; the divergence names the new one.
        contentHash: original,
        diverged: {
          contentHash: sectionHash(changed),
          at: now.toISOString(),
          reasonIds: ["cited_section_obligation_dropped"],
        },
      },
    ]);
    expect(await divergedCitedRules(root)).toEqual([
      {
        ruleId,
        sections: [
          {
            path: DOCUMENT,
            heading: HEADING,
            at: now.toISOString(),
            reasonIds: ["cited_section_obligation_dropped"],
          },
        ],
      },
    ]);
    // The same bytes were judged; nothing is asked again until the section changes once more.
    expect(await citedRuleJudgmentDue(root)).toBe(false);
    const again = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: again.ask, now });
    expect(again.asked).toEqual([]);
    // The section is put back as the rule agreed with it: the divergence clears without a call.
    await writeFile(
      resolve(root, DOCUMENT),
      convention("Split a module when it holds two responsibilities."),
    );
    expect(await citedRuleJudgmentDue(root)).toBe(true);
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: again.ask, now });
    expect(again.asked).toEqual([]);
    expect(await divergedCitedRules(root)).toEqual([]);
  });

  it("marks a removed section diverged without a provider call", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    await writeFile(resolve(root, DOCUMENT), "# Code convention\n\n## Naming\n\nName well.\n");
    const { ask, asked } = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "diverged" }] });
    expect(asked).toEqual([]);
    expect((await readRuleSource(root, ruleId))?.citedSections?.[0]?.diverged).toEqual({
      contentHash: null,
      at: now.toISOString(),
      reasonIds: [CITED_SECTION_MISSING],
    });
  });

  it("leaves the rule as it was when the check fails, and stops when it is deferred", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const before = await readRuleSource(root, ruleId);
    await writeFile(resolve(root, DOCUMENT), convention("Split modules by feature."));
    const failed = judge({ status: "failed" });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: failed.ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "failed" }] });
    expect(await readRuleSource(root, ruleId)).toEqual(before);
    const deferred = judge({ status: "deferred", reason: "knowledge_capacity_unavailable" });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: deferred.ask, now }),
    ).toEqual({ judged: [], deferred: "knowledge_capacity_unavailable" });
    expect(await readRuleSource(root, ruleId)).toEqual(before);
    expect(await citedRuleJudgmentDue(root)).toBe(true);
  });

  it("judges no rule out of force, and drops a divergence it had", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    await writeFile(resolve(root, DOCUMENT), convention("Split modules by feature."));
    const disagree = judge({ status: "judged", verdict: "disagree", reasonIds: [] });
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now });
    expect(await divergedCitedRules(root)).toHaveLength(1);
    const asked = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    await rejudgeCitedRules({
      repositoryRoot: root,
      readRule: async () => null,
      ask: asked.ask,
      now,
    });
    expect(asked.asked).toEqual([]);
    expect(await divergedCitedRules(root)).toEqual([]);
  });
});
