import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { HostedBranchTarget } from "@lervo/adapter-contract";
import type { AgentWorkspace } from "@lervo/agent-workforce";

import { resolveBranchTarget } from "../src/branch-claim-target.js";
import { droppedByPush, worktreeThatMade } from "../src/branch-dropped-commits.js";
import { findBranchHolders } from "../src/branch-holders.js";

const execute = promisify(execFile);

async function git(root: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_]);
  return stdout.trim();
}

let root: string;
let repository: string;
let a: string;
let b: string;
let c: string;
let early: string;
let e: string;
let f: string;

/** A conversation record whose newest generation is in `state`. */
function conversation(id: string, agentId: string, path: string, state = "active") {
  return {
    workspaceId: `${id}-g1`,
    kind: "conversation",
    conversationId: id,
    agentId,
    generation: 1,
    state,
    ownerWorkspacePath: path,
    createdAt: "2026-12-01T00:00:00.000Z",
  } as unknown as AgentWorkspace;
}

let workspaces: AgentWorkspace[];

async function commit(worktree: string, file: string): Promise<string> {
  await writeFile(resolve(worktree, file), `${file}\n`);
  await git(worktree, "add", file);
  await git(worktree, "commit", "-q", "-m", file);
  return git(worktree, "rev-parse", "HEAD");
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-branch-holders-")));
  const remote = resolve(root, "remote.git");
  repository = resolve(root, "app");
  a = resolve(root, "a");
  b = resolve(root, "b");
  c = resolve(root, "c");
  early = resolve(root, "early");
  e = resolve(root, "e");
  f = resolve(root, "f");
  await execute("git", ["init", "-q", "--bare", "--initial-branch", "main", remote]);
  await execute("git", ["init", "-q", "--initial-branch", "main", repository]);
  await git(repository, "config", "user.email", "lervo-test@example.invalid");
  await git(repository, "config", "user.name", "Lervo Test");
  await git(repository, "remote", "add", "origin", remote);
  await commit(repository, "README.md");
  await git(repository, "push", "-q", "-u", "origin", "main");
  await git(repository, "remote", "set-head", "origin", "main");
  await git(repository, "worktree", "add", "-q", "-b", "lervo/a", a);
  await git(a, "push", "-q", "-u", "origin", "lervo/a");
  await git(repository, "worktree", "add", "-q", "--track", "-b", "noel/b", b, "origin/lervo/a");
  await git(repository, "worktree", "add", "-q", "-b", "lervo/c", c);
  await git(c, "push", "-q", "-u", "origin", "lervo/c");
  // A second tracker of `lervo/a` whose branch sorts before it, as `haru/bk-1620-land` did.
  await git(
    repository,
    "worktree",
    "add",
    "-q",
    "--track",
    "-b",
    "arin/early",
    early,
    "origin/lervo/a",
  );
  // `lervo/shared` is checked out under its own name nowhere; two worktrees only track it.
  await git(repository, "push", "-q", "origin", "main:refs/heads/lervo/shared");
  await git(
    repository,
    "worktree",
    "add",
    "-q",
    "--track",
    "-b",
    "haru/e",
    e,
    "origin/lervo/shared",
  );
  await git(
    repository,
    "worktree",
    "add",
    "-q",
    "--track",
    "-b",
    "juno/f",
    f,
    "origin/lervo/shared",
  );
  workspaces = [
    conversation("wsp_a", "agt_arin", a),
    conversation("wsp_b", "agt_noel", b),
    conversation("wsp_c", "agt_ciel", c, "recovery_required"),
    conversation("wsp_early", "agt_eren", early),
    conversation("wsp_e", "agt_haru", e),
    conversation("wsp_f", "agt_juno", f),
  ];
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("findBranchHolders", () => {
  const holders = (claimant: string | null, branch: string, remote: string | null = "origin") =>
    findBranchHolders({
      repositoryRoot: repository,
      claimantConversationId: claimant,
      remote,
      branch,
      workspaces,
    }).then((found) => found.map(({ conversationId, via }) => `${conversationId}:${via}`));

  it("lists the conversation that has the branch checked out before those that track it", async () => {
    expect(await holders("wsp_x", "lervo/a")).toEqual([
      "wsp_a:checked_out",
      "wsp_early:upstream",
      "wsp_b:upstream",
    ]);
  });

  it("lets only the conversation that has the branch checked out under its name push it", async () => {
    // The incident of #1620: one worktree had the branch checked out, another tracked it, and
    // each refused the other. The one that has it checked out holds it alone.
    expect(await holders("wsp_a", "lervo/a")).toEqual([]);
    expect(await holders("wsp_a", "lervo/a", null)).toEqual([]);
    // A tracker is refused, and the holder it is told about is the one that has it checked out.
    expect(await holders("wsp_b", "lervo/a")).toEqual(["wsp_a:checked_out", "wsp_early:upstream"]);
    expect(await holders("wsp_early", "lervo/a")).toEqual(["wsp_a:checked_out", "wsp_b:upstream"]);
  });

  it("lets every tracker hold a branch nobody has checked out under its name", async () => {
    expect(await holders("wsp_e", "lervo/shared")).toEqual(["wsp_f:upstream"]);
    expect(await holders("wsp_f", "lervo/shared")).toEqual(["wsp_e:upstream"]);
  });

  it("gives no precedence when Lervo does not know the claimant's conversation", async () => {
    expect(await holders(null, "lervo/a")).toEqual([
      "wsp_a:checked_out",
      "wsp_early:upstream",
      "wsp_b:upstream",
    ]);
  });

  it("reaches a conversation and the claimant through a symlinked worktree path", async () => {
    // Git records each worktree's real path, but a conversation's record may name a symlink.
    const linked = resolve(root, "linked");
    await mkdir(linked);
    await symlink(a, resolve(linked, "a"));
    await symlink(b, resolve(linked, "b"));
    const throughLinks = [
      conversation("wsp_a", "agt_arin", resolve(linked, "a")),
      conversation("wsp_b", "agt_noel", resolve(linked, "b")),
    ];
    const found = (claimant: string) =>
      findBranchHolders({
        repositoryRoot: repository,
        claimantConversationId: claimant,
        remote: "origin",
        branch: "lervo/a",
        workspaces: throughLinks,
      }).then((holders) => holders.map(({ conversationId, via }) => `${conversationId}:${via}`));
    expect(await found("wsp_x")).toEqual(["wsp_a:checked_out", "wsp_b:upstream"]);
    expect(await found("wsp_a")).toEqual([]);
    expect(await found("wsp_b")).toEqual(["wsp_a:checked_out"]);
  });

  it("matches an upstream only on the named remote", async () => {
    expect(await holders("wsp_x", "lervo/a", "fork")).toEqual(["wsp_a:checked_out"]);
  });

  it("lets a retired conversation hold nothing", async () => {
    expect(await holders("wsp_x", "lervo/c")).toEqual([]);
  });

  it("finds nobody for a branch no worktree holds", async () => {
    expect(await holders("wsp_x", "lervo/none")).toEqual([]);
  });
});

describe("resolveBranchTarget", () => {
  const target = (directory: string, fields: Partial<HostedBranchTarget>): HostedBranchTarget => ({
    operation: "push",
    directory,
    remote: "origin",
    source: null,
    destination: null,
    resolvable: true,
    operand: "git push",
    ...fields,
  });
  const resolved = async (value: HostedBranchTarget) => {
    const resolution = await resolveBranchTarget(value);
    return resolution.kind === "branch"
      ? `${resolution.claimed.remote}/${resolution.claimed.branch}`
      : resolution.kind;
  };

  it("follows the current branch's push destination for a push with no refspec", async () => {
    expect(await resolved(target(a, { remote: null }))).toBe("origin/lervo/a");
    expect(await resolved(target(a, {}))).toBe("origin/lervo/a");
    await git(repository, "config", "push.default", "upstream");
    try {
      expect(await resolved(target(b, { remote: null }))).toBe("origin/lervo/a");
    } finally {
      await git(repository, "config", "--unset", "push.default");
    }
  });

  it("reads explicit refspecs, HEAD, and deletions", async () => {
    expect(await resolved(target(b, { source: "HEAD", destination: "lervo/a" }))).toBe(
      "origin/lervo/a",
    );
    expect(await resolved(target(b, { source: "HEAD", destination: "refs/heads/lervo/x" }))).toBe(
      "origin/lervo/x",
    );
    // Git completes `heads/<name>` to the remote's `refs/heads/<name>`.
    expect(await resolved(target(b, { source: "HEAD", destination: "heads/lervo/a" }))).toBe(
      "origin/lervo/a",
    );
    expect(await resolved(target(b, { destination: "heads/lervo/a" }))).toBe("origin/lervo/a");
    expect(await resolved(target(a, { source: "HEAD" }))).toBe("origin/lervo/a");
    expect(await resolved(target(b, { source: "lervo/a" }))).toBe("origin/lervo/a");
    expect(await resolved(target(b, { destination: "lervo/a" }))).toBe("origin/lervo/a");
    const resolution = await resolveBranchTarget(target(a, { source: "HEAD" }));
    expect(resolution.kind === "branch" && resolution.claimed.sourceCommit).toBe(
      await git(a, "rev-parse", "HEAD"),
    );
  });

  it("claims the current branch on origin when the push names no destination", async () => {
    // `push.autoSetupRemote` pushes a branch with no upstream, though `%(push)` is empty.
    const d = resolve(root, "d");
    await git(repository, "worktree", "add", "-q", "-b", "feat", d);
    expect(await git(d, "for-each-ref", "--format=%(push)", "refs/heads/feat")).toBe("");
    expect(await resolved(target(d, { remote: null }))).toBe("origin/feat");
    // A single-branch clone's fetch refspec does not cover the branch it pushes.
    const clone = resolve(root, "single");
    await execute("git", [
      "clone",
      "-q",
      "--single-branch",
      "--branch",
      "main",
      resolve(root, "remote.git"),
      clone,
    ]);
    await git(clone, "switch", "-q", "-c", "topic");
    await git(clone, "config", "branch.topic.remote", "origin");
    await git(clone, "config", "branch.topic.merge", "refs/heads/topic");
    expect(await resolved(target(clone, { remote: null }))).toBe("origin/topic");
  });

  it("claims nothing for a tag or a push Git would refuse", async () => {
    await git(a, "tag", "v1");
    expect(await resolved(target(a, { source: "v1" }))).toBe("none");
    await git(c, "switch", "-q", "--detach");
    try {
      expect(await resolved(target(c, { remote: null }))).toBe("none");
    } finally {
      await git(c, "switch", "-q", "lervo/c");
    }
  });

  it("claims the own name of a source an earlier statement may make", async () => {
    for (const source of ["no-such-ref", "heads/no-such-ref", "refs/heads/no-such-ref"])
      expect(await resolved(target(a, { source })), source).toBe("origin/no-such-ref");
    expect(await resolved(target(a, { source: "refs/tags/no-such-tag" }))).toBe("none");
  });

  it("claims the destination of a source an earlier statement may make", async () => {
    const value = target(a, { source: "no-such-ref", destination: "lervo/x" });
    expect(await resolved(value)).toBe("origin/lervo/x");
  });

  it("cannot tell what a push writes from a folder that may still become a repository", async () => {
    const empty = resolve(root, "empty");
    // Git answers here with the outer worktree until a worktree or clone is made in it.
    const inside = resolve(a, "empty-inside");
    await Promise.all([mkdir(empty), mkdir(inside)]);
    for (const directory of [empty, inside, resolve(root, "not-made-yet")])
      for (const fields of [
        { remote: null },
        { source: "HEAD", destination: "lervo/a" },
        { source: "lervo/a" },
        { destination: "lervo/a" },
      ])
        expect(await resolved(target(directory, fields)), directory).toBe("unresolved");
  });

  it("reads a detach onto a remote-tracking branch, and nothing else", async () => {
    const detach = (source: string) =>
      target(c, { operation: "detach", remote: null, source, operand: source });
    expect(await resolved(detach("origin/lervo/a"))).toBe("origin/lervo/a");
    expect(await resolved(detach("origin/main"))).toBe("origin/main");
    expect(await resolved(detach("main"))).toBe("none");
    expect(await resolved(detach("src/a.ts"))).toBe("none");
  });

  it("leaves words it cannot read unresolved", async () => {
    expect(await resolved(target(a, { resolvable: false, operand: "$B" }))).toBe("unresolved");
  });
});

describe("droppedByPush", () => {
  it("finds commits another worktree pushed, and which worktree made them", async () => {
    // Noel's other worktree commits onto the branch and pushes it, as on 2026-12-01.
    const pushed = await commit(b, "b.txt");
    await git(b, "push", "-q", "origin", "HEAD:lervo/a");
    const source = await git(a, "rev-parse", "HEAD");
    const dropped = await droppedByPush({
      directory: a,
      remote: "origin",
      branch: "lervo/a",
      sourceCommit: source,
    });
    expect(dropped).toEqual([pushed]);
    expect(await worktreeThatMade(dropped, [a, b])).toBe(b);
    // Once the worktree brings the commit in, a push drops nothing.
    await git(a, "merge", "-q", "--ff-only", "origin/lervo/a");
    expect(
      await droppedByPush({
        directory: a,
        remote: "origin",
        branch: "lervo/a",
        sourceCommit: await git(a, "rev-parse", "HEAD"),
      }),
    ).toEqual([]);
  });

  it("drops nothing when the worktree rewrites its own commits", async () => {
    await commit(a, "a.txt");
    await git(a, "push", "-q", "origin", "HEAD:lervo/a");
    await git(a, "commit", "-q", "--amend", "-m", "a, amended");
    expect(
      await droppedByPush({
        directory: a,
        remote: "origin",
        branch: "lervo/a",
        sourceCommit: await git(a, "rev-parse", "HEAD"),
      }),
    ).toEqual([]);
  });

  it("drops nothing for an unknown remote or a deletion", async () => {
    const source = await git(a, "rev-parse", "HEAD");
    expect(
      await droppedByPush({ directory: a, remote: null, branch: "lervo/a", sourceCommit: source }),
    ).toEqual([]);
    expect(
      await droppedByPush({
        directory: a,
        remote: "origin",
        branch: "lervo/a",
        sourceCommit: null,
      }),
    ).toEqual([]);
  });
});
