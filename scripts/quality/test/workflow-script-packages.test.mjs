// A job that runs a repository script without `pnpm install` has no package to give it. Node then
// refuses the script before its first line, and a job with no part in the verdict hides that.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const workflows = resolve(root, ".github/workflows");
const INSTALLS = /\bpnpm (?:\S+ )*install\b/u;
const SCRIPT = /\bnode (?:--\S+ )*(scripts\/[\w./-]+\.mjs)/gu;

/** What a module names before any of its code runs. An `import()` is resolved only when it is reached. */
function namedModules(path, text) {
  if (path.endsWith(".json")) return [];
  if (path.endsWith(".cjs"))
    return ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => fileName);
  return ts
    .createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
    .statements.flatMap(({ moduleSpecifier }) => (moduleSpecifier ? [moduleSpecifier.text] : []));
}

/** Each package that loading `script` needs, with the first chain of files that leads to it. */
async function packagesOf(script) {
  const needed = [];
  const seen = new Set();
  const visit = async (path, via) => {
    if (seen.has(path)) return;
    seen.add(path);
    const chain = [...via, relative(root, path)];
    for (const name of namedModules(path, await readFile(path, "utf8")))
      if (name.startsWith(".")) await visit(resolve(dirname(path), name), chain);
      else if (!isBuiltin(name)) needed.push(`${name}: ${chain.join(" > ")}`);
  };
  await visit(resolve(root, script), []);
  return needed;
}

/** The scripts that the steps of `job` run before one of them installs the packages. */
function scriptsBeforeInstall({ steps = [] }) {
  const scripts = [];
  for (const { run = "" } of steps) {
    if (INSTALLS.test(run)) break;
    scripts.push(...[...run.matchAll(SCRIPT)].map(([, script]) => script));
  }
  return scripts;
}

it("finds a package through the files that a script names", async () => {
  expect(await packagesOf("scripts/quality/lib/ci-test-ledger-output.mjs")).toContainEqual(
    "yaml: scripts/quality/lib/ci-test-ledger-output.mjs > scripts/quality/lib/ci-test-toolchain-digest.mjs",
  );
});

it("runs no script that needs a package in a job that has not installed any", async () => {
  const found = [];
  const scripts = new Set();
  for (const file of await readdir(workflows)) {
    const { jobs = {} } = parse(await readFile(resolve(workflows, file), "utf8"));
    for (const [job, definition] of Object.entries(jobs))
      for (const script of scriptsBeforeInstall(definition)) {
        scripts.add(script);
        for (const needed of await packagesOf(script)) found.push(`${file} ${job}: ${needed}`);
      }
  }
  assert.ok(scripts.has("scripts/quality/landing-step.mjs"));
  assert.deepEqual(found, []);
});
