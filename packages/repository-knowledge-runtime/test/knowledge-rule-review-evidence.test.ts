// What the rule review reads from the project: when a rule was stated, and what shows it ended.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { generatedRulePath, type KnowledgeRuleEndingCandidate } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  knowledgeRuleEndingEvidenceReader,
  type KnowledgeRuleEndingSource,
} from "../src/knowledge-rule-ending-evidence.js";
import { knowledgeRuleStatementTimes } from "../src/knowledge-rule-statement-time.js";
import { ruleId } from "./knowledge-rule-review-fixture.js";

const execute = promisify(execFile);
const A = ruleId("a");
const B = ruleId("b");
const at = (day: number) => `2026-06-${String(day).padStart(2, "0")}T00:00:00+00:00`;
const iso = (day: number) => new Date(at(day)).toISOString();

let root: string;
const git = async (...args: string[]) =>
  (await execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@t.invalid", ...args]))
    .stdout;
const commit = async (day: number, subject: string, files: Record<string, string | null>) => {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await (text === null ? rm(resolve(root, path)) : writeFile(resolve(root, path), text));
  }
  await git("add", "-A");
  await execute(
    "git",
    [
      ...["-C", root, "-c", "user.name=T", "-c", "user.email=t@t.invalid"],
      ...["commit", "-q", "-m", subject],
    ],
    { env: { ...process.env, GIT_COMMITTER_DATE: at(day), GIT_AUTHOR_DATE: at(day) } },
  );
};

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-rule-evidence-"));
  await git("init", "-q", "-b", "main");
});
afterEach(() => rm(root, { recursive: true, force: true }));

type Ledger = Parameters<typeof knowledgeRuleStatementTimes>[1];
/** A ledger whose versions each wrote the named rules, one version a day from the tenth. */
function ledger(...versions: string[][]): Ledger {
  const history = new Map<string, { version: number }[]>();
  versions.forEach((rules, index) =>
    rules.forEach((rule) =>
      history.set(rule, [...(history.get(rule) ?? []), { version: index + 1 }]),
    ),
  );
  return {
    history,
    versions: versions.map((rules, index) => ({
      version: index + 1,
      publishedAt: at(10 + index),
      itemChanges: rules.map((itemId) => ({
        itemId,
        kind: "owner_rule",
        contentHash: `sha256:${"0".repeat(64)}`,
      })),
    })),
  } as unknown as Ledger;
}

describe("when a rule's present text was stated", () => {
  it("is the time of the version that wrote that one rule", async () => {
    await commit(1, "chore: start", { "a.txt": "a" });
    const times = await knowledgeRuleStatementTimes(root, ledger([A], [B]), [A, B]);
    expect(times.get(A)).toEqual({ earliest: at(10), latest: at(10) });
    expect(times.get(B)).toEqual({ earliest: at(11), latest: at(11) });
  });

  it("is bounded by the former file's commits for a rule an import moved", async () => {
    await commit(1, "docs: one", { [generatedRulePath(A)]: "# A\n\nOne.\n" });
    await commit(3, "docs: two", { [generatedRulePath(A)]: "# A\n\nTwo.\n" });
    await commit(4, "docs: moved", { [generatedRulePath(A)]: null });
    const times = await knowledgeRuleStatementTimes(root, ledger([A, B]), [A, B]);
    const known = times.get(A)!;
    expect([Date.parse(known.earliest), Date.parse(known.latest)]).toEqual([
      Date.parse(at(1)),
      Date.parse(at(3)),
    ]);
    expect(times.get(B)).toBeNull();
  });

  it("reads only the commits since the last look, and the whole history once that one is gone", async () => {
    await commit(1, "docs: one", { [generatedRulePath(A)]: "# A\n\nOne.\n" });
    const read = async () => {
      const { earliest, latest } = (
        await knowledgeRuleStatementTimes(root, ledger([A, B]), [A])
      ).get(A)!;
      return [earliest, latest].map((time) => new Date(time).toISOString());
    };
    expect(await read()).toEqual([iso(1), iso(1)]);
    const kept = resolve(root, ".lervo/state/knowledge/rule-file-times.json");
    const record = JSON.parse(await readFile(kept, "utf8")) as { times: Record<string, unknown> };
    // A time only the record holds shows that the commits before it were not read again.
    record.times[A] = { earliest: at(2), latest: at(2) };
    await writeFile(kept, JSON.stringify(record));
    expect(await read()).toEqual([iso(2), iso(2)]);
    await commit(5, "docs: two", { [generatedRulePath(A)]: "# A\n\nTwo.\n" });
    expect(await read()).toEqual([iso(2), iso(5)]);
    await git("commit", "-q", "--amend", "-m", "docs: reworded");
    expect((await read())[0]).toBe(iso(1));
  });

  it("is the store's again once a rule that was a file is restated", async () => {
    await commit(1, "docs: one", { [generatedRulePath(A)]: "# A\n\nOne.\n" });
    const times = await knowledgeRuleStatementTimes(root, ledger([A, B], [A]), [A]);
    expect(times.get(A)).toEqual({ earliest: at(11), latest: at(11) });
  });

  it("is unknown when the history is cut short", async () => {
    await commit(1, "docs: one", { [generatedRulePath(A)]: "# A\n\nOne.\n" });
    await commit(3, "docs: two", { [generatedRulePath(A)]: "# A\n\nTwo.\n" });
    const whole = root;
    root = await mkdtemp(resolve(tmpdir(), "lervo-rule-evidence-"));
    await execute("git", ["clone", "-q", "--depth", "1", `file://${whole}`, root]);
    const times = await knowledgeRuleStatementTimes(root, ledger([A, B]), [A]);
    await rm(whole, { recursive: true, force: true });
    expect(times.get(A)).toBeNull();
  });

  it("fails when Git cannot be read, rather than calling the time unknown", async () => {
    await expect(
      knowledgeRuleStatementTimes(resolve(root, "gone"), ledger([A, B]), [A]),
    ).rejects.toThrow();
  });
});

describe("what shows that something ended", () => {
  const candidate: KnowledgeRuleEndingCandidate = {
    ruleId: A,
    quote: "Remove legacyMode.",
    endsWhen: "legacyMode is gone",
    endsOn: null,
    probes: ["legacyMode"],
  };
  const read = async (
    stated: number,
    source: Partial<KnowledgeRuleEndingSource> = {},
    over: Partial<KnowledgeRuleEndingCandidate> = {},
  ) =>
    knowledgeRuleEndingEvidenceReader({
      root,
      head: (await git("rev-parse", "HEAD")).trim(),
      work: null,
      now: new Date(at(20)),
      ...source,
    })({ ...candidate, ...over }, { earliest: at(stated), latest: at(stated) });

  it("keeps the first and the last two commits since the statement", async () => {
    await commit(1, "feat: legacyMode 1", { "a.txt": "1" });
    for (const day of [3, 4, 5, 6, 7, 8])
      await commit(day, `fix: legacyMode ${day}`, { "a.txt": `${day}` });
    const { facts } = await read(2);
    expect(facts.flatMap((fact) => (fact.kind === "commit" ? [fact.subject] : []))).toEqual([
      "fix: legacyMode 8",
      "fix: legacyMode 7",
      "fix: legacyMode 4",
      "fix: legacyMode 3",
    ]);
  });

  it("says nothing of the files when no commit is older than the statement", async () => {
    await commit(5, "feat: start", { "a.txt": "legacyMode" });
    const { facts } = await read(2);
    expect(facts.map((fact) => fact.kind)).toEqual(["date"]);
  });

  it("names the work done about it since, newest first, and neither dropped nor older work", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    const closed = [
      ["old", "done", 1],
      ["day4", "done", 4],
      ["day5", "done", 5],
      ["day6", "done", 6],
      ["day7", "done", 7],
      ["dropped", "dropped", 9],
    ] as const;
    // The two reads of a work ledger this evidence takes: a record by ID, and what changed since.
    const work = {
      records: new Map(
        closed.map(([itemId, state]) => [
          itemId,
          { itemId, state, title: `End LEGACYMODE ${itemId}`, doneWhen: "It is gone." },
        ]),
      ),
      changedAt: { linkedFrom: () => closed.map(([itemId, , day]) => [itemId, iso(day)]) },
    } as unknown as NonNullable<KnowledgeRuleEndingSource["work"]>;
    const { facts } = await read(2, { work });
    expect(facts.flatMap((fact) => (fact.kind === "work" ? [fact.title] : []))).toEqual([
      "End LEGACYMODE day7",
      "End LEGACYMODE day6",
      "End LEGACYMODE day5",
    ]);
  });

  it("is new when the rule's own date passes, and not when only a day does", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    const on = (day: number) => read(2, { now: new Date(at(day)) }, { endsOn: "2026-06-15" });
    const [early, last, after] = [await on(10), await on(15), await on(16)];
    expect(last.digest).toBe(early.digest);
    expect(after.digest).not.toBe(early.digest);
    expect([early, last, after].map((each) => each.deadlinePassed)).toEqual([false, false, true]);
  });

  it("fails when the project cannot be read, rather than showing nothing", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    await expect(read(2, { head: "0".repeat(40) })).rejects.toThrow();
  });
});
