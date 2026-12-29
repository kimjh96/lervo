// What the rule review reads from the project: when a rule was stated, and what shows it ended.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import { promisify } from "node:util";

import {
  generatedRulePath,
  type KnowledgeRuleEndingCandidate,
  type KnowledgeRuleEndingFact,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  knowledgeRuleEndingEvidenceReader,
  type KnowledgeRuleCommitsLooked,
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
  // From a file, since a long message does not fit one argument on every system.
  const message = resolve(root, ".git", "message.txt");
  await writeFile(message, subject);
  await execute(
    "git",
    [
      ...["-C", root, "-c", "user.name=T", "-c", "user.email=t@t.invalid"],
      ...["commit", "-q", "-F", message],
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
    stated: number | string,
    source: Partial<KnowledgeRuleEndingSource> = {},
    over: Partial<KnowledgeRuleEndingCandidate> = {},
    looked: KnowledgeRuleCommitsLooked | null = null,
  ) => {
    const written = typeof stated === "string" ? stated : at(stated);
    return knowledgeRuleEndingEvidenceReader({
      root,
      head: (await git("rev-parse", "HEAD")).trim(),
      work: null,
      now: new Date(at(20)),
      ...source,
    })({ ...candidate, ...over }, { earliest: written, latest: written }, looked);
  };

  const subjects = (facts: readonly KnowledgeRuleEndingFact[]) =>
    facts.flatMap((fact) => (fact.kind === "commit" ? [fact.subject] : []));

  it("keeps the ten commits closest to the sentence, however many hold one of its words", async () => {
    await commit(3, "fix: remove what legacyMode left behind", { "a.txt": "3" });
    for (let index = 0; index < 12; index += 1)
      await commit(4, `docs: paint button ${index} and remove nothing`, { "a.txt": `n${index}` });
    const { facts } = await read(2);
    expect(subjects(facts)).toHaveLength(10);
    expect(subjects(facts)).toContain("fix: remove what legacyMode left behind");
  });

  it("looks for the quote's, the end's, and the probes' words", async () => {
    await commit(3, "one alpha", { "a.txt": "1" });
    await commit(4, "two beta", { "a.txt": "2" });
    await commit(5, "three gamma", { "a.txt": "3" });
    await commit(6, "four delta", { "a.txt": "4" });
    const { facts } = await read(2, {}, { quote: "Alpha.", endsWhen: "beta", probes: ["gamma"] });
    expect(subjects(facts)).toEqual(["three gamma", "two beta", "one alpha"]);
  });

  it("shows the start of a commit's body beside its subject, and matches the body too", async () => {
    await commit(3, `refactor: tidy the hooks\n\nDrops legacyMode.\n${"x".repeat(700)}`, {
      "a.txt": "1",
    });
    const [, fact] = (await read(2)).facts;
    expect(fact).toMatchObject({ kind: "commit", on: iso(3).slice(0, 10) });
    const { subject, detail } = fact as { subject: string; detail: string };
    expect(subject).toBe("refactor: tidy the hooks");
    expect(detail.startsWith("Drops legacyMode.\nxxx")).toBe(true);
    expect(detail).toHaveLength(600);
  });

  it("counts what was made up to a day before the rule was written down, and nothing older", async () => {
    await commit(3, "feat: legacyMode goes, long before", { "a.txt": "legacyMode" });
    await commit(4, "feat: legacyMode goes, the day before", { "a.txt": "none" });
    const { facts } = await read("2026-06-04T12:00:00+00:00");
    expect(subjects(facts)).toEqual(["feat: legacyMode goes, the day before"]);
    expect(facts.find((fact) => fact.kind === "files")).toMatchObject({
      filesBefore: 1,
      filesNow: 0,
    });
  });

  it("leaves out merges, which repeat the commits they bring", async () => {
    await commit(1, "chore: start", { "a.txt": "a" });
    await git("checkout", "-q", "-b", "side");
    await commit(3, "fix: legacyMode is out", { "b.txt": "b" });
    await git("checkout", "-q", "main");
    await commit(4, "docs: elsewhere", { "c.txt": "c" });
    await git("merge", "-q", "--no-ff", "-m", "Merge legacyMode", "side");
    expect(subjects((await read(2)).facts)).toEqual(["fix: legacyMode is out"]);
  });

  it("is not new for one more file with the string, and is new once none holds it", async () => {
    await commit(1, "chore: start", { "a.txt": "legacyMode" });
    const first = await read(3);
    await commit(5, "docs: elsewhere", { "b.txt": "legacyMode" });
    const more = await read(3);
    expect(more.facts).not.toEqual(first.facts);
    expect(more.digest).toBe(first.digest);
    await commit(6, "docs: elsewhere", { "a.txt": "none", "b.txt": "none" });
    expect((await read(3)).digest).not.toBe(first.digest);
  });

  it("is new when a commit close to the sentence arrives", async () => {
    await commit(1, "chore: start", { "a.txt": "a" });
    const first = await read(3);
    await commit(5, "refactor: remove legacyMode", { "a.txt": "b" });
    expect((await read(3)).digest).not.toBe(first.digest);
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

  it("cuts a commit's subject that runs on, and shows none of it as the body", async () => {
    await commit(3, `refactor: remove legacyMode ${"x".repeat(900)}`, { "a.txt": "1" });
    const [, fact] = (await read(2)).facts;
    const { subject, detail } = fact as { subject: string; detail: string };
    expect([subject.length < 900, detail]).toEqual([true, ""]);
  });

  describe("on a later look", () => {
    /** A look only its record holds: what it counts shows whether the commits were read again. */
    const MARK = 1_000;
    const marked = ({ commitsLooked: looked }: Awaited<ReturnType<typeof read>>) => ({
      ...looked,
      relevance: { ...looked.relevance, texts: looked.relevance.texts + MARK },
    });

    it("reads only the commits since the last one, and finds what a whole read finds", async () => {
      await commit(3, "fix: remove what legacyMode left behind", { "a.txt": "3" });
      const first = await read(2);
      await commit(4, "refactor: remove legacyMode", { "a.txt": "4" });
      await commit(5, "docs: paint a button", { "a.txt": "5" });
      const [whole, later] = [await read(2), await read(2, {}, {}, first.commitsLooked)];
      expect(later).toEqual(whole);
      expect(subjects(later.facts)).toHaveLength(2);
      const { commitsLooked } = await read(2, {}, {}, marked(first));
      expect(commitsLooked.relevance.texts).toBe(3 + MARK);
    });

    it("reads all of them again once the last one left the history, or the start moved", async () => {
      await commit(1, "chore: start", { "a.txt": "1" });
      await commit(3, "refactor: remove legacyMode", { "a.txt": "3" });
      const kept = marked(await read(2));
      expect((await read(3, {}, {}, kept)).commitsLooked.relevance.texts).toBe(1);
      const gone = { ...kept, head: "0".repeat(40) };
      expect((await read(2, {}, {}, gone)).commitsLooked.relevance.texts).toBe(2);
      await git("commit", "-q", "--amend", "-m", "refactor: reworded");
      expect((await read(2, {}, {}, kept)).commitsLooked.relevance.texts).toBe(2);
    });

    it("is not new when the commits found only change places", async () => {
      await commit(3, "legacyMode out", { "a.txt": "3" });
      await commit(4, `${"legacyMode ".repeat(3)}${"filler ".repeat(30)}`, { "a.txt": "4" });
      const first = await read(2);
      await commit(5, `docs: elsewhere\n\n${"long ".repeat(3_000)}`, { "a.txt": "5" });
      const later = await read(2, {}, {}, first.commitsLooked);
      const order = ({ commitsLooked }: typeof first) =>
        commitsLooked.relevance.first.map(({ key }) => key);
      expect(order(later)).toEqual(order(first).reverse());
      expect(later.digest).toBe(first.digest);
    });
  });

  it("counts every file that holds the string, and names five of them", async () => {
    const files = Array.from({ length: 7 }, (_, index) => [`${index}.txt`, "legacyMode"]);
    await commit(1, "feat: start", Object.fromEntries(files) as Record<string, string>);
    const [fact] = (await read(3)).facts.filter(({ kind }) => kind === "files");
    expect(fact).toMatchObject({ filesNow: 7 });
    expect((fact as { examplesNow: string[] }).examplesNow).toHaveLength(5);
  });

  it("finds work by what it was done when, not only by its title", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    const record = {
      itemId: "w",
      state: "done",
      title: "Tidy",
      doneWhen: "No legacyMode is left.",
    };
    const work = {
      records: new Map([["w", record]]),
      changedAt: { linkedFrom: () => [["w", iso(5)]] },
    } as unknown as NonNullable<KnowledgeRuleEndingSource["work"]>;
    expect((await read(2, { work })).facts).toContainEqual(
      expect.objectContaining({ kind: "work", title: "Tidy" }),
    );
  });

  it("names the work done about it since, the closest four, and neither dropped nor older work", async () => {
    await commit(1, "feat: start", { "a.txt": "a" });
    const closed = [
      ["dropped", "dropped", 9],
      ["elsewhere", "done", 8],
      ["old", "done", 1],
      ["day3", "done", 3],
      ["day4", "done", 4],
      ["day5", "done", 5],
      ["day6", "done", 6],
      ["day7", "done", 7],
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
    const titles = facts.flatMap((fact) => (fact.kind === "work" ? [fact.title] : []));
    expect(titles).toHaveLength(4);
    expect(titles.every((title) => /^End LEGACYMODE day[3-7]$/u.test(title))).toBe(true);
    const { digest } = await read(2, { work });
    expect(digest).not.toBe((await read(2)).digest);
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

  it("fails when Git stops partway through the commits, rather than ranking those it named", async () => {
    await commit(3, "refactor: remove legacyMode", { "a.txt": "a" });
    const { stdout } = await execute("which", ["git"]);
    const bin = resolve(root, "bin");
    await mkdir(bin);
    // Git itself, except that a listing of commits ends as one that met a damaged object does.
    await writeFile(
      resolve(bin, "git"),
      `#!/bin/sh\n"${stdout.trim()}" "$@" || exit $?\n[ "$3" = log ] && exit 128\nexit 0\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
    try {
      await expect(read(2)).rejects.toThrow("(128)");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads signed commits in a repository set to show their signatures", async () => {
    const key = resolve(root, ".git", "signing-key");
    await execute("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "t", "-f", key]);
    for (const [name, value] of [
      ["gpg.format", "ssh"],
      ["user.signingkey", key],
      ["commit.gpgsign", "true"],
      ["log.showSignature", "true"],
    ] as const)
      await git("config", name, value);
    await commit(3, "refactor: remove legacyMode", {
      "a.txt": "a",
      [generatedRulePath(A)]: "Remove legacyMode.",
    });
    // The setting is in force: Git's own answer names the signature before the commit.
    expect((await execute("git", ["-C", root, "log", "--format=%s"])).stdout).toMatch(
      /signature.*\nrefactor: remove legacyMode/iu,
    );
    const first = await read(2);
    expect(subjects(first.facts)).toEqual(["refactor: remove legacyMode"]);
    const known = (await knowledgeRuleStatementTimes(root, ledger([A, B]), [A])).get(A)!;
    expect(new Date(known.earliest).toISOString()).toBe(iso(3));
  });

  it("reads a commit whose message comes from Git in several pieces", async () => {
    await commit(3, `refactor: remove legacyMode\n\n${"long ".repeat(60_000)}`, { "a.txt": "a" });
    expect(subjects((await read(2)).facts)).toEqual(["refactor: remove legacyMode"]);
  });
});
