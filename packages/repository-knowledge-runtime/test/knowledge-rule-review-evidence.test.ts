// What the rule review reads from the project: when a rule was stated, and what shows it ended.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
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
import { knowledgeRulesTakenBack } from "../src/knowledge-rule-taken-back.js";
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

  it.each([
    ["the first text the store had of it", [[A]]],
    ["an import wrote over the store's", [[A], [A, B]]],
  ])("is the former file's when the present text is %s", async (_name, versions) => {
    await commit(1, "docs: one", { [generatedRulePath(A)]: "# A\n\nOne.\n" });
    await commit(3, "docs: two", { [generatedRulePath(A)]: "# A\n\nTwo.\n" });
    const { earliest, latest } = (
      await knowledgeRuleStatementTimes(root, ledger(...versions), [A])
    ).get(A)!;
    expect([earliest, latest].map((time) => new Date(time).toISOString())).toEqual([
      iso(1),
      iso(3),
    ]);
  });

  it("writes nothing while the project stands on the commit it read", async () => {
    await commit(1, "docs: one", { [generatedRulePath(A)]: "# A\n\nOne.\n" });
    const read = () => knowledgeRuleStatementTimes(root, ledger([A, B]), [A]);
    await read();
    const kept = resolve(root, ".lervo/state/knowledge/rule-file-times.json");
    const before = new Date(at(1));
    await utimes(kept, before, before);
    await read();
    expect((await stat(kept)).mtime).toEqual(before);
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

describe("the rules the owner took back", () => {
  /** A store whose events restored each named rule in that version, after `earlier` other events. */
  const restored = (earlier: number, versions: Record<string, number>) => {
    const events = [
      ...Array.from({ length: earlier }, () => ({ reason: "ended", ruleId: B, version: 9 })),
      ...Object.entries(versions).map(([rule, version]) => ({
        reason: "restored",
        ruleId: rule,
        version,
      })),
    ].map((payload, index) => ({ seq: index + 1, payload }));
    return {
      events: {
        latest: () => events.at(-1),
        list: ({ afterSeq, limit }: { afterSeq: number; limit: number }) =>
          events.filter(({ seq }) => seq > afterSeq).slice(0, limit),
      },
    } as unknown as Parameters<typeof knowledgeRulesTakenBack>[1];
  };

  it("are found past the first page of what changed", async () => {
    const taken = await knowledgeRulesTakenBack(root, restored(700, { [A]: 3 }), ledger([A], [B]));
    expect(taken).toEqual(new Set([A]));
  });

  it("leave out one stated again after it was restored", async () => {
    const stated = ledger([A, B], [A], [A]);
    const taken = await knowledgeRulesTakenBack(root, restored(0, { [A]: 2, [B]: 2 }), stated);
    expect(taken).toEqual(new Set([B]));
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

  it("counts the files that held it then and now, and says nothing of what no file ever held", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    await commit(5, "feat: more", { "b.txt": "legacyMode" });
    const { facts } = await read(2, {}, { probes: ["neverWritten", "legacyMode"] });
    expect(facts.filter((fact) => fact.kind === "files")).toMatchObject([
      { probe: "legacyMode", filesBefore: 0, filesNow: 1, examplesNow: ["b.txt"] },
    ]);
  });

  it("names the work done about it since, newest first, and neither dropped nor older work", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    const closed = [
      ["elsewhere", "done", 8],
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
          {
            itemId,
            state,
            title: itemId === "elsewhere" ? "Paint a button" : `End LEGACYMODE ${itemId}`,
            doneWhen: "It is gone.",
          },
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
