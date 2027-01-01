import { execFile } from "node:child_process";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveProjectPaths } from "@lervo/project";
import {
  canonicalJson,
  DOCUMENT_ANSWERS_UNREAD,
  knowledgeStoreViewOf,
  lintRepositoryKnowledge,
  observeDocumentFreshnessFindings,
  settledFreshnessAnswers,
  type SettledFreshnessAnswer,
  readKnowledgeStoreViewRegistration,
  sha256,
  storeDocumentFreshnessAssessment,
  updateDocumentFreshnessSuspicionSets,
} from "@lervo/repository-knowledge";

import { recordFreshnessAssessment } from "../src/freshness-assessment-record.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

const run = promisify(execFile);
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
    const answered = await settledFreshnessAnswers(f.root);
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

  it.each([
    ["while its answer waits for the review", 1],
    ["after it was answered", 3],
  ])("closes a question recorded again %s, and asks it once", async (_when, cycles) => {
    const f = await questioned(["one"]);
    for (let cycle = 0; cycle < cycles; cycle += 1) await f.cycle(new Date(testNow()), "apply", 1);
    expect(await settledFreshnessAnswers(f.root)).toHaveLength(cycles === 1 ? 0 : 1);
    await new Promise((passed) => setTimeout(passed, 5));
    await f.queueSuspicion(document("one"), "src/one.ts");
    await settle(f, 1);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
    expect((await f.providerCalls()).map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_assessment_review",
    ]);
  });

  it.each(["linked_document_suspect", "amended", "target_superseded"] as const)(
    "asks a question about %s again only when what it names holds other content",
    async (reason) => {
      const f = await questioned([]);
      await f.write(document("one"), "# One\n\nSee [more](linked.md).\n");
      await f.commit("add the document");
      await f.plan({ [document("one")]: { operation: "no_change_needed" } });
      const candidates = async () =>
        (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate");
      const ask = async (limit: number, commit: readonly string[]) => {
        await f.write(LINKED, `# Linked\n\nThe limit is ${limit}.\n`);
        await f.git(["add", "-A"]);
        await f.git(["commit", "-q", ...commit]);
        // Recorded later than the answer, so only its content can close it.
        await new Promise((passed) => setTimeout(passed, 5));
        await f.queueSuspicion(document("one"), LINKED, null, 3, reason);
        const { findings } = await observed(f);
        await settle(f, 1);
        expect(await observed(f)).toMatchObject({ findings: [], complete: true });
        return findings.length;
      };
      expect(await ask(2, ["-m", "change the linked document"])).toBe(1);
      expect(await candidates()).toHaveLength(1);
      expect(await ask(2, ["--amend", "-m", "the same bytes again"])).toBe(0);
      expect(await candidates()).toHaveLength(1);
      expect(await ask(3, ["--amend", "-m", "other bytes"])).toBe(1);
      expect(await candidates()).toHaveLength(2);
    },
  );

  it("closes only the question it answered, not one raised while the answer waited", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    for (const name of ["a", "b"]) await f.write(`src/${name}.ts`, "export const limit = 1;\n");
    await f.write(document("one"), "# One\n\nSee `src/a.ts`.\n\nAlso `src/b.ts`.\n");
    await f.commit("add the document");
    const change = async (name: string, line: number) => {
      await f.write(`src/${name}.ts`, "export const limit = 2;\n");
      await f.commit(`change ${name}`);
      // Questions of one millisecond have no order.
      await new Promise((passed) => setTimeout(passed, 5));
      await f.queueSuspicion(document("one"), `src/${name}.ts`, null, line);
    };
    await change("a", 3);
    await f.plan({ [document("one")]: { operation: "no_change_needed" } });
    await f.cycle(new Date(testNow()), "apply", 1);
    expect(await settledFreshnessAnswers(f.root)).toEqual([]);
    await change("b", 5);
    await settle(f, 2);
    const asked = (await f.providerCalls()).flatMap((call) => call.paths ?? []);
    expect(asked).toEqual(expect.arrayContaining(["src/a.ts", "src/b.ts"]));
    const [answer] = await settledFreshnessAnswers(f.root);
    expect(answer!.assessment.dependency.question).toMatchObject({
      reasons: [{ reason: "path_changed", target: "path:src/b.ts", via: null }],
    });
    // The answer about `src/a.ts` is carried on, or its suspicion would be open again (ADR-1125).
    expect(answer!.assessment.answeredQuestions).toMatchObject([
      { reasons: [{ target: "path:src/a.ts" }] },
    ]);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });

  describe("several questions about one document (ADR-1125)", () => {
    /** One document that names `src/a.ts` and `src/b.ts`, and a change of either that is queued. */
    async function naming() {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      for (const name of ["a", "b"]) await f.write(`src/${name}.ts`, "export const limit = 1;\n");
      await f.write(document("one"), "# One\n\nSee `src/a.ts`.\n\nAlso `src/b.ts`.\n");
      await f.commit("add the document");
      await f.plan({ [document("one")]: { operation: "no_change_needed" } });
      const change = async (name: string, line: number) => {
        await f.write(`src/${name}.ts`, "export const limit = 2;\n");
        await f.commit(`change ${name}`);
        await new Promise((passed) => setTimeout(passed, 5));
        await f.queueSuspicion(document("one"), `src/${name}.ts`, null, line);
      };
      const candidates = async () =>
        (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate");
      const targets = async () =>
        (await observed(f)).findings.map((finding) =>
          finding.suspicions?.map(({ target }) => target.slice("path:".length)).sort(),
        );
      return { f, change, candidates, targets };
    }

    it("asks both in one question, and each only once", async () => {
      const { f, change, candidates, targets } = await naming();
      await change("a", 3);
      await change("b", 5);
      expect(await targets()).toEqual([["src/a.ts", "src/b.ts"]]);
      await settle(f, 1);
      const asked = await candidates();
      expect(asked).toHaveLength(1);
      expect(asked[0]!.paths).toEqual(expect.arrayContaining(["src/a.ts", "src/b.ts"]));
      expect(await targets()).toEqual([]);
      await settle(f, 1);
      expect(await candidates()).toHaveLength(1);
    });

    it("shows and asks one that waits behind an answered one recorded again", async () => {
      const { f, change, candidates, targets } = await naming();
      await change("a", 3);
      await settle(f, 1);
      expect(await targets()).toEqual([]);
      await change("b", 5);
      expect(await targets()).toEqual([["src/b.ts"]]);
      await new Promise((passed) => setTimeout(passed, 5));
      const again = async (id: string) => {
        const occurredAt = new Date(testNow()).toISOString();
        await updateDocumentFreshnessSuspicionSets(f.root, new Date(testNow()), (sets) => {
          const answered = sets.find((set) =>
            set.documents[0]!.reasons.some(({ target }) => target === "path:src/a.ts"),
          )!;
          return [...sets, { ...answered, occurredAt, suspicionSetId: `kfsus_${id.repeat(24)}` }];
        });
      };
      await again("d");
      expect((await targets()).flat()).toContain("src/b.ts");
      await settle(f, 1);
      expect(await candidates()).toHaveLength(2);
      expect((await candidates())[1]!.paths).toContain("src/b.ts");
      expect(await targets()).toEqual([]);
      // The answer that joined it still closes the very question about `src/a.ts`.
      await new Promise((passed) => setTimeout(passed, 5));
      await again("e");
      expect(await targets()).toEqual([]);
    });
  });

  describe("an open finding whose candidate was already answered (ADR-1148)", () => {
    const receiptPath = async (f: FreshnessFixture, receiptHash: string) => {
      const { checkoutRoot } = (await knowledgeStoreViewOf(f.root))!;
      const hash = receiptHash.slice("sha256:".length);
      const { cas } = resolveProjectPaths(checkoutRoot);
      return resolve(cas, "sha256", hash.slice(0, 2), hash.slice(2));
    };

    /** The stage rests until something is committed or the day turns; this is what wakes it. */
    const wake = async (f: FreshnessFixture, note: string) => {
      await f.write("notes.txt", `${note}\n`);
      await f.commit(note);
    };

    /** One answered document whose kept answer is gone, while its candidate and receipt stand. */
    async function answerLost() {
      const f = await questioned(["one"]);
      await settle(f, 1);
      const [one] = await settledFreshnessAnswers(f.root);
      await rm(keptAnswersPath(f));
      await wake(f, "something else");
      expect((await observed(f)).findings).toHaveLength(1);
      return { f, one: one!, asked: (await f.providerCalls()).length };
    }

    it("closes it from the candidate's receipt, without a call", async () => {
      const { f, asked } = await answerLost();
      expect(await f.cycle()).toMatchObject({ status: "completed", findingCount: 0 });
      // Another suspicion of the document may have stood behind it, so the stage looks once more.
      expect(await f.cycle()).toMatchObject({ status: "completed", findingCount: 0 });
      expect(await f.cycle()).toMatchObject({ status: "unchanged" });
      expect(await observed(f)).toMatchObject({ findings: [], complete: true });
      expect(await f.providerCalls()).toHaveLength(asked);
    });

    it("closes an earlier answer beside the ones that were kept", async () => {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      for (const name of ["a", "b", "c"])
        await f.write(`src/${name}.ts`, "export const limit = 1;\n");
      await f.write(
        document("one"),
        "# One\n\nSee `src/a.ts`.\n\nAlso `src/b.ts`.\n\nAnd `src/c.ts`.\n",
      );
      await f.commit("add the document");
      await f.plan({ [document("one")]: { operation: "no_change_needed" } });
      for (const [name, line] of [
        ["a", 3],
        ["b", 5],
        ["c", 7],
      ] as const) {
        await f.write(`src/${name}.ts`, "export const limit = 2;\n");
        await f.commit(`change ${name}`);
        await new Promise((passed) => setTimeout(passed, 5));
        await f.queueSuspicion(document("one"), `src/${name}.ts`, null, line);
        await settle(f, 1);
      }
      const asked = (await f.providerCalls()).length;
      // 0.111.5 carried no earlier answer, so one it replaced is gone: here the one about `src/a.ts`.
      const [kept] = await settledFreshnessAnswers(f.root);
      const carried = kept!.assessment.answeredQuestions!;
      expect(carried.map(({ reasons }) => reasons[0]!.target)).toEqual([
        "path:src/b.ts",
        "path:src/a.ts",
      ]);
      const later = { ...kept!.assessment, answeredQuestions: carried.slice(0, 1) };
      await recordFreshnessAssessment({
        storage: f.storage,
        findingDigest: sha256("the later answer"),
        assessment: later,
      });
      await wake(f, "something else");
      expect((await observed(f)).findings).toHaveLength(1);

      await f.cycle();
      expect(await observed(f)).toMatchObject({ findings: [], complete: true });
      expect(await f.providerCalls()).toHaveLength(asked);
      const [again] = await settledFreshnessAnswers(f.root);
      expect(again!.assessment.dependency.question).toEqual(later.dependency.question);
      expect(again!.assessment.answeredQuestions).toEqual(carried);
    });

    it("asks once more when no receipt proves the answer, and closes it", async () => {
      const { f, one, asked } = await answerLost();
      await rm(await receiptPath(f, one.receiptHash));
      await settle(f, 1);
      expect(await observed(f)).toMatchObject({ findings: [], complete: true });
      expect((await f.providerCalls()).slice(asked).map((call) => call.task)).toEqual([
        "document_freshness_candidate",
        "document_freshness_assessment_review",
      ]);
    });

    it("asks nothing while the receipt cannot be read, and closes it afterwards", async () => {
      const { f, one, asked } = await answerLost();
      const receipt = await receiptPath(f, one.receiptHash);
      await chmod(receipt, 0o000);
      try {
        await settle(f, 1);
      } finally {
        await chmod(receipt, 0o600);
      }
      expect(await f.providerCalls()).toHaveLength(asked);
      expect((await observed(f)).findings).toHaveLength(1);
      await wake(f, "something later");
      await f.cycle();
      expect(await observed(f)).toMatchObject({ findings: [], complete: true });
      expect(await f.providerCalls()).toHaveLength(asked);
    });

    it("leaves a finding about a new change to be asked", async () => {
      const { f, asked } = await answerLost();
      await f.write("src/one.ts", "export const limit = 3;\n");
      await f.commit("change one again");
      await new Promise((passed) => setTimeout(passed, 5));
      await f.queueSuspicion(document("one"), "src/one.ts");
      await settle(f, 1);
      expect((await f.providerCalls()).length).toBeGreaterThan(asked);
      expect(await observed(f)).toMatchObject({ findings: [], complete: true });
    });
  });

  it("says that it could not read one receipt, and takes a lost one for no answer", async () => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    const [one] = await settledFreshnessAnswers(f.root);
    const { checkoutRoot } = (await knowledgeStoreViewOf(f.root))!;
    const hash = one!.receiptHash.slice("sha256:".length);
    const receipt = resolve(
      resolveProjectPaths(checkoutRoot).cas,
      "sha256",
      hash.slice(0, 2),
      hash.slice(2),
    );
    const bytes = await readFile(receipt);
    await chmod(receipt, 0o000);
    expect(await observed(f)).toMatchObject(UNREAD);
    await chmod(receipt, 0o600);
    await rm(receipt);
    expect(await observed(f)).toMatchObject({ complete: true, findings: [{}] });
    await writeFile(receipt, bytes);
    expect(await observed(f)).toMatchObject({ complete: true, findings: [] });
  });

  it("says that it could not read its answers, and keeps them beside a new one", async () => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    const [one] = await settledFreshnessAnswers(f.root);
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
    expect(await settledFreshnessAnswers(f.root)).toHaveLength(1);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });

  /** Two answered documents, the newest answer of the first, and the documents now answered. */
  async function twoAnswered() {
    const f = await questioned(["one", "two"]);
    await settle(f, 2);
    const answered = async () =>
      (await settledFreshnessAnswers(f.root)).map((record) => record.assessment.documentPath);
    const both = [document("one"), document("two")];
    expect((await answered()).sort()).toEqual(both);
    const one = (await settledFreshnessAnswers(f.root)).find(
      ({ assessment }) => assessment.documentPath === both[0],
    )!;
    return { f, one, both, answered };
  }

  /** Another change of the file the first document is about, which asks about it again. */
  async function changeOne(f: FreshnessFixture) {
    await f.write("src/one.ts", "export const limit = 3;\n");
    await f.commit("change one again");
    await f.queueSuspicion(document("one"), "src/one.ts");
  }

  it("keeps no answer over a file it could not read, and asks no review meanwhile", async () => {
    const { f, one, both, answered } = await twoAnswered();
    await changeOne(f);
    await f.cycle();
    const asked = (await f.providerCalls()).length;
    const before = await readFile(keptAnswersPath(f));
    await chmod(keptAnswersPath(f), 0o000);
    try {
      await expect(storeDocumentFreshnessAssessment(f.root, one)).rejects.toMatchObject({
        code: "settled_answers_unreadable",
        reason: "EACCES",
      });
      await settle(f, 2);
      expect(await observed(f)).toMatchObject(UNREAD);
    } finally {
      await chmod(keptAnswersPath(f), 0o600);
    }
    expect(await readFile(keptAnswersPath(f))).toEqual(before);
    expect(await f.providerCalls()).toHaveLength(asked);
    await settle(f, 1);
    expect((await answered()).sort()).toEqual(both);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });

  /** The file of kept answers with its records as `change` leaves them. */
  async function rewriteKept(
    f: FreshnessFixture,
    change: (records: SettledFreshnessAnswer[]) => SettledFreshnessAnswer[],
  ) {
    const kept = JSON.parse(await readFile(keptAnswersPath(f), "utf8")) as {
      records: SettledFreshnessAnswer[];
    };
    await writeFile(keptAnswersPath(f), canonicalJson({ ...kept, records: change(kept.records) }));
  }

  it("reads as many answers as it keeps, and the receipts for a file with more", async () => {
    const { f, one, both, answered } = await twoAnswered();
    // Each holds by itself, and no recorded event proves it.
    const unproven = (index: number): SettledFreshnessAnswer => {
      const assessment = { ...one.assessment, documentPath: document(`never-${index}`) };
      return { receiptHash: sha256(canonicalJson(assessment)), assessment };
    };
    const keeping = (count: number) =>
      rewriteKept(f, () => [one, ...Array.from({ length: count - 1 }, (_, at) => unproven(at))]);
    await keeping(4_096);
    expect(await answered()).toEqual([document("one")]);
    await keeping(4_097);
    expect((await answered()).sort()).toEqual(both);
  });

  it.each<[string, (f: FreshnessFixture) => Promise<void>]>([
    ["a file cut off", (f) => writeFile(keptAnswersPath(f), '{"schemaVersion":1,"rec')],
    [
      "a file with one altered answer",
      (f) =>
        rewriteKept(f, ([first, ...rest]) => [
          { ...first!, assessment: { ...first!.assessment, reviewerIdentity: "another" } },
          ...rest,
        ]),
    ],
  ])("reads the receipts for %s, and makes it again with the next answer", async (_, damage) => {
    const { f, both, answered } = await twoAnswered();
    const asked = (await f.providerCalls()).length;
    await damage(f);
    expect((await answered()).sort()).toEqual(both);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
    await settle(f, 1);
    expect(await f.providerCalls()).toHaveLength(asked);

    await changeOne(f);
    await settle(f, 2);
    const again = JSON.parse(await readFile(keptAnswersPath(f), "utf8")) as {
      records: { assessment: { documentPath: string } }[];
    };
    expect(again.records.map(({ assessment }) => assessment.documentPath).sort()).toEqual(both);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });

  it.each<[string, (f: FreshnessFixture) => Promise<() => Promise<void>>]>([
    [
      "them",
      async (f) => {
        const { checkoutRoot } = (await knowledgeStoreViewOf(f.root))!;
        const history = resolveProjectPaths(checkoutRoot).data;
        await chmod(history, 0o000);
        return () => chmod(history, 0o700);
      },
    ],
    [
      "what Git says of the files they were given for",
      async (f) => {
        const named = await run("git", ["-C", f.root, "rev-parse", "--git-path", "index"]);
        const index = resolve(f.root, named.stdout.trim());
        const bytes = await readFile(index);
        await writeFile(index, "no index");
        return () => writeFile(index, bytes);
      },
    ],
  ])("says in a lint that it could not read %s", async (_what, close) => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    const linted = async () =>
      (await lintRepositoryKnowledge(f.root, { documentStaleness: "evaluate" })).issues
        .filter(
          ({ code, path }) =>
            code === DOCUMENT_ANSWERS_UNREAD ||
            (code === "document_stale" && path === document("one")),
        )
        .map(({ code, reasons }) => ({ code, reasons }));
    expect(await linted()).toEqual([]);
    const open = await close(f);
    try {
      expect(await linted()).toEqual([
        { code: DOCUMENT_ANSWERS_UNREAD, reasons: [expect.stringMatching(/^[\w.:-]+$/u)] },
        { code: "document_stale", reasons: expect.any(Array) as string[] },
      ]);
    } finally {
      await open();
    }
    expect(await linted()).toEqual([]);
  });

  it("takes a view whose registration is damaged for no ordinary root", async () => {
    const f = await questioned(["one"]);
    await settle(f, 1);
    const view = (await knowledgeStoreViewOf(f.root))!;
    const registration = await readFile(view.registrationPath, "utf8");
    for (const damaged of ["", registration.slice(0, 20), "null", "5", "{}"]) {
      await writeFile(view.registrationPath, damaged);
      expect(await readKnowledgeStoreViewRegistration(view)).toBeNull();
      await expect(knowledgeStoreViewOf(f.root)).rejects.toMatchObject({
        code: "knowledge_store_view_registration_unreadable",
      });
    }
    expect(await observed(f)).toMatchObject(UNREAD);
    await writeFile(view.registrationPath, registration);
    expect(await observed(f)).toMatchObject({ findings: [], complete: true });
  });
});
