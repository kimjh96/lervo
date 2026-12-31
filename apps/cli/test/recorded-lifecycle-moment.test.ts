import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  documentRouteClassificationStatePath,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { inspectedMoment } from "../src/inspected-moment.js";
import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleCacheEntry,
  readTerminalKnowledgeLifecycleGates,
} from "../src/terminal-knowledge-lifecycle-cache.js";
import { recordRepositoryKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ENTRY = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
/** A capture leaves this folder out, and a scan reads it. */
const OUTSIDE = ".vercel";

function git(root: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  return execFileSync("git", [...identity, ...args], { cwd: root, encoding: "utf8" }).trim();
}

/** A committed repository with a second commit of the same files. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-moment-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_moment" }));
  await writeFile(resolve(root, "guide.md"), "# Guide\n");
  await mkdir(resolve(root, OUTSIDE, "one"), { recursive: true });
  await writeFile(resolve(root, OUTSIDE, "notes.md"), "# Notes\n");
  await writeFile(resolve(root, OUTSIDE, "one/notes.md"), "# One\n");
  await writeFile(resolve(root, OUTSIDE, "draft.log.md"), "# Draft\n");
  await appendFile(resolve(root, ".gitignore"), "*.log.md\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "docs: start");
  git(root, "commit", "-q", "--allow-empty", "-m", "docs: again");
  return root;
}

/** The same, with its knowledge generated. */
async function repositoryWithKnowledge(): Promise<string> {
  const root = await repository();
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  await applyKnowledgeMigrationPlan(plan, new Date(), () => undefined);
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "docs: generate");
  return root;
}

/** The first file in one of the shards that this folder of generated knowledge holds. */
async function firstShardFile(root: string, shards: string): Promise<string> {
  const folder = resolve(root, shards);
  const files = await readdir(folder, { recursive: true, withFileTypes: true });
  const first = files.find((entry) => entry.isFile() && entry.parentPath !== folder);
  if (first === undefined) throw new Error(`No file in ${shards} was generated.`);
  return resolve(first.parentPath, first.name);
}

async function record(root: string): Promise<void> {
  const { revision } = await captureTerminalRepositorySnapshot(root);
  expect(await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined)).toEqual({
    status: "recorded",
  });
}

/** Whether a report, the exact read of a command, and the end of a declared turn take the entry. */
async function takenForPresent(root: string, now?: Date) {
  const captured = await captureTerminalRepositorySnapshot(root);
  const reported = await readRecordedKnowledgeLifecycle({ root, repository: captured, now });
  const present = {
    root,
    moment: await inspectedMoment(root, captured),
  };
  const exact = await readTerminalKnowledgeLifecycleCacheEntry({ ...present, now });
  const gates = await readTerminalKnowledgeLifecycleGates(present);
  return {
    revision: captured.revision,
    reported: reported?.current,
    exact: exact !== null,
    gates: gates !== null,
  };
}

it.each<[string, (root: string) => Promise<unknown>, sameFiles?: true]>([
  [
    "HEAD moved to a commit of the same files",
    async (root) => git(root, "reset", "-q", "HEAD~1"),
    true,
  ],
  [
    "a file outside the revision was edited",
    (root) => writeFile(resolve(root, OUTSIDE, "notes.md"), "# Notes\n\n[gone](gone.md)\n"),
  ],
  [
    "a file outside the revision came",
    (root) => writeFile(resolve(root, OUTSIDE, "more.md"), "# More\n"),
  ],
  [
    "Git no longer ignores a file outside the revision",
    async (root) => git(root, "add", "-f", `${OUTSIDE}/draft.log.md`),
  ],
  ["a file outside the revision went", (root) => rm(resolve(root, OUTSIDE, "notes.md"))],
  [
    "a folder in a folder outside the revision moved with its files",
    (root) => rename(resolve(root, OUTSIDE, "one"), resolve(root, OUTSIDE, "two")),
  ],
  ["a folder outside the revision went", (root) => rm(resolve(root, OUTSIDE), { recursive: true })],
  [
    "a folder outside the revision came",
    async (root) => {
      await mkdir(resolve(root, "docs", OUTSIDE), { recursive: true });
      await writeFile(resolve(root, "docs", OUTSIDE, "notes.md"), "# Notes\n");
    },
  ],
])(
  "does not take a recorded lifecycle for the present after %s",
  async (_name, change, sameFiles) => {
    const root = await repository();
    await record(root);
    const before = await takenForPresent(root);
    expect(before).toMatchObject({ reported: true, exact: true });
    await change(root);
    // The revision alone does not tell the two apart.
    expect(await takenForPresent(root)).toEqual({
      revision: before.revision,
      reported: false,
      exact: false,
      // The end of a declared turn asks for the gates of the same files, whichever commit holds them.
      gates: sameFiles === true,
    });
    await record(root);
    expect(await takenForPresent(root)).toMatchObject({ reported: true, exact: true });
  },
);

it.each<[string, (root: string) => Promise<unknown>]>([
  ["the inventory went", (root) => rm(resolve(root, lervoRelativePaths.knowledgeInventory))],
  [
    "the inventory changed",
    (root) => appendFile(resolve(root, lervoRelativePaths.knowledgeInventory), "\n"),
  ],
  ["the impacts went", (root) => rm(resolve(root, lervoRelativePaths.knowledgeImpacts))],
  [
    "the impacts changed",
    (root) => appendFile(resolve(root, lervoRelativePaths.knowledgeImpacts), "\n"),
  ],
  ["the source units went", (root) => rm(resolve(root, lervoRelativePaths.knowledgeSourceUnits))],
  [
    "the manifest changed",
    async (root) => {
      const manifests = resolve(root, lervoRelativePaths.knowledgeStructuralManifests);
      const names = await readdir(manifests);
      expect(names).toHaveLength(1);
      await appendFile(resolve(manifests, names[0]!), "\n");
    },
  ],
  [
    "the bundles went",
    (root) => rm(resolve(root, lervoRelativePaths.knowledgeStructuralBundles), { recursive: true }),
  ],
  [
    "the bundle was written in place",
    async (root) =>
      appendFile(await firstShardFile(root, lervoRelativePaths.knowledgeStructuralBundles), "\n"),
  ],
  [
    "a concept went",
    async (root) => rm(await firstShardFile(root, lervoRelativePaths.knowledgeStructuralConcepts)),
  ],
  [
    "a concept was replaced",
    async (root) => {
      const concept = await firstShardFile(root, lervoRelativePaths.knowledgeStructuralConcepts);
      await writeFile(`${concept}.next`, "{}\n");
      await rename(`${concept}.next`, concept);
    },
  ],
])(
  "does not take it for the present after %s in the generated knowledge",
  async (_name, change) => {
    const root = await repositoryWithKnowledge();
    await record(root);
    const before = await takenForPresent(root);
    expect(before).toMatchObject({ reported: true, exact: true, gates: true });
    await change(root);
    expect(await takenForPresent(root)).toEqual({
      revision: before.revision,
      reported: false,
      exact: false,
      gates: false,
    });
  },
);

it("records nothing when the generated knowledge was written during the inspection", async () => {
  const root = await repositoryWithKnowledge();
  const { revision } = await captureTerminalRepositorySnapshot(root);
  let first = true;
  const outcome = await recordRepositoryKnowledgeLifecycle(root, revision, () => {
    if (first) appendFileSync(resolve(root, lervoRelativePaths.knowledgeInventory), "\n");
    first = false;
  });
  expect(first).toBe(false);
  expect(outcome).toEqual({ status: "repository_changed" });
});

it("does not record for generated knowledge that cannot be looked at", async () => {
  const root = await repositoryWithKnowledge();
  await record(root);
  const structural = resolve(root, lervoRelativePaths.knowledgeStructural);
  await chmod(structural, 0o000);
  try {
    expect(await takenForPresent(root)).toMatchObject({ reported: false, exact: false });
  } finally {
    await chmod(structural, 0o700);
  }
});

it("takes a recorded lifecycle for the present until a review date passes", async () => {
  const root = await repository();
  const DAY = 86_400_000;
  // A document is reviewed a year after the commit that last changed it, if it names a file.
  const committed = new Date(Date.now() - 364 * DAY).toISOString();
  await mkdir(resolve(root, "src"));
  await writeFile(resolve(root, "src/main.ts"), "export const value = 1;\n");
  await writeFile(resolve(root, "guide.md"), "# Guide\n\nSee `src/main.ts`.\n");
  git(root, "add", "-A");
  vi.stubEnv("GIT_COMMITTER_DATE", committed);
  git(root, "commit", "-qm", "docs: name a file", "--date", committed);
  vi.unstubAllEnvs();
  await record(root);
  expect(await takenForPresent(root)).toMatchObject({ reported: true, exact: true, gates: true });
  // No gate rests on a review date, so the end of a declared turn still takes the entry.
  expect(await takenForPresent(root, new Date(Date.now() + 2 * DAY))).toMatchObject({
    reported: false,
    exact: false,
    gates: true,
  });
});

it("keeps a recorded lifecycle while only a folder no scan reads changes", async () => {
  const root = await repository();
  await record(root);
  await mkdir(resolve(root, "node_modules/one"), { recursive: true });
  await writeFile(resolve(root, "node_modules/one/README.md"), "# One\n");
  expect(await takenForPresent(root)).toMatchObject({ reported: true, exact: true });
});

it("records beside a folder that Git ignores outside the revision, however full or closed", async () => {
  const root = await repository();
  const policy = resolve(root, ".lervo/knowledge/policy.yaml");
  const limited = (await readFile(policy, "utf8")).replace(/maxFiles: \d+/u, "maxFiles: 60");
  expect(limited).toContain("maxFiles: 60");
  await writeFile(policy, limited);
  await appendFile(resolve(root, ".gitignore"), "output/\n");
  const output = resolve(root, OUTSIDE, "output");
  await mkdir(output);
  for (let at = 0; at < 80; at += 1) await writeFile(resolve(output, `${at}.js`), "x");
  await record(root);
  expect(await takenForPresent(root)).toMatchObject({ reported: true, exact: true });
  await chmod(output, 0o000);
  try {
    expect(await takenForPresent(root)).toMatchObject({ reported: true, exact: true });
  } finally {
    await chmod(output, 0o700);
  }
});

it("shows an entry of an earlier release, which names no moment, as earlier", async () => {
  const root = await repository();
  await record(root);
  const {
    head: _head,
    unrevisedInputsDigest: _digest,
    ...earlier
  } = JSON.parse(await readFile(resolve(root, ENTRY), "utf8")) as Record<string, unknown>;
  await writeFile(resolve(root, ENTRY), JSON.stringify(earlier));
  expect(await takenForPresent(root)).toMatchObject({ reported: false, exact: false });
});

it("judges an entry of another checkout by what the checkout asked about holds", async () => {
  const root = await repository();
  // The entry rests on what its own checkout judged and generated, which the other has none of.
  await mkdir(dirname(resolve(root, lervoRelativePaths.knowledgeInventory)), { recursive: true });
  await writeFile(resolve(root, lervoRelativePaths.knowledgeInventory), "{}");
  await writeFile(resolve(root, documentRouteClassificationStatePath), "{}");
  await rm(resolve(root, OUTSIDE), { recursive: true });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "docs: no folder outside");
  await record(root);
  const clone = `${root}-clone`;
  roots.push(clone);
  git(root, "clone", "-q", root, clone);
  const read = async () =>
    readRecordedKnowledgeLifecycle({
      root,
      checkoutRoot: clone,
      repository: await captureTerminalRepositorySnapshot(clone),
    });
  expect(await read()).toMatchObject({ current: true });
  await mkdir(resolve(clone, OUTSIDE));
  await writeFile(resolve(clone, OUTSIDE, "notes.md"), "# Notes\n");
  expect(await read()).toMatchObject({ current: false });
});

it("shows the repository's entry as the present one in a linked worktree of the same files", async () => {
  const root = await repository();
  await rm(resolve(root, OUTSIDE), { recursive: true });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "docs: no folder outside");
  await record(root);
  const worktree = `${root}-linked`;
  roots.push(worktree);
  git(root, "worktree", "add", "-q", "-b", "linked", worktree);
  const judge = async (checkout: string) => {
    await mkdir(resolve(checkout, ".lervo/state/knowledge"), { recursive: true });
    await writeFile(resolve(checkout, documentRouteClassificationStatePath), "{}");
  };
  const current = async () =>
    (
      await readRecordedKnowledgeLifecycle({
        root,
        checkoutRoot: worktree,
        repository: await captureTerminalRepositorySnapshot(worktree),
      })
    )?.current;
  expect(await current()).toBe(true);
  // The entry rests on the repository's judgments, so only those tell whether it still holds.
  await judge(root);
  expect(await current()).toBe(false);
  await record(root);
  expect(await current()).toBe(true);
  await judge(worktree);
  expect(await current()).toBe(true);
  await rm(resolve(root, documentRouteClassificationStatePath));
  expect(await current()).toBe(false);
  await record(root);
  expect(await current()).toBe(true);
  await appendFile(resolve(worktree, "guide.md"), "\nOnly here.\n");
  expect(await current()).toBe(false);
});
