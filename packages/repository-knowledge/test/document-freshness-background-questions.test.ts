import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  confirmBackgroundFreshnessQuestions,
  listBackgroundFreshnessQuestions,
} from "../src/document-freshness-background-questions.js";
import { listOpenDocumentFreshnessSuspicions } from "../src/document-freshness-confirmation.js";
import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "../src/document-freshness-suspicion-files.js";
import {
  MAXIMUM_CONFIRMED_PATHS,
  MAXIMUM_SUSPICION_REASONS,
  type DocumentFreshnessSuspicionSetV1,
} from "../src/document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  updateDocumentFreshnessSuspicionSets,
} from "../src/document-freshness-suspicion-store.js";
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

/** Fills the store with sets that `at` makes until it drops one. Returns how many it holds. */
async function fillStore(
  root: string,
  now: Date,
  at: (index: number) => DocumentFreshnessSuspicionSetV1,
): Promise<number> {
  for (let count = 1; ; count *= 2) {
    const { sets, dropped } = await updateDocumentFreshnessSuspicionSets(root, now, () =>
      Array.from({ length: count }, (_, index) => at(index)),
    );
    if (dropped > 0) return sets.length;
  }
}

/** The two stores, with the background's list and an agent's answer to it. */
async function asked() {
  const repo = await checkoutAndView();
  const { root, view } = repo;
  const questions = (now: Date) =>
    listBackgroundFreshnessQuestions({ viewRoot: view, recordRoots, root, now });
  const list = async (now: Date) =>
    (await questions(now))?.map(({ documentPath, reasons }) => [
      documentPath,
      ...reasons.map(({ target }) => target),
    ]);
  const answerTo = (now: Date, ...questionIds: string[]) =>
    confirmBackgroundFreshnessQuestions({
      ...{ viewRoot: view, recordRoots, root, stateRoot: root, questionIds, now },
      sessionDigest: sha256("session"),
    });
  /** Answers the one open question as it stands. */
  const answer = async (now: Date) =>
    answerTo(now, ...(await questions(now))!.map(({ questionId }) => questionId!));
  return { ...repo, questions, list, answer, answerTo };
}

describe("ADR-1137 an agent answers what the background asks", () => {
  it("answers every waiting question of a document, though no gate of the checkout raised one", async () => {
    const repo = await asked();
    await repo.ask(hour(1), OTHER);
    await repo.ask(hour(2), RUNTIME);
    expect(await repo.list(hour(3))).toEqual([[DOCUMENT, `path:${RUNTIME}`, `path:${OTHER}`]]);
    expect(await listOpenDocumentFreshnessSuspicions(repo.root)).toEqual([]);
    expect(await repo.answer(hour(3))).toMatchObject([
      {
        ...{ documentPath: DOCUMENT, status: "confirmed", stillAsked: 0 },
        reasons: [{ target: `path:${RUNTIME}` }, { target: `path:${OTHER}` }],
      },
    ]);
    expect(await repo.observe(hour(4))).toEqual({ answers: "read", complete: true, asked: null });
    expect(await repo.list(hour(4))).toEqual([]);
  });

  it("asks again once a named path changed after the answer", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME, OTHER);
    await repo.answer(hour(2));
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
    await repo.answer(hour(3));
    expect(await listOpenDocumentFreshnessSuspicions(repo.root)).toMatchObject([
      { document: { documentPath: DOCUMENT, reasons: [{ target: `path:${OTHER}` }] } },
    ]);
  });

  it("leaves the turn that gives the answer asked about its own change", async () => {
    const repo = await asked();
    await refreshRelationWeb(repo.root, { commands: [], now: hour(0) });
    await repo.ask(hour(1), OTHER);
    await repo.write(RUNTIME, "export const alive = 2;\n");
    await repo.answer(hour(2));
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

  it("answers only the question that was listed, not what it asks later", async () => {
    const repo = await asked();
    await repo.ask(hour(1), OTHER);
    const [listed] = (await repo.questions(hour(1)))!;
    await repo.ask(hour(2), RUNTIME);
    expect(await repo.answerTo(hour(3), listed!.questionId!)).toEqual([
      { questionId: listed!.questionId, status: "not_asked" },
    ]);
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
    // Nor once a file it names holds something else in the view.
    const [both] = (await repo.questions(hour(3)))!;
    await repo.write(RUNTIME, "export const alive = 4;\n");
    repo.commit("change what was read");
    await repo.observe(hour(4));
    expect(await repo.answerTo(hour(4), both!.questionId!)).toMatchObject([
      { status: "not_asked" },
    ]);
  });

  it("answers for what the view holds, and says where the checkout differs", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME, OTHER);
    expect(await repo.questions(hour(1))).toMatchObject([{ differs: [] }]);
    // The checkout is elsewhere: another branch, or a document only the view holds.
    await repo.write(RUNTIME, "export const alive = 7;\n");
    await rm(resolve(repo.root, DOCUMENT));
    expect(await repo.questions(hour(1))).toMatchObject([{ differs: [DOCUMENT, RUNTIME] }]);
    expect(await repo.answer(hour(2))).toMatchObject([{ status: "confirmed" }]);
    expect(await repo.observe(hour(3))).toEqual({ answers: "read", complete: true, asked: null });
  });

  it("gives no ID to a question whose document cannot be read in the view", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME);
    // A folder in the document's place is there and gives no text.
    await rm(resolve(repo.view, DOCUMENT));
    await mkdir(resolve(repo.view, DOCUMENT));
    expect(await repo.questions(hour(2))).toMatchObject([
      { questionId: null, documentPath: DOCUMENT, reasons: [{ target: `path:${RUNTIME}` }] },
    ]);
  });

  it("covers no open suspicion of the checkout when its store is full or old", async () => {
    const other = (index: number, now: Date) => ({
      occurredAt: now.toISOString(),
      documents: [
        {
          ...asking(OTHER),
          documentPath: `docs/other${index}.md`,
          settlement: {
            settlement: "confirmed" as const,
            documentHash: sha256("other"),
            occurredAt: now.toISOString(),
          },
        },
      ],
    });
    for (const { full, last } of [
      { full: true, last: hour(3) },
      { full: false, last: hour(32 * 24) },
    ]) {
      const repo = await asked();
      await repo.record(repo.root, { occurredAt: hour(1).toISOString() }, asking(OTHER));
      const [gate] = await readDocumentFreshnessSuspicionSets(repo.root);
      const later = (index: number) => ({
        ...gate!,
        ...other(index, hour(1.5)),
        suspicionSetId: `kfsus_f${String(index).padStart(23, "0")}`,
      });
      const others = full ? (await fillStore(repo.root, hour(2), later)) - 1 : 1;
      await updateDocumentFreshnessSuspicionSets(repo.root, hour(2), () => [
        gate!,
        ...Array.from({ length: others }, (_, index) => later(index)),
      ]);
      await repo.ask(hour(2), RUNTIME);
      await repo.answer(hour(2));
      await updateDocumentFreshnessSuspicionSets(repo.root, last, (sets) => [
        ...sets,
        { ...gate!, ...other(9_000, last), suspicionSetId: `kfsus_${"e".repeat(24)}` },
      ]);
      expect(await listOpenDocumentFreshnessSuspicions(repo.root)).toMatchObject([
        { document: { documentPath: DOCUMENT, reasons: [{ target: `path:${OTHER}` }] } },
      ]);
    }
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
    expect(await repo.answer(hour(2))).toMatchObject([{ stillAsked: 1 }]);
    expect(await repo.list(hour(3))).toHaveLength(1);
    await repo.observe(hour(3));
    expect(await repo.list(hour(3))).toEqual([[DOCUMENT, "command:lervo old"]]);
  });

  it("answers a question with more reasons than one entry holds", async () => {
    const repo = await asked();
    const targets = Array.from({ length: MAXIMUM_SUSPICION_REASONS + 1 }, (_, i) => `src/n${i}.ts`);
    await repo.ask(hour(1), ...targets.slice(0, MAXIMUM_SUSPICION_REASONS));
    await repo.ask(hour(2), ...targets.slice(MAXIMUM_SUSPICION_REASONS));
    await repo.answer(hour(3));
    expect(
      (await readDocumentFreshnessSuspicionSets(repo.root)).map(({ documents }) =>
        documents.map(({ reasons }) => reasons.length),
      ),
    ).toEqual([[MAXIMUM_SUSPICION_REASONS], [1]]);
    expect(await repo.observe(hour(4))).toMatchObject({ asked: null });
  });

  it("keeps an answer that names more paths than one entry holds", async () => {
    const repo = await asked();
    const count = MAXIMUM_CONFIRMED_PATHS + 1;
    for (let start = 0; start < count; start += MAXIMUM_SUSPICION_REASONS)
      await repo.ask(
        new Date(hour(1).getTime() + start),
        ...Array.from(
          { length: Math.min(MAXIMUM_SUSPICION_REASONS, count - start) },
          (_, index) => `src/n${start + index}.ts`,
        ),
      );
    expect(await repo.answer(hour(3))).toMatchObject([{ status: "confirmed" }]);
    expect(
      (await readDocumentFreshnessSuspicionSets(repo.root)).map(
        ({ documents }) => documents[0]!.settlement!.confirmedPaths!.length,
      ),
    ).toEqual([MAXIMUM_SUSPICION_REASONS, MAXIMUM_SUSPICION_REASONS, 1]);
    expect(await repo.observe(hour(4))).toMatchObject({ asked: null });
  });

  it("does not call an answer confirmed that the store did not keep", async () => {
    const repo = await asked();
    await repo.record(repo.root, { occurredAt: hour(1).toISOString() }, asking(OTHER));
    const [gate] = await readDocumentFreshnessSuspicionSets(repo.root);
    // The store is full of later sets, as after the clock was set back.
    await fillStore(repo.root, hour(5), (index) => ({
      ...gate!,
      documents: [{ ...gate!.documents[0]!, documentPath: `docs/other${index}.md` }],
      occurredAt: hour(5).toISOString(),
      suspicionSetId: `kfsus_f${String(index).padStart(23, "0")}`,
    }));
    await repo.ask(hour(2), RUNTIME);
    const [listed] = (await repo.questions(hour(2)))!;
    expect(await repo.answerTo(hour(2), listed!.questionId!)).toEqual([
      { questionId: listed!.questionId, status: "not_kept", documentPath: DOCUMENT },
    ]);
  });

  it("answers nothing when the view's questions cannot be read", async () => {
    const repo = await asked();
    await repo.ask(hour(1), RUNTIME);
    await writeFile(
      resolve(repo.view, DOCUMENT_FRESHNESS_SUSPICION_ROOT, "sets.json"),
      "not a store",
    );
    expect(await repo.list(hour(2))).toBeUndefined();
    expect(await repo.answerTo(hour(2), "kfq_0123456789abcdef")).toBeNull();
    expect(await readDocumentFreshnessSuspicionSets(repo.root)).toEqual([]);
  });
});
