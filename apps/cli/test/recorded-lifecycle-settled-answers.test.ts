// A recorded inspection rests on the settled answers that hold, and an answer holds only while the
// files it rests on, code included, are as they were (ADR-1191).
import { execFileSync } from "node:child_process";
import { appendFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { settledFreshnessAnswers } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  freshnessFixture,
  type FreshnessFixture,
} from "../../../packages/repository-knowledge-runtime/test/freshness-fixture.js";
import { readRecordedKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-cache.js";
import {
  inspectTerminalRepositoryKnowledge,
  recordRepositoryKnowledgeLifecycle,
} from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ENTRY = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
const DRIFT = "document_stale";
/** One document names a file, the other the folder that holds its file. */
const NAMED = { code: "src/one.ts", document: "docs/specs/one.md", names: "src/one.ts" };
const IN_FOLDER = { code: "src/parts/two.ts", document: "docs/specs/two.md", names: "src/parts" };
const UNNAMED_CODE = "src/three.ts";
const CODE_TEXT = "export const limit = 2;\n";

let f: FreshnessFixture;
/** A repository whose two documents were asked about after their code changed, and both stand. */
beforeEach(async () => {
  f = await freshnessFixture(5);
  const asked = [NAMED, IN_FOLDER];
  await f.write(UNNAMED_CODE, CODE_TEXT);
  for (const { code, document, names } of asked) {
    await f.write(code, "export const limit = 1;\n");
    await f.write(document, `# A document\n\nSee \`${names}\`.\n`);
  }
  await f.commit("add the documents");
  for (const { code, document, names } of asked) {
    await f.write(code, CODE_TEXT);
    await f.commit(`change ${code}`);
    await f.queueSuspicion(document, names);
  }
  await f.plan(
    Object.fromEntries(asked.map(({ document }) => [document, { operation: "no_change_needed" }])),
  );
  // Each answer takes a question and its review.
  for (let cycle = 0; cycle < asked.length * 2 + 1; cycle += 1) await f.cycle();
  const answers = await settledFreshnessAnswers(f.root);
  for (const { document, names } of asked) {
    const answer = answers.find(({ assessment }) => assessment.documentPath === document);
    const restsOn = answer?.assessment.dependency.objects.map(({ path }) => path);
    expect(restsOn).toContain(names);
  }
});
afterEach(async () => {
  await f.storage.close();
  await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const drift = (found: { advisories: { code: string }[] }) =>
  found.advisories.filter(({ code }) => code === DRIFT);

async function record() {
  const { revision } = await captureTerminalRepositorySnapshot(f.root);
  expect(await recordRepositoryKnowledgeLifecycle(f.root, revision, () => undefined)).toEqual({
    status: "recorded",
  });
}

/** The entry as it is read now, beside what an inspection that takes no entry finds. */
async function readAndInspected() {
  const repository = await captureTerminalRepositorySnapshot(f.root);
  const entry = (await readRecordedKnowledgeLifecycle({ root: f.root, repository }))!;
  await rm(resolve(f.root, ENTRY));
  return {
    entry,
    inspected: await inspectTerminalRepositoryKnowledge({ root: f.root, repository }),
  };
}

it.each([
  ["a file that one rests on", NAMED.code],
  ["a file in a folder that one rests on", IN_FOLDER.code],
])("is an earlier one after an edit of %s, and after it is put back", async (_, code) => {
  await record();
  await appendFile(resolve(f.root, code), "// more\n");
  const edited = await readAndInspected();
  expect(edited.entry.current).toBe(false);
  expect([drift(edited.entry).length, drift(edited.inspected).length]).toEqual([0, 1]);
  await record();
  await writeFile(resolve(f.root, code), CODE_TEXT);
  const putBack = await readAndInspected();
  expect(putBack.entry.current).toBe(false);
  expect([drift(putBack.entry).length, drift(putBack.inspected).length]).toEqual([1, 0]);
});

it("stands after an edit that takes no answer away", async () => {
  await appendFile(resolve(f.root, NAMED.code), "// more\n");
  await record();
  // The answer about this file is gone already; no answer rests on the other one.
  for (const code of [NAMED.code, UNNAMED_CODE])
    await appendFile(resolve(f.root, code), "// still more\n");
  const { entry, inspected } = await readAndInspected();
  expect(entry.current).toBe(true);
  expect(entry).toMatchObject(inspected);
});

it("is an earlier one for a linked worktree that holds another text of such a file", async () => {
  await record();
  const checkoutRoot = resolve(f.directory, "linked");
  execFileSync("git", ["-C", f.root, "worktree", "add", "-q", "--detach", checkoutRoot]);
  const current = async () => {
    const repository = await captureTerminalRepositorySnapshot(checkoutRoot);
    return (await readRecordedKnowledgeLifecycle({ root: f.root, checkoutRoot, repository }))!
      .current;
  };
  await appendFile(resolve(checkoutRoot, UNNAMED_CODE), "// more\n");
  expect(await current()).toBe(true);
  await appendFile(resolve(checkoutRoot, NAMED.code), "// more\n");
  expect(await current()).toBe(false);
});
