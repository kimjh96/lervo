import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { knowledgeLedgerFoldRulesDefine } from "../lib/knowledge-ledger-fold-rules.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const { build } = createRequire(resolve(repositoryRoot, "packages/schemas/package.json"))(
  "esbuild",
);
const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose fold reaches one module of its own, and one beside it that no fold reaches. */
const MODULES = {
  "knowledge-store-fold.js":
    'import { apply } from "./apply.js";\nexport const fold = (events) => events.map(apply);\n',
  "knowledge-store-ledger.js": 'export const TYPES = ["published"];\n',
  "apply.js": "export const apply = (event) => event.payload;\n",
  "unrelated.js": "export const unrelated = 1;\n",
};

async function digestWith(changed = {}) {
  const root = await mkdtemp(join(tmpdir(), "lervo-fold-rules-"));
  roots.push(root);
  const directory = join(root, "packages/repository-knowledge/dist");
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries({ ...MODULES, ...changed }))
    await writeFile(join(directory, name), content);
  const [digest, ...others] = Object.values(await knowledgeLedgerFoldRulesDefine(build, root));
  expect(others).toEqual([]);
  return digest;
}

it("names the same rules the same, wherever they are built and whatever changed beside them", async () => {
  const digest = await digestWith();
  expect(digest).toMatch(/^"sha256:[0-9a-f]{64}"$/u);
  expect(await digestWith()).toBe(digest);
  expect(await digestWith({ "unrelated.js": "export const unrelated = 2;\n" })).toBe(digest);
});

it.each([
  ["the fold", { "knowledge-store-fold.js": "export const fold = (events) => events.length;\n" }],
  ["the event types it reads", { "knowledge-store-ledger.js": 'export const TYPES = ["a"];\n' }],
  ["a module the fold reaches", { "apply.js": "export const apply = (event) => event.type;\n" }],
])("names other rules once %s changes", async (_what, changed) => {
  expect(await digestWith(changed)).not.toBe(await digestWith());
});

it("gives every built bundle that reads the ledger the rules it was built with", async () => {
  const [define] = Object.values(await knowledgeLedgerFoldRulesDefine(build, repositoryRoot));
  const dist = resolve(repositoryRoot, "apps/cli/dist");
  const gate = "repository-runtime-knowledge-gate.js";
  // The runtime is split, so the file that folds the ledger is one of its members (ADR-1102).
  const runtime = (await readdir(dist)).filter(
    (name) => /^repository-runtime.*\.js$/u.test(name) && name !== gate,
  );
  for (const [bundle, files] of Object.entries({
    runtime,
    gate: [gate],
    terminalHook: ["terminal-hook.js"],
  })) {
    const contents = await Promise.all(files.map((name) => readFile(resolve(dist, name), "utf8")));
    const content = contents.join("\n");
    expect({ bundle, named: content.includes(define) }).toEqual({ bundle, named: true });
    expect(content.includes("__LERVO_KNOWLEDGE_LEDGER_FOLD_RULES__")).toBe(false);
  }
});
