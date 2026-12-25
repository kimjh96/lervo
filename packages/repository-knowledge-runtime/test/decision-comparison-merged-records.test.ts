import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { decisionTextHash } from "@lervo/repository-knowledge";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  inStore,
  NEWER,
  newerRecord,
  OLDER,
  olderRecord,
  record,
  setup,
  states,
} from "./decision-comparison-fixture.js";
import { model, NEWER_WORDS, OLDER_WORDS, resetModel } from "./decision-comparison-model.js";
import { testNow } from "./utc-day-clock.js";

vi.mock("../src/instruction-capture-assessment.js", async (original) =>
  (await import("./decision-comparison-model.js")).scriptedAssessment(original),
);

beforeEach(resetModel);

type Setup = Awaited<ReturnType<typeof setup>>;

function repository({ f, root }: Pick<Setup, "f" | "root">) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  /** Asks about bytes no branch holds, as a commit in another worktree does. */
  const ask = async (path: string, content: string) => {
    const file = resolve(f.directory, "asked.md");
    await writeFile(file, content);
    const blob = git("hash-object", "-w", file);
    const requestedAt = new Date(testNow()).toISOString();
    inStore(root, (store) => store.request({ checkout: root, path, blob, requestedAt }));
  };
  return { git, ask, base: git("branch", "--show-current") };
}

const cycles = async ({ turn }: Setup, count: number) => {
  for (let cycle = 0; cycle < count; cycle += 1) {
    await turn("requested");
    await turn();
  }
};

describe("reading a merged record as the default branch holds it (ADR-0930)", () => {
  it.each([
    ["changes its decision", olderRecord.replace(OLDER_WORDS, NEWER_WORDS)],
    ["marks it superseded", olderRecord.replace("`accepted`", "`superseded`")],
    ["deletes it", null],
  ])(
    "compares with the merged older record while the main checkout's branch %s",
    async (_, draft) => {
      const run = await setup({ [OLDER]: olderRecord });
      const { git, ask } = repository(run);
      git("switch", "-q", "-c", "draft");
      if (draft === null) await run.f.remove(OLDER);
      else await run.f.write(OLDER, draft);
      await run.f.commit("docs: draft");
      await ask(NEWER, newerRecord);
      expect(await run.turn("requested")).toMatchObject({ calls: 3, open: 0 });
      expect(states(run.root)).toEqual([[OLDER, "differs"]]);
      const judged = model.shown[model.asked.indexOf("older_decision_judge")]!;
      expect(judged).toContain(OLDER_WORDS);
    },
  );

  it("compares the merged text while someone edits, deletes, or adds a record", async () => {
    const run = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    await run.f.write(NEWER, newerRecord.replace("one minute", "two minutes"));
    await run.f.write("docs/specs/decisions/0003-new.md", record("0003", "New", "Nobody waits."));
    await run.turn();
    await run.f.remove(NEWER);
    await run.turn();
    await run.turn();
    expect(states(run.root)).toEqual([[OLDER, "differs"]]);
    expect(model.shown.join("\n")).not.toContain("two minutes");
    expect(model.shown.join("\n")).not.toContain("0003");
  });

  it("does not take a branch's change to a merged record for a merged decision", async () => {
    const run = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    repository(run).git("switch", "-q", "-c", "longer");
    await run.f.write(NEWER, newerRecord.replace("one minute", "two minutes"));
    await run.f.commit("docs: wait longer");
    await run.turn();
    expect(inStore(run.root, (store) => store.decisionHashes().get(NEWER)?.decisionHash)).toBe(
      decisionTextHash(newerRecord, "0002"),
    );
    expect(model.shown.join("\n")).not.toContain("two minutes");
  });

  it.each(["same", "unrelated"] as const)(
    "asks a pair answered %s again once the older record's merged decision changed",
    async (verdict) => {
      model.judge = verdict;
      const changed = olderRecord.replace(OLDER_WORDS, `${NEWER_WORDS} It is short.`);
      const run = await setup({ [OLDER]: changed, [NEWER]: newerRecord });
      await cycles(run, 3);
      expect(states(run.root)).toEqual([[OLDER, verdict]]);
      await run.f.write(OLDER, olderRecord);
      await run.f.commit("docs: wait longer");
      model.judge = "differs";
      await cycles(run, 3);
      expect(states(run.root)).toEqual([[OLDER, "differs"]]);
    },
  );
});

describe("which branch counts as merged (ADR-0930)", () => {
  it.each([
    ["named otherwise, the only one", ["upstream"], null],
    ["the local branch follows, of two", ["fork", "upstream"], "upstream"],
  ])("holds a commit as not merged until it is on a remote %s", async (_, remotes, followed) => {
    const run = await setup({ [OLDER]: olderRecord });
    const { git, ask, base } = repository(run);
    for (const remote of remotes) {
      git("remote", "add", remote, "https://example.invalid/repository.git");
      git("update-ref", `refs/remotes/${remote}/${base}`, "HEAD");
    }
    if (followed !== null) git("branch", "-q", `--set-upstream-to=${followed}/${base}`);
    await run.f.write(NEWER, newerRecord);
    await run.f.commit("docs: limit the wait");
    await ask(NEWER, newerRecord);
    await run.turn("requested");
    expect(inStore(run.root, (store) => store.requests())).toHaveLength(1);
    git("update-ref", `refs/remotes/${followed ?? remotes[0]}/${base}`, "HEAD");
    await run.turn("requested");
    expect(inStore(run.root, (store) => store.requests())).toEqual([]);
  });
});

describe("which remote's copy counts (ADR-0930)", () => {
  /** Two remotes; only `merged` holds the new record. The local branch follows `followed`. */
  async function remotes(merged: string, followed: string, all: readonly string[]) {
    const run = await setup({ [OLDER]: olderRecord });
    const { git, ask, base } = repository(run);
    for (const remote of all) {
      git("remote", "add", remote, "https://example.invalid/repository.git");
      git("update-ref", `refs/remotes/${remote}/${base}`, "HEAD");
    }
    git("branch", "-q", `--set-upstream-to=${followed}/${base}`);
    await run.f.write(NEWER, newerRecord);
    await run.f.commit("docs: limit the wait");
    git("update-ref", `refs/remotes/${merged}/${base}`, "HEAD");
    await ask(NEWER, newerRecord);
    return { run, git, base };
  }
  const open = async (run: Setup) => {
    const step = await run.turn("requested");
    return { step, requests: inStore(run.root, (store) => store.requests()).length };
  };

  it("reads origin's copy, not the one the local branch follows", async () => {
    const all = ["origin", "fork"];
    expect((await open((await remotes("fork", "fork", all)).run)).requests).toBe(1);
    expect((await open((await remotes("origin", "fork", all)).run)).requests).toBe(0);
  });

  it("reads the copy that is left once the one the local branch follows is gone", async () => {
    const { run, git, base } = await remotes("fork", "upstream", ["fork", "upstream"]);
    git("update-ref", "-d", `refs/remotes/upstream/${base}`);
    expect(await open(run)).toMatchObject({ step: { status: "completed" }, requests: 0 });
  });
});

describe("two drafts that merge one after the other (ADR-0930)", () => {
  const OTHER = "docs/specs/decisions/0003-other.md";
  const other = record("0003", "Other", NEWER_WORDS);
  const otherPairs = (root: string) =>
    inStore(root, (store) =>
      store.pairs(decisionTextHash(other, "0003")).map(({ older, state }) => [older, state]),
    );

  async function drafts() {
    const run = await setup({ [OLDER]: olderRecord });
    const repo = repository(run);
    await repo.ask(OTHER, other);
    await run.turn("requested");
    expect(otherPairs(run.root)).toEqual([[OLDER, "differs"]]);
    return { run, repo };
  }

  it("compares the later one with the older record that merged meanwhile", async () => {
    const { run } = await drafts();
    await run.f.write(NEWER, record("0002", "Limit", OLDER_WORDS));
    await run.f.commit("docs: limit");
    await run.f.write(OTHER, other);
    await run.f.commit("docs: other");
    await cycles(run, 8);
    expect(otherPairs(run.root)).toEqual([
      [OLDER, "differs"],
      [NEWER, "differs"],
    ]);
  });

  it("picks again when the commit its older records were picked from is gone", async () => {
    const { run, repo } = await drafts();
    const hash = decisionTextHash(other, "0003");
    inStore(run.root, (store) =>
      store.save({ ...store.comparison(hash)!, pickedBase: "0".repeat(40) }),
    );
    await run.f.write(NEWER, record("0002", "Limit", OLDER_WORDS));
    await run.f.write(OTHER, other);
    await run.f.commit("docs: both");
    expect(repo.git("status", "--porcelain")).toBe("");
    await cycles(run, 8);
    expect(otherPairs(run.root)).toContainEqual([NEWER, "differs"]);
  });
});
