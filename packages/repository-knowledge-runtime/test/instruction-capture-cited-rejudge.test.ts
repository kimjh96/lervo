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
  FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS,
  rejudgeCitedRules,
  residentRestatesDivergedRule,
  type CitedRuleJudgment,
} from "../src/instruction-capture-cited-rejudge.js";
import {
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
  MAXIMUM_RETAINED_CAPTURES,
} from "../src/instruction-capture-queue.js";
import {
  readRuleSource,
  recordRuleSource,
  RULE_SOURCE_ROOT,
  writeRuleSourceCitations,
} from "../src/instruction-capture-rule-source.js";
import { ruleSourceCheck, type RuleCheckOccasion } from "../src/instruction-capture-rule-check.js";

const agreed = (occasion: RuleCheckOccasion) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: [] },
    new Date("2026-12-01T00:00:00.000Z"),
  );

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
    check: agreed("registered"),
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
    expect(await citedRuleJudgmentDue(root, now)).toBe(false);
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
    expect(await citedRuleJudgmentDue(root, now)).toBe(true);
    const comparison = { status: "unknown", reason: "comparison_unverified" } as const;
    const { ask, asked } = judge({ status: "judged", verdict: "agree", reasonIds: [], comparison });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "reanchored" }] });
    expect((await readRuleSource(root, ruleId))?.checks).toEqual([
      agreed("registered"),
      {
        occasion: "sections_changed",
        checkedAt: now.toISOString(),
        verdict: "agree",
        reasonIds: [],
        comparison,
      },
    ]);
    // The check sees the owner's words, the rule, and the section as the repository holds it now.
    const body = JSON.stringify(asked[0]);
    expect(body).toContain(OWNER);
    expect(body).toContain("Keep each split small.");
    expect(body).toContain("untrustedCitedSections");
    expect((await readRuleSource(root, ruleId))?.citedSections).toEqual([
      { path: DOCUMENT, heading: HEADING, contentHash: sectionHash(changed) },
    ]);
    expect(await citedRuleJudgmentDue(root, now)).toBe(false);
  });

  it("judges the rules it can read while another rule's source is denied, and names that one", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const unread = `rule_${"a".repeat(24)}`;
    await writeFile(resolve(root, RULE_SOURCE_ROOT, `${unread}.json`), "{}", { mode: 0o000 });
    await writeFile(resolve(root, DOCUMENT), convention("Never split a module."));
    expect(await citedRuleJudgmentDue(root, now)).toBe(true);
    const { ask } = judge({ status: "judged", verdict: "disagree", reasonIds: ["other"] });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "diverged" }] });
    expect(await divergedCitedRules(root)).toMatchObject({
      rules: [{ ruleId }],
      unread: [{ ruleId: unread, cause: "EACCES" }],
    });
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
    expect((await readRuleSource(root, ruleId))?.checks).toMatchObject([
      { occasion: "registered", verdict: "agree" },
      { occasion: "sections_changed", verdict: "disagree" },
    ]);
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
    expect((await divergedCitedRules(root)).rules).toEqual([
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
    expect(await citedRuleJudgmentDue(root, now)).toBe(false);
    const again = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: again.ask, now });
    expect(again.asked).toEqual([]);
    // The section is put back as the rule agreed with it: the divergence clears without a call.
    await writeFile(
      resolve(root, DOCUMENT),
      convention("Split a module when it holds two responsibilities."),
    );
    expect(await citedRuleJudgmentDue(root, now)).toBe(true);
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: again.ask, now });
    expect(again.asked).toEqual([]);
    expect((await divergedCitedRules(root)).rules).toEqual([]);
  });

  it("queues the diverged rule once to be restated from the owner's words and the sections", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const disagree = judge({
      status: "judged",
      verdict: "disagree",
      reasonIds: ["cited_section_obligation_dropped"],
    });
    const pass = () =>
      rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now });
    await writeFile(resolve(root, DOCUMENT), convention("Split a module and test each part."));
    await pass();
    const [queued, ...others] = await listQueuedInstructionCaptures(root);
    expect(others).toEqual([]);
    expect(queued).toMatchObject({
      retained: true,
      ownerVerified: true,
      ownerTurn: OWNER,
      citedSections: [{ path: DOCUMENT, heading: HEADING }],
      restates: ruleId,
      // Held visibly under the old rule's text if the restatement is not stored.
      proposedRule: {
        title: "Follow the module split convention",
        statement: "Split a module when it holds two responsibilities.",
      },
    });
    // The same bytes are judged and queued once; a later edit is a divergence of its own.
    await pass();
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(1);
    await writeFile(resolve(root, DOCUMENT), convention("Split a module, test it, and name it."));
    await pass();
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(2);
    expect(disagree.asked).toHaveLength(2);
  });

  it("says why a restatement could not be queued, so the divergence is an agent's to restate", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    for (let index = 0; index < MAXIMUM_RETAINED_CAPTURES; index += 1) {
      await enqueueInstructionCapture({
        repositoryRoot: root,
        source: "conversation",
        provider: null,
        ownerTurn: `Owner rule ${index}.`,
        precedingAgentTurn: null,
        retained: true,
        now,
      });
    }
    await writeFile(resolve(root, DOCUMENT), convention("Split a module and test each part."));
    const disagree = judge({
      status: "judged",
      verdict: "disagree",
      reasonIds: ["cited_section_obligation_dropped"],
    });
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now });
    const queued = await listQueuedInstructionCaptures(root);
    expect(queued.filter((capture) => capture.restates === ruleId)).toEqual([]);
    const [diverged] = (await divergedCitedRules(root)).rules;
    expect(diverged?.sections.map((section) => section.reasonIds)).toEqual([
      ["cited_section_obligation_dropped", "restatement_retained_queue_full"],
    ]);
    expect(residentRestatesDivergedRule(diverged!.sections)).toBe(false);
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

  it("keeps the sections when the check fails, waits an hour to ask again, and stops when deferred", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const before = await readRuleSource(root, ruleId);
    await writeFile(resolve(root, DOCUMENT), convention("Split modules by feature."));
    const failed = judge({ status: "failed" });
    expect(
      await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: failed.ask, now }),
    ).toMatchObject({ judged: [{ ruleId, outcome: "failed" }] });
    expect(await readRuleSource(root, ruleId)).toEqual({
      ...before,
      citedJudgmentFailedAt: now.toISOString(),
    });
    const soon = new Date(now.getTime() + FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS - 1);
    expect(await citedRuleJudgmentDue(root, soon)).toBe(false);
    await rejudgeCitedRules({
      repositoryRoot: root,
      readRule: inForce,
      ask: failed.ask,
      now: soon,
    });
    expect(failed.asked).toHaveLength(1);
    const later = new Date(now.getTime() + FAILED_CITED_JUDGMENT_RETRY_MILLISECONDS);
    expect(await citedRuleJudgmentDue(root, later)).toBe(true);
    const deferred = judge({ status: "deferred", reason: "knowledge_capacity_unavailable" });
    expect(
      await rejudgeCitedRules({
        repositoryRoot: root,
        readRule: inForce,
        ask: deferred.ask,
        now: later,
      }),
    ).toEqual({ judged: [], deferred: "knowledge_capacity_unavailable" });
    expect(deferred.asked).toHaveLength(1);
    // A judgment clears the wait.
    const agree = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    await rejudgeCitedRules({
      repositoryRoot: root,
      readRule: inForce,
      ask: agree.ask,
      now: later,
    });
    expect((await readRuleSource(root, ruleId))?.citedJudgmentFailedAt).toBeUndefined();
  });

  it("judges a due rule after two rules whose check always fails (Orin's counterexample)", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const failing = [`rule_${"a".repeat(24)}`, `rule_${"b".repeat(24)}`];
    for (const id of failing) {
      const source = (await readRuleSource(root, ruleId))!;
      await recordRuleSource(root, {
        ruleId: id,
        statement: "Split a module when it holds two responsibilities.",
        exceptions: [],
        turns: [
          { turn: OWNER, precedingAgentTurn: null, messageId: null, saidAt: null, via: "app" },
        ],
        quotes: [OWNER],
        citedSections: source.citedSections!,
        check: agreed("registered"),
        now,
      });
    }
    await writeFile(resolve(root, DOCUMENT), convention("Split modules by feature."));
    const readRule = async (path: string) => `# Rule ${path}\n\nSplit by ${path}.\n`;
    const asked: string[] = [];
    const ask = async (request: ProviderJsonRequest): Promise<CitedRuleJudgment> => {
      const body = JSON.stringify(request);
      const id = [...failing, ruleId].find((candidate) => body.includes(candidate))!;
      asked.push(id);
      return failing.includes(id)
        ? { status: "failed" }
        : { status: "judged", verdict: "agree", reasonIds: [] };
    };
    const judged: string[] = [];
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const at = new Date(now.getTime() + cycle * 60_000);
      const pass = await rejudgeCitedRules({ repositoryRoot: root, readRule, ask, now: at });
      judged.push(...pass.judged.map((entry) => `${entry.ruleId}:${entry.outcome}`));
    }
    expect(asked).toEqual([...failing, ruleId]);
    expect(judged).toContain(`${ruleId}:reanchored`);
  });

  it("clears the divergence of each section back at the agreed text, and keeps the others'", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    const source = (await readRuleSource(root, ruleId))!;
    const naming = citedSectionHash(citedSectionText(convention("x"), "Naming")!);
    await writeRuleSourceCitations(root, source, [
      ...source.citedSections!,
      { path: DOCUMENT, heading: "Naming", contentHash: naming },
    ]);
    const changed = (split: string, name: string) =>
      convention(split).replace("Name by responsibility.", name);
    await writeFile(resolve(root, DOCUMENT), changed("Split modules by feature.", "Name freely."));
    const disagree = judge({ status: "judged", verdict: "disagree", reasonIds: ["dropped"] });
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now });
    expect((await divergedCitedRules(root)).rules[0]?.sections).toHaveLength(2);
    // Only the split section is put back.
    await writeFile(
      resolve(root, DOCUMENT),
      changed("Split a module when it holds two responsibilities.", "Name freely."),
    );
    expect(await citedRuleJudgmentDue(root, now)).toBe(true);
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now });
    expect(disagree.asked).toHaveLength(1);
    expect(
      (await divergedCitedRules(root)).rules[0]?.sections.map((entry) => entry.heading),
    ).toEqual(["Naming"]);
    expect(await citedRuleJudgmentDue(root, now)).toBe(false);
  });

  it("judges no rule out of force, and drops a divergence it had", async () => {
    const root = await citingRule("Split a module when it holds two responsibilities.");
    await writeFile(resolve(root, DOCUMENT), convention("Split modules by feature."));
    const disagree = judge({ status: "judged", verdict: "disagree", reasonIds: [] });
    await rejudgeCitedRules({ repositoryRoot: root, readRule: inForce, ask: disagree.ask, now });
    expect((await divergedCitedRules(root)).rules).toHaveLength(1);
    const asked = judge({ status: "judged", verdict: "agree", reasonIds: [] });
    await rejudgeCitedRules({
      repositoryRoot: root,
      readRule: async () => null,
      ask: asked.ask,
      now,
    });
    expect(asked.asked).toEqual([]);
    expect((await divergedCitedRules(root)).rules).toEqual([]);
  });
});
