// The host half of the knowledge store move (ADR-0935): a repository's rules and knowledge reach
// the store without a forge, a remote, or one changed repository byte.
import { execFileSync } from "node:child_process";
import { chmod, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { knowledgeCleanupPending } from "../src/knowledge-store-cleanup-pending.js";
import {
  automaticKnowledgeMoveHold,
  moveKnowledgeToHostStore,
} from "../src/knowledge-store-host-move.js";
import type { KnowledgeStoreMigrationForge } from "../src/knowledge-store-migration-forge.js";
import { restoreKnowledgeStoreMigration } from "../src/knowledge-store-migration-restore.js";
import {
  applyKnowledgeStoreMigration,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
} from "../src/knowledge-store-migration.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import { listKnowledgeRules } from "../src/knowledge-store-reads.js";
import {
  extra,
  extraPath,
  fixture,
  git,
  lineageRecord,
  mergePull,
  normalizationRecord,
  publicationPullRequest,
  removeKnowledgeStoreMigrationFixtures,
  ruleId,
  rulePath,
  ruleText,
  write,
  type Fixture,
} from "./knowledge-store-migration-fixture.js";

afterEach(async () => {
  vi.unstubAllEnvs();
  await removeKnowledgeStoreMigrationFixtures();
});

/** A host where `gh` is not signed in: every question to the forge fails. */
const noForge = new Proxy({} as KnowledgeStoreMigrationForge, {
  get: (_target, name) => async () => {
    throw new Error(`the forge was asked for ${String(name)}`);
  },
});

const offline = (made: Fixture) => ({ ...made.context, forge: noForge });

function repositoryState({ checkout, remote }: Fixture) {
  return {
    status: git(checkout, "status", "--porcelain", "--untracked-files=all"),
    refs: git(checkout, "for-each-ref", "refs/heads"),
    remoteRefs: git(remote, "for-each-ref"),
  };
}

const ruleIds = async ({ storage, checkout }: Fixture) =>
  (await listKnowledgeRules(storage, checkout)).rules.map((rule) => rule.ruleId);

const authority = ({ storage }: Fixture) => knowledgeStoreMigrationStatus(storage).authority;

it("moves the knowledge to the store without a forge or a changed repository byte", async () => {
  const made = await fixture();
  const before = repositoryState(made);
  const moved = await moveKnowledgeToHostStore(offline(made));
  expect(moved).toMatchObject({ imported: true, movedItemCount: 4 });
  expect(moved.verification.checks.filter((check) => check.result !== "passed")).toEqual([]);
  expect(authority(made)).toBe("store");
  expect(await ruleIds(made)).toEqual([ruleId]);
  expect(repositoryState(made)).toEqual(before);
  expect(await knowledgeCleanupPending(made.storage, made.checkout)).toBe(true);
});

it("leaves the cleanup to a later apply, pending until its pull request merges", async () => {
  const made = await fixture();
  const moved = await moveKnowledgeToHostStore(offline(made));
  const applied = await applyKnowledgeStoreMigration(made.context);
  expect(applied).toMatchObject({ planId: moved.planId, imported: false });
  expect(applied.cleanupPullRequest).not.toBeNull();
  expect(await knowledgeCleanupPending(made.storage, made.checkout)).toBe(true);
  mergePull(made, made.forge.pulls.at(-1)!.head);
  expect(await knowledgeCleanupPending(made.storage, made.checkout)).toBe(false);
});

it("imports an open publication pull request and leaves it open", async () => {
  const made = await fixture();
  await publicationPullRequest(made);
  const moved = await moveKnowledgeToHostStore(made.context);
  expect(moved.movedItemCount).toBe(5);
  expect((await ruleIds(made)).sort()).toEqual([ruleId, extra].sort());
  expect(made.forge.closed).toEqual([]);
});

it("moves nothing while a publication branch exists that no forge can explain", async () => {
  const made = await fixture();
  await publicationPullRequest(made);
  await expect(moveKnowledgeToHostStore(offline(made))).rejects.toThrow("openPullRequests");
  expect(authority(made)).toBe("repository");
});

it("moves a repository with no remote and its own branch name", async () => {
  const made = await fixture();
  git(made.checkout, "remote", "remove", "origin");
  git(made.checkout, "branch", "--move", "main", "work");
  expect(await moveKnowledgeToHostStore(offline(made))).toMatchObject({ movedItemCount: 4 });
  expect(await ruleIds(made)).toEqual([ruleId]);
});

it.each(["no remote", "an empty remote"])(
  "gives a repository without a commit and with %s an empty store",
  async (kind) => {
    const made = await fixture();
    git(made.checkout, "update-ref", "-d", "refs/heads/main");
    git(made.checkout, "rm", "-r", "--quiet", "--cached", ".");
    for (const path of ["docs", ".lervo/knowledge/document-normalizations"])
      await rm(join(made.checkout, path), { recursive: true });
    await rm(join(made.checkout, ".lervo/knowledge/source-lineage"), { recursive: true });
    await rm(join(made.checkout, ".lervo/knowledge/history-acceptance.json"));
    if (kind === "no remote") git(made.checkout, "remote", "remove", "origin");
    else {
      git(made.remote, "update-ref", "-d", "refs/heads/main");
      git(made.checkout, "update-ref", "-d", "refs/remotes/origin/main");
    }
    expect(await moveKnowledgeToHostStore(offline(made))).toMatchObject({ movedItemCount: 0 });
    expect(authority(made)).toBe("store");
  },
);

/** Writes one record of each kind Lervo leaves behind; nobody commits them. */
async function untrackedRecords(made: Fixture) {
  const records = [normalizationRecord(), lineageRecord(made, "docs/old.md", "docs/guide.md")];
  for (const { path, text } of records) await write(made.checkout, path, text);
  return records;
}

it.each(["untracked", "ignored", "without a remote"])(
  "moves the records Lervo wrote and nobody committed: %s",
  async (kind) => {
    const made = await fixture();
    if (kind === "ignored")
      await write(made.checkout, ".git/info/exclude", ".lervo/knowledge/source-lineage/\n");
    const records = await untrackedRecords(made);
    if (kind === "without a remote") git(made.checkout, "remote", "remove", "origin");
    const before = repositoryState(made);
    const planned = await planKnowledgeStoreMigration(offline(made), { record: false });
    expect(planned.blockers).toEqual([]);
    const moved = await moveKnowledgeToHostStore(offline(made));
    expect(moved).toMatchObject({ planId: planned.plan.planId, movedItemCount: 6 });
    expect(moved.verification.checks.filter((check) => check.result !== "passed")).toEqual([]);
    expect(repositoryState(made)).toEqual(before);
    for (const { path, text } of records) {
      const item = planned.plan.items.find((candidate) => candidate.path === path)!;
      expect(item.from).toEqual({ source: "checkout" });
      expect(planned.plan.history.find((entry) => entry.itemId === item.itemId)?.commits).toEqual(
        [],
      );
      const held = readKnowledgeStore(made.storage).items.get(item.itemId)!;
      expect(held.contentHash).toBe(sha256(new TextEncoder().encode(text)));
      expect(await readFile(join(made.checkout, path), "utf8")).toBe(text);
    }
  },
);

const checkoutOnly: [string, (made: Fixture) => Promise<string>][] = [
  [
    "a new rule nobody committed",
    async ({ checkout }) => {
      await write(checkout, extraPath, ruleText.replaceAll(ruleId, extra));
      return extraPath;
    },
  ],
  [
    "a rule edited but not committed",
    async ({ checkout }) => {
      await writeFile(join(checkout, rulePath), ruleText.replace("two", "three"));
      return rulePath;
    },
  ],
  [
    "a rule deleted but not committed",
    async ({ checkout }) => {
      await rm(join(checkout, rulePath));
      return rulePath;
    },
  ],
  [
    "a rule committed only on the checked-out branch",
    async ({ checkout }) => {
      git(checkout, "checkout", "--quiet", "-b", "topic");
      await write(checkout, extraPath, ruleText.replaceAll(ruleId, extra));
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: a rule on a topic branch");
      return extraPath;
    },
  ],
  [
    "a new rule Git ignores",
    async ({ checkout }) => {
      await write(checkout, ".git/info/exclude", "docs/instructions/\n");
      await write(checkout, extraPath, ruleText.replaceAll(ruleId, extra));
      return extraPath;
    },
  ],
  [
    "a rule the base branch dropped and ignores",
    async ({ checkout }) => {
      git(checkout, "rm", "-r", "--quiet", "--cached", "docs/instructions");
      await write(checkout, ".gitignore", "docs/instructions/\n");
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "chore: ignore the rules");
      git(checkout, "push", "--quiet", "origin", "main");
      return rulePath;
    },
  ],
  [
    "an ignored rule and no commit",
    async ({ checkout }) => {
      git(checkout, "update-ref", "-d", "refs/heads/main");
      git(checkout, "rm", "-r", "--quiet", "--cached", ".");
      git(checkout, "remote", "remove", "origin");
      for (const path of ["document-normalizations", "source-lineage", "history-acceptance.json"])
        await rm(join(checkout, ".lervo/knowledge", path), { recursive: true });
      await write(checkout, ".gitignore", "docs/instructions/\n");
      return rulePath;
    },
  ],
];

const notLervosOwn: [string, (made: Fixture) => Promise<string>][] = [
  [
    "a record someone annotated",
    async ({ checkout }) => {
      const { path, text } = normalizationRecord();
      await write(checkout, path, `# checked by hand\n${text}`);
      return path;
    },
  ],
  [
    "a committed record someone edited",
    async ({ checkout }) => {
      const { path, text } = normalizationRecord();
      await write(checkout, path, text);
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: record a normalization");
      git(checkout, "push", "--quiet", "origin", "main");
      await write(checkout, path, normalizationRecord("docs/reviewed.md").text);
      return path;
    },
  ],
  [
    "another version of a record the base branch holds, untracked on this branch",
    async ({ checkout }) => {
      const { path, text } = normalizationRecord();
      await write(checkout, path, text);
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: record a normalization");
      git(checkout, "push", "--quiet", "origin", "main");
      git(checkout, "checkout", "--quiet", "-b", "topic");
      git(checkout, "rm", "--quiet", "--cached", path);
      git(checkout, "commit", "--quiet", "-m", "chore: untrack the record");
      await write(checkout, path, text.replace("profile: reference", "profile: guide"));
      return path;
    },
  ],
  [
    "a leftover copy of a record the base branch deleted",
    async ({ checkout }) => {
      const { path, text } = normalizationRecord();
      await write(checkout, path, text);
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: record a normalization");
      git(checkout, "rm", "--quiet", path);
      git(checkout, "commit", "--quiet", "-m", "docs: drop the normalization");
      git(checkout, "push", "--quiet", "origin", "main");
      await write(checkout, path, text);
      return path;
    },
  ],
  [
    "a leftover copy of a record another clone dropped before a pull merged it",
    async ({ checkout, remote }) => {
      const { path, text } = normalizationRecord();
      const other = `${checkout}-other`;
      git(checkout, "clone", "--quiet", remote, other);
      await write(other, path, text);
      git(other, "add", "-A");
      git(other, "commit", "--quiet", "-m", "docs: record a normalization");
      git(other, "rm", "--quiet", path);
      git(other, "commit", "--quiet", "-m", "docs: drop the normalization");
      git(other, "push", "--quiet", "origin", "main");
      await rm(other, { recursive: true });
      await write(checkout, "docs/local.md", "# Local work\n");
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: work here");
      git(checkout, "pull", "--quiet", "--no-rebase", "--no-edit", "origin", "main");
      git(checkout, "push", "--quiet", "origin", "main");
      await write(checkout, path, text);
      return path;
    },
  ],
  [
    "a leftover copy of a record only a merge commit deleted",
    async ({ checkout }) => {
      const { path, text } = normalizationRecord();
      await write(checkout, path, text);
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: record a normalization");
      git(checkout, "checkout", "--quiet", "-b", "side");
      await write(checkout, "docs/side.md", "# Side\n");
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: work aside");
      git(checkout, "checkout", "--quiet", "main");
      git(checkout, "merge", "--quiet", "--no-ff", "--no-commit", "side");
      git(checkout, "rm", "--quiet", "-f", path);
      git(checkout, "commit", "--quiet", "-m", "Merge side");
      git(checkout, "push", "--quiet", "origin", "main");
      await write(checkout, path, text);
      return path;
    },
  ],
  [
    "a link where a record belongs",
    async ({ checkout }) => {
      const { path, text } = normalizationRecord();
      await write(checkout, "elsewhere.yaml", text);
      await write(checkout, path, "");
      await rm(join(checkout, path));
      await symlink(join(checkout, "elsewhere.yaml"), join(checkout, path));
      return path;
    },
  ],
  [
    "a lineage record that contradicts a committed one",
    async (made) => {
      const { checkout } = made;
      const committed = lineageRecord(made, "docs/old.md", "docs/guide.md");
      await write(checkout, committed.path, committed.text);
      git(checkout, "add", "-A");
      git(checkout, "commit", "--quiet", "-m", "docs: record a move");
      git(checkout, "push", "--quiet", "origin", "main");
      const other = lineageRecord(made, "docs/old.md", "docs/reviewed.md");
      await write(checkout, other.path, other.text);
      return other.path;
    },
  ],
];

it.each([...checkoutOnly, ...notLervosOwn])(
  "moves nothing while the checkout holds %s",
  async (_name, change) => {
    const made = await fixture();
    const path = await change(made);
    await expect(moveKnowledgeToHostStore(offline(made))).rejects.toMatchObject({
      code: "knowledge_store_migration_blocked",
      blockers: [{ code: "knowledge_store_migration_checkout_differs", path }],
    });
    expect(authority(made)).toBe("repository");
  },
);

/** Keeps the checkout's files and leaves its clone only the newest pushed commit. */
async function makeShallow({ checkout, remote }: Fixture): Promise<void> {
  const shallow = `${checkout}-shallow`;
  git(checkout, "clone", "--quiet", "--depth", "1", `file://${remote}`, shallow);
  await rm(join(checkout, ".git"), { recursive: true });
  await rename(join(shallow, ".git"), join(checkout, ".git"));
  await rm(shallow, { recursive: true });
}

it("holds Lervo's own record in a shallow clone, and moves it once the history is whole", async () => {
  const made = await fixture();
  const { checkout } = made;
  const { path, text } = normalizationRecord();
  await write(checkout, "docs/later.md", "# Later\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: a commit past the boundary");
  git(checkout, "push", "--quiet", "origin", "main");
  await makeShallow(made);
  await write(checkout, path, text);
  await expect(moveKnowledgeToHostStore(offline(made))).rejects.toMatchObject({
    blockers: [{ code: "knowledge_store_migration_history_shallow", path }],
  });
  expect(authority(made)).toBe("repository");
  git(checkout, "fetch", "--quiet", "--unshallow", "origin");
  await moveKnowledgeToHostStore(offline(made));
  expect(authority(made)).toBe("store");
});

/** A pushed base whose history holds a dropped record. */
async function droppedRecord({ checkout }: Fixture): Promise<string> {
  const { path, text } = normalizationRecord();
  await write(checkout, path, text);
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: keep a record");
  git(checkout, "rm", "--quiet", path);
  git(checkout, "commit", "--quiet", "-m", "docs: drop the record");
  await write(checkout, "docs/later.md", "# Later\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: a commit past the boundary");
  git(checkout, "push", "--quiet", "origin", "main");
  return path;
}

/** Runs a fetch right before or after the deletions are read from Git, as another program might. */
async function fetchWhileRead(
  { checkout, remote }: Fixture,
  when: "before" | "after",
  depth: string,
): Promise<void> {
  const programs = `${checkout}-programs`;
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const fetch = `"${real}" -C "${checkout}" fetch --quiet ${depth} "file://${remote}" main`;
  await write(
    programs,
    "git",
    `#!/bin/sh
case " $* " in
  *" --diff-filter=D "*)
    ${when === "before" ? fetch : ":"}
    "${real}" "$@"
    answered=$?
    ${when === "after" ? fetch : ":"}
    exit $answered
    ;;
esac
exec "${real}" "$@"
`,
  );
  await chmod(join(programs, "git"), 0o755);
  vi.stubEnv("PATH", `${programs}:${process.env.PATH}`);
}

it.each([
  ["became whole only after it was read", "after", "--unshallow", "false"],
  ["was cut off before it was read", "before", "--depth=1", "true"],
] as const)("does not call a history whole that %s", async (_name, when, depth, shallowAfter) => {
  const made = await fixture();
  const { checkout } = made;
  const path = await droppedRecord(made);
  if (when === "after") await makeShallow(made);
  await write(checkout, path, normalizationRecord().text);
  await fetchWhileRead(made, when, depth);
  await expect(moveKnowledgeToHostStore(offline(made))).rejects.toMatchObject({
    blockers: [{ code: "knowledge_store_migration_history_shallow", path }],
  });
  expect(authority(made)).toBe("repository");
  expect(git(checkout, "rev-parse", "--is-shallow-repository").trim()).toBe(shallowAfter);
});

it("never moves by itself what the owner restored or another host's store holds", async () => {
  const made = await fixture();
  expect(await automaticKnowledgeMoveHold(made.storage, made.checkout)).toBeNull();
  const { planId } = await moveKnowledgeToHostStore(offline(made));
  await restoreKnowledgeStoreMigration(offline(made), { planId });
  expect(authority(made)).toBe("repository");
  expect(await automaticKnowledgeMoveHold(made.storage, made.checkout)).toBe(
    "knowledge_store_restored",
  );
});

it("leaves a fresh host's empty store to a restore from backup", async () => {
  const made = await fixture();
  await write(
    made.checkout,
    ".lervo/knowledge/policy.yaml",
    `${git(made.checkout, "show", "HEAD:.lervo/knowledge/policy.yaml")}knowledge:\n  authority: store\n`,
  );
  expect(await automaticKnowledgeMoveHold(made.storage, made.checkout)).toBe(
    "knowledge_store_empty_host",
  );
});

it("waits in a folder outside Git, and not where Git itself gave no answer", async () => {
  const made = await fixture();
  const gitDirectory = join(made.checkout, ".git");
  await rm(gitDirectory, { recursive: true });
  expect(await automaticKnowledgeMoveHold(made.storage, made.checkout)).toBe(
    "knowledge_store_outside_git",
  );
  vi.stubEnv("PATH", made.checkout);
  expect(await automaticKnowledgeMoveHold(made.storage, made.checkout)).toBeNull();
});

it("asks the forge about a restore whose cleanup may exist", async () => {
  const made = await fixture();
  const { planId } = await applyKnowledgeStoreMigration(made.context);
  await expect(restoreKnowledgeStoreMigration(offline(made), { planId })).rejects.toThrow(
    "pullRequest",
  );
  expect(authority(made)).toBe("store");
});
