import { readRuleSource } from "@lervo/repository-knowledge-runtime";
import type { RuleComparison } from "@lervo/repository-knowledge";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import { formatRuleChecks } from "../src/knowledge-rule-check-format.js";
import { runCli } from "../src/main.js";
import {
  CORRECTED,
  correctionScene,
  FIRST_SENTENCE,
  intake,
  LATER,
  LONG_AGO,
  NARROW,
  REQUEST,
  storedRule,
  storeRepository,
  WORDS,
} from "./owner-rule-correction-fixture.js";

// ADR-0959: a rule that comes into force through intake keeps what the check compared, though the
// check agreed, and the installed command shows it; what is not known is shown as unknown.

correctionScene();

const compared: RuleComparison = {
  status: "compared",
  pairs: [
    {
      words: { text: FIRST_SENTENCE, source: "owner_words" },
      ruleText: "The agent makes every decision.",
      judgment: "same",
    },
    { words: null, ruleText: "The agent makes every decision", judgment: "added" },
    {
      words: { text: "The agent makes product decisions.", source: "earlier_rule" },
      ruleText: null,
      judgment: "dropped",
    },
  ],
  unverifiedPairs: 2,
  uncomparedRuleText: ["Tell me only what you decided"],
};

async function show(root: string, ruleId: string, ...more: string[]): Promise<string> {
  const stdout: string[] = [];
  const io = { cwd: root, stdout: (text: string) => stdout.push(text), stderr: () => {} };
  expect(await runCli(["knowledge", "rules", "show", ruleId, ...more], io)).toBe(0);
  return stdout.join("");
}

it("keeps and shows what the check compared for a stored, restated, and corrected rule", async () => {
  const root = await storeRepository();
  const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
  expect(await show(root, narrow)).toContain("When this text was stored, ");
  expect(await show(root, narrow)).toContain(
    "- unknown: the check's answer carried no comparison (comparison_missing)",
  );
  await storedRule(root, `Again. ${WORDS}`, NARROW, LATER, "current");
  expect((await readRuleSource(root, narrow))?.checks?.map(({ occasion }) => occasion)).toEqual([
    "registered",
    "stated_again",
  ]);

  const corrected = await intake(
    root,
    { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
    CORRECTED,
    async () => ({ verdict: "agree", reasonIds: ["faithful"], comparison: compared }),
  );
  expect(corrected.result, corrected.stderr).toMatchObject({ status: "applied" });
  const ruleId = corrected.result!.ruleId!;
  const shown = await show(root, ruleId);
  expect(shown.slice(shown.indexOf("--- What the check compared"))).toBe(
    [
      "--- What the check compared (kept on this Mac only) ---",
      `When this text was stored, ${new Date(Date.now()).toISOString().slice(0, 16).replace("T", " ")}Z: agree (faithful)`,
      `- same: the owner's words "${FIRST_SENTENCE}" / the rule "The agent makes every decision."`,
      '- added: no words / the rule "The agent makes every decision"',
      '- dropped: the earlier rule "The agent makes product decisions." / not in the rule',
      '- unknown: the check compared nothing with the rule "Tell me only what you decided"',
      "- unknown: 2 of its comparisons quoted text that it was not given, or named no judgment, and are left out",
      "",
    ].join("\n"),
  );
  expect(JSON.parse(await show(root, ruleId, "--json"))).toMatchObject({
    source: { checks: [{ occasion: "registered", verdict: "agree", comparison: compared }] },
  });
  vi.useRealTimers();
});

it("shows the check of the same words for a rule stored before checks were kept", async () => {
  const root = await storeRepository();
  const ruleId = await storedRule(root, WORDS, NARROW, LATER);
  const { checks: _checks, ...before } = (await readRuleSource(root, ruleId))!;
  const files = await readdir(root, { recursive: true });
  const file = files.find((name) => name.endsWith(`rule-sources/${ruleId}.json`))!;
  await writeFile(join(root, file), `${JSON.stringify(before)}\n`);
  expect(await show(root, ruleId)).toContain("Unknown: Lervo keeps nothing of");
  vi.setSystemTime(LATER);
  const again = await intake(root, { request: WORDS, ownerWords: [WORDS] }, NARROW, async () => ({
    verdict: "agree",
    reasonIds: ["faithful"],
    comparison: compared,
  }));
  expect(again.result, again.stderr).toMatchObject({ status: "current", ruleId });
  const shown = await show(root, ruleId);
  expect(shown).toContain("When the rule was stated again, ");
  expect(shown).toContain('- added: no words / the rule "The agent makes every decision"');
  expect(shown).not.toContain("Unknown: Lervo keeps nothing of");
  expect(await readRuleSource(root, ruleId)).toMatchObject(before);
  vi.useRealTimers();
});

it("says that a rule with no kept check has nothing known", () => {
  const unknown = "Unknown: Lervo keeps nothing of what a check of this rule compared.";
  expect(formatRuleChecks(undefined)).toContain(unknown);
  expect(formatRuleChecks([])).toContain(unknown);
});
