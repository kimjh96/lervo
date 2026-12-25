// The fixture of the knowledge store migration tests: a checkout with a bare remote, a store,
// and a forge that records what Lervo asks of it.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { applyInitPlan, createInitPlan, loadProjectManifest } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  createDocumentMoveLineage,
  sha256,
  shardedKnowledgeArtifactPath,
  stableId,
  type KnowledgeItemKind,
} from "@lervo/repository-knowledge";
import { stringify } from "yaml";

import type { KnowledgeStoreMigrationContext } from "../src/knowledge-store-migration-context.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import type {
  KnowledgeStoreMigrationForge,
  KnowledgeStoreMigrationPullRequest,
} from "../src/knowledge-store-migration-forge.js";

const roots: string[] = [];
const closers: (() => Promise<void>)[] = [];

/** Closes every fixture's store and removes its directories; each test file runs it afterEach. */
export async function removeKnowledgeStoreMigrationFixtures(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

export const ruleId = `rule_${"a".repeat(24)}`;
export const rulePath = `docs/instructions/generated/${ruleId}.md`;
export const ruleText = [
  "---",
  "lervo:",
  "  durableInstruction:",
  "    schemaVersion: 1",
  `    ruleId: ${ruleId}`,
  "    authority: explicit_user",
  "---",
  "",
  "# Keep replies short",
  "",
  "Reply in two sentences.",
  "",
].join("\n");

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd, encoding: "utf8" },
  );
}

export async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

export interface Fixture {
  checkout: string;
  remote: string;
  storage: KnowledgeStoreStorage;
  forge: FakeForge;
  context: KnowledgeStoreMigrationContext;
}

export class FakeForge implements KnowledgeStoreMigrationForge {
  pulls: (KnowledgeStoreMigrationPullRequest & { head: string; base: string })[] = [];
  closed: { number: number; comment: string }[] = [];
  /** The body of each pull request Lervo opened. */
  bodies: string[] = [];
  async openPullRequests(head: string) {
    return this.pulls.filter((pull) => pull.head === head && pull.state === "open");
  }
  async pullRequest(head: string) {
    return this.pulls.filter((pull) => pull.head === head).at(-1) ?? null;
  }
  async createPullRequest(input: { headBranch: string; baseBranch: string; body: string }) {
    this.bodies.push(input.body);
    const pull = {
      number: 100 + this.pulls.length,
      state: "open" as const,
      headRevision: "",
      mergeCommit: null,
      url: `https://example.test/pull/${100 + this.pulls.length}`,
      head: input.headBranch,
      base: input.baseBranch,
    };
    this.pulls.push(pull);
    return pull;
  }
  async closePullRequest(number: number, comment: string) {
    this.closed.push({ number, comment });
    const pull = this.pulls.find((item) => item.number === number);
    if (pull !== undefined) pull.state = "closed";
  }
  async pullRequestByNumber(number: number) {
    return this.pulls.find((pull) => pull.number === number) ?? null;
  }
  async reopenPullRequest(number: number) {
    this.pulls.find((pull) => pull.number === number)!.state = "open";
  }
}

export async function fixture(projectId = "prj_store_migration"): Promise<Fixture> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-store-migration-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const checkout = join(root, "checkout");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  await mkdir(checkout);
  git(checkout, "init", "--quiet", "--initial-branch=main");
  await applyInitPlan(await createInitPlan({ root: checkout, projectId }));
  await write(checkout, rulePath, ruleText);
  await write(
    checkout,
    ".lervo/knowledge/document-normalizations/ab/record.yaml",
    "schemaVersion: 1\noutputs:\n  - path: docs/reviewed.md\n",
  );
  await write(checkout, ".lervo/knowledge/source-lineage/ab/lineage.json", '{"lineage":1}\n');
  await write(checkout, ".lervo/knowledge/history-acceptance.json", '{"schemaVersion":1}\n');
  await write(checkout, "docs/reviewed.md", "# Reviewed\n");
  await write(checkout, "docs/guide.md", `See [the rule](instructions/generated/${ruleId}.md).\n`);
  await write(checkout, ".prettierignore", "node_modules/\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "chore: seed");
  git(checkout, "remote", "add", "origin", remote);
  git(checkout, "push", "--quiet", "origin", "main");
  git(checkout, "remote", "set-head", "origin", "main");
  const manifest = await loadProjectManifest(checkout);
  const directory = join(root, "store");
  await mkdir(directory);
  const events = await SQLiteEventStore.open({
    path: join(directory, "events.sqlite"),
    projectId: manifest.projectId,
    writableEventSchemaVersion: 21,
  });
  const artifacts = await FileSystemCas.open(join(directory, "cas"));
  const storage: KnowledgeStoreStorage = {
    manifest,
    events,
    artifacts,
    writableEventSchemaVersion: 21,
    close: async () => events.close(),
  };
  closers.push(storage.close);
  const forge = new FakeForge();
  return {
    checkout,
    remote,
    storage,
    forge,
    context: {
      repositoryRoot: checkout,
      evidenceRoot: checkout,
      storage,
      forge,
      restoreReady: true,
      proposalOfferingReady: true,
      now: () => new Date("2026-12-01T00:00:00.000Z"),
    },
  };
}

/** A normalization record as Lervo writes it. */
export function normalizationRecord(sourcePath = "docs/guide.md"): { path: string; text: string } {
  const ids = {
    candidateId: stableId("knorm", { sourcePath }),
    operationId: stableId("kdocop", { sourcePath }),
  };
  const recordId = stableId("knormdoc", ids);
  const contentHash = sha256(new TextEncoder().encode(sourcePath));
  return {
    path: shardedKnowledgeArtifactPath(
      ".lervo/knowledge/document-normalizations",
      recordId,
      "yaml",
    ),
    text: stringify(
      {
        schemaVersion: 2,
        recordId,
        ...ids,
        sourcePath,
        sourceContentHash: contentHash,
        outputLanguage: "en",
        formatVersion: "lervo.document.v1",
        profile: "reference",
        compiler: { provider: "background" },
        sourceUnitVersionIds: ["unit_1"],
        resourceBindings: [],
        byteOwnership: { owner: "reviewer", rewritePolicy: "reviewed_exact" },
        outputs: [{ path: sourcePath, contentHash, byteCount: 1 }],
      },
      { sortMapEntries: true },
    ),
  };
}

/** A record of one document move as Lervo writes it. */
export function lineageRecord(
  { storage }: Pick<Fixture, "storage">,
  fromPath: string,
  toPath: string,
): { path: string; text: string } {
  const { projectId } = storage.manifest;
  const { file, content } = createDocumentMoveLineage({
    projectId,
    operationId: stableId("kdocop", { fromPath, toPath }),
    fromPath,
    toPath,
    identityPath: fromPath,
    sourceId: stableId("src", { projectId, path: fromPath }),
    sourceContentHash: sha256(new TextEncoder().encode(fromPath)),
    sourceUnitIds: ["unit_1"],
  });
  return { path: file, text: content };
}

export function remoteFile(remote: string, revision: string, path: string): string | null {
  try {
    return execFileSync("git", ["--git-dir", remote, "show", `${revision}:${path}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

let requests = 0;

/** One store write; `bytes: null` removes the item. */
export async function storeWrite(
  storage: KnowledgeStoreStorage,
  origin: "owner" | "lervo",
  changes: { itemId: string; kind: KnowledgeItemKind; bytes: Uint8Array | null }[],
) {
  requests += 1;
  await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${requests.toString(16).padStart(24, "0")}`,
      origin,
      baseVersion: readKnowledgeStore(storage).version,
      afterRequestIds: [],
      changes: changes.map((change) => ({
        itemId: change.itemId,
        kind: change.kind,
        contentHash: change.bytes === null ? null : sha256(change.bytes),
      })),
    },
    contents: new Map(
      changes.flatMap((change) =>
        change.bytes === null ? [] : [[sha256(change.bytes), change.bytes]],
      ),
    ),
    writer: "local",
  });
}

export const stated = `rule_${"c".repeat(24)}`;

/** The text of an owner rule stated in the store after apply; `revision` makes each distinct. */
export function statedText(revision: number, id = stated): Uint8Array {
  return new TextEncoder().encode(
    ruleText
      .replaceAll(ruleId, id)
      .replace("Keep replies short", `Stated later, revision ${revision}`),
  );
}

export const statedPath = `docs/instructions/generated/${stated}.md`;

export const extra = `rule_${"b".repeat(24)}`;
export const extraPath = `docs/instructions/generated/${extra}.md`;

/** Opens publication pull request #7, which adds one owner rule the base branch never had. */
export async function publicationPullRequest({ checkout, forge }: Fixture): Promise<void> {
  git(checkout, "checkout", "--quiet", "-b", "lervo/knowledge-outputs");
  await write(
    checkout,
    extraPath,
    ruleText.replaceAll(ruleId, extra).replace("Keep replies short", "Name the plan"),
  );
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: apply an owner rule");
  const head = git(checkout, "rev-parse", "HEAD").trim();
  git(checkout, "push", "--quiet", "origin", "lervo/knowledge-outputs");
  git(checkout, "checkout", "--quiet", "main");
  // The publication branch's file leaves the owner's checkout with the branch switch.
  forge.pulls.push({
    number: 7,
    state: "open",
    headRevision: head,
    mergeCommit: null,
    url: "https://example.test/pull/7",
    head: "lervo/knowledge-outputs",
    base: "main",
  });
}

/** Merges the latest pull request from `branch` into the remote base branch. */
export function mergePull({ checkout, forge }: Fixture, branch: string): void {
  git(checkout, "fetch", "--quiet", "origin", branch);
  git(checkout, "merge", "--quiet", "--no-ff", "-m", `Merge ${branch}`, `origin/${branch}`);
  const merge = git(checkout, "rev-parse", "HEAD").trim();
  git(checkout, "push", "--quiet", "origin", "main");
  Object.assign(forge.pulls.filter((pull) => pull.head === branch).at(-1)!, {
    state: "merged",
    mergeCommit: merge,
  });
}
