import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  confirmBackgroundFreshnessQuestions,
  listBackgroundFreshnessQuestions,
} from "../src/document-freshness-background-questions.js";
import { listOpenDocumentFreshnessSuspicions } from "../src/document-freshness-confirmation.js";
import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "../src/document-freshness-suspicion-files.js";
import { MAXIMUM_SUSPICION_REASONS } from "../src/document-freshness-suspicion-queue.js";
import { readDocumentFreshnessSuspicionSets } from "../src/document-freshness-suspicion-store.js";
import { checkDocumentFreshnessAtTurnEnd } from "../src/document-freshness-turn-end.js";
import { sha256 } from "../src/integrity.js";
import { refreshRelationWeb } from "../src/relation-web-refresh.js";
import {
  asking,
  checkoutAndView,
  DOCUMENT,
  forgetCheckouts,
  hour,
  OTHER,
  RUNTIME,
} from "./document-freshness-answers-fixture.js";

afterEach(forgetCheckouts);

const recordRoots = ["docs/decisions"];

/** The two stores, with the background's list and an agent's answer to it. */
async function asked() {
  const repo = await checkoutAndView();
  const { root, view } = repo;
  const list = async (now: Date) =>
    (await listBackgroundFreshnessQuestions({ viewRoot: view, recordRoots, now }))?.map(
      ({ documentPath, reasons }) => [documentPath, ...reasons.map(({ target }) => target)],
    );
  const answer = (now: Date, ...documentPaths: string[]) =>
    confirmBackgroundFreshnessQuestions({
      ...{ viewRoot: view, recordRoots, root, stateRoot: root, documentPaths, now },
      sessionDigest: sha256("session"),
    });
  return { ...repo, list, answer };
}

describe("ADR-1137 an agent answers what the background asks", () => {
  it("answers every waiting question of a document, though no gate of the checkout raised one", async () => {
    const repo = await asked();
    await repo.ask(hour(1), OTHER);
    await repo.ask(hour(2), RUNTIME);
    expect(await repo.list(hour(3))).toEqual([[DOCUMENT, `path:${RUNTIME}`, `path:${OTHER}`]]);
    expect(await listOpenDocumentFreshnessSuspicions(repo.root)).toEqual([]);
    expect(await repo.answer(hour(3), DOCUMENT)).toMatchObject([
      {
        ...{ documentPath: DOCUMENT, status: "confirmed", confirmedPaths: "recorded" },
        stillAsked: 0,
        reasons: [{ target: `path:${RUNTIME}` }, { target: `path:${OTHER}` }],
      },
    ]);
    expect(await repo.observe(hour(4))).toEqual({ answers: "read", complete: true, asked: null });
    expect(await repo.list(hour(4))).toEqual([]);
  });

  it("asks again once a named path changed after the answer", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME, OTHER);
    await repo.answer(hour(2), DOCUMENT);
    await repo.write(RUNTIME, "export const alive = 3;\n");
    repo.commit("change after the answer");
    expect(await repo.observe(hour(3))).toMatchObject({ asked: [RUNTIME] });
  });

  it("lists neither a document updated since, nor a record, nor one that is gone", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME);
    const queued = {
      ...asking(RUNTIME),
      settlement: {
        settlement: "queued" as const,
        documentHash: null,
        occurredAt: hour(1).toISOString(),
      },
    };
    await repo.record(
      repo.view,
      { enforcementPoint: "resident" },
      { ...queued, documentPath: "docs/decisions/0001-one.md" },
      { ...queued, documentPath: "docs/specs/gone.md" },
    );
    // The record is there, so it is left out for being one.
    await mkdir(resolve(repo.view, "docs/decisions"), { recursive: true });
    await writeFile(resolve(repo.view, "docs/decisions/0001-one.md"), "# One\n");
    expect(await repo.list(hour(2))).toEqual([[DOCUMENT, `path:${RUNTIME}`]]);
    await writeFile(resolve(repo.view, DOCUMENT), "# Runtime\n\nWritten again.\n");
    expect(await repo.list(hour(2))).toEqual([]);
  });

  it("leaves a suspicion of the checkout's own gate open", async () => {
    const repo = await asked();
    await repo.record(repo.root, { occurredAt: hour(1).toISOString() }, asking(OTHER));
    await repo.ask(hour(2), RUNTIME);
    await repo.answer(hour(3), DOCUMENT);
    expect(await listOpenDocumentFreshnessSuspicions(repo.root)).toMatchObject([
      { document: { documentPath: DOCUMENT, reasons: [{ target: `path:${OTHER}` }] } },
    ]);
  });

  it("leaves the turn that gives the answer asked about its own change", async () => {
    const repo = await asked();
    await refreshRelationWeb(repo.root, { commands: [], now: hour(0) });
    await repo.ask(hour(1), OTHER);
    await repo.write(RUNTIME, "export const alive = 2;\n");
    await repo.answer(hour(2), DOCUMENT);
    const head = repo.git("rev-parse", "HEAD");
    const end = await checkDocumentFreshnessAtTurnEnd({
      root: repo.root,
      change: {
        ...{ baseRevision: head, headRevision: head, authoredPaths: [RUNTIME] },
        ...{ createdCommits: [], commitStarts: [] },
      },
      ...{ turnStartedAt: hour(1), sessionDigest: sha256("session"), workId: null, now: hour(3) },
      ...{ checkoutDigest: sha256("checkout"), record: true },
    });
    expect(end).toMatchObject({
      suspicions: [{ documentPath: DOCUMENT, reasons: [{ target: `path:${RUNTIME}` }] }],
    });
  });

  it("records nothing for a document the background asks nothing about, or that the checkout lacks", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME);
    await rm(resolve(repo.root, DOCUMENT));
    expect(await repo.answer(hour(2), DOCUMENT, "README.md")).toEqual([
      { documentPath: DOCUMENT, status: "document_missing" },
      { documentPath: "README.md", status: "not_asked" },
    ]);
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
  });

  it("tells a document that cannot be read from one that is gone", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME);
    // A folder in the document's place is there and gives no text.
    for (const where of [repo.view, repo.root]) {
      await rm(resolve(where, DOCUMENT));
      await mkdir(resolve(where, DOCUMENT));
    }
    expect(await repo.list(hour(2))).toEqual([[DOCUMENT, `path:${RUNTIME}`]]);
    expect(await repo.answer(hour(2), DOCUMENT)).toEqual([
      { documentPath: DOCUMENT, status: "document_unreadable" },
    ]);
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
  });

  it("counts the reasons that name no path, which stay asked", async () => {
    const repo = await asked();
    const occurredAt = hour(1).toISOString();
    await repo.record(
      repo.view,
      { occurredAt, enforcementPoint: "resident", headRevision: repo.git("rev-parse", "main") },
      {
        ...asking(RUNTIME),
        reasons: [
          ...asking(RUNTIME).reasons,
          { reason: "command_removed", target: "command:lervo old", line: 3, via: null },
        ],
        settlement: { settlement: "queued", documentHash: null, occurredAt },
      },
    );
    expect(await repo.answer(hour(2), DOCUMENT)).toMatchObject([{ stillAsked: 1 }]);
    expect(await repo.list(hour(3))).toHaveLength(1);
    await repo.observe(hour(3));
    expect(await repo.list(hour(3))).toEqual([[DOCUMENT, "command:lervo old"]]);
  });

  it("answers a question with more reasons than one entry holds", async () => {
    const repo = await asked();
    const targets = Array.from({ length: MAXIMUM_SUSPICION_REASONS + 1 }, (_, i) => `src/n${i}.ts`);
    await repo.ask(hour(1), ...targets.slice(0, MAXIMUM_SUSPICION_REASONS));
    await repo.ask(hour(2), ...targets.slice(MAXIMUM_SUSPICION_REASONS));
    await repo.answer(hour(3), DOCUMENT);
    expect(
      (await readDocumentFreshnessSuspicionSets(repo.root)).map(({ documents }) =>
        documents.map(({ reasons }) => reasons.length),
      ),
    ).toEqual([[MAXIMUM_SUSPICION_REASONS], [1]]);
    expect(await repo.observe(hour(4))).toMatchObject({ asked: null });
  });

  it("answers nothing when the view's questions cannot be read", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME);
    await writeFile(
      resolve(repo.view, DOCUMENT_FRESHNESS_SUSPICION_ROOT, "sets.json"),
      "not a store",
    );
    expect(await repo.list(hour(2))).toBeUndefined();
    expect(await repo.answer(hour(2), DOCUMENT)).toBeNull();
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
  });
});
