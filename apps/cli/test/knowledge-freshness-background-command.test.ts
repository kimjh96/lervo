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

it("lists what the background asks and confirms it, though the checkout asks nothing", async () => {
  const root = await askedCheckout("src/runtime.ts");
  expect((await freshness(root, "suspects")).out).toBe("No living document is suspect.\n");
  expect(await freshness(root, "suspects", "--background")).toMatchObject({
    code: 0,
    out: `${DOCUMENT}  :3 names src/runtime.ts, which a change on the main branch changes\n`,
  });
  expect(await freshness(root, "confirm", "--background", DOCUMENT)).toMatchObject({
    code: 0,
    out: expect.stringContaining(
      `Confirmed ${DOCUMENT} still holds for what the background asked: :3 names src/runtime.ts`,
    ),
  });
});

it("names up to eight reasons and counts the rest", async () => {
  const targets = Array.from({ length: 10 }, (_, index) => `src/part${index}.ts`);
  const { out } = await freshness(await askedCheckout(...targets), "suspects", "--background");
  expect(out).toContain("src/part7.ts");
  expect(out).not.toContain("src/part8.ts");
  expect(out).toContain("; 2 more reasons\n");
});

it("returns 1 and names each document it did not confirm, beside the one it did", async () => {
  const root = await askedCheckout("src/runtime.ts");
  const answered = await freshness(root, "confirm", "--background", DOCUMENT, "docs/other.md");
  expect(answered.code).toBe(1);
  expect(answered.out).toContain(`Confirmed ${DOCUMENT}`);
  expect(answered.out).toContain(
    "freshness_not_asked: the background asks nothing about docs/other.md",
  );
  const { out } = await freshness(root, "confirm", "--background", "docs/other.md", "--json");
  expect(JSON.parse(out)).toEqual({
    schemaVersion: 1,
    answers: [{ documentPath: "docs/other.md", status: "not_asked" }],
  });
});

it("says a document this checkout lacks was not recorded", async () => {
  const root = await askedCheckout("src/runtime.ts");
  await rm(join(root, DOCUMENT));
  expect(await freshness(root, "confirm", "--background", DOCUMENT)).toMatchObject({
    code: 1,
    out: expect.stringContaining("freshness_document_missing"),
  });
});

it("fails when the view's questions cannot be read, and lists none as none", async () => {
  const root = await askedCheckout("src/runtime.ts");
  const store = join(inspected.viewRoot!, ".lervo/state/knowledge/freshness-suspicions/sets.json");
  await writeFile(store, "not a store");
  for (const args of [["suspects"], ["confirm", DOCUMENT]])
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
  for (const args of [["suspects"], ["confirm", DOCUMENT]])
    expect(await freshness(root, ...args, "--background")).toMatchObject({
      code: 1,
      err: expect.stringContaining("freshness_no_background_view"),
    });
});
