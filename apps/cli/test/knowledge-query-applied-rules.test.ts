// The line that says where an owner rule stands in full names a command that prints it. After the
// rules moved to the Lervo store the rule folder is gone, and the list prints no rule's body.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { appliedRuleLines } from "../src/knowledge-query-applied-rules.js";
import { runCli } from "../src/main.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const BODY = "Reply in two sentences.";
const RULE = `---\nlervo:\n  durableInstruction:\n    ruleId: ${STORE_COMMAND_RULE_ID}\n---\n\n# Keep replies short\n\n${BODY}\n`;

const roots: string[] = [];
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-query-rules-state-"));
  roots.push(home);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

type Instructions = Parameters<typeof appliedRuleLines>[0]["instructions"];
const instructions = {
  report: { status: "incomplete", preparedCount: 1, omittedCount: 1 },
  context: BODY,
  sections: [{}],
} as unknown as Instructions;

it("names the store command that prints a rule in full, in and outside an open turn", async () => {
  const repositoryRoot = await storeCommandRepository(roots, RULE);
  await migrateRulesToStore(repositoryRoot, new Map([[STORE_COMMAND_RULE_ID, RULE]]), home);

  const inTurn = (await appliedRuleLines({ repositoryRoot, instructions, inOpenTurn: true })).join(
    "\n",
  );
  const outside = (
    await appliedRuleLines({ repositoryRoot, instructions, inOpenTurn: false })
  ).join("\n");
  for (const text of [inTurn, outside]) {
    expect(text).toContain("`lervo knowledge rules show <rule-id>`");
    expect(text).not.toContain("docs/instructions/generated/");
  }
  expect(inTurn).not.toContain(BODY);
  expect(outside).toContain(BODY);

  const shown = storeCommandIo(repositoryRoot);
  expect(
    await runCli(["knowledge", "rules", "show", STORE_COMMAND_RULE_ID], shown.value),
    shown.stderr.join(""),
  ).toBe(0);
  expect(shown.stdout.join("")).toContain(BODY);
}, 60_000);
