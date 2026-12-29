import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveProjectPaths } from "@lervo/project";
import {
  canonicalJson,
  knowledgeStoreViewOf,
  observeDocumentFreshnessFindings,
  readDocumentFreshnessAssessments,
  sha256,
  storeDocumentFreshnessAssessment,
} from "@lervo/repository-knowledge";

import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

vi.setConfig({ testTimeout: 120_000 });

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const LINKED = "docs/specs/linked.md";
const UNREAD = { suspicionQueue: { answers: "own_answers_unreadable" }, complete: false };
const document = (name: string) => `docs/specs/${name}.md`;

/** Documents in a view that each name a source which then changed, all right as they are. */
async function questioned(names: readonly string[]) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  await f.write(LINKED, "# Linked\n");
  for (const name of names) {
    await f.write(`src/${name}.ts`, "export const limit = 1;\n");
    await f.write(document(name), `# ${name}\n\nSee \`src/${name}.ts\` and [more](linked.md).\n`);
  }
  await f.commit("add the documents");
  for (const name of names) {
    await f.write(`src/${name}.ts`, "export const limit = 2;\n");
    await f.commit(`change ${name}`);
    await f.queueSuspicion(document(name), `src/${name}.ts`);
  }
  await f.plan(
    Object.fromEntries(names.map((name) => [document(name), { operation: "no_change_needed" }])),
  );
  return f;
}

const keptAnswersPath = (f: FreshnessFixture) =>
  resolve(resolveProjectPaths(f.root).state, "knowledge/document-freshness-assessments.json");

const observed = (f: FreshnessFixture) =>
  observeDocumentFreshnessFindings({ repositoryRoot: f.root, now: new Date(testNow()) });

/** Cycles until every document is answered; each answer takes a question and its review. */
async function settle(f: FreshnessFixture, documents: number) {
  for (let cycle = 0; cycle < documents * 2 + 1; cycle += 1) await f.cycle();
}

describe("answers the stage settled in a view (ADR-1117)", () => {
  it("asks no answered question again, also after a file the document only links changed", async () => {
    const f = await questioned(["one", "two"]);
    expect((await observed(f)).findings).toHaveLength(2);
    await settle(f, 2);
    const asked = (await f.providerCalls()).length;
    const answered = await readDocumentFreshnessAssessments(f.root);
    expect(answered.map((record) => record.assessment.documentPath).sort()).toEqual([
      document("one"),
      document("two"),
    ]);

    await f.write(LINKED, "# Linked\n\nMore words.\n");
    await f.commit("edit what both only link");
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
    await settle(f, 2);
    expect(await f.providerCalls()).toHaveLength(asked);
  });

  it("asks again when the document itself or its question is new", async () => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    expect((await observed(f)).findings).toEqual([]);
    await f.write("src/one.ts", "export const limit = 3;\n");
    await f.commit("change one again");
    await f.queueSuspicion(document("one"), "src/one.ts");
    expect((await observed(f)).findings).toHaveLength(1);
  });

  it("says that it could not read its answers, and keeps them beside a new one", async () => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    const [one] = await readDocumentFreshnessAssessments(f.root);
    const assessment = { ...one!.assessment, documentPath: LINKED };
    const { checkoutRoot } = (await knowledgeStoreViewOf(f.root))!;
    const history = resolveProjectPaths(checkoutRoot).data;
    await chmod(history, 0o000);
    try {
      expect(await observed(f)).toMatchObject(UNREAD);
      const receiptHash = sha256(canonicalJson(assessment));
      await storeDocumentFreshnessAssessment(f.root, { receiptHash, assessment });
    } finally {
      await chmod(history, 0o700);
    }
    const kept = JSON.parse(await readFile(keptAnswersPath(f), "utf8")) as {
      records: Array<{ assessment: { documentPath: string } }>;
    };
    expect(kept.records.map((record) => record.assessment.documentPath)).toEqual([
      document("one"),
      LINKED,
    ]);
    // The new one has no recorded event, so only the proven one is read.
    expect(await readDocumentFreshnessAssessments(f.root)).toHaveLength(1);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });

  it("takes a view whose registration is damaged for no ordinary root", async () => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    const { registrationPath } = (await knowledgeStoreViewOf(f.root))!;
    const registration = await readFile(registrationPath, "utf8");
    await writeFile(registrationPath, registration.slice(0, 20));
    await expect(knowledgeStoreViewOf(f.root)).rejects.toMatchObject({
      code: "knowledge_store_view_registration_unreadable",
    });
    expect(await observed(f)).toMatchObject(UNREAD);
    await writeFile(registrationPath, registration);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });
});
