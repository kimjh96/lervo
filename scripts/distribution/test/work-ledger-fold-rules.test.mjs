import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { workLedgerFoldRulesDefine } from "../lib/work-ledger-fold-rules.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const { build } = createRequire(resolve(repositoryRoot, "packages/schemas/package.json"))(
  "esbuild",
);
const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const FOLD = "packages/repository-knowledge/dist";
const ROWS = "packages/repository-knowledge-runtime/dist";
/** The fold's modules, one that they reach, and code beside them that no fold reaches. */
const MODULES = {
  [`${FOLD}/work-record.js`]:
    'import { apply } from "./apply.js";\nexport const EMPTY_WORK_LEDGER = {};\nexport const foldWorkLedger = (events) => events.map(apply);\nexport const calledAgent = 1;\n',
  [`${FOLD}/work-ledger-kept.js`]:
    "export const workLedgerChanges = (l) => l;\nexport const workLedgerOver = (r) => r;\n",
  [`${FOLD}/plan-ledger.js`]: 'export const PLAN_LEDGER_ITEM_EVENT_TYPES = ["plan.item"];\n',
  [`${FOLD}/apply.js`]: "export const apply = (event) => event.payload;\n",
  [`${ROWS}/work-ledger-fold-events.js`]:
    'import { PLAN_LEDGER_ITEM_EVENT_TYPES } from "@lervo/repository-knowledge";\nexport const WORK_LEDGER_FOLDED_EVENT_TYPES = ["work", ...PLAN_LEDGER_ITEM_EVENT_TYPES];\n',
  [`${ROWS}/work-ledger-fold-rows.js`]:
    'import { workLedgerOver } from "@lervo/repository-knowledge";\nimport { SCHEMA } from "./work-ledger-fold-database.js";\nexport class WorkLedgerFoldRows { rows = workLedgerOver(SCHEMA); }\n',
  [`${ROWS}/work-ledger-fold-database.js`]: 'export const SCHEMA = "1";\n',
  [`${ROWS}/unrelated.js`]: "export const unrelated = 1;\n",
};

async function digestWith(changed = {}) {
  const root = await mkdtemp(join(tmpdir(), "lervo-work-fold-rules-"));
  roots.push(root);
  for (const [name, content] of Object.entries({ ...MODULES, ...changed })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  const [digest, ...others] = Object.values(await workLedgerFoldRulesDefine(build, root));
  expect(others).toEqual([]);
  return digest;
}

it("names the same rules the same, wherever they are built and whatever changed beside them", async () => {
  const digest = await digestWith();
  expect(digest).toMatch(/^"sha256:[0-9a-f]{64}"$/u);
  expect(await digestWith()).toBe(digest);
  expect(await digestWith({ [`${ROWS}/unrelated.js`]: "export const unrelated = 2;\n" })).toBe(
    digest,
  );
  // An export of the fold's own module that no fold reaches is no rule of it either.
  expect(
    await digestWith({
      [`${FOLD}/work-record.js`]: MODULES[`${FOLD}/work-record.js`].replace(
        "calledAgent = 1",
        "calledAgent = 2",
      ),
    }),
  ).toBe(digest);
});

it.each([
  ["the fold", `${FOLD}/work-record.js`, "events.map(apply)", "events.length"],
  ["a module the fold reaches", `${FOLD}/apply.js`, "event.payload", "event.type"],
  ["what a keep writes", `${FOLD}/work-ledger-kept.js`, "(l) => l", "(l) => [l]"],
  ["how a kept head is read", `${FOLD}/work-ledger-kept.js`, "(r) => r", "(r) => [r]"],
  ["the plan events it reads", `${FOLD}/plan-ledger.js`, "plan.item", "plan.other"],
  ["the work events it reads", `${ROWS}/work-ledger-fold-events.js`, '"work"', '"works"'],
  ["how its rows are read", `${ROWS}/work-ledger-fold-rows.js`, "rows =", "row ="],
  ["the form of its rows", `${ROWS}/work-ledger-fold-database.js`, '"1"', '"2"'],
])("names other rules once %s changes", async (_what, path, from, to) => {
  const changed = MODULES[path].replace(from, to);
  expect(changed).not.toBe(MODULES[path]);
  expect(await digestWith({ [path]: changed })).not.toBe(await digestWith());
});

it("gives the CLI and the terminal hook of one build the same rules (pli_4ea20af8)", async () => {
  const [define] = Object.values(await workLedgerFoldRulesDefine(build, repositoryRoot));
  for (const bundle of ["repository-runtime.js", "terminal-hook.js"]) {
    const content = await readFile(resolve(repositoryRoot, "apps/cli/dist", bundle), "utf8");
    expect({ bundle, named: content.includes(define) }).toEqual({ bundle, named: true });
    expect(content.includes("__LERVO_WORK_LEDGER_FOLD_RULES__")).toBe(false);
  }
});
