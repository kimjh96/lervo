import { execFileSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import {
  answerApartFromCode,
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  REPOSITORY_KNOWLEDGE_POLICY_PATH,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { inspectedMoment } from "../src/inspected-moment.js";
import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleCacheEntry,
  readTerminalKnowledgeLifecycleGates,
} from "../src/terminal-knowledge-lifecycle-cache.js";
import {
  inspectTerminalRepositoryKnowledge,
  recordRepositoryKnowledgeLifecycle,
} from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const original = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return { ...original, answerApartFromCode: vi.fn(original.answerApartFromCode) };
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ENTRY = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
const ENTRYPOINT = "AGENTS.md";
const CODE = "src/one.ts";
const OTHER_CODE = "src/two.ts";
const SKILL_SCRIPT = ".agents/skills/plan/scripts/run.mjs";
/** Code in a tree of canonical documents, which a scan admits as one of them. */
const CODE_IN_DOCS = "docs/architecture/sample.ts";
const LERVO_SCRIPT = ".lervo/verifications/check.mjs";
const OTHER_TEXT = "export const two = 2;\n";
const CODE_TEXT = "export const one = 1;\n";

function git(root: string, ...args: string[]): void {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  execFileSync("git", [...identity, ...args], { cwd: root });
}

async function put(root: string, path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

const LAYOUT_WAITS = "repository_layout_review_required";
const DRIFT = "document_stale";
const KNOWLEDGE_WAITS = "repository_knowledge_ready";

/** A repository whose entrypoint waits for the routes that Lervo would add to it. */
async function repositoryWithoutRoutes(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-code-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_code" }));
  await put(
    root,
    "docs/guide.md",
    `# Guide\n\nSee [the code](../${CODE}) and \`${OTHER_CODE}\`.\n`,
  );
  // Its own entrypoints; those Lervo would write are looked at in full.
  await put(root, "README.md", "# Project\n");
  await put(root, ENTRYPOINT, "# Agents\n");
  await put(root, CODE, CODE_TEXT);
  await put(root, OTHER_CODE, "export const two = 1;\n");
  await put(root, CODE_IN_DOCS, "export const sample = 1;\n");
  await put(root, "tsconfig.json", "{}\n");
  await put(
    root,
    ".agents/skills/plan/SKILL.md",
    "---\nname: plan\ndescription: Plans a change.\n---\n\n# Plan\n",
  );
  await put(root, SKILL_SCRIPT, "console.log(1);\n");
  await put(root, LERVO_SCRIPT, "console.log(1);\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "docs: start");
  // A commit of code that the guide names, so that an inspection has drift to tell of.
  await put(root, OTHER_CODE, OTHER_TEXT);
  git(root, "commit", "-qam", "feat: change two");
  return root;
}

/** The same with the routes; nothing was generated in it yet. */
async function repository(): Promise<string> {
  const root = await repositoryWithoutRoutes();
  const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  const routes = layout.operations.find(({ path }) => path === ENTRYPOINT);
  if (routes === undefined || !("content" in routes)) throw new Error("No routes were planned.");
  await put(root, ENTRYPOINT, routes.content!);
  git(root, "commit", "-qam", "docs: route");
  return root;
}

async function generate(root: string): Promise<void> {
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  await applyKnowledgeMigrationPlan(plan, new Date(), () => undefined);
}

/** The same, with its knowledge generated and committed. */
async function repositoryWithKnowledge(): Promise<string> {
  const root = await repository();
  await generate(root);
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "docs: generate");
  // The commit is the revision a generation names, so it is made once more over it.
  await generate(root);
  return root;
}

async function record(root: string): Promise<void> {
  const { revision } = await captureTerminalRepositorySnapshot(root);
  expect(await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined)).toEqual({
    status: "recorded",
  });
}

/** What the entry answers now, and whether each of its readers takes it for the present. */
async function recorded(root: string) {
  const repository = await captureTerminalRepositorySnapshot(root);
  const reported = await readRecordedKnowledgeLifecycle({ root, repository });
  const present = { root, moment: await inspectedMoment(root, repository) };
  const exact = await readTerminalKnowledgeLifecycleCacheEntry(present);
  const gates = await readTerminalKnowledgeLifecycleGates(present);
  const taken = reported?.current === true;
  expect({ exact: exact !== null, gates: gates !== null }).toEqual({ exact: taken, gates: taken });
  return { taken, issues: reported?.issues, advisories: reported?.advisories };
}

/** What an inspection that reads every file and takes no entry finds. */
async function inspected(root: string) {
  await rm(resolve(root, ENTRY), { force: true });
  const repository = await captureTerminalRepositorySnapshot(root);
  return inspectTerminalRepositoryKnowledge({ root, repository });
}

const codes = ({ issues }: { issues?: { code: string }[] | undefined }) =>
  issues?.map(({ code }) => code);

const generations: [string, string, () => Promise<string>][] = [
  ["the entrypoint waits for its routes", LAYOUT_WAITS, repositoryWithoutRoutes],
  ["nothing was generated", KNOWLEDGE_WAITS, repository],
  [
    "the generated knowledge is of an earlier text of another code file",
    KNOWLEDGE_WAITS,
    async () => {
      const root = await repositoryWithKnowledge();
      await appendFile(resolve(root, OTHER_CODE), "// later\n");
      return root;
    },
  ],
  [
    "the generated knowledge is of an earlier document",
    KNOWLEDGE_WAITS,
    async () => {
      const root = await repositoryWithKnowledge();
      await appendFile(resolve(root, "docs/guide.md"), "\nLater.\n");
      return root;
    },
  ],
];

describe.each(generations)("where %s", (_name, waits, make) => {
  it.each<[string, (root: string) => Promise<unknown>]>([
    ["edited", (root) => appendFile(resolve(root, CODE), "export const more = 1;\n")],
    ["emptied", (root) => writeFile(resolve(root, CODE), "")],
    ["made to name a document", (root) => writeFile(resolve(root, CODE), "// docs/guide.md\n")],
    ["made no text", (root) => writeFile(resolve(root, CODE), Buffer.from([0, 255, 0, 1]))],
    [
      "made larger than a scan reads",
      (root) => writeFile(resolve(root, CODE), "x".repeat(3 * 1024 * 1024)),
    ],
  ])("the entry stands, and is what an inspection finds, after code was %s", async (_, change) => {
    const root = await make();
    await record(root);
    const before = await recorded(root);
    expect(before.taken).toBe(true);
    expect(codes(before)).toContain(waits);
    expect(before.advisories).toContainEqual(expect.objectContaining({ code: DRIFT }));
    await change(root);
    const after = await recorded(root);
    expect(after).toEqual(before);
    expect(await inspected(root)).toEqual({ issues: after.issues, advisories: after.advisories });
  });

  it.each<[string, (root: string) => Promise<unknown>]>([
    ["a code file came", (root) => put(root, "src/three.ts", CODE_TEXT)],
    ["a code file went", (root) => rm(resolve(root, CODE))],
    [
      "a code file was renamed",
      (root) => rename(resolve(root, CODE), resolve(root, "src/renamed.ts")),
    ],
    ["a document was edited", (root) => appendFile(resolve(root, "docs/guide.md"), "\nMore.\n")],
    ["a configuration was edited", (root) => put(root, "tsconfig.json", '{ "files": [] }\n')],
    ["a skill's script was edited", (root) => put(root, SKILL_SCRIPT, "console.log(2);\n")],
    ["a script of Lervo's was edited", (root) => put(root, LERVO_SCRIPT, "console.log(2);\n")],
    ["code among the documents was edited", (root) => put(root, CODE_IN_DOCS, CODE_TEXT)],
    [
      "the policy was edited",
      (root) => appendFile(resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH), "# A remark.\n"),
    ],
    [
      "the inventory of the generated knowledge changed",
      (root) => put(root, lervoRelativePaths.knowledgeInventory, "{}\n"),
    ],
  ])("the entry is an earlier one after %s", async (_, change) => {
    const root = await make();
    await record(root);
    await change(root);
    expect(await recorded(root)).toMatchObject({ taken: false });
  });
});

it("no longer takes an entry once code is what the knowledge was generated from", async () => {
  const root = await repositoryWithKnowledge();
  await record(root);
  const generated = await recorded(root);
  expect(codes(generated)).not.toContain(KNOWLEDGE_WAITS);
  await writeFile(resolve(root, CODE), "// one\n");
  expect(await recorded(root)).toMatchObject({ taken: false });
  await record(root);
  expect(codes(await recorded(root))).toContain(KNOWLEDGE_WAITS);
  await writeFile(resolve(root, CODE), "// two\n");
  await appendFile(resolve(root, OTHER_CODE), "// two\n");
  expect(await recorded(root)).toMatchObject({ taken: true });
  // The file that showed the difference is back, though another one differs still.
  await writeFile(resolve(root, CODE), CODE_TEXT);
  expect(await recorded(root)).toMatchObject({ taken: false });
  await record(root);
  expect(codes(await recorded(root))).toContain(KNOWLEDGE_WAITS);
  await writeFile(resolve(root, OTHER_CODE), OTHER_TEXT);
  expect(await recorded(root)).toMatchObject({ taken: false });
  expect(codes(await inspected(root))).toEqual(codes(generated));
});

it("is an earlier one after a document was written by a program that keeps it open", async () => {
  const root = await repository();
  await record(root);
  const held = await open(resolve(root, "docs/guide.md"), "a");
  try {
    await held.write("\nWritten while open.\n");
    expect(await recorded(root)).toMatchObject({ taken: false });
  } finally {
    await held.close();
  }
});

it.each<[string, (path: string) => Promise<unknown>]>([
  ["went", (path) => rm(path)],
  ["was edited", (path) => appendFile(path, "\n")],
])("stands for its exact files alone where a file of an earlier generation %s", async (_, harm) => {
  const root = await repositoryWithKnowledge();
  await appendFile(resolve(root, "docs/guide.md"), "\nLater.\n");
  const { outputs } = JSON.parse(
    await readFile(
      resolve(root, lervoRelativePaths.knowledgeStructuralManifests, "current.json"),
      "utf8",
    ),
  ) as { outputs: { path: string }[] };
  await harm(resolve(root, outputs.find(({ path }) => path.includes("/concepts/"))!.path));
  await record(root);
  expect(await recorded(root)).toMatchObject({ taken: true });
  await appendFile(resolve(root, CODE), "// more\n");
  expect(await recorded(root)).toMatchObject({ taken: false });
});

it("stands for its exact files alone where a document waits to be moved", async () => {
  const root = await repository();
  await put(root, "ARCHITECTURE.md", "# Notes\n");
  const { moves } = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  expect(moves).not.toEqual([]);
  await record(root);
  const before = await recorded(root);
  expect(codes(before)).toContain(LAYOUT_WAITS);
  // A move would rewrite the name in this file, which it cannot parse then.
  await writeFile(resolve(root, CODE), `const = "${moves[0]!.fromPath}";\n`);
  expect(await recorded(root)).toMatchObject({ taken: false });
  expect(codes(await inspected(root))).not.toEqual(codes(before));
});

it("stands in a linked worktree whose code differs from the repository's", async () => {
  const root = await repository();
  await record(root);
  const { issues, advisories } = await recorded(root);
  const checkoutRoot = `${root}-linked`;
  roots.push(checkoutRoot);
  git(root, "worktree", "add", "-q", "-b", "linked", checkoutRoot);
  const shared = async () => {
    const repository = await captureTerminalRepositorySnapshot(checkoutRoot);
    return readRecordedKnowledgeLifecycle({ root, checkoutRoot, repository });
  };
  await writeFile(resolve(checkoutRoot, CODE), "export {};\n");
  expect(await shared()).toMatchObject({ current: true, issues, advisories });
  await appendFile(resolve(checkoutRoot, "docs/guide.md"), "\nMore.\n");
  expect(await shared()).toMatchObject({ current: false });
});

it("stands after an edit of code where a skill holds more scripts than it could name", async () => {
  const root = await repository();
  const folder = dirname(SKILL_SCRIPT);
  const scripts = Array.from({ length: 65 }, (_, index) => `${folder}/${index}.mjs`);
  await Promise.all(scripts.map((path) => put(root, path, CODE_TEXT)));
  await record(root);
  await appendFile(resolve(root, CODE), "// more\n");
  expect(await recorded(root)).toMatchObject({ taken: true });
  await put(root, scripts[0]!, "");
  expect(await recorded(root)).toMatchObject({ taken: false });
});

it("stands for its exact files alone where more code than it names is among the documents", async () => {
  const root = await repository();
  const files = Array.from({ length: 65 }, (_, index) => `docs/architecture/${index}.ts`);
  await Promise.all(files.map((path) => put(root, path, CODE_TEXT)));
  await record(root);
  expect(await recorded(root)).toMatchObject({ taken: true });
  await appendFile(resolve(root, CODE), "// more\n");
  expect(await recorded(root)).toMatchObject({ taken: false });
});

it.each([
  { readPaths: CODE },
  { readPaths: [1] },
  { revision: "none" },
  { settledAnswers: "none" },
  { outdatedBy: { path: CODE, contentHash: "none" } },
])("takes no entry whose part about code was damaged by %j", async (damage) => {
  const root = await repository();
  await record(root);
  const entry = JSON.parse(await readFile(resolve(root, ENTRY), "utf8")) as {
    apartFromCode: object;
  };
  await put(
    root,
    ENTRY,
    JSON.stringify({ ...entry, apartFromCode: { ...entry.apartFromCode, ...damage } }),
  );
  expect(await recorded(root)).toMatchObject({ taken: false });
});

it("stands for its exact files alone where the inventory was cut off", async () => {
  const root = await repositoryWithKnowledge();
  await appendFile(resolve(root, "docs/guide.md"), "\nLater.\n");
  const inventory = await readFile(resolve(root, lervoRelativePaths.knowledgeInventory), "utf8");
  await put(root, lervoRelativePaths.knowledgeInventory, inventory.slice(0, -10));
  await record(root);
  expect(await recorded(root)).toMatchObject({ taken: true });
  await appendFile(resolve(root, CODE), "// more\n");
  expect(await recorded(root)).toMatchObject({ taken: false });
});

it("records nothing, and says why, when what the answer rests on cannot be told", async () => {
  const root = await repository();
  const { revision } = await captureTerminalRepositorySnapshot(root);
  const refused = Object.assign(new Error("refused"), { code: "EACCES" });
  vi.mocked(answerApartFromCode).mockRejectedValueOnce(refused);
  const recording = await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined);
  expect(recording).toMatchObject({
    status: "not_recorded",
    code: expect.stringContaining(refused.code),
  });
  expect(await recorded(root)).toMatchObject({ taken: false });
});
