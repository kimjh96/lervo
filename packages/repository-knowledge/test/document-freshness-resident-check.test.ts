import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  readDocumentFreshnessUncheckedChanges,
  readDocumentFreshnessUncheckedStore,
  recordDocumentFreshnessUncheckedChange,
} from "../src/document-freshness-suspicion-store.js";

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
  const check = async () =>
    recordResidentDocumentFreshnessSuspicions({
      root,
      head: git("rev-parse", "HEAD"),
      now: new Date("2026-12-05T00:00:00.000Z"),
    });
  return { root, git, write, commit, check };
}

const suspectPaths = async (root: string) =>
  (await readDocumentFreshnessSuspicionSets(root)).flatMap((set) =>
    set.documents.map((document) => document.documentPath),
  );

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

  it("keeps a lasting record when the checkpoint is lost after a failure", async () => {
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
    expect(await repo.check()).toEqual({ status: "reset" });
    await repo.write("notes.txt", "unrelated\n");
    repo.commit("an unrelated change");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "resident", failedStep: "checkpoint_lost" },
    ]);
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

  it("keeps the old start when the gap of a rewritten history cannot be recorded", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    const residentPath = resolve(
      repo.root,
      ".lervo/state/knowledge/freshness-suspicions/resident.json",
    );
    const before = await readFile(residentPath, "utf8");
    repo.git("checkout", "-q", "--orphan", "other");
    await repo.write("docs/b.md", "# B\n");
    repo.commit("unrelated history");
    // A directory where the unchecked record goes makes recording it fail.
    await mkdir(resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/unchecked.json"), {
      recursive: true,
    });
    expect(await repo.check()).toEqual({ status: "unchecked", reasonCode: "store_unavailable" });
    expect(await readFile(residentPath, "utf8")).toBe(before);
    await rm(resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/unchecked.json"), {
      recursive: true,
    });
    expect(await repo.check()).toEqual({ status: "reset" });
    expect(
      (await readDocumentFreshnessUncheckedChanges(repo.root)).map((item) => item.reasonCode),
    ).toEqual(["relation_web_stale"]);
    // No later check covers a rewritten history, so its record stays after the next success.
    await repo.write("docs/c.md", "# C\n");
    repo.commit("after the reset");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { reasonCode: "relation_web_stale", failedStep: "history_rewritten" },
    ]);
  });

  it("counts the unchecked records the bound drops, a lasting one included", async () => {
    const repo = await repository({ "docs/a.md": "# A\n" });
    repo.commit("start");
    await repo.check();
    repo.git("checkout", "-q", "--orphan", "other");
    await repo.write("docs/b.md", "# B\n");
    repo.commit("unrelated history");
    expect(await repo.check()).toEqual({ status: "reset" });
    expect(await readDocumentFreshnessUncheckedChanges(repo.root)).toMatchObject([
      { enforcementPoint: "resident", failedStep: "history_rewritten" },
    ]);
    // 257 later records push the lasting record and one more past the bound of 256.
    for (let index = 0; index < 257; index += 1)
      await recordDocumentFreshnessUncheckedChange(repo.root, {
        enforcementPoint: "commit_gate",
        changeDigest: `sha256:${String(index).padStart(64, "0")}`,
        reasonCode: "deadline_exceeded",
        occurredAt: "2026-12-05T01:00:00.000Z",
      });
    const store = await readDocumentFreshnessUncheckedStore(repo.root);
    expect(store).toMatchObject({ droppedCount: 2, lastDroppedAt: "2026-12-05T01:00:00.000Z" });
    expect(store.changes).toHaveLength(256);
    expect(store.changes.some((change) => change.enforcementPoint === "resident")).toBe(false);
    // The drop reaches the queue's health, which the cycle state and status report.
    const observed = await observeDocumentFreshnessFindings({
      repositoryRoot: repo.root,
      now: new Date(),
    });
    expect(observed.suspicionQueue).toMatchObject({
      uncheckedCount: 256,
      droppedUncheckedCount: 2,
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
