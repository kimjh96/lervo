import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  inspectStructuralKnowledge,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  type RepositorySupplementalSource,
} from "../src/index.js";
import { sha256 } from "../src/integrity.js";
import { desiredOutputs } from "../src/structural-outputs.js";

vi.mock("../src/structural-outputs.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/structural-outputs.js")>();
  return { ...original, desiredOutputs: vi.fn(original.desiredOutputs) };
});

const INVENTORY = ".lervo/state/knowledge/current/inventory.json";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-structural-currency-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_currency" }));
  await write(root, "README.md", "# Project\n");
  await write(root, "AGENTS.md", "# Agents\n");
  await write(root, "docs/specs/plan.md", "# Plan\n");
  await write(root, "docs/specs/other.md", "# Other\n");
  await write(root, "src/main.ts", "export const answer = 42;\n");
  return root;
}

async function apply(root: string): Promise<void> {
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root });
  await applyKnowledgeMigrationPlan(plan, new Date(), () => undefined);
}

const applied = async (): Promise<string> => {
  const root = await repository();
  await apply(root);
  return root;
};

const edited = (root: string) => write(root, "src/main.ts", "export const answer = 43;\n");

const outcome = <T>(value: Promise<T>) =>
  value.catch((error: Error) => ({ refused: error.message }));

/**
 * The inspection's answer, which has to be the whole plan's, and whether that plan was made for it.
 */
async function inspected(
  root: string,
  supplementalSources: RepositorySupplementalSource[] = [],
  afterScan: () => Promise<void> = async () => undefined,
): Promise<{ answer: unknown; planned: boolean }> {
  const {
    scan: followed,
    documentFacts,
    preparedConcepts,
    generations,
  } = await scanConfiguredKeepingFiles(root);
  // A command that writes scans the evidence with the repository.
  const scan =
    supplementalSources.length === 0
      ? followed
      : (await scanConfiguredRepositoryKnowledge(root, { supplementalSources })).scan;
  await afterScan();
  const input = { repositoryRoot: root, preparedScan: scan, documentFacts };
  const whole = await outcome(
    createKnowledgeMigrationPlan(input).then(({ status, operations }) => ({
      status,
      current: operations.every(({ action }) => action === "unchanged"),
      createdEntrypoints: operations.flatMap(({ action, path }) =>
        action === "create" && ["README.md", "AGENTS.md"].includes(path) ? [path] : [],
      ),
    })),
  );
  const ask = async (
    known: Pick<
      Parameters<typeof inspectStructuralKnowledge>[0],
      "preparedConcepts" | "generations"
    >,
  ) => {
    vi.mocked(desiredOutputs).mockClear();
    let ofOtherSources: boolean | undefined;
    const answer = await outcome(
      inspectStructuralKnowledge({ ...input, ...known }).then((said) => {
        const { ofOtherSources: shown, ...planAnswer } = said;
        ofOtherSources = shown;
        return planAnswer;
      }),
    );
    const planned = vi.mocked(desiredOutputs).mock.calls.length > 0;
    // Only an answer that needed no plan rests on the inventory being of other sources.
    if (ofOtherSources !== undefined) expect(ofOtherSources).toBe(!planned);
    return { answer, planned };
  };
  const asked = await ask({ preparedConcepts, generations });
  expect(asked.answer).toEqual(whole);
  // Without the registry and the generations that the scan read, their files say the same.
  expect(await ask({})).toEqual(asked);
  return asked;
}

const waits = {
  answer: { status: "ready", current: false, createdEntrypoints: [] },
  planned: false,
};
const blocked = {
  answer: { status: "blocked", current: false, createdEntrypoints: [] },
  planned: true,
};

it("answers for a repository that was never written, and for a written one", async () => {
  const root = await repository();
  expect(await inspected(root)).toEqual(waits);
  await apply(root);
  expect(await inspected(root)).toEqual({
    answer: { status: "ready", current: true, createdEntrypoints: [] },
    planned: true,
  });
});

it("makes no plan after an edit of any file", async () => {
  const root = await applied();
  const edits: Array<() => Promise<void>> = [
    () => edited(root),
    () => write(root, "docs/specs/plan.md", "# Plan\n\nMore.\n"),
    () => write(root, "docs/specs/plan.md", "# Another title\n"),
    () => write(root, "docs/specs/added.md", "# Added\n"),
    () => rm(resolve(root, "docs/specs/other.md")),
    () => rename(resolve(root, "docs/specs/plan.md"), resolve(root, "docs/specs/moved.md")),
  ];
  for (const edit of edits) {
    await edit();
    expect(await inspected(root)).toEqual(waits);
  }
});

it("answers from the content alone when the scan holds the host's evidence", async () => {
  const root = await applied();
  const evidence: RepositorySupplementalSource[] = [
    {
      path: "@event/evt_one",
      kind: "execution_event",
      classification: "ordinary",
      content: '{"eventId":"evt_one"}\n',
      origin: "execution_event_store",
      unitKind: "event",
      locator: "event:evt_one",
      title: "evt_one",
      adapter: "lervo.event-store",
    },
  ];
  expect(await inspected(root, evidence)).toEqual({
    answer: { status: "ready", current: true, createdEntrypoints: [] },
    planned: true,
  });
  await edited(root);
  expect(await inspected(root, evidence)).toEqual(waits);
});

it("asks the plan where a person's file or a link stands in a page's place", async () => {
  const root = await applied();
  await edited(root);
  for (const page of ["docs/knowledge/index.md", "docs/knowledge/specifications.md"]) {
    const path = resolve(root, page);
    const written = await readFile(path, "utf8");
    await writeFile(path, `# Mine\n\n${written}`);
    expect(await inspected(root)).toEqual(blocked);
    await rm(path);
    await symlink(resolve(root, "README.md"), path);
    expect(await inspected(root)).toEqual(blocked);
    await rm(path);
    await mkdir(path);
    expect((await inspected(root)).planned).toBe(true);
    await rm(path, { recursive: true });
    expect(await inspected(root)).toEqual(waits);
    await writeFile(path, written);
    expect(await inspected(root)).toEqual(waits);
  }
});

it("asks the plan where something else stands in the place of Lervo's own state", async () => {
  const root = await applied();
  await edited(root);
  const state = resolve(root, dirname(INVENTORY));
  for (const name of ["impact.json", "source-units.json", "inventory.json"]) {
    const written = await readFile(resolve(state, name));
    await rm(resolve(state, name));
    await mkdir(resolve(state, name));
    expect(await inspected(root)).toEqual(blocked);
    await rm(resolve(state, name), { recursive: true });
    await symlink(resolve(root, "README.md"), resolve(state, name));
    expect(await inspected(root)).toEqual(blocked);
    await rm(resolve(state, name));
    await writeFile(resolve(state, name), written);
  }
  expect(await inspected(root)).toEqual(waits);
  // A link is not followed, wherever it leads.
  await mkdir(resolve(root, "empty"));
  await symlink(resolve(root, "empty"), resolve(state, "linked"));
  expect(await inspected(root)).toEqual({ ...waits, planned: true });
  await rm(resolve(state, "linked"));
  const concepts = resolve(state, "structural/concepts");
  const [shard] = await readdir(concepts);
  const [name] = await readdir(resolve(concepts, shard!));
  const concept = resolve(concepts, shard!, name!);
  await rename(concept, resolve(root, "kept.yaml"));
  await symlink(resolve(root, "kept.yaml"), concept);
  expect((await inspected(root)).planned).toBe(true);
  await rm(concept);
  await rename(resolve(root, "kept.yaml"), concept);
  expect(await inspected(root)).toEqual(waits);

  await rm(concepts, { recursive: true });
  await writeFile(resolve(state, "structural/concepts"), "a file");
  const { answer, planned } = await inspected(root);
  expect(planned).toBe(true);
  expect(answer).toHaveProperty("refused");
});

it("asks the plan when the head of the inventory does not tell its content", async () => {
  const root = await applied();
  await edited(root);
  await writeFile(resolve(root, INVENTORY), '{"sources":[{"contentSnapshotId":"ksnap_other"}]}\n');
  expect(await inspected(root)).toEqual({ ...waits, planned: true });
});

it("answers for an entrypoint that the repository lacks, and asks the plan of Lervo's own", async () => {
  const root = await repository();
  await rm(resolve(root, "README.md"));
  expect(await inspected(root)).toEqual({
    answer: { ...waits.answer, createdEntrypoints: ["README.md"] },
    planned: false,
  });
  await apply(root);
  await edited(root);
  expect(await inspected(root)).toEqual({ ...waits, planned: true });
  await rm(resolve(root, "AGENTS.md"));
  expect(await inspected(root)).toEqual({
    answer: { ...waits.answer, createdEntrypoints: ["AGENTS.md"] },
    planned: true,
  });
});

it("asks the plan when the document layout cannot be read", async () => {
  const root = await applied();
  await edited(root);
  await write(root, ".lervo/knowledge/document-layout.yaml", "routes: [\n");
  expect(await inspected(root)).toEqual(blocked);
});

it("asks the plan when a title may not fit its concept", async () => {
  const root = await applied();
  await write(root, "docs/specs/huge.md", `# ${"x".repeat(100_000)}\n`);
  expect(await inspected(root)).toEqual({ ...waits, planned: true });
});

it("refuses what the plan refuses, in its words", async () => {
  const root = await applied();
  await edited(root);
  const policyPath = resolve(root, ".lervo/knowledge/policy.yaml");
  const policy = await readFile(policyPath, "utf8");
  const small = parse(policy) as { publication: Record<string, unknown> };
  small.publication.maxNavigationBytes = 1024;
  await writeFile(policyPath, stringify(small));
  const long = `docs/specs/${"folder-with-a-long-name/".repeat(20)}plan.md`;
  await write(root, long, `# ${"Long title ".repeat(20)}\n`);
  expect((await inspected(root)).answer).toEqual({
    refused: expect.stringContaining("navigation publication exceeds the policy byte limit"),
  });
  await rm(resolve(root, long));
  await writeFile(policyPath, policy);

  const claim = ".lervo/knowledge/claims/claim_broken.yaml";
  await write(root, claim, "schemaVersion: 9\n");
  expect((await inspected(root)).answer).toEqual({
    refused: expect.stringContaining("Impact cannot be calculated"),
  });
  await rm(resolve(root, claim));

  const legacy = ".lervo/state/knowledge/inventory/notes.txt";
  await write(root, legacy, "no inventory\n");
  expect((await inspected(root)).answer).toEqual({
    refused: expect.stringContaining("unsupported entry"),
  });
  await rm(resolve(root, legacy));

  const notes = () => write(root, ".lervo/generated/manifests/notes.txt", "no manifest\n");
  expect((await inspected(root, [], notes)).answer).toEqual({
    refused: expect.stringContaining("unsupported entry"),
  });
});

it("refuses a document whose facts were not given, and a scan that is not whole", async () => {
  const root = await applied();
  await edited(root);
  const { scan } = await scanConfiguredRepositoryKnowledge(root);
  const unread = {
    ...scan,
    sources: scan.sources.map((source) => {
      const { content: _content, ...named } = source;
      return source.path === "docs/specs/plan.md"
        ? { ...named, contentRetention: "deferred" as const }
        : source;
    }),
  };
  const asked = (preparedScan: typeof scan) =>
    inspectStructuralKnowledge({ repositoryRoot: root, preparedScan, documentFacts: undefined });
  await expect(asked(unread)).rejects.toThrow("its facts were not given");
  await expect(asked({ ...scan, coverage: "partial" })).rejects.toThrow("complete repository scan");
  await expect(asked({ ...scan, projectId: "prj_other" })).rejects.toThrow("differs from");
});

/** Leaves the file at `path` to nobody while `during` runs. */
async function unreadable(root: string, path: string, during: () => Promise<void>): Promise<void> {
  await chmod(resolve(root, path), 0);
  try {
    await during();
  } finally {
    await chmod(resolve(root, path), 0o644);
  }
}

const refusal = (words: string) => ({ refused: expect.stringContaining(words) });

it("refuses a file of Lervo's own that cannot be read", async () => {
  const root = await applied();
  await edited(root);
  const state = dirname(INVENTORY);
  const concepts = `${state}/structural/concepts`;
  const [shard] = await readdir(resolve(root, concepts));
  const [concept] = await readdir(resolve(root, concepts, shard!));
  for (const path of [
    INVENTORY,
    `${state}/impact.json`,
    `${state}/source-units.json`,
    `${state}/structural/manifests/current.json`,
    `${concepts}/${shard!}/${concept!}`,
    "docs/knowledge/index.md",
    "docs/knowledge/.gitignore",
  ])
    await unreadable(root, path, async () => {
      expect((await inspected(root)).answer, path).toEqual(refusal("EACCES"));
    });
  expect(await inspected(root)).toEqual(waits);
  // Nothing records an ignore file yet; the plan asks for it all the same.
  const unwritten = await repository();
  await write(unwritten, "docs/knowledge/.gitignore", "mine\n");
  const lock = () => chmod(resolve(unwritten, "docs/knowledge/.gitignore"), 0);
  expect((await inspected(unwritten, [], lock)).answer).toEqual(refusal("EACCES"));
});

it("asks the plan where an empty folder of the state cannot be entered", async () => {
  const root = await applied();
  await edited(root);
  const state = resolve(root, dirname(INVENTORY));
  for (const registry of ["structural/bundles", "structural/concepts"]) {
    const [shard] = await readdir(resolve(state, registry));
    const folder = resolve(state, registry, shard!);
    for (const name of await readdir(folder)) await rm(resolve(folder, name));
    expect(await inspected(root), registry).toEqual(waits);
    await chmod(folder, 0o400);
    expect((await inspected(root)).answer, registry).toEqual(refusal("EACCES"));
    await chmod(folder, 0o755);
  }
});

it("waits for no writer of a pipe that stands in a file's place", async () => {
  const root = await applied();
  await edited(root);
  for (const path of [INVENTORY, "docs/knowledge/index.md"]) {
    const written = await readFile(resolve(root, path));
    await rm(resolve(root, path));
    execFileSync("mkfifo", [resolve(root, path)]);
    expect(await inspected(root), path).toEqual(blocked);
    await rm(resolve(root, path));
    await writeFile(resolve(root, path), written);
  }
});

it("answers where the ignore file is a person's", async () => {
  const root = await applied();
  await edited(root);
  const ignore = resolve(root, "docs/knowledge/.gitignore");
  await writeFile(ignore, "mine\n");
  expect(await inspected(root)).toEqual(waits);
  await rm(ignore);
  await symlink(resolve(root, "README.md"), ignore);
  expect(await inspected(root)).toEqual(waits);
});

it("looks at what an earlier generation wrote and this one does not", async () => {
  const root = await applied();
  await edited(root);
  const policyPath = resolve(root, ".lervo/knowledge/policy.yaml");
  const policy = parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
  await writeFile(policyPath, stringify({ ...policy, publicationRoot: "docs/pages" }));
  expect(await inspected(root)).toEqual(waits);
  await rm(resolve(root, "docs/knowledge"), { recursive: true });
  expect(await inspected(root)).toEqual(waits);
  await write(root, "docs/knowledge", "A file where the pages were.\n");
  expect((await inspected(root)).answer).toEqual(refusal("ENOTDIR"));
});

it("looks at what a write that never ended records", async () => {
  const root = await applied();
  await edited(root);
  await write(root, "docs/old.md", "# Old\n");
  const written = { path: "docs/old.md", hashes: [sha256("# Old\n")] };
  await write(
    root,
    ".lervo/state/knowledge/apply-1-Ab12Cd/writes.json",
    `${JSON.stringify({ schemaVersion: 1, files: [written] })}\n`,
  );
  expect(await inspected(root)).toEqual(waits);
  const lock = () => chmod(resolve(root, "docs/old.md"), 0);
  expect((await inspected(root, [], lock)).answer).toEqual(refusal("EACCES"));
});

it("refuses a recorded path that leaves the repository or cannot be looked at", async () => {
  const root = await applied();
  await edited(root);
  const state = dirname(INVENTORY);
  const manifest = resolve(root, state, "structural/manifests/current.json");
  const written = await readFile(manifest, "utf8");
  const records = async (path: string) => {
    const value = JSON.parse(written) as { outputs: unknown[] };
    value.outputs.push({ path, contentHash: `sha256:${"0".repeat(64)}` });
    await writeFile(manifest, JSON.stringify(value));
    return (await inspected(root)).answer;
  };
  expect(await records("../outside.md")).toEqual(refusal("Delete path escapes the repository"));
  expect(await records(`${state}/../../../../../outside.json`)).toEqual(
    refusal("Delete path escapes the repository"),
  );
  expect(await records("README.md/below.md")).toEqual(refusal("ENOTDIR"));
  expect(await records(`${INVENTORY}/below.json`)).toEqual(refusal("ENOTDIR"));
  expect(await records("docs/gone.md")).toEqual(waits.answer);
  await write(root, "docs/old.md", "# Old\n");
  expect(await records("docs/old.md")).toEqual(waits.answer);
  const lock = () => chmod(resolve(root, "docs/old.md"), 0);
  expect((await inspected(root, [], lock)).answer).toEqual(refusal("EACCES"));
});
