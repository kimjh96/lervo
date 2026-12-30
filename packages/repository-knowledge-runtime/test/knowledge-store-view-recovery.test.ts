// A write that stopped part-way in the knowledge store view, and what the view keeps after it.
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  applyDurableKnowledgeOperations,
  observeDocumentFreshnessFindings,
  sha256,
} from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import { describe, expect, it } from "vitest";

import { inspectDocumentFreshnessStatus } from "../src/freshness-status-report.js";
import { syncedKnowledgeStoreView } from "../src/knowledge-store-view-convergence.js";
import { knowledgeStoreViewBaseOf } from "../src/knowledge-store-view-location.js";
import { isolateKnowledgeStoreState } from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import { exists, moved, now, proposals, RECORD, record } from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

const JOURNAL = ".lervo/state/knowledge/materialization-transaction/journal.json";
const BUDGETS = ".lervo/state/knowledge/kept-between-cycles.json";
const HALF_WRITTEN = record("half written");
const FINISHED = "# Guide\n\nNew first line.\n\nOld second line.\n";

/** The view a cycle works in, brought up as the resident does. */
async function view(root: string): Promise<string> {
  const storage = await openProjectStorage(root);
  try {
    return (await syncedKnowledgeStoreView(storage, now))!.location.viewRoot;
  } finally {
    await storage.close();
  }
}

/** What the resident's check says of the view, and the documents it asks about. */
async function check(root: string, viewRoot: string) {
  const { suspicionQueue, findings } = await observeDocumentFreshnessFindings({
    repositoryRoot: viewRoot,
    now: now(),
    assembledCommit: await knowledgeStoreViewBaseOf(viewRoot),
    agentCheckout: root,
  });
  return {
    status: suspicionQueue?.resident.status,
    documents: findings.map(({ documentPath }) => documentPath),
  };
}

/** A repository whose document names a source file, checked once in its view. */
async function checkedOnce(
  ignore: "committed" | "missing" = "committed",
): Promise<{ root: string; viewRoot: string }> {
  const root = await moved({ scannable: true });
  if (ignore === "missing") git(root, "rm", "--quiet", ".lervo/.gitignore");
  await write(root, "src/runtime.ts", "export const alive = true;\n");
  await write(root, "docs/runtime.md", "# Runtime\n\nThe runtime is `src/runtime.ts`.\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "feat: start");
  git(root, "push", "--quiet", "origin", "main");
  const viewRoot = await view(root);
  expect(await check(root, viewRoot)).toEqual({ status: "initialized", documents: [] });
  await writeFile(join(viewRoot, BUDGETS), "{}");
  return { root, viewRoot };
}

const recoveries = async (root: string) =>
  (await inspectDocumentFreshnessStatus(root, now())).viewRecoveries;

/** A person's commit that nothing checked. */
async function personCommits(root: string): Promise<void> {
  await write(root, "src/runtime.ts", "export const alive = false;\n");
  git(root, "commit", "--quiet", "-am", "feat: change the runtime");
}

/** Stops a write in the view after its first file is in place, as a killed process does. */
async function stopAWrite(viewRoot: string): Promise<void> {
  await expect(
    applyDurableKnowledgeOperations({
      repositoryRoot: viewRoot,
      projectId: "prj_store_fixture",
      planId: `kstruct_${"0".repeat(24)}`,
      operations: [
        {
          path: RECORD,
          ownership: "user",
          action: "update",
          mediaType: "application/yaml",
          expectedCurrentHash: sha256(record("1")),
          content: HALF_WRITTEN,
          desiredHash: sha256(HALF_WRITTEN),
        },
      ],
      receipt: {},
      recordApplied: () => undefined,
      failureInjector: (phase) => (phase === "published:0" ? "interrupt" : undefined),
    }),
  ).rejects.toThrow();
  expect(await readFile(join(viewRoot, RECORD), "utf8")).toBe(HALF_WRITTEN);
}

describe("a write that stopped part-way in the knowledge store view", () => {
  it("is undone, and the document check goes on from where it was", async () => {
    const { root, viewRoot } = await checkedOnce();
    await personCommits(root);
    await stopAWrite(viewRoot);
    expect(await view(root)).toBe(viewRoot);
    expect(await readFile(join(viewRoot, RECORD), "utf8")).toBe(record("1"));
    expect(await exists(join(viewRoot, BUDGETS))).toBe(true);
    expect(await check(root, viewRoot)).toEqual({
      status: "checked",
      documents: ["docs/runtime.md"],
    });
    expect(await recoveries(root)).toEqual({
      status: "read",
      recoveries: {
        schemaVersion: 1,
        settled: 1,
        reset: 0,
        last: { at: now().toISOString(), outcome: "settled", reason: null },
      },
    });
  }, 60_000);

  it("leaves the results that were finished before it", async () => {
    const { root, viewRoot } = await checkedOnce();
    await writeFile(join(viewRoot, "docs/guide.md"), FINISHED);
    await stopAWrite(viewRoot);
    await view(root);
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ path: "docs/guide.md", text: FINISHED }),
    ]);
  }, 60_000);

  // The next turn puts the files back, and then moves the view to the person's commit.
  it.each(["committed", "missing"] as const)(
    "takes the files back to the base when its record cannot be read, with .lervo/.gitignore %s",
    async (ignore) => {
      const { root, viewRoot } = await checkedOnce(ignore);
      await personCommits(root);
      await stopAWrite(viewRoot);
      await writeFile(join(viewRoot, JOURNAL), "{broken");
      await view(root);
      expect(await readFile(join(viewRoot, RECORD), "utf8")).toBe(record("1"));
      expect(await proposals(root)).toEqual([]);
      expect(await exists(join(viewRoot, BUDGETS))).toBe(true);
      expect(await check(root, viewRoot)).toEqual({
        status: "checked",
        documents: ["docs/runtime.md"],
      });
      expect(await recoveries(root)).toMatchObject({
        recoveries: {
          settled: 0,
          reset: 1,
          last: { outcome: "reset", reason: "knowledge_recovery_invalid" },
        },
      });
    },
    60_000,
  );

  it("removes nothing through a link in the place of the write's record", async () => {
    const { root, viewRoot } = await checkedOnce();
    const record = join(viewRoot, dirname(JOURNAL));
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, "kept.txt"), "kept");
    await symlink(elsewhere, record);
    await expect(view(root)).rejects.toMatchObject({ code: "knowledge_recovery_invalid" });
    expect(await readFile(join(elsewhere, "kept.txt"), "utf8")).toBe("kept");
  }, 60_000);

  it("adds to the count, and says when the count cannot be read", async () => {
    const { root, viewRoot } = await checkedOnce();
    expect(await recoveries(root)).toEqual({ status: "none" });
    for (let stops = 0; stops < 2; stops++) {
      await stopAWrite(viewRoot);
      await view(root);
    }
    expect(await recoveries(root)).toMatchObject({ recoveries: { settled: 2, reset: 0 } });
    const file = join(dirname(viewRoot), "recoveries.json");
    for (const [break_, kept] of [
      [() => writeFile(file, "{broken"), () => readFile(file, "utf8")],
      [() => rm(file).then(() => mkdir(file)), () => readdir(file).then(String)],
    ] as const) {
      await break_();
      const before = await kept();
      await stopAWrite(viewRoot);
      await view(root);
      expect(await recoveries(root)).toEqual({
        status: "unreadable",
        code: "knowledge_store_view_recoveries_unreadable",
        path: file,
      });
      expect(await kept()).toBe(before);
    }
  }, 60_000);
});
