import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { withSqliteFileLock } from "@lervo/sqlite-connection";
import { afterEach, describe, expect, it } from "vitest";

import { observeDocumentFreshnessFindings } from "../src/document-freshness-observation.js";
import { recordResidentDocumentFreshnessSuspicions } from "../src/document-freshness-resident-check.js";
import type { DocumentFreshnessSuspicion } from "../src/document-freshness-suspicion.js";
import {
  suspicionTriggerPaths,
  updatedAfterSuspicion,
} from "../src/document-freshness-resident-order.js";
import {
  readDocumentFreshnessSuspicionSets,
  recordDocumentFreshnessSuspicionSet,
} from "../src/document-freshness-suspicion-store.js";
import {
  readDocumentFreshnessUncheckedChanges,
  readDocumentFreshnessUncheckedStore,
  recordDocumentFreshnessUncheckedChange,
  clearDocumentFreshnessUncheckedChanges,
} from "../src/document-freshness-unchecked-store.js";
import { sha256 } from "../src/integrity.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function repository(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "lervo-resident-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_residentcheck" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  for (const [path, content] of Object.entries(files)) await write(path, content);
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const check = async (
    head = git("rev-parse", "HEAD"),
    assembledCommit: string | null = null,
    now = new Date("2026-12-05T00:00:00.000Z"),
  ) => recordResidentDocumentFreshnessSuspicions({ root, head, now, assembledCommit });
  /** Moves the detached HEAD to a commit on `parent` with `overlay` set over it, as the view does. */
  const assemble = async (parent: string, overlay: Record<string, string>) => {
    git("checkout", "-q", "--detach", parent);
    for (const [path, content] of Object.entries(overlay)) await write(path, content);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "assembled base");
    const head = git("rev-parse", "HEAD");
    return { head, check: (now?: Date) => check(head, head, now) };
  };
  return { root, git, write, commit, check, assemble };
}

const suspectPaths = async (root: string) =>
  (await readDocumentFreshnessSuspicionSets(root)).flatMap((set) =>
    set.documents.map((document) => document.documentPath),
  );

/**
 * Without the log of HEAD no check can cover a range whose start is unknown, so what a store does
 * not say stays unknown (ADR-0932).
 */
const forgetFirstHead = (root: string) => rm(resolve(root, ".git/logs/HEAD"));

describe("ADR-0716 resident check", () => {
  it("drops no changed path, however many a range changes", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nSee `src/runtime.ts`.\n",
    });
    repo.commit("start");
    expect(await repo.check()).toEqual({ status: "initialized" });
    for (let index = 0; index < 4100; index++)
      await repo.write(`generated/file-${String(index).padStart(4, "0")}.txt`, `${index}\n`);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change many paths");
    const checked = await repo.check();
    expect(checked).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
  });

  it("never reads an old header as new, however many documents a range changes", async () => {
    const notes = Object.fromEntries(
      Array.from({ length: 260 }, (_, index) => [
        `docs/notes/note-${index}.md`,
        `# Note ${index}\n`,
      ]),
    );
    const repo = await repository({
      ...notes,
      "docs/specs/target.md": "# Target\n\nThe target.\n",
      "docs/specs/zz-amend.md":
        "# Amendment\n\nAmends: [the target](target.md)\n\n## Body\n\nFirst text.\n",
      "docs/specs/reader.md": "# Reader\n\nSee [the target](target.md).\n",
    });
    repo.commit("start");
    await repo.check();
    for (const path of Object.keys(notes)) await repo.write(path, "# Note\n\nEdited.\n");
    await repo.write(
      "docs/specs/zz-amend.md",
      "# Amendment\n\nAmends: [the target](target.md)\n\n## Body\n\nSecond text.\n",
    );
    repo.commit("edit many documents");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual([]);
  });

  it("keeps one unchecked record per start and clears it once a retry checks the range", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nSee `src/runtime.ts`.\n",
    });
    repo.commit("start");
    await repo.check();
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    const policyPath = resolve(repo.root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await rm(policyPath);
    const failed = { status: "unchecked", reasonCode: "relation_web_stale", failedStep: "policy" };
    expect(await repo.check()).toEqual(failed);
    expect(await repo.check()).toEqual(failed);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "resident", reasonCode: "relation_web_stale", failedStep: "policy" },
    ]);
    await writeFile(policyPath, policy);
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toEqual([]);
  });

  it("reports a checked range as checked when clearing its record fails, and clears it next time", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    await repo.write("notes.txt", "one\n");
    repo.commit("an unrelated change");
    const policyPath = resolve(repo.root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await rm(policyPath);
    expect(await repo.check()).toMatchObject({ status: "unchecked", failedStep: "policy" });
    await writeFile(policyPath, policy);
    // Another writer holds the store lock past the clear's wait, so only the clear fails.
    let release!: () => void;
    const held = withSqliteFileLock(
      resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/store.lock"),
      () => new Promise<void>((done) => (release = done)),
    );
    await new Promise((done) => setTimeout(done, 50));
    expect(await repo.check()).toEqual({ status: "checked", suspicionSetIds: [] });
    release();
    await held;
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toHaveLength(1);
    await repo.write("notes.txt", "two\n");
    repo.commit("another unrelated change");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toEqual([]);
  });

  it("starts from the failed range when the checkpoint is lost after a failure", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nSee `src/runtime.ts`.\n",
    });
    repo.commit("start");
    await repo.check();
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    const policyPath = resolve(repo.root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await rm(policyPath);
    expect(await repo.check()).toMatchObject({ status: "unchecked", failedStep: "policy" });
    await writeFile(policyPath, policy);
    await rm(resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/resident.json"));
    // The failed check's record still names where it started, so no gap is left.
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toEqual([]);
  });

  it("keeps a lasting record when the checkpoint is lost and nothing names a start", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nSee `src/runtime.ts`.\n",
    });
    repo.commit("start");
    await repo.check();
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    await rm(resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/resident.json"));
    expect(await repo.check()).toEqual({ status: "reset" });
    await repo.write("notes.txt", "unrelated\n");
    repo.commit("an unrelated change");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "resident", failedStep: "checkpoint_lost" },
    ]);
  });

  const living = {
    "src/runtime.ts": "export const alive = true;\n",
    "src/other.ts": "export const other = 1;\n",
    "docs/specs/runtime.md": "# Runtime\n\nSee `src/runtime.ts`.\n",
    "docs/specs/other.md": "# Other\n\nSee `src/other.ts`.\n",
  };

  it("checks what main changed between two assembled commits, and nothing the overlay repeats", async () => {
    const repo = await repository(living);
    const overlay = { "src/other.ts": "export const other = 2;\n" };
    const first = await repo.assemble(repo.commit("start"), overlay);
    expect(await first.check()).toEqual({ status: "initialized" });
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const second = await repo.assemble(repo.commit("change the runtime"), overlay);
    expect(await second.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toEqual([]);
    expect(await second.check()).toEqual({ status: "unchanged" });
  });

  /** Records that a turn end checked `commit`, as the turn-end check does. */
  const turnEndChecked = (root: string, checked: string) =>
    recordDocumentFreshnessSuspicionSet(root, new Date("2026-12-05T00:00:00.000Z"), {
      schemaVersion: 1,
      suspicionSetId: `kfsus_${"a".repeat(24)}`,
      enforcementPoint: "turn_end",
      changeDigest: `sha256:${"a".repeat(64)}`,
      baseRevision: null,
      headRevision: checked,
      workId: null,
      occurredAt: "2026-12-05T00:00:00.000Z",
      documents: [],
      truncatedCount: 0,
      checkedCommits: [checked],
    });

  it("skips the commits a turn end checked between two assembled commits", async () => {
    const repo = await repository(living);
    const overlay = { "src/late.ts": "export const late = 1;\n" };
    const first = await repo.assemble(repo.commit("start"), overlay);
    await first.check();
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const checked = repo.commit("change the runtime in a turn");
    await repo.write("src/other.ts", "export const other = 3;\n");
    const second = await repo.assemble(repo.commit("change the other outside a turn"), overlay);
    await turnEndChecked(repo.root, checked);
    expect(await second.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/other.md"]);
  });

  it("names what only the earlier assembled commit held, beside a commit a turn end checked", async () => {
    const repo = await repository(living);
    const first = await repo.assemble(repo.commit("start"), {
      "src/other.ts": "export const other = 2;\n",
    });
    await first.check();
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const checked = repo.commit("change the runtime in a turn");
    await turnEndChecked(repo.root, checked);
    const second = await repo.assemble(checked, {});
    expect(await second.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/other.md"]);
  });

  it("names no path both assembled commits hold alike, beside a commit a turn end checked", async () => {
    const repo = await repository(living);
    const overlay = { "src/other.ts": "export const other = 2;\n" };
    const first = await repo.assemble(repo.commit("start"), overlay);
    await first.check();
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const checked = repo.commit("change the runtime in a turn");
    await turnEndChecked(repo.root, checked);
    const second = await repo.assemble(checked, overlay);
    expect(await second.check()).toEqual({ status: "checked", suspicionSetIds: [] });
  });

  const together = {
    "src/runtime.ts": "export const alive = false;\n",
    "docs/specs/runtime.md": "# Runtime\n\nNot alive. See `src/runtime.ts`.\n",
  };

  for (const place of ["checkout", "view"] as const)
    for (const seen of ["a turn end checked", "no turn end checked"] as const)
      for (const back of Object.keys(together) as (keyof typeof together)[])
        it(`queues the document when ${back} alone goes back after a commit ${seen}, in a ${place}`, async () => {
          const repo = await repository(living);
          const checkHead = async (commit: string) => {
            if (place === "checkout") return repo.check();
            const result = await (await repo.assemble(commit, {})).check();
            repo.git("checkout", "-q", "main");
            return result;
          };
          expect(await checkHead(repo.commit("start"))).toEqual({ status: "initialized" });
          for (const [path, content] of Object.entries(together)) await repo.write(path, content);
          const both = repo.commit("change the runtime and its document");
          if (seen === "a turn end checked") await turnEndChecked(repo.root, both);
          await repo.write(back, living[back]);
          const head = repo.commit("put one of them back outside a turn");
          expect(await checkHead(head)).toMatchObject({ status: "checked" });
          expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
        });

  it("queues no document when it and what it names went back together", async () => {
    const repo = await repository(living);
    repo.commit("start");
    await repo.check();
    for (const [path, content] of Object.entries(together)) await repo.write(path, content);
    await turnEndChecked(repo.root, repo.commit("change the runtime and its document"));
    for (const path of Object.keys(together) as (keyof typeof together)[])
      await repo.write(path, living[path]);
    repo.commit("put both back");
    expect(await repo.check()).toEqual({ status: "checked", suspicionSetIds: [] });
  });

  it("queues no document that kept its text while what it names changed and went back", async () => {
    const repo = await repository(living);
    repo.commit("start");
    await repo.check();
    await repo.write("src/runtime.ts", together["src/runtime.ts"]);
    repo.commit("change the runtime");
    await repo.write("src/runtime.ts", living["src/runtime.ts"]);
    repo.commit("put the runtime back");
    expect(await repo.check()).toEqual({ status: "checked", suspicionSetIds: [] });
  });

  it("takes no path the assembled commit sets again for one that went back", async () => {
    const repo = await repository(living);
    const overlay = { "src/other.ts": "export const other = 2;\n" };
    const first = await repo.assemble(repo.commit("start"), overlay);
    await first.check();
    repo.git("checkout", "-q", "main");
    await repo.write("docs/specs/other.md", "# Other\n\nReworded. See `src/other.ts`.\n");
    const second = await repo.assemble(repo.commit("docs: reword the other"), overlay);
    expect(await second.check()).toEqual({ status: "checked", suspicionSetIds: [] });
  });

  it("never takes the assembled commit's text for an edit that saw the change", async () => {
    const repo = await repository(living);
    const first = await repo.assemble(repo.commit("start"), {});
    await first.check();
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const second = await repo.assemble(repo.commit("change the runtime"), {
      "docs/specs/runtime.md": "# Runtime\n\nA stored wording. See `src/runtime.ts`.\n",
    });
    expect(await second.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
  });

  it("settles a document main updated after the change, under an overlay of the same document", async () => {
    const repo = await repository(living);
    const first = await repo.assemble(repo.commit("start"), {});
    await first.check();
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    await repo.write("docs/specs/runtime.md", "# Runtime\n\nNot alive. See `src/runtime.ts`.\n");
    const second = await repo.assemble(repo.commit("docs: update the runtime"), {
      "docs/specs/runtime.md": "# Runtime\n\nNot alive now. See `src/runtime.ts`.\n",
    });
    expect(await second.check()).toEqual({ status: "checked", suspicionSetIds: [] });
  });

  it("checks the ranges earlier resets skipped, from the oldest start Git holds", async () => {
    const repo = await repository(living);
    const oldest = await repo.assemble(repo.commit("start"), {});
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    const later = await repo.assemble(repo.commit("change the runtime"), {});
    await later.check();
    const skipped = (baseRevision: string, occurredAt: string) =>
      recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "resident",
        changeDigest: sha256(baseRevision),
        reasonCode: "relation_web_stale",
        occurredAt,
        baseRevision,
        failedStep: "history_rewritten",
      });
    const gone = "f".repeat(40);
    await skipped(later.head, "2026-12-04T02:00:00.000Z");
    await skipped(gone, "2026-12-04T00:00:00.000Z");
    await skipped(oldest.head, "2026-12-04T01:00:00.000Z");
    // A check that fails keeps the oldest start the oldest.
    const policyPath = resolve(repo.root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await rm(policyPath);
    expect(await later.check()).toMatchObject({ status: "unchecked", failedStep: "policy" });
    expect(await later.check()).toMatchObject({ status: "unchecked", failedStep: "policy" });
    await writeFile(policyPath, policy);
    // HEAD did not move, yet the skipped ranges are checked.
    expect(await later.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
    // Only the start Git no longer holds stays reported.
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { baseRevision: gone, failedStep: "history_rewritten" },
    ]);
    expect(await later.check()).toEqual({ status: "unchanged" });
  });

  it("never queues a document the same range updated", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nThe runtime stays alive. See `src/runtime.ts`.\n",
    });
    repo.commit("start");
    expect(await repo.check()).toEqual({ status: "initialized" });
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    await repo.write(
      "docs/specs/runtime.md",
      "# Runtime\n\nThe runtime is not alive. See `src/runtime.ts`.\n",
    );
    repo.commit("docs: update the runtime in the same work");
    expect(await repo.check()).toEqual({ status: "checked", suspicionSetIds: [] });
    const observed = await observeDocumentFreshnessFindings({
      repositoryRoot: repo.root,
      now: new Date(),
    });
    expect(observed.findings).toEqual([]);
  });

  it("queues a document the range edited before the change that made it suspect", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nThe runtime stays alive. See `src/runtime.ts`.\n",
    });
    repo.commit("start");
    expect(await repo.check()).toEqual({ status: "initialized" });
    await repo.write(
      "docs/specs/runtime.md",
      "# Runtime\n\nThe runtime stays alive, as it always has. See `src/runtime.ts`.\n",
    );
    repo.commit("docs: reword an unrelated sentence");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
  });

  it("queues a document edited on a line of history that never saw the change", async () => {
    const repo = await repository({
      "src/runtime.ts": "export const alive = true;\n",
      "docs/specs/runtime.md": "# Runtime\n\nThe runtime stays alive. See `src/runtime.ts`.\n",
    });
    repo.commit("start");
    expect(await repo.check()).toEqual({ status: "initialized" });
    repo.git("checkout", "-q", "-b", "docs");
    await repo.write(
      "docs/specs/runtime.md",
      "# Runtime\n\nThe runtime stays alive, as it always has. See `src/runtime.ts`.\n",
    );
    repo.commit("docs: reword an unrelated sentence");
    repo.git("checkout", "-q", "main");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("change the runtime");
    repo.git("merge", "-q", "--no-ff", "--no-edit", "docs");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
  });

  const residentPath = ".lervo/state/knowledge/freshness-suspicions/resident.json";
  /** Leaves a checked revision Git does not hold, as pruning after a rewrite does. */
  const forgetStart = (root: string) =>
    writeFile(
      resolve(root, residentPath),
      JSON.stringify({ schemaVersion: 1, checkedRevision: "e".repeat(40) }),
    );

  it("compares the trees of a rewritten history", async () => {
    const repo = await repository(living);
    repo.commit("start");
    await repo.check();
    repo.git("checkout", "-q", "--orphan", "other");
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.commit("unrelated history");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await suspectPaths(repo.root)).toEqual(["docs/specs/runtime.md"]);
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toEqual([]);
  });

  it("keeps the old start when the gap of a start Git lost cannot be recorded", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    await forgetStart(repo.root);
    await forgetFirstHead(repo.root);
    const before = await readFile(resolve(repo.root, residentPath), "utf8");
    // A directory where the unchecked record goes makes recording it fail.
    const unchecked = resolve(
      repo.root,
      ".lervo/state/knowledge/freshness-suspicions/unchecked.json",
    );
    await mkdir(unchecked, { recursive: true });
    expect(await repo.check()).toEqual({ status: "unchecked", reasonCode: "store_unavailable" });
    expect(await readFile(resolve(repo.root, residentPath), "utf8")).toBe(before);
    await rm(unchecked, { recursive: true });
    expect(await repo.check()).toEqual({ status: "reset" });
    // No later check can compare with a commit that is gone, so its record stays.
    await repo.write("docs/c.md", "# C\n");
    repo.commit("after the reset");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { reasonCode: "relation_web_stale", failedStep: "history_rewritten" },
    ]);
  });

  it.each(["history_rewritten", "checkpoint_lost"])(
    "reports a range nobody will check as the resident's after later checks succeed (%s)",
    async (failedStep) => {
      const repo = await repository(living);
      repo.commit("start");
      await repo.check();
      if (failedStep === "history_rewritten") await forgetStart(repo.root);
      else {
        // A set the resident recorded remains, so the missing checkpoint was lost.
        await repo.write("src/runtime.ts", "export const alive = false;\n");
        repo.commit("change the runtime");
        expect(await repo.check()).toMatchObject({ status: "checked" });
        await rm(resolve(repo.root, residentPath));
      }
      expect(await repo.check()).toEqual({ status: "reset" });
      await repo.write("docs/c.md", "# C\n");
      repo.commit("after the reset");
      const observed = await observeDocumentFreshnessFindings({
        repositoryRoot: repo.root,
        now: new Date(),
      });
      expect(observed.suspicionQueue).toMatchObject({
        resident: { status: "checked" },
        uncheckedCount: 1,
        residentUncheckedCount: 1,
      });
      expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
        { failedStep },
      ]);
    },
  );

  it("drops a gate's oldest misses at the bound before a range nobody will check", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    await forgetStart(repo.root);
    expect(await repo.check()).toEqual({ status: "reset" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "resident", failedStep: "history_rewritten" },
    ]);
    // 257 later misses pass the bound of 256 by two; the resident still checks those changes.
    for (let index = 0; index < 257; index += 1)
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "commit_gate",
        changeDigest: `sha256:${String(index).padStart(64, "0")}`,
        reasonCode: "deadline_exceeded",
        occurredAt: "2026-12-05T01:00:00.000Z",
      });
    const store = await readDocumentFreshnessUncheckedStore(repo.root);
    expect(store).toMatchObject({
      droppedCount: 2,
      droppedResidentCount: 0,
      lastDroppedAt: "2026-12-05T01:00:00.000Z",
    });
    expect(store.changes).toHaveLength(256);
    expect(store.changes[0]).toMatchObject({ failedStep: "history_rewritten" });
    expect(store.changes[1]?.changeDigest).toBe(`sha256:${"2".padStart(64, "0")}`);
    // The drop reaches the queue's health, which the cycle state and status report.
    const observed = await observeDocumentFreshnessFindings({
      repositoryRoot: repo.root,
      now: new Date(),
    });
    expect(observed.suspicionQueue).toMatchObject({
      uncheckedCount: 256,
      residentUncheckedCount: 1,
      droppedUncheckedCount: 2,
      droppedResidentUncheckedCount: 0,
    });
    // With only resident ranges left, the oldest of them goes.
    for (let index = 0; index < 256; index += 1)
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "resident",
        changeDigest: `sha256:${String(index).padStart(64, "0")}`,
        reasonCode: "relation_web_stale",
        occurredAt: "2026-12-05T02:00:00.000Z",
        baseRevision: String(index).padStart(40, "0"),
      });
    const ranges = await readDocumentFreshnessUncheckedStore(repo.root);
    expect(ranges).toMatchObject({ droppedCount: 258, droppedResidentCount: 1 });
    expect(ranges.changes).toHaveLength(256);
    expect(ranges.changes.some((change) => change.failedStep === "history_rewritten")).toBe(false);
  });

  it("keeps counting a dropped range of the resident after every kept one was covered", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    for (let index = 0; index < 257; index += 1)
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "resident",
        changeDigest: `sha256:${String(index).padStart(64, "0")}`,
        reasonCode: "relation_web_stale",
        occurredAt: "2026-12-05T02:00:00.000Z",
        baseRevision: String(index).padStart(40, "0"),
      });
    await clearDocumentFreshnessUncheckedChanges(repo.root, () => true);
    const observed = await observeDocumentFreshnessFindings({
      repositoryRoot: repo.root,
      now: new Date(),
    });
    expect(observed.suspicionQueue).toMatchObject({
      uncheckedCount: 0,
      droppedUncheckedCount: 1,
      droppedResidentUncheckedCount: 1,
    });
  });

  it("does not know whose misses an older store dropped, and keeps that unknown", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    const path = resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/unchecked.json");
    await mkdir(dirname(path), { recursive: true });
    const older = { schemaVersion: 1, changes: [], coveredCount: 0, lastDroppedAt: null };
    await writeFile(path, JSON.stringify({ ...older, droppedCount: 0 }));
    expect(await readDocumentFreshnessUncheckedStore(repo.root)).toMatchObject({
      droppedResidentCount: 0,
    });
    await writeFile(path, JSON.stringify({ ...older, droppedCount: 22 }));
    await clearDocumentFreshnessUncheckedChanges(repo.root, () => true);
    expect(await readDocumentFreshnessUncheckedStore(repo.root)).toMatchObject({
      droppedCount: 22,
      droppedResidentCount: null,
    });
  });

  const UNCHECKED = ".lervo/state/knowledge/freshness-suspicions/unchecked.json";
  const SETS = ".lervo/state/knowledge/freshness-suspicions/sets.json";
  const missed = {
    enforcementPoint: "commit_gate",
    changeDigest: sha256("change"),
    reasonCode: "deadline_exceeded",
    occurredAt: "2026-12-05T01:00:00.000Z",
  } as const;
  const queueOf = async (root: string) =>
    (await observeDocumentFreshnessFindings({ repositoryRoot: root, now: new Date() }))
      .suspicionQueue;

  /** A repository whose resident checked HEAD, so observing it writes no miss of its own. */
  const checkedRepository = async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    await forgetFirstHead(repo.root);
    return repo;
  };

  it("reads no miss only from a store that does not exist yet", async () => {
    const repo = await checkedRepository();
    expect(await queueOf(repo.root)).toMatchObject({
      uncheckedCount: 0,
      residentUncheckedCount: 0,
      droppedUncheckedCount: 0,
      droppedResidentUncheckedCount: 0,
    });
  });

  it.each([
    ["cut short", (path: string) => writeFile(path, '{"changes":[')],
    ["holding no list", (path: string) => writeFile(path, '{"changes":{}}')],
    ["holding null", (path: string) => writeFile(path, "null")],
    ["past the size bound", (path: string) => writeFile(path, " ".repeat(8 * 1024 * 1024 + 1))],
    ["a link", (path: string) => symlink("elsewhere.json", path)],
    ["a folder", (path: string) => mkdir(path)],
  ])("does not know the misses of a store that is %s", async (_, damage) => {
    const repo = await checkedRepository();
    const path = resolve(repo.root, UNCHECKED);
    await mkdir(dirname(path), { recursive: true });
    await damage(path);
    expect(await readDocumentFreshnessUncheckedStore(repo.root)).toMatchObject({
      unreadable: "content_invalid",
      coveredCount: null,
    });
    expect(await queueOf(repo.root)).toMatchObject({
      uncheckedCount: null,
      lastUncheckedAt: null,
      residentUncheckedCount: null,
      droppedUncheckedCount: null,
      droppedResidentUncheckedCount: null,
    });
  });

  it("keeps the counts unknown after a miss replaced a damaged store", async () => {
    const repo = await checkedRepository();
    const path = resolve(repo.root, UNCHECKED);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{"changes":[');
    await recordDocumentFreshnessUncheckedChange(repo.root, missed);
    await clearDocumentFreshnessUncheckedChanges(repo.root, () => true);
    expect(await readDocumentFreshnessUncheckedStore(repo.root)).toEqual({
      changes: [],
      unreadable: null,
      droppedCount: null,
      droppedResidentCount: null,
      lastDroppedAt: null,
      coveredCount: null,
    });
  });

  // Root reads a file whatever its mode, so this needs an ordinary user.
  it.skipIf(process.getuid?.() === 0)(
    "keeps a store it could not read now, and fails the update",
    async () => {
      const repo = await checkedRepository();
      await recordDocumentFreshnessUncheckedChange(repo.root, missed);
      const path = resolve(repo.root, UNCHECKED);
      await chmod(path, 0o000);
      expect(await queueOf(repo.root)).toMatchObject({ uncheckedCount: null });
      await expect(
        recordDocumentFreshnessUncheckedChange(repo.root, {
          ...missed,
          changeDigest: sha256("another"),
        }),
      ).rejects.toMatchObject({ code: "freshness_unchecked_unreadable" });
      await chmod(path, 0o600);
      expect(await readDocumentFreshnessUncheckedStore(repo.root)).toMatchObject({
        changes: [missed],
        droppedCount: 0,
      });
    },
  );

  it("counts a record it cannot read as dropped, by a check it cannot name", async () => {
    const repo = await checkedRepository();
    const path = resolve(repo.root, UNCHECKED);
    await mkdir(dirname(path), { recursive: true });
    const counts = { droppedCount: 2, droppedResidentCount: 0, coveredCount: "many" };
    await writeFile(path, JSON.stringify({ changes: [missed, { later: true }], ...counts }));
    expect(await readDocumentFreshnessUncheckedStore(repo.root)).toMatchObject({
      changes: [missed],
      unreadable: null,
      droppedCount: 3,
      droppedResidentCount: null,
      coveredCount: null,
    });
  });

  it("reports the sets a damaged store lost as unknown", async () => {
    const repo = await checkedRepository();
    const path = resolve(repo.root, SETS);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "null");
    expect(await queueOf(repo.root)).toMatchObject({ droppedSetCount: null });
  });

  it.each([UNCHECKED, SETS])("does not start afresh beside an unreadable %s", async (file) => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await forgetFirstHead(repo.root);
    const path = resolve(repo.root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{"changes":[');
    expect(await repo.check()).toEqual({ status: "reset" });
    expect(await queueOf(repo.root)).toMatchObject({
      residentUncheckedCount: 1,
      droppedResidentUncheckedCount: file === UNCHECKED ? null : 0,
    });
  });

  type OrderReason = DocumentFreshnessSuspicion["reasons"][number];
  /** Commit 1 edits the document (and `alongside`), commit 2 removes a command. */
  async function editThenRemoveCommand(
    documentPath: string,
    reasons: OrderReason[],
    alongside: Record<string, string> = {},
  ) {
    const repo = await repository({
      "src/commands.ts": "export const commands = ['old'];\n",
      "src/x.ts": "export const x = 1;\n",
      [documentPath]: "# Doc\n\nRun `lervo old`. See `src/x.ts`.\n",
    });
    const base = repo.commit("start");
    const suspicion: DocumentFreshnessSuspicion = { documentPath, summary: false, reasons };
    const updated = () =>
      updatedAfterSuspicion({
        git: async (args) => repo.git(...args),
        base,
        head: repo.git("rev-parse", "HEAD"),
        suspicion,
        packages: new Map([["@lervo/x", "packages/x"]]),
        assembledCommit: null,
      });
    await repo.write(documentPath, "# Doc\n\nRun `lervo old` today. See `src/x.ts`.\n");
    for (const [path, content] of Object.entries(alongside)) await repo.write(path, content);
    repo.commit("docs: reword the document");
    await repo.write("src/commands.ts", "export const commands = [];\n");
    repo.commit("remove the old command");
    return { repo, updated };
  }

  it("orders a suspicion that names no path against every other change", async () => {
    const { repo, updated } = await editThenRemoveCommand("docs/guide.md", [
      { reason: "command_removed", target: "command:old", line: 3, via: null },
    ]);
    expect(await updated()).toBe(false);
    await repo.write("docs/guide.md", "# Doc\n\nThe old command is gone.\n");
    repo.commit("docs: drop the old command");
    expect(await updated()).toBe(true);
  });

  it("orders a summary whose linked document lost a command against every other change", async () => {
    const { updated } = await editThenRemoveCommand("docs/summary.md", [
      {
        reason: "linked_document_suspect",
        target: "path:docs/guide.md",
        line: 3,
        via: "command:old",
      },
    ]);
    expect(await updated()).toBe(false);
  });

  it("orders against every change when one reason of several names no path", async () => {
    const { updated } = await editThenRemoveCommand(
      "docs/guide.md",
      [
        { reason: "command_removed", target: "command:old", line: 3, via: null },
        { reason: "path_changed", target: "path:src/x.ts", line: 3, via: null },
      ],
      { "src/x.ts": "export const x = 2;\n" },
    );
    expect(await updated()).toBe(false);
  });

  it("names the paths behind each reason, and none when a reason names no path", () => {
    const packages = new Map([["@lervo/x", "packages/x"]]);
    const triggers = (reasons: OrderReason[]) =>
      suspicionTriggerPaths({ documentPath: "docs/a.md", summary: false, reasons }, packages);
    expect(
      triggers([
        { reason: "path_changed", target: "path:src/", line: 2, via: "src/x.ts" },
        { reason: "package_removed", target: "package:@lervo/gone", line: 3, via: "packages/gone" },
        {
          reason: "linked_document_suspect",
          target: "path:docs/b.md",
          line: 4,
          via: "package:@lervo/x",
        },
        { reason: "amended", target: "path:docs/a.md", line: 0, via: "docs/c.md" },
      ]),
    ).toEqual(["docs/b.md", "docs/c.md", "packages/gone", "packages/x", "src/", "src/x.ts"]);
    // A linked document's removed command, or a package HEAD no longer knows, names no path.
    expect(
      triggers([
        { reason: "linked_document_suspect", target: "path:docs/b.md", line: 4, via: "command:y" },
      ]),
    ).toBeNull();
    expect(
      triggers([
        {
          reason: "linked_document_suspect",
          target: "path:docs/b.md",
          line: 4,
          via: "package:@lervo/gone",
        },
      ]),
    ).toBeNull();
  });
});
