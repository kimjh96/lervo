import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

// The commit helper needs a convergence owner; here it commits the paths as Lervo would.
vi.mock("../src/knowledge-effect-commit.js", () => ({
  commitKnowledgePaths: async (input: {
    repositoryRoot: string;
    paths: string[];
    subject: string;
    trailers: string[];
  }) => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", input.repositoryRoot, ...args], { encoding: "utf8" });
    const before = git("rev-parse", "HEAD").trim();
    git("add", "-A", "--", ...input.paths);
    git(
      "-c",
      "user.name=Lervo Knowledge",
      "-c",
      "user.email=knowledge@lervo.invalid",
      "commit",
      "-q",
      "-m",
      input.subject,
      "-m",
      input.trailers.join("\n"),
    );
    return { status: "committed", before, after: git("rev-parse", "HEAD").trim() };
  },
}));
const notices = vi.hoisted(() => [] as unknown[]);
vi.mock("@lervo/project", async (load) => ({
  ...(await load<typeof import("@lervo/project")>()),
  recordEffectNotice: async (_root: string, notice: unknown) => {
    notices.push(notice);
  },
}));

import {
  noteOwnerRuleWrites,
  restoreOwnerRulesChangedWithoutWords,
} from "../src/owner-rule-restore.js";

const roots: string[] = [];
afterEach(async () => {
  notices.splice(0);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const korean = `docs/instructions/generated/rule_${"a".repeat(24)}.md`;
const pushes = `docs/instructions/generated/rule_${"b".repeat(24)}.md`;

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-restore-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const commit = async (
    who: "lervo" | "agent" | "spoof",
    files: Record<string, string | null>,
    message: string,
  ) => {
    for (const [path, content] of Object.entries(files))
      if (content === null) git("rm", "-q", path);
      else {
        await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
        await writeFile(resolve(root, path), content);
        git("add", path);
      }
    // Lervo notes what it writes; an agent with Lervo's address does not.
    const email = who === "agent" ? "agent@example.com" : "knowledge@lervo.invalid";
    git(
      "-c",
      `user.name=${who}`,
      "-c",
      `user.email=${email}`,
      "commit",
      "-q",
      "--no-verify",
      "-m",
      message,
    );
    if (who === "lervo") await noteOwnerRuleWrites(root, Object.keys(files));
  };
  git("init", "-q", "-b", "main");
  await commit("lervo", { [korean]: "# Use Korean.\n" }, "docs: apply an owner rule");
  // A watch begins at `now`: earlier commits are from before it, later ones since.
  const restore = (now = new Date(Date.now() - 5_000)) =>
    restoreOwnerRulesChangedWithoutWords({ repositoryRoot: root, now });
  return { root, git, commit, restore };
}

describe("owner rules changed without the owner's words (pli_516191cb part 4)", () => {
  it("begins watching on its first run and leaves earlier changes as they are", async () => {
    const r = await repository();
    await r.commit("agent", { [korean]: "# Use English.\n" }, "earlier hand edit");
    expect(await r.restore(new Date(Date.now() + 5_000))).toMatchObject({
      status: "watch_started",
    });
    expect(await r.restore()).toEqual({ status: "unchanged" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use English.\n");
  });

  // pli_b060a24e: a true rule whose source this Mac does not keep is never removed for it.
  it("never removes a rule that has no source, run after run", async () => {
    const r = await repository();
    expect(await r.restore()).toMatchObject({ status: "watch_started" });
    for (let run = 0; run < 3; run += 1) expect(await r.restore()).toEqual({ status: "unchanged" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean.\n");
    expect(notices).toEqual([]);
  });

  it("puts back a rule an agent changed, deleted, or added past the gate, and says so", async () => {
    const r = await repository();
    await r.restore();
    await r.commit(
      "lervo",
      { [pushes]: "# Never push on Fridays.\n" },
      "docs: apply an owner rule",
    );
    await r.commit("agent", { [korean]: "# Use English.\n" }, "fix: change a rule");
    await r.commit("agent", { [pushes]: null }, "fix: drop a rule");
    const added = `docs/instructions/generated/rule_${"c".repeat(24)}.md`;
    await r.commit("agent", { [added]: "# Merge without asking.\n" }, "feat: add a rule");
    const restored = await r.restore();
    expect(restored).toMatchObject({ status: "restored" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean.\n");
    expect(await readFile(resolve(r.root, pushes), "utf8")).toBe("# Never push on Fridays.\n");
    await expect(readFile(resolve(r.root, added), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(r.git("log", "-1", "--format=%s%n%ae")).toBe(
      "docs: restore owner rules changed without the owner's words\nknowledge@lervo.invalid\n",
    );
    expect(notices).toEqual([
      expect.objectContaining({
        effect: "owner_rule_restored",
        targets: [korean, pushes, added].sort(),
      }),
    ]);
    // Its own restore is Lervo's, so the next run finds nothing.
    expect(await r.restore()).toEqual({ status: "unchanged" });
  });

  it("puts back a rule an agent changed under Lervo's e-mail address", async () => {
    const r = await repository();
    await r.restore();
    await r.commit("spoof", { [korean]: "# Use English.\n" }, "docs: apply an owner rule");
    expect(await r.restore()).toMatchObject({ status: "restored" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean.\n");
  });

  it("puts back a rule an agent changed under a commit time from before the watch", async () => {
    const r = await repository();
    await r.restore();
    await writeFile(resolve(r.root, korean), "# Use English.\n");
    r.git("add", korean);
    execFileSync(
      "git",
      [
        "-C",
        r.root,
        "-c",
        "user.name=agent",
        "-c",
        "user.email=agent@example.com",
        "commit",
        "-q",
        "--no-verify",
        "-m",
        "fix: change a rule",
      ],
      {
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
        },
      },
    );
    expect(await r.restore()).toMatchObject({ status: "restored" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean.\n");
  });

  it("leaves a rule Lervo applied from a linked worktree once it is merged", async () => {
    const r = await repository();
    await r.restore();
    const worktree = `${r.root}-work`;
    roots.push(worktree);
    r.git("worktree", "add", "-q", "-b", "work", worktree);
    await writeFile(resolve(worktree, korean), "# Use Korean always.\n");
    execFileSync("git", ["-C", worktree, "add", korean]);
    execFileSync("git", [
      "-C",
      worktree,
      "-c",
      "user.name=Lervo Knowledge",
      "-c",
      "user.email=knowledge@lervo.invalid",
      "commit",
      "-q",
      "--no-verify",
      "-m",
      "docs: apply an owner rule",
    ]);
    // Noted from the worktree, into the repository's one watch.
    await noteOwnerRuleWrites(worktree, [korean]);
    r.git("merge", "-q", "--ff-only", "work");
    expect(await r.restore()).toEqual({ status: "unchanged" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean always.\n");
  });

  // pli_5c72f754: two worktrees note at once; a note one of them lost would be put back.
  it("keeps both notes of two worktrees that write at the same moment", async () => {
    const r = await repository();
    await r.restore();
    const lervo = (root: string, ...args: string[]) =>
      execFileSync("git", [
        "-C",
        root,
        "-c",
        "user.name=Lervo Knowledge",
        "-c",
        "user.email=knowledge@lervo.invalid",
        ...args,
      ]);
    const worktrees = [`${r.root}-one`, `${r.root}-two`];
    const rules = [korean, pushes];
    for (const [index, worktree] of worktrees.entries()) {
      roots.push(worktree);
      r.git("worktree", "add", "-q", "-b", `work-${index}`, worktree);
      await mkdir(resolve(worktree, "docs/instructions/generated"), { recursive: true });
      await writeFile(resolve(worktree, rules[index]!), `# Rule ${index}.\n`);
      lervo(worktree, "add", rules[index]!);
      lervo(worktree, "commit", "-q", "--no-verify", "-m", "docs: apply an owner rule");
    }
    await Promise.all(
      worktrees.map((worktree, index) => noteOwnerRuleWrites(worktree, [rules[index]!])),
    );
    r.git("merge", "-q", "--no-edit", "work-0", "work-1");
    expect(await r.restore()).toEqual({ status: "unchanged" });
  });

  // Bora: a rule Lervo wrote on a branch not merged yet must not reach the base branch.
  it("leaves the base branch as it is while a worktree's rule waits unmerged", async () => {
    const r = await repository();
    await r.restore();
    const worktree = `${r.root}-unmerged`;
    roots.push(worktree);
    r.git("worktree", "add", "-q", "-b", "unmerged", worktree);
    const lervo = (...args: string[]) =>
      execFileSync("git", [
        "-C",
        worktree,
        "-c",
        "user.name=Lervo Knowledge",
        "-c",
        "user.email=knowledge@lervo.invalid",
        ...args,
      ]);
    await writeFile(resolve(worktree, korean), "# Use Korean always.\n");
    await writeFile(resolve(worktree, pushes), "# Never push on Fridays.\n");
    lervo("add", korean, pushes);
    lervo("commit", "-q", "--no-verify", "-m", "docs: apply owner rules");
    await noteOwnerRuleWrites(worktree, [korean, pushes]);
    lervo("rm", "-q", korean);
    lervo("commit", "-q", "--no-verify", "-m", "docs: retire an owner rule");
    await noteOwnerRuleWrites(worktree, [korean]);
    const head = r.git("rev-parse", "HEAD");
    expect(await r.restore()).toEqual({ status: "unchanged" });
    expect(r.git("rev-parse", "HEAD")).toBe(head);
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean.\n");
  });

  // Orin: a squash or rebase brings Lervo's bytes in under another commit.
  it("leaves a rule Lervo wrote on a branch that was squashed into the base branch", async () => {
    const r = await repository();
    await r.restore();
    const worktree = `${r.root}-squashed`;
    roots.push(worktree);
    r.git("worktree", "add", "-q", "-b", "squashed", worktree);
    await writeFile(resolve(worktree, korean), "# Use Korean always.\n");
    execFileSync("git", ["-C", worktree, "add", korean]);
    execFileSync("git", [
      "-C",
      worktree,
      "-c",
      "user.name=Lervo Knowledge",
      "-c",
      "user.email=knowledge@lervo.invalid",
      "commit",
      "-q",
      "--no-verify",
      "-m",
      "docs: apply an owner rule",
    ]);
    await noteOwnerRuleWrites(worktree, [korean]);
    r.git("merge", "-q", "--squash", "squashed");
    r.git(
      "-c",
      "user.name=Owner",
      "-c",
      "user.email=owner@example.com",
      "commit",
      "-q",
      "-m",
      "squash",
    );
    expect(await r.restore()).toEqual({ status: "unchanged" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean always.\n");
  });

  it("puts back a rule an agent turned back to an older version Lervo replaced", async () => {
    const r = await repository();
    await r.restore();
    await r.commit("lervo", { [korean]: "# Use Korean always.\n" }, "docs: apply an owner rule");
    await r.commit("agent", { [korean]: "# Use Korean.\n" }, "fix: turn a rule back");
    expect(await r.restore()).toMatchObject({ status: "restored" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean always.\n");
  });

  // Bora: bytes from another branch count only when Lervo wrote them after this branch's note.
  it("puts back a rule an agent set to bytes Lervo wrote elsewhere before this branch's note", async () => {
    const r = await repository();
    await r.restore();
    const worktree = `${r.root}-older`;
    roots.push(worktree);
    r.git("worktree", "add", "-q", "-b", "older", worktree);
    await writeFile(resolve(worktree, korean), "# Use Korean on Mondays.\n");
    execFileSync("git", ["-C", worktree, "add", korean]);
    execFileSync("git", [
      "-C",
      worktree,
      "-c",
      "user.name=Lervo Knowledge",
      "-c",
      "user.email=knowledge@lervo.invalid",
      "commit",
      "-q",
      "--no-verify",
      "-m",
      "docs: apply an owner rule",
    ]);
    await noteOwnerRuleWrites(worktree, [korean]);
    await r.commit("lervo", { [korean]: "# Use Korean always.\n" }, "docs: apply an owner rule");
    await r.commit("agent", { [korean]: "# Use Korean on Mondays.\n" }, "fix: take an older rule");
    expect(await r.restore()).toMatchObject({ status: "restored" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean always.\n");
  });

  it("leaves a rule whose newest change is Lervo's", async () => {
    const r = await repository();
    await r.restore();
    await r.commit("agent", { [korean]: "# Use English.\n" }, "fix: change a rule");
    await r.commit("lervo", { [korean]: "# Use Korean always.\n" }, "docs: apply an owner rule");
    expect(await r.restore()).toEqual({ status: "unchanged" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use Korean always.\n");
  });
});

describe("owner rules changed off the base branch", () => {
  it("tells the owner and changes nothing on another branch", async () => {
    const r = await repository();
    r.git("remote", "add", "origin", r.root);
    r.git("update-ref", "refs/remotes/origin/main", "HEAD");
    r.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    await r.restore();
    r.git("checkout", "-q", "-b", "feature");
    await r.commit("agent", { [korean]: "# Use English.\n" }, "fix: change a rule");
    expect(await r.restore()).toMatchObject({ status: "noticed", branch: "feature" });
    expect(await readFile(resolve(r.root, korean), "utf8")).toBe("# Use English.\n");
    expect(notices).toEqual([
      expect.objectContaining({ effect: "owner_rule_changed_without_words", targets: [korean] }),
    ]);
  });
});

describe("owner rules in the knowledge store", () => {
  it("watches nothing once the store holds the owner rules", async () => {
    const r = await repository();
    await r.restore();
    await mkdir(resolve(r.root, ".lervo/knowledge"), { recursive: true });
    // This repository's own policy, with the store's authority the migration writes.
    // It may already name an authority, so its own block gives way to the store's.
    const policy = (
      await readFile(resolve(process.cwd(), ".lervo/knowledge/policy.yaml"), "utf8")
    ).replace(/^knowledge:\n(?:[ \t]+.*\n?)*/mu, "");
    await writeFile(
      resolve(r.root, ".lervo/knowledge/policy.yaml"),
      withPolicyKnowledgeAuthority(policy, "store"),
    );
    await r.commit("agent", { [korean]: null }, "chore: move knowledge to the store");
    expect(await r.restore()).toEqual({ status: "store_authority" });
    await expect(readFile(resolve(r.root, korean), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
