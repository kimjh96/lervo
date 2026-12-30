// ADR-1137: what `suspects --background` and `confirm --background` print and return.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { updateDocumentFreshnessSuspicionSets } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { runKnowledgeFreshness } from "../src/knowledge-freshness-command.js";

const inspected = vi.hoisted(() => ({ viewRoot: null as string | null }));
vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("@lervo/repository-knowledge-runtime")>();
  return {
    ...original,
    knowledgeStoreViewInspection: async (root: string) => {
      const inspection = await original.knowledgeStoreViewInspection(root);
      return inspected.viewRoot === null
        ? inspection
        : { ...inspection, stateRoot: inspected.viewRoot };
    },
  };
});

const DOCUMENT = "docs/runtime.md";
const directories: string[] = [];
afterEach(async () => {
  inspected.viewRoot = null;
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function checkout(): Promise<{ root: string; view: string }> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-background-questions-"));
  directories.push(directory);
  const root = join(directory, "checkout");
  const view = join(directory, "view");
  await mkdir(join(root, "docs"), { recursive: true });
  await mkdir(join(root, "src"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_backgroundasks" }));
  await writeFile(join(root, "src/runtime.ts"), "export const alive = 1;\n");
  await writeFile(join(root, DOCUMENT), "# Runtime\n\nSee `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "chore: start");
  git("worktree", "add", "-q", "--detach", view, "HEAD");
  return { root, view };
}

/** A checkout whose view asks about `DOCUMENT`, once for each of `targets`. */
async function askedCheckout(...targets: string[]): Promise<string> {
  const { root, view } = await checkout();
  const now = new Date();
  const occurredAt = now.toISOString();
  await updateDocumentFreshnessSuspicionSets(view, now, (sets) => [
    ...sets,
    {
      ...{ schemaVersion: 1, suspicionSetId: `kfsus_${"1".repeat(24)}`, occurredAt },
      ...{ enforcementPoint: "resident", changeDigest: `sha256:${"1".repeat(64)}` },
      ...{ baseRevision: null, headRevision: null, workId: null, truncatedCount: 0 },
      documents: [
        {
          ...{ documentPath: DOCUMENT, summary: false },
          reasons: targets.map((target) => ({
            ...{ reason: "path_changed" as const, target: `path:${target}`, line: 3, via: null },
          })),
          settlement: { settlement: "queued", documentHash: null, occurredAt },
        },
      ],
    },
  ]);
  inspected.viewRoot = view;
  return root;
}

async function freshness(root: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runKnowledgeFreshness(args, {
    cwd: root,
    stdout: (message) => out.push(message),
    stderr: (message) => err.push(message),
  });
  return { code, out: out.join(""), err: err.join("") };
}

const OTHER_ID = "kfq_0123456789abcdef";
const idOf = async (root: string) =>
  /^kfq_[0-9a-f]{16}/mu.exec((await freshness(root, "suspects", "--background")).out)![0];

it("lists what the background asks and confirms it, though the checkout asks nothing", async () => {
  const root = await askedCheckout("src/runtime.ts");
  expect((await freshness(root, "suspects")).out).toBe("No living document is suspect.\n");
  const id = await idOf(root);
  const listed = await freshness(root, "suspects", "--background");
  expect(listed.code).toBe(0);
  expect(listed.out).toContain(`as they are in ${inspected.viewRoot}. Read the document`);
  expect(listed.out).toContain(
    `\n${id}  ${DOCUMENT}\n    :3 names src/runtime.ts, which a change on the main branch changes\n`,
  );
  expect(listed.out).not.toContain("this checkout holds something else");
  expect(await freshness(root, "confirm", "--background", id)).toMatchObject({
    code: 0,
    out: `Confirmed ${DOCUMENT} still holds for what the background asked: :3 names src/runtime.ts, which a change on the main branch changes\n`,
  });
});

it("shows every reason, in the list and in the answer", async () => {
  const targets = Array.from({ length: 10 }, (_, index) => `src/part${index}.ts`);
  const root = await askedCheckout(...targets);
  const listed = await freshness(root, "suspects", "--background");
  const answered = await freshness(root, "confirm", "--background", await idOf(root));
  for (const target of targets) {
    expect(listed.out).toContain(target);
    expect(answered.out).toContain(target);
  }
});

it("says where this checkout differs from what the background reads", async () => {
  const root = await askedCheckout("src/runtime.ts");
  await writeFile(join(root, "src/runtime.ts"), "export const alive = 2;\n");
  await rm(join(root, DOCUMENT));
  expect((await freshness(root, "suspects", "--background")).out).toContain(
    `\n    this checkout holds something else at ${DOCUMENT}, src/runtime.ts\n`,
  );
});

it("returns 1 and names each question that is not open, beside the one it answers", async () => {
  const root = await askedCheckout("src/runtime.ts");
  const answered = await freshness(root, "confirm", "--background", await idOf(root), OTHER_ID);
  expect(answered.code).toBe(1);
  expect(answered.out).toContain(`Confirmed ${DOCUMENT}`);
  expect(answered.out).toContain(`freshness_not_asked: ${OTHER_ID} is no open question`);
  const { out } = await freshness(root, "confirm", "--background", OTHER_ID, "--json");
  expect(JSON.parse(out)).toEqual({
    schemaVersion: 1,
    answers: [{ questionId: OTHER_ID, status: "not_asked" }],
  });
});

it("returns 1 and says that the background asks again when the answer was not kept", async () => {
  const root = await askedCheckout("src/runtime.ts");
  const id = await idOf(root);
  const later = new Date(Date.now() + 3_600_000);
  // Later sets, more each time until the store holds no more of them.
  const fill = (length: number) =>
    updateDocumentFreshnessSuspicionSets(root, later, () =>
      Array.from({ length }, (_, index) => ({
        ...{ schemaVersion: 1 as const, occurredAt: later.toISOString() },
        suspicionSetId: `kfsus_f${String(index).padStart(23, "0")}`,
        ...{ enforcementPoint: "commit_gate" as const, changeDigest: `sha256:${"1".repeat(64)}` },
        ...{ baseRevision: null, headRevision: null, workId: null, truncatedCount: 0 },
        documents: [
          {
            ...{ documentPath: `docs/other${index}.md`, summary: false, settlement: null },
            reasons: [
              { reason: "path_changed" as const, target: "path:src/a.ts", line: 1, via: null },
            ],
          },
        ],
      })),
    );
  let count = 1;
  while ((await fill(count)).dropped === 0) count *= 2;
  expect(await freshness(root, "confirm", "--background", id)).toMatchObject({
    code: 1,
    out: `freshness_answer_not_kept: Lervo could not keep the answer about ${DOCUMENT}, so the background asks again.\n`,
  });
});

it("shows a document it cannot read in the view, without an ID", async () => {
  const root = await askedCheckout("src/runtime.ts");
  await rm(join(inspected.viewRoot!, DOCUMENT));
  await mkdir(join(inspected.viewRoot!, DOCUMENT));
  const { code, out } = await freshness(root, "suspects", "--background");
  expect(code).toBe(0);
  expect(out).toContain(`\n-  ${DOCUMENT}\n`);
  expect(out).toContain("freshness_document_unreadable");
});

it("fails when the view's questions cannot be read, and lists none as none", async () => {
  const root = await askedCheckout("src/runtime.ts");
  const store = join(inspected.viewRoot!, ".lervo/state/knowledge/freshness-suspicions/sets.json");
  await writeFile(store, "not a store");
  for (const args of [["suspects"], ["confirm", OTHER_ID]])
    expect(await freshness(root, ...args, "--background")).toMatchObject({
      code: 1,
      err: expect.stringContaining("freshness_suspicions_unreadable"),
    });
  await rm(store);
  expect(await freshness(root, "suspects", "--background")).toMatchObject({
    code: 0,
    out: "The background asks about no living document.\n",
  });
});

it("refuses a project without a view", async () => {
  const { root } = await checkout();
  for (const args of [["suspects"], ["confirm", OTHER_ID]])
    expect(await freshness(root, ...args, "--background")).toMatchObject({
      code: 1,
      err: expect.stringContaining("freshness_no_background_view"),
    });
});
